import { afterEach, expect, test } from "bun:test";
import { useState } from "react";
import { testRender } from "@opentui/react/test-utils";
import { PickList, type PickOption } from "../src/ui/PickList";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = false;

let setup: Awaited<ReturnType<typeof testRender>> | null = null;
afterEach(() => {
  setup?.renderer.destroy();
  setup = null;
});

const OPTIONS: PickOption[] = [
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
].map((name) => ({ name, description: `the ${name} widget` }));

function Harness({ picked }: { picked: string[] }) {
  const [index, setIndex] = useState(0);
  return (
    <PickList
      options={OPTIONS}
      index={index}
      onChange={setIndex}
      onPick={(i) => picked.push(OPTIONS[i]!.name)}
      maxVisible={3}
    />
  );
}

async function mount(picked: string[]) {
  setup = await testRender(<Harness picked={picked} />, {
    width: 40,
    height: 10,
  });
  await setup.renderOnce();
  return setup;
}

/** The row of the frame showing `name` (its title line). */
function rowOf(name: string): number {
  const lines = setup!.captureCharFrame().split("\n");
  const row = lines.findIndex((l) => l.trim().replace(/^▶ /, "") === name);
  if (row < 0) throw new Error(`${name} is not on screen`);
  return row;
}

test("a click highlights an option, a second click picks it", async () => {
  const picked: string[] = [];
  const s = await mount(picked);
  await s.mockMouse.click(5, rowOf("three"));
  await s.renderOnce();
  expect(s.captureCharFrame()).toContain("▶ three");
  expect(picked).toEqual([]);
  await s.mockMouse.click(5, rowOf("three"));
  expect(picked).toEqual(["three"]);
});

test("arrows scroll the list and Enter picks", async () => {
  const picked: string[] = [];
  const s = await mount(picked);
  for (let i = 0; i < 5; i++) s.mockInput.pressArrow("down");
  await s.renderOnce();
  const frame = s.captureCharFrame();
  expect(frame).toContain("▶ six");
  expect(frame).not.toContain("one");
  s.mockInput.pressEnter();
  expect(picked).toEqual(["six"]);
});

test("the wheel scrolls to options below, which can then be clicked", async () => {
  const picked: string[] = [];
  const s = await mount(picked);
  for (let i = 0; i < 4; i++) await s.mockMouse.scroll(5, 1, "down");
  await s.renderOnce();
  await s.mockMouse.click(5, rowOf("seven"));
  await s.mockMouse.click(5, rowOf("seven"));
  expect(picked).toEqual(["seven"]);
});
