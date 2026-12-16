import { parseArgs } from "util";
import { exportDraft } from "./services/drafts";
import { loadLayout } from "./shell/layout/layoutService";
import { loadSettings, SETTINGS_PATH } from "./services/settings-file";
import {
  setTimerDefaults,
  validatePomodoro,
  type PomodoroConfig,
} from "./widgets/timer/config";
import { migrateConfigFolder, migrateLegacyDrafts } from "./migrate";
import {
  loadThirdPartyWidgets,
  THIRD_PARTY_PATH,
  type LoadReport,
} from "./shell/plugins/loader";

export type CliInput = {
  pomodoro: string;
  "short-break": string;
  "long-break": string;
  interval: string;
  export: string;
};

export async function args() {
  const cliArgs = parseCliArgs();
  const notices: string[] = [];

  // Must run before anything reads ~/.config/weeggi (layout, drafts).
  const moved = await migrateConfigFolder();
  if (moved) notices.push(moved);

  if (cliArgs.export) {
    await exportDraft(cliArgs.export, process.cwd());
    process.exit();
  }

  // Before the layout is parsed, so their settings can be validated.
  const widgets = await loadThirdPartyWidgets();

  if (cliArgs["check-widgets"]) {
    process.exit(printWidgetCheck(widgets));
  }

  // Which third-party widgets loaded (and failed) is shown in a dialog
  // inside the app (WidgetWarningDialog), not printed here.

  // -p/-s/-l/-i are the defaults for every timer that does not set its own.
  setTimerDefaults(parsePomodoro(cliArgs));

  // Global widget defaults: the layout's settings are stored relative to them.
  const settings = await loadSettings();

  const loaded = await loadLayout(cliArgs.layout, settings.widgets);
  notices.push(...loaded.notices);

  const firstDrafts = loaded.layout.tabs
    .flatMap((tab) => tab.widgets)
    .find((w) => w.type === "drafts");
  const movedDrafts = await migrateLegacyDrafts(firstDrafts?.id);
  if (movedDrafts) notices.push(movedDrafts);

  return {
    loaded,
    notices,
    widgets,
    defaults: { widgets: settings.widgets, savePath: SETTINGS_PATH },
  };
}

function parseCliArgs() {
  const { values } = parseArgs({
    args: Bun.argv,
    options: {
      pomodoro: { type: "string", short: "p", default: "15" },
      "short-break": { type: "string", short: "s", default: "5" },
      "long-break": { type: "string", short: "l", default: "15" },
      interval: { type: "string", short: "i", default: "3" },
      export: { type: "string", short: "e" },
      layout: { type: "string" },
      "check-widgets": { type: "boolean" },
    },
    strict: true,
    allowPositionals: true,
  });

  return values;
}

function parsePomodoro(cliArgs: ReturnType<typeof parseCliArgs>) {
  const config: PomodoroConfig = {
    pomodoro: parseInt(cliArgs.pomodoro),
    shortBreak: parseInt(cliArgs["short-break"]),
    longBreak: parseInt(cliArgs["long-break"]),
    longBreakInterval: parseInt(cliArgs.interval),
  };

  validatePomodoro(config);

  return config;
}

/**
 * `weeggi --check-widgets`: lists the third-party widgets and whether they
 * loaded (and share the host's React, for modules exporting `hostReact`).
 * Returns the exit code: 1 when anything failed.
 */
function printWidgetCheck(report: LoadReport): number {
  let ok = true;
  console.log(`third-party widgets in ${THIRD_PARTY_PATH}:`);
  for (const w of report.loaded) {
    const react =
      w.sharesHostReact === undefined
        ? ""
        : w.sharesHostReact
          ? ", shares the host's React"
          : ", does NOT share the host's React";
    if (w.sharesHostReact === false) ok = false;
    console.log(`  ok      ${w.type} (${w.file}${react})`);
  }
  for (const f of report.failed) {
    ok = false;
    console.log(`  failed  ${f.file}: ${f.reason}`);
  }
  if (report.loaded.length + report.failed.length === 0) {
    console.log("  (none)");
  }
  return ok ? 0 : 1;
}
