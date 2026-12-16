import { CliRenderer, ConsolePosition, createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { loadAllSounds } from "./audio";
import { args } from "./cli-input-output";

import { App } from "./App";
import { CliError } from "./models/error";
import { flushLayout } from "./shell/layout/store";
import { flushWidgetDefaults } from "./shell/widgetDefaults";
import { startTheme } from "./ui/theme";

let renderer: CliRenderer;

try {
  const { loaded, notices, widgets, defaults } = await args();

  // Printed before the renderer takes over the screen, so they stay visible
  // in the terminal after weeggi exits.
  for (const notice of notices) console.error(`weeggi: ${notice}`);

  renderer = await createCliRenderer({
    exitOnCtrlC: true,
    consoleOptions: {
      position: ConsolePosition.BOTTOM,
      sizePercent: 50,
    },
    async onDestroy() {
      // Write a layout change still waiting for its debounce.
      await flushLayout();
      await flushWidgetDefaults();
      root.unmount();
      renderer.destroy();
      process.exit();
    },
  });

  // Every widget and tab grid adds its own key listener.
  renderer.keyInput.setMaxListeners(0);

  // Take the terminal's colours before the first frame.
  await startTheme(renderer);

  loadAllSounds();

  const root = createRoot(renderer);
  root.render(<App loaded={loaded} widgets={widgets} defaults={defaults} />);
} catch (error) {
  if (error instanceof CliError) {
    console.error(error.message);
  }
}
