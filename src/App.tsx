import { Suspense } from "react";
import { useConsoleOverlay } from "./hooks/useConsoleOverlay";
import { useTokens } from "./ui/theme";
import { Shell } from "./shell/Shell";
import { LayoutProvider } from "./shell/layout/store";
import type { LoadedLayout } from "./shell/layout/layoutService";
import type { LoadReport } from "./shell/plugins/loader";
import { WidgetDefaultsProvider } from "./shell/widgetDefaults";
import type { WidgetDefaults } from "./widgets/settings";

type Props = {
  loaded: Pick<LoadedLayout, "layout" | "savePath" | "changed">;
  /** Third-party widgets found at startup; any shows a warning dialog. */
  widgets?: LoadReport;
  /** Global widget settings (settings.json) and where to save them. */
  defaults?: { widgets: WidgetDefaults; savePath: string | null };
};

export function App({ loaded, widgets, defaults }: Props) {
  useConsoleOverlay();
  // Everything below reads TOKENS while rendering: a theme change re-renders
  // the tree from here (WidgetSlot and the dialog host subscribe too).
  useTokens();

  return (
    <Suspense>
      <WidgetDefaultsProvider
        initial={defaults?.widgets}
        savePath={defaults?.savePath}
      >
        <LayoutProvider
          initial={loaded.layout}
          savePath={loaded.savePath}
          saveNow={loaded.changed}
        >
          <Shell widgets={widgets} />
        </LayoutProvider>
      </WidgetDefaultsProvider>
    </Suspense>
  );
}
