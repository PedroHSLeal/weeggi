import { CliError } from "../../models/error";
import { getWidget } from "../../widgets/registry";
import {
  instanceOverrides,
  resolveSettings,
  type WidgetDefaults,
} from "../../widgets/settings";
import { isColumns, type Columns } from "../grid/breakpoints";
import type { Placement } from "../grid/engine";
import { ID_PATTERN, randomId } from "./ids";
import { convertSplitTree, isSplitTree } from "./legacy";
import {
  LAYOUT_VERSION,
  type LayoutFile,
  type Tab,
  type WidgetInstance,
} from "./types";

type RawObject = Record<string, unknown>;

export type ParsedLayout = {
  layout: LayoutFile;
  /**
   * The file must be written back: ids were generated or an old format was
   * converted.
   */
  changed: boolean;
  /** One-line messages about what was changed. */
  notices: string[];
};

/**
 * Validates a raw (JSON) layout.json and turns it into a `LayoutFile`.
 * Throws a `CliError` naming the offending field, e.g.
 * `$.tabs[0].widgets[1].settings.pomodoro must be a positive integer`.
 *
 * Widgets of an unknown type are kept as they are (shown as "not available")
 * so a missing third-party widget never loses its data.
 *
 * A widget's settings are validated over the global `defaults` of its type
 * and only the fields that differ from them are kept (widgets/settings.ts).
 */
export function parseLayoutFile(
  raw: unknown,
  defaults: WidgetDefaults = {},
): ParsedLayout {
  const notices: string[] = [];
  let changed = false;

  if (isSplitTree(raw)) {
    raw = convertSplitTree(raw);
    changed = true;
    notices.push("converted layout.json to the new grid format");
  }

  if (!isObject(raw)) throw new CliError("$ must be an object");

  if (raw.version !== LAYOUT_VERSION) {
    if (typeof raw.version === "number" && raw.version > LAYOUT_VERSION) {
      throw new CliError(
        `$.version is ${raw.version}: this layout was written by a newer weeggi`,
      );
    }
    throw new CliError(
      `$.version must be ${LAYOUT_VERSION}, got ${JSON.stringify(raw.version)}`,
    );
  }

  if (!Array.isArray(raw.tabs) || raw.tabs.length === 0) {
    throw new CliError("$.tabs must be a non-empty array");
  }

  const ctx: IdContext = {
    taken: new Set(),
    used: new Set(),
    generated: 0,
    defaults,
  };
  // Collect the ids written in the file first, so generated ones never clash.
  collectIds(raw.tabs, ctx.taken);

  const tabs = raw.tabs.map((tab, i) => parseTab(tab, `$.tabs[${i}]`, i, ctx));

  if (ctx.generated > 0) {
    changed = true;
    notices.push(`gave ${ctx.generated} widget(s) or tab(s) an id`);
  }

  let activeTab = tabs[0]!.id;
  if (raw.activeTab !== undefined) {
    if (typeof raw.activeTab !== "string") {
      throw new CliError("$.activeTab must be a string");
    }
    if (tabs.some((t) => t.id === raw.activeTab)) activeTab = raw.activeTab;
  }

  return {
    layout: { version: LAYOUT_VERSION, activeTab, tabs },
    changed,
    notices,
  };
}

function collectIds(tabs: unknown[], ids: Set<string>) {
  for (const tab of tabs) {
    if (!isObject(tab)) continue;
    if (typeof tab.id === "string") ids.add(tab.id);
    if (!Array.isArray(tab.widgets)) continue;
    for (const widget of tab.widgets) {
      if (isObject(widget) && typeof widget.id === "string") ids.add(widget.id);
    }
  }
}

type IdContext = {
  /** Every id in the file plus the generated ones. */
  taken: Set<string>;
  /** Ids parsed so far, to report duplicates. */
  used: Set<string>;
  generated: number;
  /** Global settings per widget type. */
  defaults: WidgetDefaults;
};

function parseTab(
  raw: unknown,
  path: string,
  index: number,
  ctx: IdContext,
): Tab {
  if (!isObject(raw)) throw new CliError(`${path} must be an object`);

  const id = parseId(raw.id, `${path}.id`, "t", ctx);

  const name =
    optionalString(raw.name, `${path}.name`)?.trim() || `Tab ${index + 1}`;

  if (raw.widgets !== undefined && !Array.isArray(raw.widgets)) {
    throw new CliError(`${path}.widgets must be an array`);
  }
  const widgets = ((raw.widgets as unknown[] | undefined) ?? []).map((w, i) =>
    parseWidget(w, `${path}.widgets[${i}]`, ctx),
  );

  const layouts = parseLayouts(raw.layouts, `${path}.layouts`, widgets);

  return { id, name, widgets, layouts };
}

