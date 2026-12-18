import { useRef, useState } from "react";
import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { TOKENS } from "./tokens";

export type PickOption = { name: string; description: string };

/** Each option is 2 rows: its name and its description. */
const ROWS_PER_OPTION = 2;

/**
 * A list to pick one option in a dialog, by keyboard or mouse: ↑/↓ (or
 * k/j), Home/End and the mouse wheel move the highlight, a click highlights
 * an option, and Enter or a click on the highlighted option picks it.
 * Replaces OpenTUI's `<select>`, which ignores the mouse.
 */
export function PickList({
  options,
  index,
  onChange,
  onPick,
  maxVisible = 6,
}: {
  options: PickOption[];
  /** The highlighted option (controlled). */
  index: number;
  onChange: (index: number) => void;
  onPick: (index: number) => void;
  /** Options shown at once; the list scrolls past that. */
  maxVisible?: number;
}) {
  const visible = Math.max(1, Math.min(options.length, maxVisible));
  const last = options.length - 1;
  const maxTop = Math.max(0, options.length - visible);
  const [top, setTop] = useState(0);
  // Keep the highlight in view, also when it moves without the list (a click).
  const first = Math.max(
    0,
    Math.min(Math.max(top, index - visible + 1), index, maxTop),
  );

  // Latest values: several keys or wheel steps can arrive before a render.
  const live = useRef({ index, first });
  live.current = { index, first };

  const scrollTo = (nextTop: number, nextIndex: number) => {
    live.current = { index: nextIndex, first: nextTop };
    setTop(nextTop);
    if (nextIndex !== index) onChange(nextIndex);
  };

  const move = (next: number) => {
    const target = Math.max(0, Math.min(last, next));
    const t = live.current.first;
    scrollTo(
      target < t ? target : target >= t + visible ? target - visible + 1 : t,
      target,
    );
  };

  useKeyboard((key) => {
    if (options.length === 0) return;
    const current = live.current.index;
    if (key.name === "up" || key.name === "k") move(current - 1);
    else if (key.name === "down" || key.name === "j") move(current + 1);
    else if (key.name === "home") move(0);
    else if (key.name === "end") move(last);
    else if (key.name === "return") onPick(current);
  });

  return (
    <box
      flexDirection="column"
      flexShrink={0}
      height={visible * ROWS_PER_OPTION}
      backgroundColor={TOKENS.container.surface}
      onMouseScroll={(event) => {
        const { index: current, first: t } = live.current;
        const nextTop = Math.max(
          0,
          Math.min(maxTop, t + (event.scroll?.direction === "up" ? -1 : 1)),
        );
        // The highlight stays on screen, on the edge it would leave by.
        scrollTo(
          nextTop,
          Math.max(nextTop, Math.min(nextTop + visible - 1, current)),
        );
      }}
    >
      {options.slice(first, first + visible).map((option, i) => (
        <PickRow
          key={first + i}
          option={option}
          selected={first + i === index}
          onPress={() =>
            first + i === index ? onPick(index) : onChange(first + i)
          }
        />
      ))}
    </box>
  );
}

function PickRow({
  option,
  selected,
  onPress,
}: {
  option: PickOption;
  selected: boolean;
  onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const bg = selected
    ? TOKENS.primary
    : hovered
      ? TOKENS.container.body
      : TOKENS.container.surface;

  return (
    <box
      height={ROWS_PER_OPTION}
      flexShrink={0}
      flexDirection="column"
      paddingX={1}
      backgroundColor={bg}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseDown={onPress}
    >
      <text
        wrapMode="none"
        selectable={false}
        fg={selected ? TOKENS.onPrimary : TOKENS.primary}
        attributes={selected ? TextAttributes.BOLD : TextAttributes.NONE}
        content={(selected ? "▶ " : "  ") + option.name}
      />
      <text
        wrapMode="none"
        selectable={false}
        fg={selected ? TOKENS.onPrimary : TOKENS.text.muted}
        content={"  " + option.description}
      />
    </box>
  );
}
