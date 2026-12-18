import fs from "node:fs/promises";
import path from "node:path";
import { useEffect, useState } from "react";
import { Button } from "../../ui/Button";
import { Modal } from "../../ui/Modal";
import { TextField, useFormFocus } from "../../ui/TextField";
import { SPACING, TOKENS } from "../../ui/tokens";
import { draftsFolder, expandHome, listDrafts } from "../../services/drafts";
import type { WidgetSettingsProps } from "../types";
import type { DraftsSettings } from "./DraftsWidget";

/** Drafts offered in the dialog; the rest are in the widget's list. */
const MAX_SHOWN = 12;

/** Why `folder` (as typed) cannot be used, or null. Empty = own folder. */
async function folderProblem(folder: string): Promise<string | null> {
  if (folder === "") return null;
  if (!folder.startsWith("~") && !path.isAbsolute(folder)) {
    return "Use a full path, e.g. C:\\notes or ~/notes";
  }
  try {
    const stat = await fs.stat(expandHome(folder));
    return stat.isDirectory() ? null : "This is a file, not a folder";
  } catch {
    return "Folder not found";
  }
}

/**
 * The drafts widget's settings (`≡`): the folder it shows, which draft is
 * open, and whether the list of drafts is shown next to the editor. As the
 * global defaults there is no open draft to pick.
 */
export function DraftsSettingsDialog({
  instanceId,
  scope,
  settings,
  save,
  close,
}: WidgetSettingsProps<DraftsSettings>) {
  const [folder, setFolder] = useState(settings.folder ?? "");
  const [files, setFiles] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [file, setFile] = useState(settings.file);
  const [showList, setShowList] = useState(settings.showList !== false);
  const global = scope === "global";

  // The drafts of the folder as typed, so one can be picked right away.
  useEffect(() => {
    if (global) return;
    let current = true;
    const typed = folder.trim();
    folderProblem(typed).then(async (issue) => {
      if (!current) return;
      if (issue) {
        setFiles([]);
        return;
      }
      const found = await listDrafts(
        draftsFolder(instanceId, typed || undefined),
      ).catch(() => []);
      if (current) setFiles(found);
    });
    return () => {
      current = false;
    };
  }, [folder, instanceId, global]);

  const submit = async () => {
    const typed = folder.trim();
    const issue = await folderProblem(typed);
    setProblem(issue);
    if (issue) return;

    const next: DraftsSettings = {};
    if (typed) next.folder = typed;
    // Keep the open draft only if it is in the (new) folder.
    if (!global && file && files?.includes(file)) next.file = file;
    if (!showList) next.showList = false;
    save(next);
  };

  const form = useFormFocus(1, submit);

  return (
    <Modal title={global ? "Drafts defaults" : "Drafts settings"}>
      <TextField
        label="Folder"
        value={folder}
        placeholder={
          global
            ? "Each widget's own folder"
            : `Its own folder (${draftsFolder(instanceId)})`
        }
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={(value) => {
          setFolder(value);
          setProblem(null);
        }}
        onSubmit={form.next}
        error={problem ?? undefined}
      />

      {!global && (
        <>
          <text fg={TOKENS.text.muted} content="Open draft" />
          {files === null ? (
            <text fg={TOKENS.text.muted} content="Loading…" />
          ) : files.length === 0 ? (
            <text fg={TOKENS.text.muted} content="No drafts in this folder" />
          ) : (
            <box flexDirection="row" flexWrap="wrap" gap={SPACING.gap}>
              {files.slice(0, MAX_SHOWN).map((name) => (
                <Button
                  key={name}
                  label={name}
                  variant={name === file ? "primary" : "secondary"}
                  onPress={() => setFile(name)}
                />
              ))}
            </box>
          )}
          {files && files.length > MAX_SHOWN && (
            <text
              fg={TOKENS.text.muted}
              content={`… ${files.length - MAX_SHOWN} more: open them from the widget's list`}
            />
          )}
        </>
      )}

      <box flexDirection="row" gap={SPACING.gap}>
        <text
          flexGrow={1}
          fg={TOKENS.text.muted}
          content="List of drafts next to the editor"
        />
        <Button
          label={showList ? "Shown" : "Hidden"}
          variant={showList ? "primary" : "secondary"}
          onPress={() => setShowList((v) => !v)}
        />
      </box>

      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}
