import { useMemo, useState } from "react";
import { Button } from "../../ui/Button";
import { Modal } from "../../ui/Modal";
import { SPACING, TOKENS } from "../../ui/tokens";
import { listWidgets } from "../../widgets/registry";
import type { WidgetDefinition } from "../../widgets/types";
import { useWidgetDefaults } from "../widgetDefaults";

/**
 * Widget defaults (`Ctrl+G`): pick a widget type to edit the settings every
 * widget of that type starts from. Only types with a settings dialog are
 * listed. Edit (or Enter) opens the type's own dialog in global scope.
 */
export function WidgetDefaultsDialog({
  onEdit,
  onClose,
}: {
  onEdit: (definition: WidgetDefinition) => void;
  onClose: () => void;
}) {
  // Live: Reset updates the list while the dialog stays open.
  const { defaults, resetDefaults } = useWidgetDefaults();
  // Computed once: a new options array would reset the select's highlight.
  const [choices] = useState(() => listWidgets().filter((d) => d.Settings));
  const options = useMemo(
    () =>
      choices.map((d) => ({
        name: d.title,
        description: defaults[d.type]
          ? `Customized: ${Object.keys(defaults[d.type]!).join(", ")}`
          : (d.description ?? d.type),
        value: d.type,
      })),
    [choices, defaults],
  );
  const [index, setIndex] = useState(0);
  const selected = choices[index];

  return (
    <Modal title="Widget defaults">
      <text
        fg={TOKENS.text.muted}
        content="Settings every widget of a type uses unless its own ≡ changes them."
      />
      {choices.length === 0 ? (
        <text fg={TOKENS.text.muted} content="No widget has settings." />
      ) : (
        <select
          height={Math.min(choices.length * 2, 12)}
          focused
          options={options}
          selectedIndex={index}
          onChange={(i) => setIndex(i)}
          onSelect={(i) => choices[i] && onEdit(choices[i])}
          backgroundColor={TOKENS.container.surface}
          focusedBackgroundColor={TOKENS.container.surface}
          textColor={TOKENS.primary}
          focusedTextColor={TOKENS.primary}
          selectedBackgroundColor={TOKENS.primary}
          selectedTextColor={TOKENS.onPrimary}
          descriptionColor={TOKENS.text.muted}
          selectedDescriptionColor={TOKENS.onPrimary}
        />
      )}
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button
          label="Reset"
          disabled={!selected || !defaults[selected.type]}
          onPress={() => selected && resetDefaults(selected.type)}
        />
        <Button label="Close" onPress={onClose} />
        <Button
          label="Edit"
          variant="primary"
          disabled={!selected}
          onPress={() => selected && onEdit(selected)}
        />
      </box>
    </Modal>
  );
}
