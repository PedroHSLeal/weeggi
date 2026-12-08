import { RGBA } from "@opentui/core";

/**
 * Design tokens (plan 02). Every colour in the app comes from here: no raw
 * colour values inside src/widgets/.
 *
 * The text colour (`primary`) is the one primary colour. `danger` and
 * `success` mark state only, never decoration.
 *
 * The values follow the terminal's theme (see theme.ts): `TOKENS` is one
 * object whose groups are swapped when the theme changes, so read it while
 * rendering, never copy a colour into a module-level constant.
 */
export type Tokens = {
  readonly shell: {
    /** Behind widgets; shows through the 1-cell gaps between them. */
    readonly background: RGBA;
  };
  readonly container: {
    readonly topbar: RGBA;
    readonly topbarFocused: RGBA;
    readonly topbarText: RGBA;
    /** Widget body: the "gray". */
    readonly body: RGBA;
    /** Inset areas inside a body: editor, inputs. */
    readonly surface: RGBA;
  };
  /** Every scrollbar: a gray track with a lighter thumb. */
  readonly scrollbar: {
    readonly track: RGBA;
    readonly thumb: RGBA;
  };
  readonly primary: RGBA;
  readonly onPrimary: RGBA;
  readonly text: {
    readonly muted: RGBA;
    readonly disabled: RGBA;
  };
  readonly danger: RGBA;
  readonly success: RGBA;
  readonly dragIndicator: RGBA;
};

/** weeggi's own dark theme, used when the terminal's colours are unknown. */
export const DARK_TOKENS: Tokens = {
  shell: { background: RGBA.fromHex("#1E1F22") },
  container: {
    topbar: RGBA.fromHex("#1F4E9E"),
    topbarFocused: RGBA.fromHex("#2A64C6"),
    topbarText: RGBA.fromHex("#FFFFFF"),
    body: RGBA.fromHex("#2B2D31"),
    surface: RGBA.fromHex("#222327"),
  },
  scrollbar: {
    track: RGBA.fromHex("#3A3C42"),
    thumb: RGBA.fromHex("#7C7F86"),
  },
  primary: RGBA.fromHex("#FFFFFF"),
  onPrimary: RGBA.fromHex("#2C2E33"),
  text: {
    muted: RGBA.fromHex("#B5B8BF"),
    disabled: RGBA.fromHex("#7C7F86"),
  },
  danger: RGBA.fromHex("#E5484D"),
  success: RGBA.fromHex("#46A758"),
  dragIndicator: RGBA.fromHex("#FFFFFF"),
};

/** The colours a theme is built from: the terminal's, or weeggi's own. */
export type ThemeSource = {
  background: RGBA;
  foreground: RGBA;
  /** ANSI blue / bright blue: the topbar. */
  blue?: RGBA | null;
  /** ANSI red / bright red: `danger`. */
  red?: RGBA | null;
  brightRed?: RGBA | null;
  /** ANSI green / bright green: `success`. */
  green?: RGBA | null;
  brightGreen?: RGBA | null;
};

const WHITE = RGBA.fromHex("#FFFFFF");
const BLACK = RGBA.fromHex("#000000");

/** `a` moved towards `b` by `t` (0 = a, 1 = b). */
export function mix(a: RGBA, b: RGBA, t: number): RGBA {
  return RGBA.fromValues(
    a.r + (b.r - a.r) * t,
    a.g + (b.g - a.g) * t,
    a.b + (b.b - a.b) * t,
  );
}

function luminance(c: RGBA): number {
  const lin = (v: number) =>
    v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG contrast ratio, 1 (none) to 21 (black on white). */
export function contrast(a: RGBA, b: RGBA): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Of `options`, the one that stands out most against `bg`. */
function mostContrast(bg: RGBA, options: (RGBA | null | undefined)[]): RGBA | null {
  let best: RGBA | null = null;
  for (const c of options) {
    if (c && (!best || contrast(c, bg) > contrast(best, bg))) best = c;
  }
  return best;
}

/** A state colour from the terminal, or weeggi's own if it would not read. */
function stateColour(
  body: RGBA,
  fallback: RGBA,
  options: (RGBA | null | undefined)[],
): RGBA {
  const pick = mostContrast(body, options);
  return pick && contrast(pick, body) >= 3 ? pick : fallback;
}

/**
 * Builds every token from a background, a text colour and a few ANSI colours.
 * Surfaces are steps from the background towards the text, so "raised" means
 * lighter on a dark terminal and darker on a light one.
 */
export function deriveTokens(s: ThemeSource): Tokens {
  const bg = s.background;
  const fg = s.foreground;
  const at = (t: number) => mix(bg, fg, t);
  const body = at(0.06);
  // Muted text must still read on low-contrast themes: step towards the text
  // colour until it does (or it is the text colour).
  let mutedStep = 0.72;
  while (mutedStep < 1 && contrast(at(mutedStep), body) < 3) mutedStep += 0.04;

  // The topbar is the terminal's blue, unless it would not stand out.
  const blue =
    s.blue && contrast(s.blue, body) >= 1.5 ? s.blue : DARK_TOKENS.container.topbar;
  const topbarFocused = mix(blue, WHITE, 0.15);
  const topbarText = mostContrast(topbarFocused, [fg, bg, WHITE, BLACK])!;

  return {
    shell: { background: bg },
    container: {
      topbar: blue,
      topbarFocused,
      topbarText,
      body,
      surface: at(0.02),
    },
    scrollbar: { track: at(0.14), thumb: at(0.42) },
    primary: fg,
    onPrimary: body,
    text: { muted: at(Math.min(1, mutedStep)), disabled: at(0.42) },
    danger: stateColour(body, DARK_TOKENS.danger, [s.red, s.brightRed]),
    success: stateColour(body, DARK_TOKENS.success, [s.green, s.brightGreen]),
    dragIndicator: fg,
  };
}

/** weeggi's own light theme, used on a light terminal whose colours are unknown. */
export const LIGHT_TOKENS: Tokens = deriveTokens({
  background: RGBA.fromHex("#F7F7F8"),
  foreground: RGBA.fromHex("#1E1F22"),
  blue: DARK_TOKENS.container.topbar,
  red: RGBA.fromHex("#CD2B31"),
  green: RGBA.fromHex("#18794E"),
});

/** The current colours. Starts dark; theme.ts switches it at startup. */
export const TOKENS: Tokens = { ...DARK_TOKENS };

/**
 * Puts `next` into `TOKENS`. Groups are replaced, not edited, so anything
 * holding an old group keeps a consistent (old) set.
 */
export function applyTokens(next: Tokens): void {
  Object.assign(TOKENS, next);
}

/** Spacing unit is one cell. Body padding: 1 row / 2 columns. */
export const SPACING = {
  bodyX: 2,
  bodyY: 1,
  /** Between widgets, between controls, between sections. */
  gap: 1,
} as const;
