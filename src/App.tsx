import { Suspense } from "react";
import { useConsoleOverlay } from "./hooks/useConsoleOverlay";
import { useTokens } from "./ui/theme";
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
  // Everything below reads TOKENS while rendering: a theme change re-renders
  // the tree from here (WidgetSlot and the dialog host subscribe too).
  useTokens();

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
