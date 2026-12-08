import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { WidgetWarningDialog } from "../src/shell/dialogs/WidgetWarningDialog";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = false;

let setup: Awaited<ReturnType<typeof testRender>> | null = null;
afterEach(() => {
  setup?.renderer.destroy();
  setup = null;
});

test("lists loaded and failed widgets with the trust warning; Enter closes", async () => {
  let closed = 0;
  setup = await testRender(
    <WidgetWarningDialog
      folder="/home/me/.config/weeggi/widgets"
      report={{
        loaded: [{ type: "clock", file: "clock.tsx" }],
        failed: [{ file: "broken.js", reason: "no Component" }],
      }}
      onClose={() => closed++}
    />,
    { width: 100, height: 20 },
  );
  await setup.renderOnce();
  const frame = setup.captureCharFrame();

  expect(frame).toContain("Third-party widgets");
  expect(frame).toContain("full access to your computer");
  expect(frame).toContain("clock (clock.tsx)");
  expect(frame).toContain("broken.js: no Component");

  setup.mockInput.pressEnter();
  await setup.renderOnce();
  expect(closed).toBe(1);
});

test("the shell opens the warning once the dashboard has mounted", async () => {
  const { Shell } = await import("../src/shell/Shell");
  const { LayoutProvider } = await import("../src/shell/layout/store");
  const { LAYOUT_VERSION } = await import("../src/shell/layout/types");

  setup = await testRender(
    <LayoutProvider
      initial={{
        version: LAYOUT_VERSION,
        activeTab: "t_main",
        tabs: [{ id: "t_main", name: "Main", widgets: [], layouts: {} }],
      }}
      savePath={null}
    >
      <Shell
        widgets={{ loaded: [{ type: "clock", file: "clock.tsx" }], failed: [] }}
      />
    </LayoutProvider>,
    { width: 100, height: 30 },
  );
  // The dashboard is measured on the first frame; the dialog follows.
  for (let i = 0; i < 3; i++) {
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 10));
  }
  const frame = setup.captureCharFrame();

  expect(frame).toContain("Third-party widgets");
  expect(frame).toContain("clock (clock.tsx)");

  setup.mockInput.pressEnter();
  await new Promise((r) => setTimeout(r, 10));
  await setup.renderOnce();
  expect(setup.captureCharFrame()).not.toContain("Third-party widgets");
});
