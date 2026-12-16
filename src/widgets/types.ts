import type { ReactNode } from "react";
import type { WidgetAction, WidgetSize } from "../ui/WidgetContainer";

export type { WidgetAction, WidgetSize };

/** Settings as stored in layout.json: a plain JSON object. */
export type RawSettings = Record<string, unknown>;

/**
 * Props the shell passes to every widget (plan 01, "The widget contract").
 * Widgets may also use the hooks (`useWidgetSize`, `useWidgetTopbar`,
 * `useWidgetKeyboard`, ...) instead of `size`, `setTitle` and `setActions`.
 */
export type WidgetProps<TSettings = RawSettings> = {
  instanceId: string;
  settings: TSettings;
  /** Persisted by the shell in layout.json. */
  updateSettings: (next: TSettings) => void;
  isFocused: boolean;
  /** Content size in cells (inside the body padding). */
  size: WidgetSize;
  setTitle: (title: string | undefined) => void;
  setActions: (actions: WidgetAction[]) => void;
};

/** Props of a widget's settings dialog (the `≡` topbar action). */
export type WidgetSettingsProps<TSettings = RawSettings> = {
  /** The widget being edited; "" when `scope` is "global". */
  instanceId: string;
  /**
   * "instance": one widget's settings (its `≡`). "global": the defaults of
   * every widget of this type (the shell's "Widget defaults" dialog); hide
   * what only makes sense for one widget. Older weeggi builds leave it out.
   */
  scope?: "instance" | "global";
  /** The current settings, global defaults filled in. */
  settings: TSettings;
  /**
   * Saves the settings and closes. Only the fields that differ from the
   * layer below are stored (layout.json for a widget, settings.json for the
   * global defaults).
   */
  save: (next: TSettings) => void;
  /** Closes without saving. */
  close: () => void;
};

export type WidgetDefinition<TSettings = any> = {
  /** Only 1 exists; anything else is shown as "not available". */
  apiVersion: 1;
  /** Stable id stored in layout.json ("timer"). Never rename it. */
  type: string;
  /** Default topbar title, also shown in the widget picker. */
  title: string;
  /** One line for the widget picker. */
  description?: string;
  defaultSettings: TSettings;
  /** Minimum width in terminal characters (converted to columns). */
  minW: number;
  /** Minimum height in rows (the topbar is one of them). */
  minH: number;
  /** Width in grid columns at 12 columns. */
  defaultW: number;
  /** Height in rows. */
  defaultH: number;
  /** false = at most one per layout. Default true. */
  allowMultiple?: boolean;
  /**
   * Validates settings read from layout.json and fills in defaults. Throw an
   * `Error` naming `path` on invalid input. Without it, the stored settings
   * are shallow-merged over `defaultSettings`.
   */
  parseSettings?: (raw: RawSettings, path: string) => TSettings;
  Component: (props: WidgetProps<TSettings>) => ReactNode;
  /**
   * The widget's settings dialog, opened from `≡` in its topbar. Render a
   * `<Modal>`. Without it the widget has no `≡`.
   */
  Settings?: (props: WidgetSettingsProps<TSettings>) => ReactNode;
};
