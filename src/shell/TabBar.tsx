import { useEffect, useMemo, useState } from "react";
import { TextAttributes, type BoxRenderable, type RGBA } from "@opentui/core";
import { PixelIcon } from "../ui/PixelIcon";
import { TOKENS } from "../ui/tokens";
import type { Tab } from "./layout/types";

type Props = {
  tabs: Tab[];
  activeTab: string;
  onSelect: (tabId: string) => void;
  /** Clicking the active tab again renames it. */
  onRename: (tabId: string) => void;
  onAdd: () => void;
  /** The `+ Widget` button. */
  onAddWidget?: () => void;
  /** The `Defaults` button (global widget settings). */
  onWidgetDefaults?: () => void;
  /** Arrange mode is on: the button reads `Done`. */
  arranging?: boolean;
  /** The `Arrange` / `Done` button. */
  onToggleArrange?: () => void;
  /** The `×` button at the far right: quits weeggi. */
  onQuit?: () => void;
  /** `×` on the active tab; absent when it is the last tab. */
  onClose?: (tabId: string) => void;
  /** While a widget is dragged, the tab under the pointer (drop target). */
  dropTarget?: string | null;
  onHoverTab?: (tabId: string | null) => void;
};

const WHEEL_STEP = 4;

/** ` 1 Focus `: the number is the Alt+N shortcut (tabs 1–9). */
function tabLabel(tab: Tab, index: number): string {
  return index < 9 ? ` ${index + 1} ${tab.name} ` : ` ${tab.name} `;
}

/**
 * One-row tab bar. Scrolls sideways (mouse wheel, or automatically to keep
 * the active tab visible) when the tabs do not fit; `◂` / `▸` show that
 * more tabs are hidden.
 */
export function TabBar({
  tabs,
  activeTab,
  onSelect,
  onRename,
  onAdd,
  onAddWidget,
  onWidgetDefaults,
  arranging = false,
  onToggleArrange,
  onQuit,
  onClose,
  dropTarget,
  onHoverTab,
}: Props) {
  const [viewWidth, setViewWidth] = useState(0);
  const [offset, setOffset] = useState(0);

  const items = useMemo(() => {
    let x = 0;
    return tabs.map((tab, index) => {
      const active = tab.id === activeTab;
      const label = tabLabel(tab, index);
      const width = label.length + (active && onClose ? 2 : 0);
      const item = { tab, label, active, start: x, width };
      x += width + 1;
      return item;
    });
  }, [tabs, activeTab, onClose]);

  const total =
    items.length > 0
      ? items[items.length - 1]!.start + items[items.length - 1]!.width
      : 0;
  const maxOffset = Math.max(0, total - viewWidth);

  // Keep the active tab in view.
  useEffect(() => {
    const active = items.find((i) => i.active);
    if (!active || viewWidth === 0) return;
    setOffset((current) => {
      if (active.start < current) return active.start;
      if (active.start + active.width > current + viewWidth) {
        return active.start + active.width - viewWidth;
      }
      return Math.min(current, maxOffset);
    });
  }, [items, viewWidth, maxOffset]);

  return (
    <box height={1} flexShrink={0} flexDirection="row">
      <box
        flexGrow={1}
        flexShrink={1}
        height={1}
        overflow="hidden"
        onSizeChange={function (this: BoxRenderable) {
          setViewWidth(this.width);
        }}
        onMouseScroll={(event) => {
          const direction = event.scroll?.direction;
          const step =
            direction === "up" || direction === "left"
              ? -WHEEL_STEP
              : WHEEL_STEP;
          setOffset((o) => Math.min(maxOffset, Math.max(0, o + step)));
        }}
      >
        <box
          position="absolute"
          left={-offset}
          top={0}
          height={1}
          flexDirection="row"
        >
          {items.map((item) => (
            <TabLabel
              key={item.tab.id}
              label={item.label}
              active={item.active}
              dropTarget={dropTarget === item.tab.id}
              onPress={() =>
                item.active ? onRename(item.tab.id) : onSelect(item.tab.id)
              }
              onClose={
                item.active && onClose ? () => onClose(item.tab.id) : undefined
              }
              onHover={(hovered) => onHoverTab?.(hovered ? item.tab.id : null)}
            />
          ))}
        </box>
        {offset > 0 && <Edge side="left" />}
        {offset < maxOffset && <Edge side="right" />}
      </box>
      <TabButton label=" + Tab " onPress={onAdd} />
      {onAddWidget && (
        <box marginLeft={1}>
          <TabButton label=" + Widget " onPress={onAddWidget} />
        </box>
      )}
      {onWidgetDefaults && (
        <box marginLeft={1}>
          <TabButton label=" Defaults " onPress={onWidgetDefaults} />
        </box>
      )}
      {onToggleArrange && (
        <box marginLeft={1}>
          <TabButton
            label={arranging ? " Done " : " Arrange "}
            active={arranging}
            onPress={onToggleArrange}
          />
        </box>
      )}
      {onQuit && (
        <box marginLeft={1}>
          <TabButton label=" × " onPress={onQuit} />
        </box>
      )}
    </box>
  );
}

