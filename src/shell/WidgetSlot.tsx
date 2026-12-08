import { memo, useCallback, useMemo } from "react";
import {
  WidgetContainer,
  useTopbarControls,
  useWidgetFocused,
  useWidgetSize,
  type DragHandlers,
  type ResizeHandles,
  type WidgetAction,
} from "../ui/WidgetContainer";
import { useTokens } from "../ui/theme";
import { TOKENS } from "../ui/tokens";
import { getWidget, unavailableReason } from "../widgets/registry";
import { WidgetInstanceContext } from "../widgets/instance";
import type { RawSettings, WidgetDefinition } from "../widgets/types";
import type { WidgetInstance } from "./layout/types";

/** Position and size of a widget in terminal cells, inside the grid. */
export type Frame = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type Props = {
  instance: WidgetInstance;
  frame: Frame;
  onCollapsedChange: (id: string, collapsed: boolean) => void;
  onSettingsChange: (id: string, settings: RawSettings) => void;
  shellActions?: WidgetAction[];
  /** Arrange mode: the topbar shows the drag grip. */
  arranging?: boolean;
  dragging?: boolean;
  topbarHandlers?: DragHandlers;
  resizeHandlers?: ResizeHandles;
};

/** Mounts one widget instance in its container at its place in the grid. */
export const WidgetSlot = memo(function WidgetSlot({
  instance,
  frame,
  onCollapsedChange,
  onSettingsChange,
  shellActions,
  arranging,
  dragging,
  topbarHandlers,
  resizeHandlers,
}: Props) {
  const definition = getWidget(instance.type);
  // Memoised: re-render on a theme change even when the props are the same.
  useTokens();

  return (
    <box
      id={slotId(instance.id)}
      position="absolute"
      left={frame.left}
      top={frame.top}
      width={frame.width}
      height={frame.height}
      flexDirection="column"
    >
      <WidgetContainer
        id={instance.id}
        defaultTitle={definition?.title ?? instance.type}
        collapsed={instance.collapsed ?? false}
        onCollapsedChange={(collapsed) =>
          onCollapsedChange(instance.id, collapsed)
        }
        shellActions={shellActions}
        draggable={arranging}
        dragging={dragging}
        topbarHandlers={topbarHandlers}
        resizeHandlers={resizeHandlers}
      >
        {definition ? (
          <WidgetBody
            definition={definition}
            instance={instance}
            onSettingsChange={onSettingsChange}
          />
        ) : (
          <Unavailable reason={unavailableReason(instance.type)} />
        )}
      </WidgetContainer>
    </box>
  );
});

export function slotId(widgetId: string): string {
  return `slot-${widgetId}`;
}

/** Renders the widget's component with the props of the widget contract. */
function WidgetBody({
  definition,
  instance,
  onSettingsChange,
}: {
  definition: WidgetDefinition;
  instance: WidgetInstance;
  onSettingsChange: (id: string, settings: RawSettings) => void;
}) {
  const size = useWidgetSize();
  const isFocused = useWidgetFocused();
  const { setTitle, setActions } = useTopbarControls();

  const updateSettings = useCallback(
    (next: RawSettings) => onSettingsChange(instance.id, next),
    [instance.id, onSettingsChange],
  );

  const identity = useMemo(
    () => ({ id: instance.id, type: instance.type }),
    [instance.id, instance.type],
  );

  const Component = definition.Component;
  return (
    <WidgetInstanceContext value={identity}>
      <Component
        instanceId={instance.id}
        settings={instance.settings}
        updateSettings={updateSettings}
        isFocused={isFocused}
        size={size}
        setTitle={setTitle}
        setActions={setActions}
      />
    </WidgetInstanceContext>
  );
}

/** Placeholder for a widget whose type is missing (plan 01): data is kept. */
function Unavailable({ reason }: { reason: string }) {
  return (
    <box flexDirection="column">
      <text flexShrink={0} fg={TOKENS.primary} content="Widget not available" />
      <text flexShrink={0} fg={TOKENS.text.muted} content={reason} />
    </box>
  );
}
