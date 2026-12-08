import { useMemo, useRef, type RefObject } from "react";
import type {
  BoxRenderable,
  MouseEvent,
  ScrollBoxRenderable,
} from "@opentui/core";
import type {
  DragHandlers,
  ResizeEdge,
  ResizeHandles,
} from "../../ui/WidgetContainer";
import { SPACING } from "../../ui/tokens";
import { useArrange } from "../arrange";
import { columnWidth } from "../grid/breakpoints";
import {
  placeAt,
  samePlacements,
  type Cell,
  type Placement,
} from "../grid/engine";
import { sizeLimits } from "../layout/resolve";
import { useLayout } from "../layout/store";
import type { Tab } from "../layout/types";
import type { GridGeometry } from "../Shell";
import { frameOf } from "../TabGrid";
import { useDrag } from "./DragContext";

/** Pointer travel (cells) before a press on the topbar becomes a drag. */
const DRAG_THRESHOLD = 1;

/** Which sides of the widget a resize handle moves. */
const EDGE_SIDES: Record<
  ResizeEdge,
  { left: boolean; right: boolean; bottom: boolean }
> = {
  left: { left: true, right: false, bottom: false },
  right: { left: false, right: true, bottom: false },
  bottom: { left: false, right: false, bottom: true },
  bottomLeft: { left: true, right: false, bottom: true },
  bottomRight: { left: false, right: true, bottom: true },
};

const EDGES = Object.keys(EDGE_SIDES) as ResizeEdge[];

type Press = {
  kind: "move" | "resize";
  /** Resize: the handle that was pressed. */
  edge?: ResizeEdge;
  widgetId: string;
  startX: number;
  startY: number;
  /** Pointer offset from the widget's top-left cell when pressed. */
  grabX: number;
  grabY: number;
  /** Where the widget is drawn (top row in terminal rows). */
  top: number;
  origin: Placement;
};

/**
 * Mouse drag and resize for one tab's grid (plan 01, "Drag and drop and
 * resize"): a press on the topbar or a resize border (left, right, bottom
 * and the bottom corners, drawn in arrange mode) turns into a drag
 * after the pointer moves; every move updates a preview the grid draws
 * (other widgets reflow live); releasing saves it, or moves the widget to
 * the tab label under the pointer. `Esc` cancels (DragContext).
 */
