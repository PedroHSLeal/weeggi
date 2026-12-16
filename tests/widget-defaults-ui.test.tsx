import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/App";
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

const layout: LayoutFile = {
  version: LAYOUT_VERSION,
  activeTab: "t_main",
  tabs: [
    {
      id: "t_main",
      name: "Main",
      widgets: [
        { id: "w_a", type: "timer", settings: {} },
        { id: "w_b", type: "timer", settings: { title: "Study" } },
      ],
      layouts: {
        12: [
          { id: "w_a", x: 0, y: 0, w: 6, h: 12 },
          { id: "w_b", x: 6, y: 0, w: 6, h: 12 },
        ],
      },
    },
  ],
};

async function render() {
  setup = await testRender(
    <App
      loaded={{ layout, savePath: null, changed: false }}
      defaults={{ widgets: { timer: { title: "Focus" } }, savePath: null }}
    />,
    { width: 120, height: 20 },
  );
  await frames();
}

test("a widget without its own title uses the global one", async () => {
  await render();
  const frame = setup!.captureCharFrame();
  expect(frame).toContain("Focus ·");
  expect(frame).toContain("Study ·");
});

test("Ctrl+G opens the widget defaults", async () => {
  await render();
  setup!.mockInput.pressKey("g", { ctrl: true });
  await frames();
  const frame = setup!.captureCharFrame();
  expect(frame).toContain("Widget defaults");
  expect(frame).toContain("Customized: title");
});
