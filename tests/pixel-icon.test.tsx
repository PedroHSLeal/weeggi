import { afterEach, expect, test } from "bun:test";
import { useState } from "react";
import { testRender } from "@opentui/react/test-utils";
import { PixelIcon } from "../src/ui/PixelIcon";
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

let hide: () => void = () => {};

function Icons({ count }: { count: number }) {
  const [shown, setShown] = useState(true);
  hide = () => setShown(false);
  return (
    <box flexDirection="row">
      {shown &&
        Array.from({ length: count }, (_, i) => (
          <PixelIcon key={i} glyph="≡" fg={TOKENS.primary} bg={TOKENS.container.surface} />
        ))}
    </box>
  );
}

// Every topbar icon on every tab is mounted at once. One listener per icon
// passed EventEmitter's limit of 10 and printed a "memory leak" warning.
test("icons share one renderer subscription and release it", async () => {
  setup = await testRender(<Icons count={30} />, { width: 40, height: 3 });
  await frames();
  const renderer = setup.renderer;
  expect(renderer.listenerCount("capabilities")).toBe(1);
  const resizeWithIcons = renderer.listenerCount("resize");

  hide();
  await frames();
  expect(renderer.listenerCount("capabilities")).toBe(0);
  expect(renderer.listenerCount("resize")).toBe(resizeWithIcons - 1);
});
