import { CliError } from "../models/error";
import { getWidget } from "./registry";
import type { RawSettings } from "./types";

/**
 * Settings come in three layers, each shallow-merged over the one before:
 *
 * 1. the widget's own defaults (`defaultSettings` / `parseSettings({})`)
 * 2. the global defaults of its type (settings.json, the shell's
 *    "Widget defaults" dialog)
 * 3. the instance's overrides (layout.json)
 *
 * Only the fields that differ from the layer below are stored, so changing
 * a global default changes every widget that does not override it.
 */

/** Global defaults per widget type, as stored in settings.json. */
export type WidgetDefaults = Record<string, RawSettings>;

/** The settings a widget gets: the three layers merged and validated. */
export function resolveSettings(
  type: string,
  global: RawSettings | undefined,
  overrides: RawSettings,
  path = "$",
): RawSettings {
  const merged = { ...global, ...overrides };
  const definition = getWidget(type);
  if (!definition) return merged;
  if (!definition.parseSettings) {
    return { ...definition.defaultSettings, ...merged };
  }
  try {
    return definition.parseSettings(merged, path) as RawSettings;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(`${path}: ${(error as Error).message}`);
  }
}

/**
 * The fields of `next` that differ from `base`: what is stored for a layer.
 * A field `next` leaves out falls back to `base`.
 */
export function diffSettings(
  next: RawSettings,
  base: RawSettings,
): RawSettings {
  const out: RawSettings = {};
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue;
    if (!sameValue(value, base[key])) out[key] = value;
  }
  return out;
}

/** What an instance stores when its settings become `next`. */
export function instanceOverrides(
  type: string,
  global: RawSettings | undefined,
  next: RawSettings,
): RawSettings {
  if (!getWidget(type)) return next;
  return diffSettings(next, resolveSettings(type, global, {}));
}

/** What settings.json stores when a type's global defaults become `next`. */
export function globalOverrides(type: string, next: RawSettings): RawSettings {
  if (!getWidget(type)) return next;
  return diffSettings(next, resolveSettings(type, undefined, {}));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every((k) =>
    sameValue(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
    ),
  );
}
