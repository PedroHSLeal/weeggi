import {
  Component,
  createContext,
  Suspense,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  RGBA,
  TextAttributes,
  type BoxRenderable,
  type KeyEvent,
  type MouseEvent,
} from "@opentui/core";
import { useFocus, useKeyRoute } from "../context/focusContext";
import { Button } from "./Button";
import { PixelIcon } from "./PixelIcon";
import { SPACING, TOKENS, mix } from "./tokens";

/** A one-character icon in the widget topbar. */
export type WidgetAction = {
  /** One character; also the fallback when `svg` can't be shown. */
  icon: string;
  /**
   * Optional SVG markup, drawn as pixels where the terminal can show images
   * (Kitty graphics, Sixel). Draw it for a ~9×9 px square; `currentColor`
   * becomes the topbar text colour.
   */
  svg?: string;
  /** What the icon does; used as a fallback label and for tests. */
  label: string;
  onPress: () => void;
};

export type WidgetSize = { width: number; height: number };

type Topbar = {
  setTitle: (title: string | undefined) => void;
  setActions: (actions: WidgetAction[]) => void;
};

const WidgetSizeContext = createContext<WidgetSize | null>(null);
const TopbarContext = createContext<Topbar | null>(null);
const FocusedContext = createContext(false);

/**
 * Plan 02: at most 4 widget actions; the shell's come last (`≡` settings,
 * or in arrange mode `◫` layout and `×` remove).
 */
const MAX_ACTIONS = 4;
// Glyphs chosen to sit centred in their cell in common terminal fonts
// (plan 02, "Topbar actions").
const GRIP = "⣿";
const FOCUS_MARKER = "●";
/** How far a resting topbar icon is from the bar colour towards full text colour. */
const ICON_REST = 0.7;

/** Dims the body of the widget being dragged (plan 02, "Dragging"). */
function dragDim(): RGBA {
  const { r, g, b } = TOKENS.shell.background;
  return RGBA.fromValues(r, g, b, 0.6);
}

type MouseHandler = (event: MouseEvent) => void;

/** Mouse handlers the shell attaches to the topbar or a resize border. */
export type DragHandlers = {
  onMouseDown?: MouseHandler;
  onMouseDrag?: MouseHandler;
  onMouseDragEnd?: MouseHandler;
  onMouseUp?: MouseHandler;
};

/** The sides and corners of the trim border that resize the widget. */
export type ResizeEdge =
  "left" | "right" | "bottom" | "bottomLeft" | "bottomRight";

export type ResizeHandles = Record<ResizeEdge, DragHandlers>;

type Props = {
  id: string;
  /** Shown until the widget sets its own title. */
  defaultTitle: string;
  /** Collapsed to the topbar. Controlled when `onCollapsedChange` is given. */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  /** Shell actions (`≡`, or `◫` `×`), shown after the collapse toggle. */
  shellActions?: WidgetAction[];
  /** Arrange mode: the topbar is a drag handle and shows the grip. */
  draggable?: boolean;
  /** This widget is being dragged: its body is dimmed. */
  dragging?: boolean;
  /** Drag handle: the whole topbar. */
  topbarHandlers?: DragHandlers;
  /**
   * Arrange mode: a trim border on the left, right and bottom edges (and the
   * bottom corners); dragging one resizes the widget from that side.
   */
  resizeHandlers?: ResizeHandles;
  children: ReactNode;
};

/**
 * The container every widget is rendered in (plan 02): a 1-row blue topbar
 * (grip, focus marker, title, actions) above a gray, borderless body. Catches
 * widget errors and shows a loading state while the widget suspends.
 *
 * The body is measured so the widget can adapt to its space; `useWidgetSize`
 * returns the content area (body minus its padding).
 */
