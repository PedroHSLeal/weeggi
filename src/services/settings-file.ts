import fs from "node:fs/promises";
import path from "node:path";
import { CliError } from "../models/error";
import { getWidget } from "../widgets/registry";
import {
  globalOverrides,
  resolveSettings,
  type WidgetDefaults,
} from "../widgets/settings";
import { APP_FOLDER_PATH } from "./app-configs";

/** App-wide settings: ~/.config/weeggi/settings.json */
export const SETTINGS_PATH = path.join(APP_FOLDER_PATH, "settings.json");

export const SETTINGS_VERSION = 1;

/** The content of settings.json. */
export type SettingsFile = {
  version: typeof SETTINGS_VERSION;
  /** Global defaults per widget type (see widgets/settings.ts). */
  widgets: WidgetDefaults;
};

/**
 * Validates a raw settings.json. A known type's defaults are checked by its
 * `parseSettings` and reduced to what differs from the widget's own
 * defaults; an unknown type's are kept as they are.
 */
export function parseSettingsFile(raw: unknown): SettingsFile {
  if (!isObject(raw)) throw new CliError("$ must be an object");

  if (raw.version !== SETTINGS_VERSION) {
    if (typeof raw.version === "number" && raw.version > SETTINGS_VERSION) {
      throw new CliError(
        `$.version is ${raw.version}: this file was written by a newer weeggi`,
      );
    }
    throw new CliError(
      `$.version must be ${SETTINGS_VERSION}, got ${JSON.stringify(raw.version)}`,
    );
  }

  const widgets: WidgetDefaults = {};
  if (raw.widgets !== undefined) {
    if (!isObject(raw.widgets)) {
      throw new CliError("$.widgets must be an object");
    }
    for (const [type, value] of Object.entries(raw.widgets)) {
      const at = `$.widgets.${type}`;
      if (!isObject(value)) throw new CliError(`${at} must be an object`);
      if (!getWidget(type)) {
        widgets[type] = value;
        continue;
      }
      const resolved = resolveSettings(type, value, {}, at);
      const stored = globalOverrides(type, resolved);
      if (Object.keys(stored).length > 0) widgets[type] = stored;
    }
  }

  return { version: SETTINGS_VERSION, widgets };
}

/** Reads settings.json; a missing file is empty settings. */
export async function loadSettings(
  filePath = SETTINGS_PATH,
): Promise<SettingsFile> {
  let text: string;
  try {
    text = await fs.readFile(filePath, { encoding: "utf-8" });
  } catch {
    return { version: SETTINGS_VERSION, widgets: {} };
  }

  try {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new CliError(`invalid JSON: ${(error as Error).message}`);
    }
    return parseSettingsFile(raw);
  } catch (error) {
    if (error instanceof CliError) {
      throw new CliError(`${filePath}: ${error.message}`);
    }
    throw error;
  }
}

/** Writes settings.json atomically. */
export async function saveSettings(
  filePath: string,
  settings: SettingsFile,
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  await fs.writeFile(temp, JSON.stringify(settings, null, 2) + "\n", {
    encoding: "utf-8",
  });
  await fs.rename(temp, filePath);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
