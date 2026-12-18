import path from "node:path";
import { useEffect, useRef, useState } from "react";
import {
  DraftEditor,
  type DraftEditorHandle,
  type LoadedDraft,
} from "./DraftEditor";
import { DraftExplorer } from "./DraftExplorer";
import { NewDraftModal } from "./NewDraftModal";
import { DeleteDraftModal } from "./DeleteDraftModal";
import { DraftsProvider, useDrafts } from "./draftsContext";
import { useShellModal } from "../../ui/modalHost";
import { useDebounce } from "../../hooks/useDebounce";
import { useWidgetBreakpoints } from "../../hooks/useWidgetBreakpoints";
import { useWidgetTopbar } from "../../ui/WidgetContainer";
import { SPACING, TOKENS } from "../../ui/tokens";
import type { WidgetProps } from "../types";

export type DraftsSettings = {
  /** Draft opened when the widget starts; updated when another one is opened. */
  file?: string;
  /**
   * Folder whose files the widget shows (absolute, or starting with `~`).
   * Without it, the widget's own folder (widgets/drafts/<id>/).
   */
  folder?: string;
  /** false hides the list of drafts next to the editor. */
  showList?: boolean;
};

/**
 * Content widths: below `noExplorer` only the editor is shown (hidden, not
 * unmounted, so nothing is lost); below `compact` the explorer uses short
 * button labels.
 */
const BREAKPOINTS = { noExplorer: { w: 40 }, compact: { w: 90 } };

type Props = WidgetProps<DraftsSettings>;

/**
 * Editor + explorer pair. Each instance owns its drafts: its own folder
 * (widgets/drafts/<id>/), file list and open draft.
 */
export function DraftsWidget(props: Props) {
  return (
    // A new folder starts afresh: its file list and its draft.
    <DraftsProvider
      key={props.settings.folder ?? ""}
      widgetId={props.instanceId}
      folder={props.settings.folder}
    >
      <DraftsWidgetBody {...props} />
    </DraftsProvider>
  );
}

function DraftsWidgetBody({ settings, updateSettings, isFocused }: Props) {
  const drafts = useDrafts();
  const { noExplorer, compact } = useWidgetBreakpoints(BREAKPOINTS);

  const [activeFile, setActiveFile] = useState<string | undefined>(
    settings.file,
  );
  const [loaded, setLoaded] = useState<LoadedDraft | null>(null);
  const modal = useShellModal();

  const editorRef = useRef<DraftEditorHandle>(null);
  const isSaving = useRef(false);

  // Remember the open draft in layout.json so it reopens next time.
  const selectFile = (file: string | undefined) => {
    setActiveFile(file);
    if (file !== settings.file) updateSettings({ ...settings, file });
  };

  const openFile = async (file: string) => {
    selectFile(file);
    setLoaded({ text: await drafts.readDraft(file) });
  };

  // Open the draft given in the layout (it is created on the first save).
  useEffect(() => {
    if (settings.file) openFile(settings.file);
  }, []);

  // Another draft chosen in the settings dialog.
  useEffect(() => {
    if (settings.file === activeFile) return;
    if (settings.file) openFile(settings.file);
    else {
      setActiveFile(undefined);
      setLoaded({ text: "" });
    }
  }, [settings.file]);

  const saveDraft = useDebounce(() => {
    if (activeFile && editorRef.current && !isSaving.current) {
      isSaving.current = true;

      drafts
        .writeDraft(activeFile, editorRef.current.content())
        .then(() => (isSaving.current = false));
    }
  }, 150);

  // Dialogs are shown above the whole shell; while one is open this widget
  // is not focused, so the editor gives up the keyboard.
  const openNew = () =>
    modal.show(
      <NewDraftModal
        defaultName={`${Date.now()}.md`}
        onCancel={modal.close}
        onSubmit={async (name) => {
          modal.close();
          await drafts.writeDraft(name, "");
          selectFile(name);
          setLoaded({ text: "" });
        }}
      />,
    );

  const openDelete = () => {
    const name = activeFile;
    if (!name) return;
    modal.show(
      <DeleteDraftModal
        name={name}
        onCancel={modal.close}
        onConfirm={async () => {
          modal.close();
          await drafts.deleteDraft(name);
          selectFile(undefined);
          setLoaded({ text: "" });
        }}
      />,
    );
  };

  // A chosen folder is named in the title: `Drafts · notes/todo.md`.
  const folderName = settings.folder ? `${path.basename(drafts.folder)}/` : "";
  const titleTail = folderName + (activeFile ?? "");
  useWidgetTopbar(titleTail ? `Drafts · ${titleTail}` : "Drafts");

  return (
    <box flexDirection="row" flexGrow={1} gap={SPACING.gap}>
      <box
        flexGrow={1}
        flexShrink={1}
        backgroundColor={TOKENS.container.surface}
      >
        <DraftEditor
          ref={editorRef}
          loaded={loaded}
          focused={isFocused}
          onEditorChange={saveDraft}
        />
      </box>
      <box
        width="30%"
        flexShrink={0}
        visible={!noExplorer && settings.showList !== false}
      >
        <DraftExplorer
          files={drafts.files}
          activeFile={activeFile}
          compact={compact}
          onSelect={openFile}
          onNew={openNew}
          onDelete={openDelete}
        />
      </box>
    </box>
  );
}
