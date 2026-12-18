import type { CliRenderer, MouseEvent, Renderable } from "@opentui/core";

/**
 * Where a wheel event goes: `undefined` keeps OpenTUI's target (the box
 * under the pointer), a renderable sends it there instead.
 */
export type WheelRoute = (target: Renderable) => Renderable | undefined;

type Send = (target: Renderable, event: MouseEvent) => void;
type Hooked = { sendMouseEvent: Send };

/**
 * Lets the shell choose which box gets a wheel event before any box sees
 * it. OpenTUI gives the wheel to the box under the pointer and bubbles it
 * up, and inner scroll boxes scroll on the way, so a parent cannot stop them
 * afterwards. The renderer has no public hook for this, so its (private)
 * `sendMouseEvent` is wrapped; every other event passes through untouched.
 * Returns the function that removes the wrapper.
 */
export function routeWheel(
  renderer: CliRenderer,
  route: WheelRoute,
): () => void {
  const hooked = renderer as unknown as Hooked;
  const original = hooked.sendMouseEvent;
  if (typeof original !== "function") return () => {};

  const wrapped: Send = function (this: unknown, target, event) {
    const to = event.type === "scroll" ? route(target) : undefined;
    return original.call(this, to ?? target, event);
  };
  hooked.sendMouseEvent = wrapped;
  return () => {
    // Only undo our own wrapper (another one may have been added since).
    if (hooked.sendMouseEvent === wrapped) hooked.sendMouseEvent = original;
  };
}

/** The renderable itself or its closest ancestor that passes `test`. */
export function closest(
  node: Renderable | null,
  test: (node: Renderable) => boolean,
): Renderable | null {
  for (let n = node; n; n = n.parent as Renderable | null) {
    if (test(n)) return n;
  }
  return null;
}
