import { Modal } from "../../ui/Modal";
import { Button } from "../../ui/Button";
import { SPACING, TOKENS } from "../../ui/tokens";

export type DeleteDraftModalProps = {
  name: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export function DeleteDraftModal({
  name,
  onConfirm,
  onCancel,
}: DeleteDraftModalProps) {
  return (
    <Modal title="Delete draft">
      <text
        fg={TOKENS.primary}
        content={`Delete '${name}'? This cannot be undone.`}
      />
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={onCancel} />
        <Button label="Delete" variant="danger" onPress={onConfirm} />
      </box>
    </Modal>
  );
}