function TabLabel({
  label,
  active,
  dropTarget,
  onPress,
  onClose,
  onHover,
}: {
  label: string;
  active: boolean;
  dropTarget: boolean;
  onPress: () => void;
  onClose?: () => void;
  onHover: (hovered: boolean) => void;
}) {
  const [hovered, setHovered] = useState(false);

  const bg = dropTarget
    ? TOKENS.container.topbarFocused
    : active
      ? TOKENS.primary
      : hovered
        ? TOKENS.container.body
        : TOKENS.shell.background;
  const fg = dropTarget
    ? TOKENS.container.topbarText
    : active
      ? TOKENS.onPrimary
      : TOKENS.text.muted;

  return (
    <box
      flexDirection="row"
      height={1}
      marginRight={1}
      flexShrink={0}
      backgroundColor={bg}
      onMouseOver={() => {
        setHovered(true);
        onHover(true);
      }}
      onMouseOut={() => {
        setHovered(false);
        onHover(false);
      }}
    >
      <text
        content={label}
        fg={fg}
        attributes={active ? TextAttributes.BOLD : TextAttributes.NONE}
        onMouseDown={onPress}
      />
      {onClose && <CloseIcon onPress={onClose} bg={bg} />}
    </box>
  );
}

function CloseIcon({ onPress, bg }: { onPress: () => void; bg: RGBA }) {
  const [hovered, setHovered] = useState(false);
  return (
    <box
      height={1}
      flexShrink={0}
      flexDirection="row"
      paddingRight={1}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseDown={(e) => {
        e.stopPropagation();
        onPress();
      }}
    >
      <PixelIcon
        glyph="×"
        fg={hovered ? TOKENS.danger : TOKENS.onPrimary}
        bg={bg}
      />
    </box>
  );
}

/** `active`: drawn as a primary (white) button, e.g. `Done` while arranging. */
function TabButton({
  label,
  active = false,
  onPress,
}: {
  label: string;
  active?: boolean;
  onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <text
      flexShrink={0}
      content={label}
      fg={active ? TOKENS.onPrimary : TOKENS.primary}
      bg={active ? TOKENS.primary : TOKENS.container.body}
      attributes={hovered || active ? TextAttributes.BOLD : TextAttributes.NONE}
      selectable={false}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseDown={onPress}
    />
  );
}

function Edge({ side }: { side: "left" | "right" }) {
  return (
    <text
      position="absolute"
      top={0}
      {...(side === "left" ? { left: 0 } : { right: 0 })}
      zIndex={1}
      content={side === "left" ? "◂" : "▸"}
      fg={TOKENS.primary}
      bg={TOKENS.container.body}
    />
  );
}
