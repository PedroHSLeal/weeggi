import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { draftService } from "../../services/drafts";

/**
 * Draft files of ONE drafts widget + their file I/O. Each drafts widget
 * renders its own provider, scoped to its folder (widgets/drafts/<id>/, or
 * the one chosen in its settings). File errors are ignored: a failed read
 * shows an empty draft, a failed write or delete leaves the list as it was.
 */
type DraftsContext = {
  /** The folder shown. */
  folder: string;
  files: string[];
  writeDraft: (fileName: string, content: string) => Promise<void>;
  deleteDraft: (fileName: string) => Promise<void>;
  readDraft: (fileName: string) => Promise<string>;
};

const DraftsContext = createContext<DraftsContext | null>(null);

export function DraftsProvider({
  widgetId,
  folder,
  children,
}: {
  widgetId: string;
  /** The folder chosen in the settings; its own folder when undefined. */
  folder?: string;
  children: ReactNode;
}) {
  const draftsService = useMemo(
    () => draftService(widgetId, folder),
    [widgetId, folder],
  );
  const [files, setFiles] = useState<string[]>([]);

  useEffect(() => {
    draftsService
      .getDraftsFiles()
      .then(setFiles)
      .catch(() => {});
  }, [draftsService]);

  const writeDraft = useCallback(
    async (fileName: string, content: string) => {
      try {
        await draftsService.writeDraft(fileName, content);
        setFiles((f) => (f.includes(fileName) ? f : [...f, fileName]));
      } catch {}
    },
    [draftsService],
  );

  const deleteDraft = useCallback(
    async (fileName: string) => {
      try {
        await draftsService.deleteDraft(fileName);
        setFiles((f) => f.filter((x) => x !== fileName));
      } catch {}
    },
    [draftsService],
  );

  const readDraft = useCallback(
    (fileName: string) => draftsService.readDraft(fileName).catch(() => ""),
    [draftsService],
  );

  const value = useMemo<DraftsContext>(
    () => ({
      folder: draftsService.folder,
      files,
      writeDraft,
      deleteDraft,
      readDraft,
    }),
    [draftsService.folder, files, writeDraft, deleteDraft, readDraft],
  );

  return <DraftsContext value={value}>{children}</DraftsContext>;
}

export function useDrafts(): DraftsContext {
  const ctx = useContext(DraftsContext);
  if (!ctx) {
    throw new Error("useDrafts must be used within a DraftsProvider");
  }
  return ctx;
}
