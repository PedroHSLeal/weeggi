import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  ScrollBarRenderable,
  type BoxRenderable,
  type TextareaRenderable,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { HorizontalScrollBar } from "../../ui/HorizontalScrollBar";
import { useTokens } from "../../ui/theme";
import { TOKENS } from "../../ui/tokens";

export type DraftEditorHandle = {
  content: () => string;
};

/** A document loaded into the editor. A new object always replaces the text. */
export type LoadedDraft = { text: string };

export type DraftEditorProps = {
  loaded: LoadedDraft | null;
  focused: boolean;
  onEditorChange: () => void;
  ref: RefObject<DraftEditorHandle | null>;
};

/** Share of the view kept between the cursor and the edges (textarea default). */
const SCROLL_MARGIN = 0.2;

/**
 * The draft text area with a vertical and a horizontal scrollbar.
 *
 * The textarea scrolls itself (its own viewport; lines do not wrap), so the
 * bars follow that viewport instead of wrapping it in a scrollbox: every
 * frame they read the viewport, and dragging or clicking a bar moves it.
 *
 * The textarea always scrolls back to its cursor, so scrolling moves the
 * cursor into view. Sideways, that needs a visible line long enough to hold
 * it: the horizontal bar therefore spans the longest line on screen.
 */
export function DraftEditor({
  loaded,
  focused,
  ref,
  onEditorChange,
}: DraftEditorProps) {
  const renderer = useRenderer();
  const textAreaRef = useRef<TextareaRenderable>(null);
  const verticalHostRef = useRef<BoxRenderable>(null);
  const verticalRef = useRef<ScrollBarRenderable | null>(null);
  const tokens = useTokens();
  const scrollToRef = useRef<((axis: "x" | "y", position: number) => void) | null>(
    null,
  );
  const [horizontal, setHorizontal] = useState({
    size: 0,
    viewport: 0,
    position: 0,
  });
  const focusedRef = useRef(focused);
  focusedRef.current = focused;

  useImperativeHandle(
    ref,
    () => ({
      content: () => textAreaRef.current!.plainText,
    }),
    [],
  );

  useEffect(() => {
    if (loaded) textAreaRef.current!.setText(loaded.text);
  }, [loaded]);

  // Only the editor of the active widget may hold keyboard focus.
  useEffect(() => {
    if (focused) textAreaRef.current?.focus();
    else textAreaRef.current?.blur();
  }, [focused]);

  /** Width of the longest line on screen (the horizontal scroll range). */
  const visibleWidth = (textArea: TextareaRenderable) => {
    const v = textArea.editorView.getViewport();
    const widths = textArea.lineInfo.lineWidthCols;
    let max = 0;
    for (let row = v.offsetY; row < v.offsetY + v.height; row++) {
      max = Math.max(max, widths[row] ?? 0);
    }
    return max;
  };

  /**
   * Puts the cursor where the view can start at column `x` without moving:
   * on the visible line nearest to it that is long enough, and away from
   * the scroll margin the textarea keeps around the cursor.
   */
  const placeCursorForColumn = (textArea: TextareaRenderable, x: number) => {
    const v = textArea.editorView.getViewport();
    const widths = textArea.lineInfo.lineWidthCols;
    const { row, col } = textArea.logicalCursor;
    const margin = Math.max(1, Math.floor(v.width * SCROLL_MARGIN)) + 1;
    // At column 0 the view cannot scroll further left: no margin needed.
    const low = x === 0 ? 0 : x + margin;
    const high = Math.max(low, x + v.width - 1 - margin);

    let best = -1;
    for (let r = v.offsetY; r < v.offsetY + v.height; r++) {
      if ((widths[r] ?? -1) < low) continue;
      if (best < 0 || Math.abs(r - row) < Math.abs(best - row)) best = r;
    }
    if (best < 0) return false;
    if (best === row && col >= low && col <= high) return true;

    const width = widths[best] ?? 0;
    textArea.setCursor(best, Math.max(low, Math.min(col, high, width)));
    return true;
  };

  /**
   * Typing does not scroll the textarea sideways (only moving the cursor
   * does), so text typed past the right edge would put the cursor outside
   * the text area. Scrolls sideways to keep it inside, with the same margin
   * the textarea keeps when the cursor moves.
   */
  const keepCursorInView = (textArea: TextareaRenderable) => {
    const view = textArea.editorView;
    const v = view.getViewport();
    if (v.width <= 0) return;
    const { row, col } = textArea.logicalCursor;
    if (row < v.offsetY || row >= v.offsetY + v.height) return;

    const margin = Math.min(
      Math.max(1, Math.floor(v.width * SCROLL_MARGIN)),
      Math.floor((v.width - 1) / 2),
    );
    let x = v.offsetX;
    if (col > x + v.width - 1 - margin) x = col - (v.width - 1 - margin);
    else if (x > 0 && col < x + margin) x = Math.max(0, col - margin);
    if (x === v.offsetX) return;

    view.setViewport(x, v.offsetY, v.width, v.height, false);
    textArea.requestRender();
  };

  useEffect(() => {
    const textArea = textAreaRef.current!;
    const view = textArea.editorView;

    const scrollTo = (axis: "x" | "y", position: number) => {
      const v = view.getViewport();
      // Syncing a bar from the viewport also fires its change event.
      if (position === (axis === "x" ? v.offsetX : v.offsetY)) return;

      if (axis === "y") {
        // Moves the cursor into the new rows, like the mouse wheel.
        view.setViewport(v.offsetX, position, v.width, v.height, true);
      } else {
        if (!placeCursorForColumn(textArea, position)) return;
        view.setViewport(position, v.offsetY, v.width, v.height, false);
      }
      textArea.requestRender();
      // Clicking a bar must not take the keyboard from the editor.
      if (focusedRef.current) textArea.focus();
    };

    scrollToRef.current = scrollTo;

    const vertical = new ScrollBarRenderable(renderer, {
      orientation: "vertical",
      width: 1,
      height: "100%",
      trackOptions: {
        backgroundColor: TOKENS.scrollbar.track,
        foregroundColor: TOKENS.scrollbar.thumb,
      },
      onChange: (position) => scrollTo("y", position),
    });
    vertical.focusable = false;
    // Always shown, so the text area keeps its size as the text grows.
    vertical.visible = true;
    verticalHostRef.current!.add(vertical);
    verticalRef.current = vertical;

    const sync = async () => {
      if (textArea.isDestroyed) return;
      keepCursorInView(textArea);
      const v = view.getViewport();

      vertical.scrollSize = view.getTotalVirtualLineCount();
      vertical.viewportSize = v.height;
      vertical.scrollPosition = v.offsetY;

      const next = {
        // +1: the cursor can sit after the last character of a line.
        size: Math.max(visibleWidth(textArea) + 1, v.offsetX + v.width),
        viewport: v.width,
        position: v.offsetX,
      };
      setHorizontal((prev) =>
        prev.size === next.size &&
        prev.viewport === next.viewport &&
        prev.position === next.position
          ? prev
          : next,
      );
    };

    renderer.setFrameCallback(sync);
    return () => {
      renderer.removeFrameCallback(sync);
      scrollToRef.current = null;
      verticalRef.current = null;
      vertical.destroyRecursively();
    };
  }, [renderer]);

  // The bar is built outside React: give it the new colours on a theme change.
  useEffect(() => {
    const vertical = verticalRef.current;
    if (!vertical) return;
    vertical.slider.backgroundColor = tokens.scrollbar.track;
    vertical.slider.foregroundColor = tokens.scrollbar.thumb;
  }, [tokens]);

  return (
    <box
      flexDirection="column"
      height="100%"
      paddingLeft={1}
      // The text area scrolls itself; the wheel must not scroll the dashboard.
      onMouseScroll={(e) => e.stopPropagation()}
    >
      <box flexDirection="row" flexGrow={1} flexShrink={1}>
        <textarea
          ref={textAreaRef}
          flexGrow={1}
          flexShrink={1}
          wrapMode="none"
          scrollMargin={SCROLL_MARGIN}
          placeholder="Open or create a draft to start writing"
          placeholderColor={TOKENS.text.muted}
          textColor={TOKENS.primary}
          focusedTextColor={TOKENS.primary}
          cursorColor={TOKENS.primary}
          selectionBg={TOKENS.primary}
          selectionFg={TOKENS.onPrimary}
          onKeyDown={() => {
            onEditorChange();
          }}
          onMouseScroll={(e) => {
            // Runs before the textarea's own sideways scroll, which would
            // jump back if the cursor's line is too short for the new view.
            const direction = e.scroll?.direction;
            const textArea = textAreaRef.current;
            if (!textArea || (direction !== "left" && direction !== "right")) {
              return;
            }
            const v = textArea.editorView.getViewport();
            const step = e.scroll?.delta ?? 1;
            const max = Math.max(0, visibleWidth(textArea) + 1 - v.width);
            const target = Math.max(
              0,
              Math.min(max, v.offsetX + (direction === "left" ? -step : step)),
            );
            placeCursorForColumn(textArea, target);
          }}
        />
        <box ref={verticalHostRef} width={1} flexShrink={0} />
      </box>
      <box flexDirection="row" height={1} flexShrink={0}>
        <HorizontalScrollBar
          scrollSize={horizontal.size}
          viewportSize={horizontal.viewport}
          position={horizontal.position}
          onScroll={(position) => scrollToRef.current?.("x", position)}
        />
        {/* The corner where the two bars meet. */}
        <box width={1} flexShrink={0} />
      </box>
    </box>
  );
}
