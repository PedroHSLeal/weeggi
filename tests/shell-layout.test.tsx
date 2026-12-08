import { afterEach, expect, test } from "bun:test";
import type { CapturedSpan } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/App";
import { LAYOUT_VERSION, type LayoutFile } from "../src/shell/layout/types";
import { TOKENS } from "../src/ui/tokens";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = false;

let setup: Awaited<ReturnType<typeof testRender>> | null = null;
afterEach(() => {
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

const WIDTH = 130;
const HEIGHT = 14;

/** Two placeholder widgets side by side, `h` rows tall. */
function layout(h: number): LayoutFile {
  return {
    version: LAYOUT_VERSION,
    activeTab: "t_main",
    tabs: [
      {
        id: "t_main",
        name: "Main",
        widgets: [
          { id: "w_a", type: "missing", settings: {} },
          { id: "w_b", type: "missing", settings: {} },
        ],
        layouts: {
          12: [
            { id: "w_a", x: 0, y: 0, w: 6, h },
            { id: "w_b", x: 6, y: 0, w: 6, h },
          ],
        },
      },
    ],
  };
}

async function render(h: number) {
  setup = await testRender(
    <App loaded={{ layout: layout(h), savePath: null, changed: false }} />,
    { width: WIDTH, height: HEIGHT },
  );
  await frames();
}

const same = (a: { toInts(): number[] }, b: { toInts(): number[] }) =>
  a.toInts().join() === b.toInts().join();

/** One entry per terminal cell of `row`. */
function cells(row: number): CapturedSpan[] {
  const out: CapturedSpan[] = [];
  for (const span of setup!.captureSpans().lines[row]!.spans) {
    const chars = [...span.text];
    for (let i = 0; i < span.width; i++) out.push({ ...span, text: chars[i] ?? " " });
  }
  return out;
}

/** The first row of widget bodies (below the tab bar, a gap and the topbar). */
const BODY_ROW = 4;

test("widgets fill the whole width when the tab does not scroll", async () => {
  await render(8);
  const row = cells(BODY_ROW);
  expect(row).toHaveLength(WIDTH);
  // Body colour at both edges: no margin on the left, no scrollbar column.
  expect(same(row[0]!.bg, TOKENS.container.body)).toBe(true);
  expect(same(row[WIDTH - 1]!.bg, TOKENS.container.body)).toBe(true);
  // Exactly one gap between the two widgets.
  const gaps = row.filter((c) => same(c.bg, TOKENS.shell.background));
  expect(gaps).toHaveLength(1);
});

test("only a tab that scrolls gives its last column to the scrollbar", async () => {
  await render(30);
  const row = cells(BODY_ROW);
  expect(same(row[0]!.bg, TOKENS.container.body)).toBe(true);
  expect(same(row[WIDTH - 2]!.bg, TOKENS.container.body)).toBe(true);
  expect(same(row[WIDTH - 1]!.bg, TOKENS.container.body)).toBe(false);
});

test("hovering a topbar icon changes its colour, not its background", async () => {
  await render(8);
  const topbar = 2;
  // The first widget's collapse icon (▾), drawn as text in the test renderer.
  const x = cells(topbar).findIndex((c) => c.text === "▾");
  expect(x).toBeGreaterThan(0);
  const before = cells(topbar)[x]!;

  await setup!.mockMouse.moveTo(x, topbar);
  await frames();
  const after = cells(topbar)[x]!;

  expect(same(after.bg, before.bg)).toBe(true);
  expect(same(after.fg, before.fg)).toBe(false);
  expect(same(after.fg, TOKENS.container.topbarText)).toBe(true);
});