/** Ids are unique in the whole file; a missing one is generated. */
function parseId(
  raw: unknown,
  path: string,
  prefix: "w" | "t",
  ctx: IdContext,
): string {
  if (raw === undefined) {
    ctx.generated++;
    return randomId(prefix, ctx.taken);
  }
  if (typeof raw !== "string") throw new CliError(`${path} must be a string`);
  if (!ID_PATTERN.test(raw)) {
    throw new CliError(
      `${path} may only contain letters, digits, "_", "-" and inner dots, got "${raw}"`,
    );
  }

  if (ctx.used.has(raw)) {
    throw new CliError(`${path} "${raw}" is used more than once`);
  }
  ctx.used.add(raw);
  return raw;
}

function parseWidget(
  raw: unknown,
  path: string,
  ctx: IdContext,
): WidgetInstance {
  if (!isObject(raw)) throw new CliError(`${path} must be an object`);

  const id = parseId(raw.id, `${path}.id`, "w", ctx);

  if (typeof raw.type !== "string" || raw.type === "") {
    throw new CliError(`${path}.type must be a widget type like "timer"`);
  }

  const rawSettings = raw.settings ?? {};
  if (!isObject(rawSettings)) {
    throw new CliError(`${path}.settings must be an object`);
  }

  if (raw.collapsed !== undefined && typeof raw.collapsed !== "boolean") {
    throw new CliError(`${path}.collapsed must be true or false`);
  }

  const global = ctx.defaults[raw.type];
  // An unknown type keeps its settings untouched (resolveSettings merges).
  const resolved = !getWidget(raw.type)
    ? null
    : resolveSettings(raw.type, global, rawSettings, `${path}.settings`);
  const settings = resolved
    ? instanceOverrides(raw.type, global, resolved)
    : rawSettings;

  return {
    id,
    type: raw.type,
    settings,
    ...(raw.collapsed ? { collapsed: true } : {}),
  };
}

function parseLayouts(
  raw: unknown,
  path: string,
  widgets: WidgetInstance[],
): Tab["layouts"] {
  if (raw === undefined) return {};
  if (!isObject(raw)) throw new CliError(`${path} must be an object`);

  const widgetIds = new Set(widgets.map((w) => w.id));
  const layouts: Tab["layouts"] = {};

  for (const [key, list] of Object.entries(raw)) {
    const columns = Number(key);
    if (!isColumns(columns)) {
      throw new CliError(
        `${path} keys must be column counts (12, 8, 6, 4, 1), got "${key}"`,
      );
    }
    if (!Array.isArray(list)) {
      throw new CliError(`${path}["${key}"] must be an array`);
    }

    const seen = new Set<string>();
    layouts[columns] = list.map((item, i) => {
      const placement = parsePlacement(
        item,
        `${path}["${key}"][${i}]`,
        columns,
        widgetIds,
      );
      if (seen.has(placement.id)) {
        throw new CliError(
          `${path}["${key}"][${i}].id "${placement.id}" is placed twice`,
        );
      }
      seen.add(placement.id);
      return placement;
    });
  }

  return layouts;
}

function parsePlacement(
  raw: unknown,
  path: string,
  columns: Columns,
  widgetIds: Set<string>,
): Placement {
  if (!isObject(raw)) throw new CliError(`${path} must be an object`);

  if (typeof raw.id !== "string" || !widgetIds.has(raw.id)) {
    throw new CliError(
      `${path}.id must be the id of a widget on this tab, got ${JSON.stringify(raw.id)}`,
    );
  }

  const int = (key: "x" | "y" | "w" | "h", min: number) => {
    const value = raw[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
      throw new CliError(
        `${path}.${key} must be an integer ≥ ${min}, got ${JSON.stringify(value)}`,
      );
    }
    return value;
  };

  const placement = {
    id: raw.id,
    x: int("x", 0),
    y: int("y", 0),
    w: int("w", 1),
    h: int("h", 1),
  };

  if (placement.x + placement.w > columns) {
    throw new CliError(
      `${path} does not fit in ${columns} columns (x + w = ${placement.x + placement.w})`,
    );
  }

  return placement;
}

function optionalString(raw: unknown, path: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw new CliError(`${path} must be a string`);
  return raw;
}

function isObject(value: unknown): value is RawObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
