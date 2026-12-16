import fs from "node:fs/promises";
import path from "node:path";

import { APP_FOLDER_PATH } from "../../services/app-configs";
import { CliError } from "../../models/error";
import { parseLayoutFile } from "./parse";
import { isPresetName, PRESETS } from "./presets";
import type { LayoutFile } from "./types";
import type { WidgetDefaults } from "../../widgets/settings";

export const LAYOUT_PATH = path.join(APP_FOLDER_PATH, "layout.json");

export type LoadedLayout = {
  layout: LayoutFile;
  /** Where changes are saved; null for a preset (nothing is saved). */
  savePath: string | null;
  /** Write the layout right away (new file, generated ids, conversion). */
  changed: boolean;
  notices: string[];
};

/**
 * Loads the layout, in priority order:
 * 1. `--layout <preset>`: a built-in layout, not saved
 * 2. `--layout <path>`: that file, read and saved
 * 3. ~/.config/weeggi/layout.json
 * 4. the "default" preset, saved to ~/.config/weeggi/layout.json
 *
 * `defaults` are the global widget settings (settings.json).
 */
export async function loadLayout(
  flag: string | undefined,
  defaults: WidgetDefaults = {},
): Promise<LoadedLayout> {
  if (flag !== undefined && isPresetName(flag)) {
    const parsed = parseLayoutFile(structuredClone(PRESETS[flag]), defaults);
    return { ...parsed, savePath: null, changed: false };
  }

  const filePath = flag !== undefined ? path.resolve(flag) : LAYOUT_PATH;

  if (flag === undefined && !(await fs.exists(LAYOUT_PATH))) {
    const parsed = parseLayoutFile(structuredClone(PRESETS.default), defaults);
    return { ...parsed, savePath: LAYOUT_PATH, changed: true };
  }

  const parsed = await withFile(filePath, async () =>
    parseLayoutFile(await readJson(filePath), defaults),
  );
  return { ...parsed, savePath: filePath };
}

async function withFile<T>(filePath: string, run: () => Promise<T> | T) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CliError) {
      throw new CliError(`${filePath}: ${error.message}`);
    }
    throw error;
  }
}

async function readJson(filePath: string): Promise<unknown> {
  let text: string;
  try {
    text = await fs.readFile(filePath, { encoding: "utf-8" });
  } catch {
    throw new CliError(
      `could not read the layout file (presets: ${Object.keys(PRESETS).join(", ")})`,
    );
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new CliError(`invalid JSON: ${(error as Error).message}`);
  }
}

/** Writes the layout atomically (a crash never leaves half a file). */
export async function saveLayout(filePath: string, layout: LayoutFile) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  await fs.writeFile(temp, serialize(layout), { encoding: "utf-8" });
  await fs.rename(temp, filePath);
}

/** Pretty JSON with one placement per line, so hand edits stay easy. */
export function serialize(layout: LayoutFile): string {
  const placementLine =
    /^(\s*)\{\n\s*"id": (".*?"),\n\s*"x": (\d+),\n\s*"y": (\d+),\n\s*"w": (\d+),\n\s*"h": (\d+)\n\s*\}/gm;
  return (
    JSON.stringify(layout, null, 2).replace(
      placementLine,
      '$1{ "id": $2, "x": $3, "y": $4, "w": $5, "h": $6 }',
    ) + "\n"
  );
}
