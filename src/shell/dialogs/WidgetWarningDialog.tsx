import { useKeyboard } from "@opentui/react";
import { Button } from "../../ui/Button";
import { Modal } from "../../ui/Modal";
import { SPACING, TOKENS } from "../../ui/tokens";
import type { LoadReport } from "../plugins/loader";

/**
 * Shown when weeggi starts with third-party widgets in the widgets folder:
 * which ones loaded, which failed, and that they run with full access to the
 * computer. Enter or Esc closes it.
 */
export function WidgetWarningDialog({
  folder,
  report,
  onClose,
}: {
  folder: string;
  report: LoadReport;
  onClose: () => void;
}) {
  useKeyboard((key) => {
    if (key.name === "return") onClose();
  });

  return (
    <Modal title="Third-party widgets">
      <text
        fg={TOKENS.primary}
        content="These widgets run with full access to your computer. Only install widgets you trust."
      />
      <box flexDirection="column">
        <text fg={TOKENS.text.muted} content={`Loaded from ${folder}:`} />
        {report.loaded.map((w) => (
          <text
            key={w.file}
            fg={TOKENS.text.muted}
            content={`  ${w.type} (${w.file})`}
          />
        ))}
      </box>
      {report.failed.length > 0 && (
        <box flexDirection="column">
          <text fg={TOKENS.danger} content="Could not load:" />
          {report.failed.map((f) => (
            <text
              key={f.file}
              fg={TOKENS.text.muted}
              content={`  ${f.file}: ${f.reason}`}
            />
          ))}
        </box>
      )}
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="OK" variant="primary" onPress={onClose} />
      </box>
    </Modal>
  );
}
