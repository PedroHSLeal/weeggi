import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { KeyEvent } from "@opentui/core";
import { useKeyboard, useRenderer } from "@opentui/react";

type FocusContext = {
  /**
   * The focused widget; undefined while a shell dialog is open, or after a
   * click outside every widget.
   */
  activeWidgetId: string | undefined;
  /** `null`: no widget is focused (a click on the grid outside them). */
  setActiveWidget: (id: string | null) => void;
};

const FocusContext = createContext<FocusContext | null>(null);

/**
 * What a shell handler knows about the key: `typing` is true while an input
 * of the active widget (an editor, an embedded terminal) has the keyboard and
 * the widget did not hand the key back with `preventDefault()`. Shortcuts
 * that clash with typing (Ctrl+T, Ctrl+L, PgUp...) leave such keys alone.
 */
export type ShellKeyInfo = { typing: boolean };
type Handler = (key: KeyEvent, info: ShellKeyInfo) => void;
type Entry = { call: Handler };

/**
 * The order keys travel in, like DOM events:
 * - `capture`: shell modes that own the keyboard (arrange mode).
 * - Alt+N / Alt+P move the focus; the widget never gets them.
 * - `widget`: the active widget's handlers (`useWidgetKeyboard`).
 * - `shell`: the shell's shortcuts, only if nothing before them called
 *   `key.stopPropagation()`.
 */
type Phase = "capture" | "widget" | "shell";
type Router = Record<Phase, Set<Entry>>;

const RouterContext = createContext<Router | null>(null);

/**
 * Tracks which widget of the visible tab is focused; each tab remembers its
 * own. Keyboard shortcuts of a widget only fire while it is focused, and
 * reach the shell only when the widget lets them through.
 * Alt+N / Alt+P cycle through the tab's widgets in reading order.
 */
export function FocusProvider({
  tabId,
  order,
  suspended = false,
  children,
}: {
  tabId: string;
  /** Widget ids of the visible tab, in reading order. */
  order: string[];
  /** A shell dialog is open: no widget is focused and Alt+N/P do nothing. */
  suspended?: boolean;
  children: ReactNode;
}) {
  const renderer = useRenderer();
  // Per tab: the chosen widget, or null for none. Missing: the first one.
  const [byTab, setByTab] = useState<Record<string, string | null>>({});
  const [router] = useState<Router>(() => ({
    capture: new Set(),
    widget: new Set(),
    shell: new Set(),
  }));

  const remembered = byTab[tabId];
  const active =
    remembered === null
      ? undefined
      : remembered !== undefined && order.includes(remembered)
        ? remembered
        : order[0];

  const setActiveWidget = useCallback(
    (id: string | null) =>
      setByTab((prev) =>
        prev[tabId] === id ? prev : { ...prev, [tabId]: id },
      ),
    [tabId],
  );

  /** Alt+N / Alt+P: true when the key moved the focus. */
  const cycleFocus = (key: KeyEvent): boolean => {
    if (suspended || order.length === 0) return false;
    if (!key.meta || key.ctrl || (key.name !== "n" && key.name !== "p")) {
      return false;
    }
    const step = key.name === "n" ? 1 : -1;
    const current = active ? order.indexOf(active) : -1;
    // From no focus, Alt+N goes to the first widget and Alt+P to the last.
    const next =
      current < 0
        ? step > 0
          ? 0
          : order.length - 1
        : (current + step + order.length) % order.length;
    setActiveWidget(order[next]!);
    return true;
  };

  useKeyboard((key) => {
    const run = (phase: Phase, info: ShellKeyInfo) => {
      for (const entry of [...router[phase]]) {
        entry.call(key, info);
        if (key.propagationStopped) return true;
      }
      return false;
    };
    if (run("capture", { typing: false })) return;
    // Alt+N / Alt+P belong to the shell and come before the widget, so a
    // widget that stops every key can still be left.
    if (cycleFocus(key)) {
      key.stopPropagation();
      return;
    }
    if (run("widget", { typing: false })) return;
    const typing =
      !key.defaultPrevented && renderer.currentFocusedRenderable !== null;
    run("shell", { typing });
  });

  const value = useMemo(
    () => ({
      activeWidgetId: suspended ? undefined : active,
      setActiveWidget,
    }),
    [active, suspended, setActiveWidget],
  );

  return (
    <RouterContext value={router}>
      <FocusContext value={value}>{children}</FocusContext>
    </RouterContext>
  );
}

/** Registers a key handler at one phase of the FocusProvider's routing. */
export function useKeyRoute(phase: Phase, handler: Handler) {
  const router = useContext(RouterContext);
  if (!router) {
    throw new Error("useKeyRoute must be used within a FocusProvider");
  }
  const call = useEffectEvent(handler);
  useEffect(() => {
    const entry: Entry = { call: (key, info) => call(key, info) };
    router[phase].add(entry);
    return () => {
      router[phase].delete(entry);
    };
  }, [router, phase]);
}

/**
 * A shell shortcut: runs after the active widget, unless it stopped the key.
 * `capture` runs it before the widget instead (for shell modes like arrange
 * mode, whose keys win over the widget's).
 */
export function useShellKeyboard(
  handler: Handler,
  { capture = false }: { capture?: boolean } = {},
) {
  useKeyRoute(capture ? "capture" : "shell", handler);
}

export function useFocus(): FocusContext {
  const ctx = useContext(FocusContext);
  if (!ctx) {
    throw new Error("useFocus must be used within a FocusProvider");
  }
  return ctx;
}

export function useIsActiveWidget(id: string): boolean {
  return useFocus().activeWidgetId === id;
}