export function WidgetContainer({
  id,
  defaultTitle,
  collapsed: collapsedProp,
  onCollapsedChange,
  shellActions = NO_ACTIONS,
  draggable = false,
  dragging = false,
  topbarHandlers,
  resizeHandlers,
  children,
}: Props) {
  const { activeWidgetId, setActiveWidget } = useFocus();
  const focused = activeWidgetId === id;

  const [title, setTitle] = useState<string | undefined>();
  const [actions, setActions] = useState<WidgetAction[]>([]);
  const [hovered, setHovered] = useState(false);
  const [ownCollapsed, setOwnCollapsed] = useState(collapsedProp ?? false);
  const collapsed = onCollapsedChange ? (collapsedProp ?? false) : ownCollapsed;
  const setCollapsed = onCollapsedChange ?? setOwnCollapsed;
  const [failed, setFailed] = useState<Error | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [width, setWidth] = useState(0);
  const [size, setSize] = useState<WidgetSize>({ width: 0, height: 0 });

  const outerRef = useRef<BoxRenderable>(null);
  const bodyRef = useRef<BoxRenderable>(null);

  const topbar = useMemo<Topbar>(() => ({ setTitle, setActions }), []);

  const measureBody = (box: BoxRenderable) => {
    const next = {
      width: Math.max(0, box.width - 2 * SPACING.bodyX),
      height: Math.max(0, box.height - 2 * SPACING.bodyY),
    };
    setSize((prev) =>
      prev.width === next.width && prev.height === next.height ? prev : next,
    );
  };

  useLayoutEffect(() => {
    if (outerRef.current) setWidth(outerRef.current.width);
    if (bodyRef.current) measureBody(bodyRef.current);
  }, []);

  const allActions: WidgetAction[] = [
    ...actions.slice(0, MAX_ACTIONS),
    collapsed
      ? { icon: "▸", label: "expand", onPress: () => setCollapsed(false) }
      : { icon: "▾", label: "collapse", onPress: () => setCollapsed(true) },
    ...shellActions,
  ];

  const barColor = failed
    ? TOKENS.danger
    : focused || hovered
      ? TOKENS.container.topbarFocused
      : TOKENS.container.topbar;

  return (
    <box
      ref={outerRef}
      flexDirection="column"
      flexGrow={1}
      flexShrink={1}
      overflow="hidden"
      onSizeChange={function (this: BoxRenderable) {
        setWidth(this.width);
      }}
      onMouseDown={() => setActiveWidget(id)}
      // The focused widget keeps its wheel: it never scrolls the tab too.
      onMouseScroll={(event) => {
        if (focused) event.stopPropagation();
      }}
    >
      <box
        height={1}
        flexShrink={0}
        flexDirection="row"
        paddingX={1}
        backgroundColor={barColor}
        onMouseOver={() => setHovered(true)}
        onMouseOut={() => setHovered(false)}
        {...topbarHandlers}
      >
        <text
          flexGrow={1}
          wrapMode="none"
          // The topbar is a drag handle, not text to select.
          selectable={false}
          fg={TOKENS.container.topbarText}
          attributes={TextAttributes.BOLD}
          content={topbarLabel(
            failed
              ? `${title ?? defaultTitle} · error`
              : (title ?? defaultTitle),
            focused,
            draggable,
            // paddingX on both sides; each action is " x " plus a 1-cell margin.
            width - 2 - allActions.length * 4,
          )}
        />
        {allActions.map((action) => (
          <TopbarAction
            key={action.label}
            action={action}
            barColor={barColor}
          />
        ))}
      </box>

      <box
        ref={bodyRef}
        visible={!collapsed}
        flexGrow={1}
        flexShrink={1}
        flexDirection="column"
        paddingX={SPACING.bodyX}
        paddingY={SPACING.bodyY}
        backgroundColor={TOKENS.container.body}
        overflow="hidden"
        onSizeChange={function (this: BoxRenderable) {
          measureBody(this);
        }}
      >
        <WidgetSizeContext value={size}>
          <TopbarContext value={topbar}>
            <FocusedContext value={focused}>
              <ErrorBoundary key={resetKey} onError={setFailed}>
                <Suspense fallback={<Loading />}>
                  {failed ? null : children}
                </Suspense>
              </ErrorBoundary>
              {failed && (
                <WidgetError
                  error={failed}
                  onReload={() => {
                    setFailed(null);
                    setResetKey((k) => k + 1);
                  }}
                />
              )}
            </FocusedContext>
          </TopbarContext>
        </WidgetSizeContext>
      </box>

      {dragging && (
        <box
          position="absolute"
          top={1}
          left={0}
          width="100%"
          height="100%"
          backgroundColor={dragDim()}
        />
      )}

      {resizeHandlers && !collapsed && (
        <ResizeBorder handlers={resizeHandlers} />
      )}
    </box>
  );
}

/**
 * The trim border shown in arrange mode, over the body's padding (so it
 * hides no content): `│` on the left and right, `─` along the bottom, `╰ ╯`
 * at the corners. The part under the pointer turns white.
 */
function ResizeBorder({ handlers }: { handlers: ResizeHandles }) {
  const [hovered, setHovered] = useState<ResizeEdge | null>(null);
  const color = (edge: ResizeEdge) =>
    hovered === edge ? TOKENS.primary : TOKENS.text.muted;
  const hover = (edge: ResizeEdge) => ({
    onMouseOver: () => setHovered(edge),
    onMouseOut: () => setHovered((h) => (h === edge ? null : h)),
    ...handlers[edge],
  });

  return (
    <>
      {/* Below the topbar (it moves the widget), down to the bottom row. */}
      <box
        position="absolute"
        left={0}
        top={1}
        bottom={0}
        width={1}
        zIndex={2}
        border={["left"]}
        borderColor={color("left")}
        {...hover("left")}
      />
      <box
        position="absolute"
        right={0}
        top={1}
        bottom={0}
        width={1}
        zIndex={2}
        border={["right"]}
        borderColor={color("right")}
        {...hover("right")}
      />
      <box
        position="absolute"
        left={0}
        right={0}
        bottom={0}
        height={1}
        zIndex={3}
        border={["bottom"]}
        borderColor={color("bottom")}
        {...hover("bottom")}
      />
      <text
        position="absolute"
        left={0}
        bottom={0}
        zIndex={4}
        content="╰"
        fg={color("bottomLeft")}
        selectable={false}
        {...hover("bottomLeft")}
      />
      <text
        position="absolute"
        right={0}
        bottom={0}
        zIndex={4}
        content="╯"
        fg={color("bottomRight")}
        selectable={false}
        {...hover("bottomRight")}
      />
    </>
  );
}

