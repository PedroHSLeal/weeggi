import { afterEach, expect, test } from "bun:test";
import { useEffect, useRef } from "react";
import type { TextareaRenderable } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import {
  FocusProvider,
  useFocus,
  useShellKeyboard,
} from "../src/context/focusContext";
import { useWidgetKeyboard, WidgetContainer } from "../src/ui/WidgetContainer";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = false;

let setup: Awaited<ReturnType<typeof testRender>> | null = null;
afterEach(() => {
  setup?.renderer.destroy();
  setup = null;
});

type Log = string[];

function Shortcuts({ log }: { log: Log }) {
  useShellKeyboard((key, { typing }) => {
    if (key.ctrl && key.name === "l" && !typing) log.push("shell:ctrl+l");
    if (key.name === "x") log.push("shell:x");
  });
  useShellKeyboard(
    (key) => {
      if (key.name !== "escape") return;
      log.push("capture:escape");
      key.stopPropagation();
    },
    { capture: true },
  );
  return null;
}

function Claims({ log, editor = false }: { log: Log; editor?: boolean }) {
  const ref = useRef<TextareaRenderable | null>(null);
  useEffect(() => {
    if (editor) ref.current?.focus();
  }, [editor]);
  useWidgetKeyboard((key) => {
    if (key.name === "x") {
      log.push("widget:x");
      key.stopPropagation();
    }
    if (key.name === "y") log.push("widget:y");
    if (key.name === "escape") log.push("widget:escape");
  });
  return editor ? <textarea ref={ref} height={1} /> : null;
}

async function mount(log: Log, editor = false) {
  setup = await testRender(
    <FocusProvider tabId="t" order={["w"]}>
      <Shortcuts log={log} />
      <WidgetContainer id="w" defaultTitle="w">
        <Claims log={log} editor={editor} />
      </WidgetContainer>
    </FocusProvider>,
    { width: 40, height: 10 },
  );
  await setup.renderOnce();
  return setup;
}

test("a key the widget stops never reaches the shell", async () => {
  const log: Log = [];
  const { mockInput } = await mount(log);
  mockInput.pressKey("x");
  expect(log).toEqual(["widget:x"]);
});

test("keys the widget does not stop reach the shell after it", async () => {
  const log: Log = [];
  const { mockInput } = await mount(log);
  mockInput.pressKey("l", { ctrl: true });
  expect(log).toEqual(["shell:ctrl+l"]);
});

test("a focused editor in the widget keeps typing shortcuts", async () => {
  const log: Log = [];
  const { mockInput, renderOnce } = await mount(log, true);
  await renderOnce();
  mockInput.pressKey("l", { ctrl: true });
  expect(log).toEqual([]);
});

test("capture handlers run before the widget", async () => {
  const log: Log = [];
  const { mockInput } = await mount(log);
  mockInput.pressEscape();
  // A lone Esc waits a moment in case a sequence follows it.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(log).toEqual(["capture:escape"]);
});

function Greedy({ log }: { log: Log }) {
  useWidgetKeyboard((key) => {
    log.push(`greedy:${key.name}`);
    key.stopPropagation();
  });
  return null;
}

function ActiveProbe({ log }: { log: Log }) {
  const { activeWidgetId } = useFocus();
  useEffect(() => {
    log.push(`active:${activeWidgetId}`);
  }, [activeWidgetId, log]);
  return null;
}

test("Alt+N / Alt+P leave a widget that stops every key", async () => {
  const log: Log = [];
  setup = await testRender(
    <FocusProvider tabId="t" order={["a", "b"]}>
      <ActiveProbe log={log} />
      <WidgetContainer id="a" defaultTitle="a">
        <Greedy log={log} />
      </WidgetContainer>
      <WidgetContainer id="b" defaultTitle="b">
        <Greedy log={log} />
      </WidgetContainer>
    </FocusProvider>,
    { width: 40, height: 10 },
  );
  await setup.renderOnce();

  setup.mockInput.pressKey("n", { meta: true });
  await setup.renderOnce();
  setup.mockInput.pressKey("p", { meta: true });
  await setup.renderOnce();
  setup.mockInput.pressKey("z");

  expect(log).toEqual(["active:a", "active:b", "active:a", "greedy:z"]);
});
