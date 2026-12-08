import { RGBA, type CliRenderer, type TerminalColors, type ThemeMode } from "@opentui/core";
import { useSyncExternalStore } from "react";
import {
  DARK_TOKENS,
  LIGHT_TOKENS,
  TOKENS,
  applyTokens,
  deriveTokens,
  type Tokens,
} from "./tokens";

/**
 * Follows the terminal's colours. At startup weeggi asks the terminal for its
 * background, text and ANSI colours (OSC 10 / 11 / 4) and builds the tokens
 * from them, and it rebuilds them when the terminal switches between light
 * and dark. A terminal that does not answer gets weeggi's own dark theme, or
 * the light one if it at least says it is light.
 *
 * WEEGGI_THEME=dark or =light skips the terminal and uses weeggi's own.
 */

/** How long to wait for the terminal's colours before drawing anyway. */
const DETECT_TIMEOUT_MS = 300;

let snapshot: Tokens = { ...TOKENS };
const listeners = new Set<() => void>();

function setTokens(next: Tokens): void {
  if (sameTokens(next, TOKENS)) return;
  applyTokens(next);
  snapshot = { ...TOKENS };
  for (const notify of listeners) notify();
}

function sameTokens(a: Tokens, b: Tokens): boolean {
  return JSON.stringify(flatten(a)) === JSON.stringify(flatten(b));
}

function flatten(t: Tokens): number[] {
  const out: number[] = [];
  const walk = (v: unknown) => {
    if (v instanceof RGBA) out.push(...v.toInts());
    else if (v && typeof v === "object") for (const k of Object.keys(v).sort()) walk((v as Record<string, unknown>)[k]);
  };
  walk(t);
  return out;
}

function hex(value: string | null | undefined): RGBA | null {
  if (!value) return null;
  try {
    return RGBA.fromHex(value);
  } catch {
    return null;
  }
}

/** Tokens for what the terminal told us; weeggi's own where it said nothing. */
export function tokensFor(colors: TerminalColors | null, mode: ThemeMode | null): Tokens {
  const background = hex(colors?.defaultBackground);
  const foreground = hex(colors?.defaultForeground);
  if (background && foreground) {
    const p = colors!.palette;
    return deriveTokens({
      background,
      foreground,
      blue: hex(p[4]),
      red: hex(p[1]),
      brightRed: hex(p[9]),
      green: hex(p[2]),
      brightGreen: hex(p[10]),
    });
  }
  return mode === "light" ? LIGHT_TOKENS : DARK_TOKENS;
}

/**
 * Sets the tokens from the terminal before the first frame, then keeps them
 * in step with it. Call once, before rendering.
 */
export async function startTheme(renderer: CliRenderer): Promise<void> {
  const choice = process.env.WEEGGI_THEME?.toLowerCase();
  if (choice === "dark" || choice === "light") {
    setTokens(choice === "dark" ? DARK_TOKENS : LIGHT_TOKENS);
    return;
  }

  let last: TerminalColors | null = null;
  const apply = (colors: TerminalColors | null) => {
    last = colors;
    setTokens(tokensFor(colors, renderer.themeMode));
  };
  // The renderer asks again (and sends "palette") when the terminal reports
  // a light/dark switch, but only while someone listens.
  renderer.on("palette", apply);
  // Without colours, the light/dark mode alone still picks a theme.
  renderer.on("theme_mode", () => setTokens(tokensFor(last, renderer.themeMode)));

  try {
    apply(await renderer.getPalette({ timeout: DETECT_TIMEOUT_MS }));
  } catch {
    apply(null);
  }
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/**
 * The current tokens, re-rendering the component when the theme changes.
 * Plain components can read `TOKENS` directly: the shell re-renders every
 * widget on a theme change. Use this where that does not reach: memoised
 * components, and colours handed to something outside React (an effect, a
 * terminal, a canvas). The returned object is new after every change, so it
 * works as an effect dependency.
 */
export function useTokens(): Tokens {
  return useSyncExternalStore(subscribe, () => snapshot);
}
