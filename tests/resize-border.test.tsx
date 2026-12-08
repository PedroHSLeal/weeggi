import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { Shell } from "../src/shell/Shell";
import { LayoutProvider, useLayout } from "../src/shell/layout/store";
import { LAYOUT_VERSION, type LayoutFile } from "../src/shell/layout/types";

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

/** One placeholder widget (type not installed) in the middle of a 12-column tab. */
const LAYOUT: LayoutFile = {
  version: LAYOUT_VERSION,
  activeTab: "t_main",
  tabs: [
    {
      id: "t_main",
      name: "Main",
      widgets: [{ id: "w_a", type: "missing", settings: {} }],
      layouts: { 12: [{ id: "w_a", x: 4, y: 0, w: 4, h: 10 }] },
    },
  ],
};

let latest: LayoutFile | null = null;
function Spy() {
  latest = useLayout().layout;
  return null;
}

async function renderShell() {
  setup = await testRender(
    <LayoutProvider initial={LAYOUT} savePath={null}>
      <Spy />
      <Shell />
    </LayoutProvider>,
    // Wide enough for the 12-column breakpoint.
    { width: 170, height: 30 },
  );
  await frames();
}

const placement = () => latest!.tabs[0]!.layouts[12]![0]!;

test("the trim border shows only in arrange mode", async () => {
  await renderShell();
  expect(setup!.captureCharFrame()).not.toContain("╯");

  setup!.mockInput.pressKey("l", { ctrl: true });
  await frames();
  const frame = setup!.captureCharFrame();
  expect(frame).toContain("╰");
  expect(frame).toContain("╯");
  expect(frame).toContain("│");
});

/** Where the widget is drawn on screen, from its border corners. */
function corners() {
  const lines = setup!.captureCharFrame().split("\n");
  const row = lines.findIndex((l) => l.includes("╰"));
  return {
    row,
    left: lines[row]!.indexOf("╰"),
    right: lines[row]!.indexOf("╯"),
  };
}

test("dragging the right border widens the widget", async () => {
  await renderShell();
  setup!.mockInput.pressKey("l", { ctrl: true });
  await frames();

  const { row, right } = corners();
  await setup!.mockMouse.drag(right, row - 2, right + 20, row - 2);
  await frames();

  const p = placement();
  expect(p.x).toBe(4);
  expect(p.w).toBeGreaterThan(4);
  expect(p.h).toBe(10);
});

test("dragging the left border widens the widget to the left", async () => {
  await renderShell();
  setup!.mockInput.pressKey("l", { ctrl: true });
  await frames();

  const { row, left } = corners();
  await setup!.mockMouse.drag(left, row - 2, left - 20, row - 2);
  await frames();

  const p = placement();
  expect(p.x).toBeLessThan(4);
  expect(p.x + p.w).toBe(8);
  expect(p.h).toBe(10);
});

test("dragging the bottom border makes the widget taller", async () => {
  await renderShell();
  setup!.mockInput.pressKey("l", { ctrl: true });
  await frames();

  const { row, left, right } = corners();
  const middle = Math.floor((left + right) / 2);
  await setup!.mockMouse.drag(middle, row, middle, row + 5);
  await frames();

  const p = placement();
  expect(p.x).toBe(4);
  expect(p.w).toBe(4);
  expect(p.h).toBe(15);
});
