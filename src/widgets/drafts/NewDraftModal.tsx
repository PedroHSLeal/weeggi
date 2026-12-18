import { useState } from "react";
import { Modal } from "../../ui/Modal";
import { Button } from "../../ui/Button";
import { TextField } from "../../ui/TextField";
import { SPACING } from "../../ui/tokens";

export type NewDraftModalProps = {
  defaultName: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
};

export function NewDraftModal({
  defaultName,
  onSubmit,
  onCancel,
}: NewDraftModalProps) {
  const [name, setName] = useState("");

  const handleSubmit = () => {
    const trimmed = name.trim();
    onSubmit(trimmed.length > 0 ? trimmed : defaultName);
  };

  return (
    <Modal title="New draft">
      <TextField
        label="File name"
        value=""
        placeholder={defaultName}
        focused
        onChange={setName}
        onSubmit={handleSubmit}
      />
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={onCancel} />
        <Button label="Create" variant="primary" onPress={handleSubmit} />
      </box>
    </Modal>
  );
}
