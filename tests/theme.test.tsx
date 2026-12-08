import { afterEach, expect, test } from "bun:test";
import type { RGBA, TerminalColors } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/App";
import { LAYOUT_VERSION, type LayoutFile } from "../src/shell/layout/types";
import { startTheme, tokensFor } from "../src/ui/theme";
import {
  DARK_TOKENS,
  LIGHT_TOKENS,
  TOKENS,
  contrast,
  type Tokens,
} from "../src/ui/tokens";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = false;

let setup: Awaited<ReturnType<typeof testRender>> | null = null;
afterEach(() => {
  // Back to the default theme: the tokens are module state.
  setup?.renderer.emit("palette", colours({}));
  setup?.renderer.destroy();
  setup = null;
});

const tick = () => new Promise((r) => setTimeout(r, 10));

async function frames(n = 3) {
  for (let i = 0; i < n; i++) {
    await setup!.renderOnce();
    await tick();
  }
}

function colours(c: {
  bg?: string;
  fg?: string;
  palette?: Record<number, string>;
}): TerminalColors {
  const palette: (string | null)[] = Array.from({ length: 16 }, () => null);
  for (const [i, hex] of Object.entries(c.palette ?? {})) palette[Number(i)] = hex;
  return {
    palette,
    defaultForeground: c.fg ?? null,
    defaultBackground: c.bg ?? null,
    cursorColor: null,
    mouseForeground: null,
    mouseBackground: null,
    tekForeground: null,
    tekBackground: null,
    highlightBackground: null,
    highlightForeground: null,
  };
}

const hex = (c: RGBA) =>
  "#" + c.toInts().slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("");

// Solarized Light.
const SOLARIZED_LIGHT = colours({
  bg: "#fdf6e3",
  fg: "#657b83",
  palette: { 1: "#dc322f", 2: "#859900", 4: "#268bd2", 9: "#cb4b16", 10: "#586e75" },
});

function readable(t: Tokens) {
  expect(contrast(t.primary, t.container.body)).toBeGreaterThanOrEqual(3);
  expect(contrast(t.text.muted, t.container.body)).toBeGreaterThanOrEqual(3);
  expect(contrast(t.container.topbarText, t.container.topbar)).toBeGreaterThanOrEqual(3);
  expect(contrast(t.container.topbarText, t.container.topbarFocused)).toBeGreaterThanOrEqual(3);
  expect(contrast(t.danger, t.container.body)).toBeGreaterThanOrEqual(3);
  expect(contrast(t.success, t.container.body)).toBeGreaterThanOrEqual(3);
}

test("a terminal that says nothing gets weeggi's own themes", () => {
  expect(tokensFor(null, null)).toBe(DARK_TOKENS);
  expect(tokensFor(null, "dark")).toBe(DARK_TOKENS);
  expect(tokensFor(null, "light")).toBe(LIGHT_TOKENS);
  expect(tokensFor(colours({ bg: "#000000" }), "light")).toBe(LIGHT_TOKENS);
  readable(DARK_TOKENS);
  readable(LIGHT_TOKENS);
});

test("tokens are built from the terminal's colours", () => {
  const t = tokensFor(SOLARIZED_LIGHT, "light");
  expect(hex(t.shell.background)).toBe("#fdf6e3");
  expect(hex(t.primary)).toBe("#657b83");
  expect(hex(t.container.topbar)).toBe("#268bd2");
  // Raised surfaces step towards the text: darker on a light terminal.
  expect(contrast(t.container.body, t.primary)).toBeLessThan(
    contrast(t.shell.background, t.primary),
  );
  readable(t);
});

test("terminal colours that would not read fall back to weeggi's", () => {
  // Monochrome: blue, red and green all equal the background.
  const t = tokensFor(
    colours({ bg: "#101010", fg: "#e0e0e0", palette: { 1: "#101010", 2: "#101010", 4: "#101010" } }),
    "dark",
  );
  expect(t.container.topbar).toBe(DARK_TOKENS.container.topbar);
  expect(t.danger).toBe(DARK_TOKENS.danger);
  expect(t.success).toBe(DARK_TOKENS.success);
  readable(t);
});

/** One placeholder widget (type not installed), so a topbar and body show. */
const LAYOUT: LayoutFile = {
  version: LAYOUT_VERSION,
  activeTab: "t_main",
  tabs: [
    {
      id: "t_main",
      name: "Main",
      widgets: [{ id: "w_a", type: "missing", settings: {} }],
      layouts: { 12: [{ id: "w_a", x: 0, y: 0, w: 6, h: 10 }] },
    },
  ],
};

function backgrounds(): Set<string> {
  const out = new Set<string>();
  for (const line of setup!.captureSpans().lines)
    for (const span of line.spans) out.add(hex(span.bg));
  return out;
}

test("the running shell repaints when the terminal's colours change", async () => {
  setup = await testRender(
    <App loaded={{ layout: LAYOUT, savePath: null, changed: false }} />,
    { width: 170, height: 30 },
  );
  await startTheme(setup.renderer);
  await frames();
  expect(backgrounds()).toContain(hex(DARK_TOKENS.container.body));

  setup.renderer.emit("palette", SOLARIZED_LIGHT);
  await frames();
  const light = tokensFor(SOLARIZED_LIGHT, "light");
  expect(hex(TOKENS.shell.background)).toBe("#fdf6e3");
  const seen = backgrounds();
  // The widget's body and topbar repaint, not only the shell around them.
  expect(seen).toContain(hex(light.container.body));
  // The only widget is the active one, so its topbar is the focused blue.
  expect(seen).toContain(hex(light.container.topbarFocused));
  expect(seen).not.toContain(hex(DARK_TOKENS.container.body));
});