export function useGridDrag({
  tab,
  geometry,
  contentRef,
  scrollRef,
}: {
  tab: Tab;
  geometry: GridGeometry;
  contentRef: RefObject<BoxRenderable | null>;
  scrollRef: RefObject<ScrollBoxRenderable | null>;
}) {
  const { dispatch } = useLayout();
  const { setPlacements } = useArrange();
  const { dragRef, ownerRef, setDrag } = useDrag();

  const press = useRef<Press | null>(null);
  const latest = useRef({ tab, geometry });
  latest.current = { tab, geometry };

  return useMemo(() => {
    const local = (e: MouseEvent) => {
      const box = contentRef.current;
      return { x: e.x - (box?.x ?? 0), y: e.y - (box?.y ?? 0) };
    };

    const begin = (
      kind: Press["kind"],
      widgetId: string,
      e: MouseEvent,
      edge?: ResizeEdge,
    ) => {
      if (e.button !== 0) return;
      const { tab, geometry } = latest.current;
      const stored = geometry.placements[tab.id] ?? [];
      const origin = stored.find((p) => p.id === widgetId);
      const shown = (geometry.display[tab.id] ?? []).find(
        (p) => p.id === widgetId,
      );
      if (!origin || !shown) return;

      const frame = frameOf(shown, geometry.columns, geometry.width);
      const at = local(e);
      press.current = {
        kind,
        edge,
        widgetId,
        startX: e.x,
        startY: e.y,
        grabX: at.x - frame.left,
        grabY: at.y - frame.top,
        top: frame.top,
        origin,
      };
      // Drags and the release arrive through the shell root.
      ownerRef.current = { move, end };
    };

    const target = (p: Press, e: MouseEvent): Cell => {
      const { tab, geometry } = latest.current;
      const colW = columnWidth(geometry.width, geometry.columns);
      const at = local(e);
      const widget = tab.widgets.find((w) => w.id === p.widgetId)!;
      const limits = sizeLimits(widget.type, geometry.columns, geometry.width);

      if (p.kind === "move") {
        return {
          x: Math.round((at.x - p.grabX) / colW),
          y: Math.max(0, at.y - p.grabY),
          w: p.origin.w,
          h: p.origin.h,
        };
      }

      // Resize: the pointer is on the column / row the dragged side should
      // end on; the other sides stay where they are.
      const sides = EDGE_SIDES[p.edge ?? "bottomRight"];
      const column = Math.max(0, Math.floor(at.x / colW));
      const rightEnd = p.origin.x + p.origin.w;

      let x = p.origin.x;
      let w = p.origin.w;
      if (sides.right) {
        w = Math.min(
          geometry.columns - p.origin.x,
          Math.max(limits.minW, column - p.origin.x + 1),
        );
      } else if (sides.left) {
        x = Math.max(0, Math.min(column, rightEnd - limits.minW));
        w = rightEnd - x;
      }

      const h = sides.bottom
        ? Math.max(limits.minH, at.y - p.top + 1 + SPACING.gap)
        : p.origin.h;

      return { x, y: p.origin.y, w, h };
    };

    const autoScroll = (e: MouseEvent) => {
      const viewport = scrollRef.current?.viewport;
      if (!viewport) return;
      if (e.y <= viewport.y) scrollRef.current!.scrollBy(-1);
      else if (e.y >= viewport.y + viewport.height - 1)
        scrollRef.current!.scrollBy(1);
    };

    const move = (e: MouseEvent) => {
      const p = press.current;
      if (!p) return;
      const current = dragRef.current;
      if (!current) {
        const travelled = Math.abs(e.x - p.startX) + Math.abs(e.y - p.startY);
        if (travelled < DRAG_THRESHOLD) return;
      }

      const { tab, geometry } = latest.current;
      const stored = geometry.placements[tab.id] ?? [];
      const preview = placeAt(
        stored,
        p.widgetId,
        target(p, e),
        geometry.columns,
      );
      setDrag({
        kind: p.kind,
        widgetId: p.widgetId,
        tabId: tab.id,
        preview,
        dropTab: current?.dropTab ?? null,
      });
      autoScroll(e);
    };

    const end = () => {
      const p = press.current;
      press.current = null;
      const drag = dragRef.current;
      // Null when nothing moved or Esc cancelled the drag.
      if (!p || !drag || drag.widgetId !== p.widgetId) return;
      setDrag(null);

      const { tab, geometry } = latest.current;
      if (drag.kind === "move" && drag.dropTab && drag.dropTab !== tab.id) {
        dispatch({
          type: "moveWidgetToTab",
          widgetId: drag.widgetId,
          tabId: drag.dropTab,
        });
        return;
      }
      if (!samePlacements(drag.preview, geometry.placements[tab.id] ?? [])) {
        setPlacements(tab.id, drag.preview);
      }
    };

    const handlers = (
      kind: Press["kind"],
      widgetId: string,
      edge?: ResizeEdge,
    ): DragHandlers => ({
      onMouseDown: (e) => begin(kind, widgetId, e, edge),
    });

    const cache = new Map<
      string,
      { topbar: DragHandlers; resize: ResizeHandles }
    >();
    return (widgetId: string) => {
      let entry = cache.get(widgetId);
      if (!entry) {
        entry = {
          topbar: handlers("move", widgetId),
          resize: Object.fromEntries(
            EDGES.map((edge) => [edge, handlers("resize", widgetId, edge)]),
          ) as ResizeHandles,
        };
        cache.set(widgetId, entry);
      }
      return entry;
    };
  }, [
    contentRef,
    scrollRef,
    dispatch,
    setPlacements,
    dragRef,
    ownerRef,
    setDrag,
  ]);
}