/**
 * `⣿ ● Title` (the grip only when draggable), truncated with `…` so the
 * actions never shrink.
 */
function topbarLabel(
  title: string,
  focused: boolean,
  draggable: boolean,
  room: number,
): string {
  const prefix =
    (draggable ? `${GRIP} ` : "") + (focused ? `${FOCUS_MARKER} ` : "");
  const full = prefix + title;
  if (room <= 0 || full.length <= room) return full;
  if (room <= prefix.length + 1) return full.slice(0, room);
  return full.slice(0, room - 1) + "…";
}

function TopbarAction({
  action,
  barColor,
}: {
  action: WidgetAction;
  barColor: RGBA;
}) {
  const [hovered, setHovered] = useState(false);

  return (
    <box
      // Two spaces between icons (plan 02); the icon itself is padded.
      marginLeft={1}
      paddingX={1}
      height={1}
      flexShrink={0}
      flexDirection="row"
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseDown={(e) => {
        e.stopPropagation();
        action.onPress();
      }}
    >
      <PixelIcon
        glyph={action.icon}
        svg={action.svg}
        // Hover changes the icon's colour, never its background: resting
        // icons sit a step towards the bar, the hovered one is full strength.
        fg={
          hovered
            ? TOKENS.container.topbarText
            : mix(barColor, TOKENS.container.topbarText, ICON_REST)
        }
        bg={barColor}
      />
    </box>
  );
}

function Loading() {
  return (
    <box flexGrow={1} justifyContent="center" alignItems="center">
      <text fg={TOKENS.text.muted} content="Loading…" />
    </box>
  );
}

function WidgetError({
  error,
  onReload,
}: {
  error: Error;
  onReload: () => void;
}) {
  return (
    <box flexDirection="column" gap={SPACING.gap}>
      <text fg={TOKENS.primary} content={error.message || String(error)} />
      <box flexDirection="row">
        <Button label="Reload" variant="primary" onPress={onReload} />
      </box>
    </box>
  );
}

class ErrorBoundary extends Component<
  { onError: (error: Error) => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    this.props.onError(error);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Content-area size of the widget currently being rendered. */
export function useWidgetSize(): WidgetSize {
  const ctx = useContext(WidgetSizeContext);
  if (!ctx) {
    throw new Error("useWidgetSize must be used within a WidgetContainer");
  }
  return ctx;
}

/**
 * Sets the widget's topbar title (e.g. "Study · Break") and action icons.
 * Pass a stable `actions` array (useMemo) to avoid re-rendering the topbar.
 */
export function useWidgetTopbar(
  title: string | undefined,
  actions: WidgetAction[] = NO_ACTIONS,
) {
  const ctx = useContext(TopbarContext);
  if (!ctx) {
    throw new Error("useWidgetTopbar must be used within a WidgetContainer");
  }

  useLayoutEffect(() => ctx.setTitle(title), [ctx, title]);
  useLayoutEffect(() => ctx.setActions(actions), [ctx, actions]);
}

const NO_ACTIONS: WidgetAction[] = [];

/** The topbar setters of the widget being rendered (for the shell). */
export function useTopbarControls(): Topbar {
  const ctx = useContext(TopbarContext);
  if (!ctx) {
    throw new Error("useTopbarControls must be used within a WidgetContainer");
  }
  return ctx;
}

/** True while the widget being rendered is the focused one. */
export function useWidgetFocused(): boolean {
  return useContext(FocusedContext);
}

/**
 * Keyboard handler that only fires while this widget is focused. It runs
 * before weeggi's shortcuts: `key.stopPropagation()` keeps a key from them
 * (and from a focused input). Keys an input of the widget has focus for skip
 * the shortcuts that clash with typing; `key.preventDefault()` hands such a
 * key back to the shell instead of the input.
 */
export function useWidgetKeyboard(handler: (key: KeyEvent) => void) {
  const focused = useContext(FocusedContext);
  useKeyRoute("widget", (key) => {
    if (focused) handler(key);
  });
}
