import {
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  BoxRenderable,
  MouseEvent,
  Renderable,
  ScrollBoxRenderable,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useFocus, useShellKeyboard } from "../context/focusContext";
import { SPACING, TOKENS } from "../ui/tokens";
import { columnWidth, type Columns } from "./grid/breakpoints";
import { arrange, gridHeight, type Placement } from "./grid/engine";
import type { Tab } from "./layout/types";
import { slotId, widgetIdOfSlot, type Frame } from "./WidgetSlot";
import { closest, routeWheel } from "./wheelRouting";

/** Rows a collapsed widget takes: its topbar plus the gap below it. */
const COLLAPSED_ROWS = 1 + SPACING.gap;

/** Where widgets are drawn: collapsed ones shrink to their topbar. */
export function displayPlacements(
  tab: Tab,
  placements: Placement[],
): Placement[] {
  const collapsed = new Set(
    tab.widgets.filter((w) => w.collapsed).map((w) => w.id),
  );
  if (collapsed.size === 0) return placements;
  return arrange(
    placements.map((p) =>
      collapsed.has(p.id) ? { ...p, h: COLLAPSED_ROWS } : p,
    ),
  );
}

/** Grid cells to terminal cells. Widgets touching the right edge get the remainder. */
export function frameOf(p: Placement, columns: Columns, width: number): Frame {
  const colW = columnWidth(width, columns);
  const left = p.x * colW;
  const right = p.x + p.w >= columns ? width : (p.x + p.w) * colW - SPACING.gap;
  return {
    left,
    top: p.y,
    width: Math.max(1, right - left),
    height: Math.max(1, p.h - SPACING.gap),
  };
}

type Props = {
  tab: Tab;
  visible: boolean;
  /** Displayed placements (see displayPlacements). */
  placements: Placement[];
  /** Keyboard (PgUp/PgDn) is ignored, e.g. while a dialog is open. */
  suspended: boolean;
  /** One WidgetSlot per widget of the tab, keyed by widget id. */
  renderWidget: (widgetId: string, placement: Placement) => ReactNode;
  /** Shown when the tab has no widgets. */
  emptyHint?: string;
  /** Drawn over the widgets (ghost outline while dragging). */
  overlay?: ReactNode;
  scrollRef?: RefObject<ScrollBoxRenderable | null>;
  /** The box widgets are positioned in (mouse coordinates are relative to it). */
  contentRef?: RefObject<BoxRenderable | null>;
};

/**
 * One tab's dashboard grid in a vertical scrollbox. Hidden tabs stay mounted
 * (timers keep running, editors keep their text).
 */
export function TabGrid({
  tab,
  visible,
  placements,
  suspended,
  renderWidget,
  overlay,
  emptyHint,
  scrollRef,
  contentRef,
}: Props) {
  const scroll = useRef<ScrollBoxRenderable | null>(null);
  const { activeWidgetId, setActiveWidget } = useFocus();
  const renderer = useRenderer();
  // Read by the wheel router without reinstalling it on every focus change.
  const active = useRef(activeWidgetId);
  active.current = activeWidgetId;
  const height = gridHeight(placements);

  const byId = useMemo(
    () => new Map(placements.map((p) => [p.id, p])),
    [placements],
  );

  // An editor or terminal that has the keyboard keeps PgUp / PgDn.
  useShellKeyboard((key, { typing }) => {
    if (!visible || suspended || typing || !scroll.current) return;
    if (key.name === "pageup" || key.name === "pagedown") {
      scroll.current.scrollBy(key.name === "pageup" ? -0.5 : 0.5, "viewport");
    }
  });

  // The wheel scrolls inside the focused widget only (never through to the
  // tab). Anywhere else in this tab (another widget, the space between
  // them, or everywhere while no widget is focused) it scrolls the tab, and
  // the lists inside unfocused widgets stay where they are.
  useEffect(() => {
    if (!visible) return;
    return routeWheel(renderer, (target) => {
      const grid = scroll.current;
      if (!grid || !closest(target, (n) => n === grid)) return undefined;
      const widgetId = widgetIdOf(target);
      return widgetId !== undefined && widgetId === active.current
        ? undefined
        : grid;
    });
  }, [visible, renderer]);

  // A click on the grid outside every widget leaves no widget focused.
  const clearFocus = (event: MouseEvent) => {
    if (widgetIdOf(event.target) === undefined) setActiveWidget(null);
  };

  // Focusing a widget scrolls it into view.
  useEffect(() => {
    if (visible && activeWidgetId && byId.has(activeWidgetId)) {
      scroll.current?.scrollChildIntoView(slotId(activeWidgetId));
    }
  }, [visible, activeWidgetId, byId]);

  return (
    <scrollbox
      ref={(box: ScrollBoxRenderable | null) => {
        scroll.current = box;
        if (scrollRef) scrollRef.current = box;
      }}
      visible={visible}
      flexGrow={1}
      flexShrink={1}
      onMouseDown={clearFocus}
      scrollY
      viewportCulling={false}
      verticalScrollbarOptions={{
        trackOptions: {
          backgroundColor: TOKENS.scrollbar.track,
          foregroundColor: TOKENS.scrollbar.thumb,
        },
      }}
    >
      {tab.widgets.length === 0 && emptyHint && (
        <text fg={TOKENS.text.muted} content={emptyHint} />
      )}
      <box ref={contentRef} height={height} flexShrink={0}>
        {tab.widgets.map((w) => {
          const placement = byId.get(w.id);
          return placement ? renderWidget(w.id, placement) : null;
        })}
        {overlay}
      </box>
    </scrollbox>
  );
}

/** The widget a renderable belongs to (its slot's widget id). */
function widgetIdOf(node: Renderable | null): string | undefined {
  const slot = closest(node, (n) => widgetIdOfSlot(n.id) !== undefined);
  return slot ? widgetIdOfSlot(slot.id) : undefined;
}
