# Plan: Widget Shell

> Status: **done** — phases 0–8 built on `refactor/widgets`. See [Implementation notes](#implementation-notes) for how each phase was built and where it differs from this plan.
> Related: [02-widget-container-design.md](./02-widget-container-design.md)

## Goal

Turn the app into **weeggi**: a **shell** that hosts N **tabs**, each holding N
independent **widgets** arranged on a **dashboard grid**. Timer and Drafts are
the first built-in widgets; third-party widgets can be dropped into the config
folder.

The shell provides:

- **Tabs** — named pages; the tab bar scrolls horizontally when tabs overflow.
- **Dashboard grid** — each tab places widgets on a responsive grid; the grid scrolls vertically.
- **Drag and drop + resize** — by mouse and by keyboard.
- **Persistence** — `layout.json` is owned by the app and saved on every change.
- **Third-party widgets** — loaded at runtime from `~/.config/weeggi/widgets/`.

## Decisions

| Topic | Decision |
|---|---|
| Name | Project, package, binary (`weeggi` / `weeggi.exe`), config folder and repo are renamed to **weeggi**. |
| Layout model | Each tab is a **dashboard grid** (Grafana style), not a split tree. |
| Grid row | 1 grid row = 1 terminal row. |
| Columns | Responsive breakpoints (below). Column width = terminal width / columns; the remainder goes to the last column. |
| Collisions | Widgets below are pushed down; everything floats up (no holes). |
| Scroll | Tab bar scrolls horizontally; the tab's grid scrolls vertically. Widgets that consume scroll (editor) keep the wheel while hovered. |
| `layout.json` | App-owned, written on every change (debounced), has `version`. Hand edits are still accepted and validated with path-precise errors. |
| Widget ids | Random (`w_k3f9a`), generated once, persisted, never derived from position. Missing ids in a hand-written file are generated on load and written back. |
| Widget types | `timer` and `drafts`; type names are permanent. |
| Widget state | Each widget owns its state. Each drafts widget has its own folder. |
| CLI timer flags | `-p/-s/-l/-i` are the defaults for every timer that does not set its own values. |
| Hidden tabs | Stay mounted: timers keep running, editors keep unsaved text. |
| Audio | Per widget. A finished timer shows which one in its topbar title. |
| Removed data | Removing a widget or closing a tab moves widget data to `~/.config/weeggi/trash/<id>/`. Nothing empties the trash automatically. |

## Starting point (phase 0)

Phase 0 built widgets, scoped focus and per-widget size on a split-tree
layout. Phases 3–8 replaced the split tree with the grid model below; the
path-precise validation (`$.tabs[0].widgets[1].settings.pomodoro`) stayed.

## Target architecture

```
src/
  index.tsx               # boot: migrate config, parse CLI, load layout, render <Shell/>
  shell/
    Shell.tsx             # tab bar + active tab body (all tabs mounted)
    TabBar.tsx            # horizontally scrolling tabs, add/rename/close
    TabGrid.tsx           # <scrollbox scrollY> + grid placement for one tab
    WidgetSlot.tsx        # mounts one widget instance in <WidgetContainer>
    grid/
      breakpoints.ts      # width -> columns
      engine.ts           # place, move, resize, compact (float up), push down
      derive.ts           # generate a breakpoint layout from the nearest wider one
    dnd/
      DragContext.tsx     # drag/resize state: source, pointer, target cells
      GhostOutline.tsx    # outline of the cells the widget will occupy
    layout/
      layoutStore.ts      # reducer: tabs, widgets, per-breakpoint placements
      layoutService.ts    # read/validate/write layout.json, versioned
      parse.ts            # validation with path-precise errors
    focus/
      FocusContext.tsx
    plugins/
      loader.ts           # third-party widget loading (phase 8)
  widgets/
    registry.ts           # built-in + loaded third-party WidgetDefinitions
    timer/
    drafts/
  ui/                     # design system (plan 02)
  migrate.ts              # ~/.config/pomodoro -> ~/.config/weeggi
```

Rule: **`shell/` never imports from `widgets/<name>/`** except through
`widgets/registry.ts`. **Widgets never import from each other**, only from `ui/`
and the widget SDK types.

## The widget contract

```ts
export type WidgetDefinition<TSettings = unknown> = {
  apiVersion: 1;
  type: string;                 // stable id stored in layout.json ("timer")
  title: string;                // default topbar title
  defaultSettings: TSettings;
  minW: number;                 // terminal characters; converted to columns per breakpoint
  minH: number;                 // rows
  defaultW: number;             // grid columns at 12 columns
  defaultH: number;             // rows
  allowMultiple?: boolean;
  Component: (props: WidgetProps<TSettings>) => ReactNode;
};

export type WidgetProps<TSettings> = {
  instanceId: string;
  settings: TSettings;
  updateSettings: (next: TSettings) => void;   // persisted by the shell
  isFocused: boolean;
  size: { width: number; height: number };     // container size in cells
  setTitle: (title: string) => void;           // e.g. "Study — break"
  setActions: (actions: WidgetAction[]) => void;
};
```

Built-in sizes:

| Widget | minW (chars) | minH | default |
|---|---|---|---|
| `timer` | 20 (switches to the small font below 43) | 6 | 6 × 15 |
| `drafts` | 40 | 8 | 12 × 20 |

Starting values; tune them in phase 3.

### Shell services given to widgets (hooks)

- `useWidgetKeyboard(handler)` — fires only when the widget is focused.
- `useWidgetModal()` — a modal owned by the instance, rendered by the shell above everything.
- `useWidgetStorage()` — the folder `~/.config/weeggi/widgets/<type>/<instanceId>/`.
- `useWidgetSize()` — container size for breakpoints inside the widget.

## Grid

### Breakpoints

| Terminal width | Columns |
|---|---|
| ≥ 160 | 12 |
| ≥ 120 | 8 |
| ≥ 80 | 6 |
| ≥ 50 | 4 |
| < 50 | 1 (stacked, full width, reading order) |

- Each tab stores **one layout per breakpoint**. A breakpoint never edited is
  **derived** from the nearest wider saved layout: scale `x/w` to the column
  count, clamp `w` to the widget's `minW` in columns, then compact.
- The first move or resize at a breakpoint saves a layout for that breakpoint.
- Adding, removing, or moving a widget to another tab applies to **every**
  breakpoint layout of the tab (new widgets go into the first free spot).
  Moving and resizing inside a tab only touch the current breakpoint.

### Placement rules

- A widget is `{ x, y, w, h }` in grid cells; `w ≥ minW` (in columns at that breakpoint), `h ≥ minH`.
- Dropping or resizing onto other widgets pushes them down.
- After every change the layout is compacted: each widget floats up as far as it can.
- The grid scrolls vertically when it is taller than the terminal: mouse wheel
  (unless over a widget that consumes scroll), `PgUp/PgDn`, and focusing a widget scrolls it into view.

## Layout persistence

`~/.config/weeggi/layout.json`:

```json
{
  "version": 1,
  "activeTab": "t_focus",
  "tabs": [
    {
      "id": "t_focus",
      "name": "Focus",
      "widgets": [
        { "id": "w_k3f9a", "type": "timer", "settings": { "title": "Focus" } },
        { "id": "w_p01xz", "type": "drafts", "settings": { "file": "notes.md" } }
      ],
      "layouts": {
        "12": [
          { "id": "w_k3f9a", "x": 0, "y": 0, "w": 6, "h": 15 },
          { "id": "w_p01xz", "x": 6, "y": 0, "w": 6, "h": 20 }
        ]
      }
    }
  ]
}
```

- Missing file → default layout: one tab with a timer above a drafts widget.
- Unknown `type` or unsupported `apiVersion` → keep the entry, render a "widget not available" placeholder, never drop user data.
- `version` drives migrations.
- Writes are debounced.

## Tabs

- Tab bar is one row and scrolls horizontally when tabs overflow.
- Hidden tabs stay mounted.
- Closing a tab asks for confirmation (listing its widgets), then moves widget data to the trash. The last tab cannot be closed.

## Drag and drop and resize

Terminal mouse events: `onMouseDown`, `onMouseDrag`, `onMouseDragEnd`, `onMouseDrop`, `onMouseUp`.

1. **Drag handle** = the widget topbar. Dragging starts after the pointer moves ≥1 cell, so topbar buttons still work.
2. While dragging, a **ghost outline** shows the target cells and other widgets reflow live.
3. Dropping on a **tab label** moves the widget to the bottom of that tab (all breakpoints).
4. Near the top/bottom of the grid, auto-scroll.
5. `Esc` cancels.
6. **Resize** by dragging the bottom-right corner cell; snaps to whole cells, never below min size.

Keyboard (built first; both paths call the same `moveWidget` / `resizeWidget` actions):

| Keys | Action |
|---|---|
| `Ctrl+arrows` | Move the focused widget one cell |
| `Ctrl+Shift+arrows` | Resize the focused widget |

Some terminals do not distinguish `Ctrl+Shift+arrows`, so resize is also available from the widget's `≡` menu.

## Keymap

| Keys | Action |
|---|---|
| `Alt+1..9`, `Alt+[` / `Alt+]` | Go to tab N / previous / next tab |
| `Ctrl+T` | New tab |
| `Alt+N` / `Alt+P` | Focus next / previous widget |
| `Ctrl+arrows` | Move focused widget |
| `Ctrl+Shift+arrows` | Resize focused widget |
| `Ctrl+N` | Add widget (picker) |
| `PgUp` / `PgDn` | Scroll the grid |
| `Space` | Pause / resume the focused timer |

Rule: shell navigation uses `Alt`, widget arrangement uses `Ctrl`.

## Rename and data migration

On first run as `weeggi`, if `~/.config/weeggi` does not exist and
`~/.config/pomodoro` does:

1. Move `~/.config/pomodoro` to `~/.config/weeggi` (before anything reads the folder, `-e` included).
2. Once the layout is loaded, move the old `drafts/` into the first drafts widget's folder (`widgets/drafts/<id>/`). If the layout has no drafts widget, wait for a run that has one. A file whose name already exists in the widget folder stays in `drafts/`.
3. Print a one-line notice for each step that ran (before the renderer starts, so it stays visible after exit).

No marker file is needed: step 1 only runs while `~/.config/weeggi` does not exist, and step 2 only while `drafts/` exists.

Until phase 3 makes ids random and persisted, ids are still generated from the position when a layout omits them. The presets use fixed ids (`w_timer`, `w_drafts`), and the README tells users to give drafts widgets an `id` in hand-written layouts.

## Exporting drafts

`weeggi -e <file>` searches every drafts widget folder:

- one match → copy it to the current directory;
- several → list them (`found in w_k3f9a (Focus tab) and w_p01xz (Study tab), use -e w_k3f9a/notes.md`);
- `-e <id>/<file>` selects one explicitly.

## Third-party widgets

- **Install:** drop a file or folder into `~/.config/weeggi/widgets/`. No registry or installer for now.
- **Authoring:** plain `.tsx`/`.ts`/`.js` exporting a `WidgetDefinition` with `apiVersion: 1`. Imports of `react`, `react/jsx-runtime`, `react/jsx-dev-runtime` and `@opentui/react` (+ its jsx runtimes) resolve to the host's instances. A factory form `export default (sdk) => definition` is also accepted.
- **Loading:** before importing widgets the host registers `Bun.plugin` virtual modules (`build.module(name, () => ({ exports, loader: "object" }))`) built from its own imports, then `await import(pathToFileURL(file).href)`. Verified on Bun 1.4.5 inside a `bun build --compile` binary: `.tsx` transpiles, and the widget gets the same `React` object as the host. The `onResolve`/`onLoad` virtual-namespace form does **not** resolve bare names, so it is not used.
- **Trust:** widgets run in-process with full permissions, like editor extensions. The README warns "only install widgets you trust" and the app lists loaded third-party widgets at startup.
- **Versioning:** unknown `apiVersion` → placeholder, not a crash.
- **Bun is pinned** (`packageManager`/`engines`), and CI compiles the binary and loads a sample third-party widget, checking it shares the host's React.

## Implementation phases

Each phase is shippable and keeps the app working.

0. **Widgets, focus, per-widget size** — done (split-tree layout, `--layout`, presets).
1. **Rename + migration** — `weeggi` everywhere; move `~/.config/pomodoro`; per-widget drafts folders; `-e` search.
2. **Design system** — plan 02.
3. **Grid** — app-owned `layout.json` with `version` and random ids; grid engine (push down, float up); breakpoints with per-breakpoint layouts; vertical scroll. Replaces the split tree.
4. **Tabs** — horizontally scrolling tab bar; hidden tabs stay mounted; tab keys.
5. **Keyboard move/resize** — `moveWidget`, `resizeWidget`, `Ctrl(+Shift)+arrows`.
6. **Mouse drag and resize** — ghost outline, live reflow, drop on tab label, auto-scroll, corner resize.
7. **Add / remove** — picker (`Ctrl+N`), `×` with trash, tab close with confirmation.
8. **Third-party widgets** — loader, `apiVersion`, pinned Bun, sample widget check in CI.

## Done when

- The app is `weeggi`; old `~/.config/pomodoro` data is migrated without loss.
- Timer and Drafts live under `src/widgets/` and the shell imports them only through the registry.
- A user can create tabs, add/remove widgets, move and resize them by keyboard and mouse, and the layout (per breakpoint) survives a restart.
- Resizing the terminal across breakpoints changes the column count and keeps each breakpoint's own arrangement.
- Two timers run side by side with different settings; two drafts widgets have separate folders.
- Keys typed into one widget never trigger another widget.
- A third-party `.tsx` widget dropped into the widgets folder loads in the compiled binary.

## Implementation notes

### Phase 3 — grid

- `src/shell/grid/engine.ts`: pure functions. Widgets are placed in reading
  order (y, then x), each floating up as high as it fits below the ones
  placed before it, so there are never holes and a dropped widget pushes the
  others down. A moved widget joins that order at its target row; a tie
  rule decides whether it goes before or after a widget on the same row
  (moving down swaps with the widget below). Tests in `tests/engine.test.ts`.
- `src/shell/grid/breakpoints.ts`: width → columns, column width, `minW`
  (characters) → columns.
- `src/shell/layout/`: `types.ts` (layout.json v1), `parse.ts` (path-precise
  validation, ids generated and written back), `legacy.ts` (converts the
  old split tree, keeping its position ids so drafts folders still match),
  `resolve.ts` (placements at a breakpoint: saved, else derived from the
  nearest wider saved layout, clamped to minimum sizes), `store.tsx`
  (reducer + debounced atomic save, flushed on exit), `presets.ts`.
- Widgets follow the contract above (`src/widgets/types.ts`); built-ins live
  in `src/widgets/timer/` and `src/widgets/drafts/` and register in
  `src/widgets/registry.ts`. Settings are validated by the widget's
  `parseSettings`.
- Default sizes after tuning: timer 6×12 (a full timer is 11 rows + gap),
  drafts 12×20. The default layout keeps the fixed ids `w_timer` and
  `w_drafts` so drafts migrated in phase 1 stay visible.
- Collapsed widgets take 2 rows (topbar + gap) for display only; their saved
  height is kept.
- `--layout <file>` reads and saves that file; presets are not saved.

### Phase 4 — tabs

- `src/shell/TabBar.tsx`: one row; scrolls sideways by an offset (wheel, or
  automatically to keep the active tab visible) with `◂` / `▸` edge marks.
  Clicking the active tab renames it; `+` adds one.
- Tab keys: `Alt+1..9`, `Alt+[` / `Alt+]`, plus `Ctrl+PgUp` / `Ctrl+PgDn`
  because some terminals send `Alt+[` as the start of an escape sequence.
- Focus is remembered per tab (`FocusProvider` keyed by tab id).
- `src/ui/modalHost.tsx`: one dialog above the whole shell
  (`useShellModal()`, the plan's `useWidgetModal`). While it is open no widget
  is focused, so widget keys and shell shortcuts are off; `Esc` closes it.
  The drafts dialogs use it, which completes that item of plan 02.
- `-e` names the tab of each match when a draft is ambiguous.

### Phase 5 — keyboard move/resize

- `src/shell/arrange.tsx`: `moveWidget`, `resizeWidget`, `placeWidget`
  (used by the keyboard, the ≡ menu and, in phase 6, the mouse). They read
  the latest layout through a ref and save a layout for the current
  breakpoint only.
- `Ctrl+←/→` shift one column; `Ctrl+↑/↓` swap with the nearest widget
  above/below that shares a column (a one-row move would just float back).
  `Ctrl+Shift+arrows` resize by one column / row within the minimum size.
  The shell calls `preventDefault`, so a focused editor does not also get
  the arrow.
- `≡` topbar action (`src/shell/dialogs/WidgetMenuDialog.tsx`): size and
  move buttons, "To tab", and (phase 7) Remove. It shows the live size.
- Moving a widget to another tab mounts it again there, so its in-memory
  state (a running countdown) starts over; settings and files are kept.

### Phase 6 — mouse drag and resize

- `src/shell/dnd/`: `DragContext.tsx` (drag state, drop tab, `Esc`),
  `useGridDrag.ts` (press → drag after 1 cell → preview → save on release),
  `GhostOutline.tsx` (four `dragIndicator` corners).
- OpenTUI sends a drag to the renderable under the pointer when the drag
  starts. Dragging down off a 1-row topbar lands on the body or another
  widget at once, so the topbar never sees the drag. The topbar or corner
  only registers itself on mouse-down; the shell's root box catches every
  drag and the release and passes them on.
- While dragging, the tab is drawn from the preview placements, so the other
  widgets reflow live; the dragged widget's body is dimmed (an overlay with
  alpha). Hovering a tab label highlights it as the drop target; releasing
  there runs `moveWidgetToTab`.
- Auto-scroll: a drag on the first or last visible row scrolls the grid by one row.
- The resize corner is the `▗` cell from plan 02, shown on hover and focus.

### Phase 7 — add / remove, trash, close tabs

- `src/shell/commands.tsx` (`useShellCommands`): `openPicker`, `addWidget`,
  `removeWidget`, `closeTab`. Removing asks first, unmounts the widget, then
  (300 ms later, after any pending debounced save) moves its data folder
  with `src/services/trash.ts`.
- Trash layout: `trash/<id>/` holds the widget's files and
  `.weeggi-widget.json` (type, settings, tab, removedAt), so a widget can be
  restored by hand. A reused id gets `<id>-2`.
- Picker: `src/shell/dialogs/AddWidgetDialog.tsx`, an OpenTUI `select` over
  `listWidgets()`; types with `allowMultiple: false` already in the layout
  are left out. The options are computed once (a new array resets the
  select's highlight).
- `×` is the last topbar action, after `≡`; the active tab label shows `×`
  when there is more than one tab. `+ Widget` sits next to `+ Tab`.
- Empty tabs show a hint.

### Phase 8 — third-party widgets

- `src/shell/plugins/loader.ts`: finds `*.tsx/.ts/.jsx/.js/.mjs` files and
  folders with an `index.*` in `~/.config/weeggi/widgets/` (per-instance
  data folders have no index file and are skipped), imports each one,
  accepts `export default definition`, `export const widget` or a factory
  `(sdk) => definition`, validates it, fills optional sizes, and registers
  it. Loading runs before layout.json is parsed. A bad module is reported,
  never fatal; an unsupported `apiVersion` marks the type unavailable, so
  its widgets show the placeholder with the reason.
- Host modules use `Bun.plugin` + `build.module(name)` (`react`, JSX
  runtimes, `@opentui/core`, `@opentui/react`, `weeggi`). OpenTUI's
  `runtime-plugin-support` installer was tried first. It rewrites only
  imports written in the source, so the JSX runtime import that Bun adds
  when it compiles a `.tsx` file went to a separately installed React
  (Bun auto-install) and failed.
- SDK: `src/sdk.ts` (the `weeggi` module; `tsconfig.json` maps it for
  authors in this repo). It adds `useWidgetStorage()`
  (`src/widgets/instance.ts`), `useWidgetKeyboard()` and `useWidgetFocused()`.
- At startup a dialog in the app (`WidgetWarningDialog`) lists the loaded
  widgets with the trust warning, and each
  failure. `weeggi --check-widgets` prints the report and exits 1 on any
  failure. A module that exports `hostReact` is also checked for sharing the
  host's React.
- Bun pinned to 1.4.5 (`packageManager`, `engines`, both workflows).
  `.github/workflows/check.yml` type-checks, tests, compiles, copies
  `examples/widgets/clock.tsx` into a fresh home and requires
  `--check-widgets` to report it as loaded and sharing the host's React
  (Ubuntu and Windows). Verified locally on Windows with the compiled
  `weeggi.exe`.
- Audio is optional now (no device → silent), so the binary also starts on
  CI machines.

### After phase 8: arrange mode and widget settings

- Arranging moved out of the widgets into **arrange mode**: the tab bar's
  `Arrange` button (`Done` while on), `Ctrl+L`, `Esc` to leave
  (`useArrangeMode()` in `src/shell/arrange.tsx`). Only in arrange mode do
  the topbar drag, the resize trim border (left, right, bottom and the
  bottom corners, `│ ─ ╰ ╯`; it replaced the `▗` corner), `Ctrl+(Shift+)arrows`, the layout
  menu `◫` (the former `≡` menu) and `×` remove work; the grip `⣿` shows
  only then. Outside it `Ctrl+←/→` reach the widget again (word jumps in the
  drafts editor).
- `≡` now opens the widget's **own settings**: the optional
  `WidgetDefinition.Settings` dialog (`WidgetSettingsProps`: `instanceId`,
  `settings`, `save(next)`, `close()`), saved to `layout.json` through
  `updateSettings`. Timer: title, durations, long-break interval
  (`TimerSettingsDialog.tsx`; the countdown reads the latest durations, a
  stopped untouched timer shows them at once). Drafts: open draft and the new
  `showList` setting (`DraftsSettingsDialog.tsx`). The SDK exports
  `TextField` and `useFormFocus` for third-party settings dialogs.
- Keyboard moves pin the focus to the moved widget (before, an unchosen focus
  followed reading order and jumped to the other widget).
- Drafts `folder` setting: a drafts widget can show any folder (absolute or
  `~`), chosen in its settings dialog. `draftService(id, folder)` lists only
  visible files with an extension there and never creates the folder; the
  widget remounts its drafts on a new folder; `weeggi -e` also searches the
  chosen folders (from layout.json, each folder once). The trash still moves
  only the widget's own folder.
