import { Suspense } from "react";
import { useConsoleOverlay } from "./hooks/useConsoleOverlay";
import { Shell } from "./shell/Shell";
import { LayoutProvider } from "./shell/layout/store";
import type { LoadedLayout } from "./shell/layout/layoutService";
import type { LoadReport } from "./shell/plugins/loader";

type Props = {
  loaded: Pick<LoadedLayout, "layout" | "savePath" | "changed">;
  /** Third-party widgets found at startup; any shows a warning dialog. */
  widgets?: LoadReport;
};

export function App({ loaded, widgets }: Props) {
  useConsoleOverlay();

  return (
    <Suspense>
      <LayoutProvider
        initial={loaded.layout}
        savePath={loaded.savePath}
        saveNow={loaded.changed}
      >
        <Shell widgets={widgets} />
      </LayoutProvider>
    </Suspense>
  );
}
