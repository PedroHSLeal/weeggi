import { useState } from "react";
import { Button } from "../../ui/Button";
import { Modal } from "../../ui/Modal";
import { PickList } from "../../ui/PickList";
import { SPACING, TOKENS } from "../../ui/tokens";
import { listWidgets } from "../../widgets/registry";
import type { WidgetDefinition } from "../../widgets/types";
import type { LayoutFile } from "../layout/types";

/**
 * Widget picker (`Ctrl+N`): ↑/↓ and Enter, or click a widget and Add
 * (clicking the highlighted one adds it too). A type that allows
 * only one instance is left out once it is in the layout.
 */
export function AddWidgetDialog({
  layout,
  tabName,
  onAdd,
  onCancel,
}: {
  layout: LayoutFile;
  tabName: string;
  onAdd: (definition: WidgetDefinition) => void;
  onCancel: () => void;
}) {
  // Computed once: the list does not change while the dialog is open.
  const [{ choices, options }] = useState(() => {
    const used = new Set(
      layout.tabs.flatMap((t) => t.widgets.map((w) => w.type)),
    );
    const choices = listWidgets().filter(
      (d) => d.allowMultiple !== false || !used.has(d.type),
    );
    const options = choices.map((d) => ({
      name: d.title,
      description: d.description ?? d.type,
    }));
    return { choices, options };
  });
  const [index, setIndex] = useState(0);

  return (
    <Modal title={`Add a widget to ${tabName}`}>
      {choices.length === 0 ? (
        <text fg={TOKENS.text.muted} content="No widget can be added." />
      ) : (
        <PickList
          options={options}
          index={index}
          onChange={setIndex}
          onPick={(i) => choices[i] && onAdd(choices[i])}
        />
      )}
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={onCancel} />
        <Button
          label="Add"
          variant="primary"
          disabled={!choices[index]}
          onPress={() => choices[index] && onAdd(choices[index])}
        />
      </box>
    </Modal>
  );
}
