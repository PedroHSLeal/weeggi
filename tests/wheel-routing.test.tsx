import { afterEach, expect, test } from "bun:test";
import type { ScrollBoxRenderable } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { FocusProvider } from "../src/context/focusContext";
import type { Placement } from "../src/shell/grid/engine";
import type { Tab } from "../src/shell/layout/types";
import { TabGrid } from "../src/shell/TabGrid";
import { slotId } from "../src/shell/WidgetSlot";
import { WidgetContainer } from "../src/ui/WidgetContainer";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = false;

let setup: Awaited<ReturnType<typeof testRender>> | null = null;
afterEach(() => {
  setup?.renderer.destroy();
  setup = null;
});

// Two widgets side by side (rows 0-9), and one far below, so the tab scrolls
// in a 12-row terminal. Columns 0-19 and 21-39; column 40+ is empty grid.
const PLACEMENTS: Placement[] = [
  { id: "a", x: 0, y: 0, w: 20, h: 10 },
  { id: "b", x: 21, y: 0, w: 19, h: 10 },
  { id: "c", x: 0, y: 30, w: 20, h: 10 },
];
const TAB: Tab = {
  id: "t",
  name: "t",
  widgets: PLACEMENTS.map((p) => ({ id: p.id, type: "x", settings: {} })),
  layouts: {},
};

const inner: Record<string, ScrollBoxRenderable | null> = {};
const grid: { current: ScrollBoxRenderable | null } = { current: null };

/** A widget whose body is a list taller than itself. */
function Slot({ id, p }: { id: string; p: Placement }) {
  return (
    <box
      id={slotId(id)}
      position="absolute"
      left={p.x}
      top={p.y}
      width={p.w}
      height={p.h - 1}
      flexDirection="column"
    >
      <WidgetContainer id={id} defaultTitle={id}>
        <scrollbox
          ref={(r: ScrollBoxRenderable | null) => {
            inner[id] = r;
          }}
          flexGrow={1}
          scrollY
        >
          {Array.from({ length: 30 }, (_, i) => (
            <text key={i} content={`${id} line ${i}`} />
          ))}
        </scrollbox>
      </WidgetContainer>
    </box>
  );
}

async function mount() {
  setup = await testRender(
    <FocusProvider tabId="t" order={["a", "b", "c"]}>
      <box width={60} height={12}>
        <TabGrid
          tab={TAB}
          visible
          suspended={false}
          placements={PLACEMENTS}
          scrollRef={grid}
          renderWidget={(id, p) => <Slot key={id} id={id} p={p} />}
        />
      </box>
    </FocusProvider>,
    { width: 60, height: 12 },
  );
  await setup.renderOnce();
  return setup;
}

async function wheel(x: number, y: number, times = 3) {
  for (let i = 0; i < times; i++) await setup!.mockMouse.scroll(x, y, "down");
  await setup!.renderOnce();
}

const offsets = () => ({
  tab: grid.current!.scrollTop,
  a: inner.a!.scrollTop,
  b: inner.b!.scrollTop,
});

test("the focused widget scrolls only itself, even past its end", async () => {
  const s = await mount();
  await s.mockMouse.click(5, 4); // focus a
  await wheel(5, 4);
  const after = offsets();
  expect(after.a).toBeGreaterThan(0);
  expect(after.tab).toBe(0);
  // Far past the end of a's list: the tab still does not move.
  await wheel(5, 4, 40);
  expect(offsets().tab).toBe(0);
});

test("the wheel over an unfocused widget scrolls the tab, not the widget", async () => {
  const s = await mount();
  await s.mockMouse.click(5, 4); // focus a
  await wheel(25, 4); // over b
  const after = offsets();
  expect(after.b).toBe(0);
  expect(after.tab).toBeGreaterThan(0);
});

test("a click outside every widget makes the wheel scroll the tab everywhere", async () => {
  const s = await mount();
  await s.mockMouse.click(5, 4); // focus a
  await s.mockMouse.click(50, 4); // empty grid: no widget focused
  await s.renderOnce();
  await wheel(5, 4); // over a, which is no longer focused
  const after = offsets();
  expect(after.a).toBe(0);
  expect(after.tab).toBeGreaterThan(0);
});
