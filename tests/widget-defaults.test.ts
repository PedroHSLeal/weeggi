import { describe, expect, test } from "bun:test";
import { parseLayoutFile } from "../src/shell/layout/parse";
import { parseSettingsFile } from "../src/services/settings-file";
import {
  globalOverrides,
  instanceOverrides,
  resolveSettings,
} from "../src/widgets/settings";

const oneTab = (widgets: object[]) => ({
  version: 1,
  tabs: [{ id: "t_a", name: "A", widgets }],
});

describe("widget settings layers", () => {
  test("an instance's fields go over the global defaults", () => {
    const global = { pomodoro: 50, title: "Focus" };
    expect(resolveSettings("timer", global, { title: "Study" })).toEqual({
      pomodoro: 50,
      title: "Study",
    });
  });

  test("an instance stores only what differs from the global defaults", () => {
    const global = { pomodoro: 50 };
    expect(
      instanceOverrides("timer", global, { pomodoro: 50, shortBreak: 10 }),
    ).toEqual({ shortBreak: 10 });
  });

  test("the global defaults store only what differs from the widget's own", () => {
    expect(
      globalOverrides("drafts", { showList: false, folder: undefined }),
    ).toEqual({ showList: false });
  });
});

describe("parseLayoutFile with global defaults", () => {
  test("drops the fields equal to the global, keeps the others", () => {
    const { layout } = parseLayoutFile(
      oneTab([
        {
          id: "a",
          type: "timer",
          settings: { pomodoro: 50, title: "Study" },
        },
      ]),
      { timer: { pomodoro: 50 } },
    );
    expect(layout.tabs[0]!.widgets[0]!.settings).toEqual({ title: "Study" });
  });

  test("validates an instance over the global defaults", () => {
    expect(() =>
      parseLayoutFile(
        oneTab([{ id: "a", type: "timer", settings: { pomodoro: 0 } }]),
        { timer: { pomodoro: 50 } },
      ),
    ).toThrow(
      "$.tabs[0].widgets[0].settings.pomodoro must be a positive integer",
    );
  });

  test("keeps the settings of an unknown type untouched", () => {
    const { layout } = parseLayoutFile(
      oneTab([{ id: "x", type: "not-installed", settings: { tz: "UTC" } }]),
      { "not-installed": { tz: "UTC", hour12: true } },
    );
    expect(layout.tabs[0]!.widgets[0]!.settings).toEqual({ tz: "UTC" });
  });
});

describe("parseSettingsFile", () => {
  test("validates each known type, naming the field", () => {
    expect(() =>
      parseSettingsFile({ version: 1, widgets: { timer: { pomodoro: -1 } } }),
    ).toThrow("$.widgets.timer.pomodoro must be a positive integer, got -1");
  });

  test("keeps unknown types and drops empty ones", () => {
    expect(
      parseSettingsFile({
        version: 1,
        widgets: { "not-installed": { tz: "UTC" }, drafts: {} },
      }),
    ).toEqual({ version: 1, widgets: { "not-installed": { tz: "UTC" } } });
  });

  test("rejects a newer version", () => {
    expect(() => parseSettingsFile({ version: 2 })).toThrow("newer weeggi");
  });
});
