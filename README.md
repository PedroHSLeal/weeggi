# weeggi

A terminal app made of widgets: Pomodoro timers and text editors for notes and drafts, all in one place. (Formerly *Pomodoro CLI*.)

![weeggi showcase](./docs/pomodoro-tui-showcase--full.mp4)

## Features

- Pomodoro timer with play, pause, and reset controls
- Short and long breaks
- Configurable timer durations and cycle interval
- Built-in text editor for notes and drafts
- Dashboard grid: place any number of timers and draft editors, with a saved arrangement per terminal width
- Responsive widgets that adapt to the space they get
- Follows your terminal's colour theme, light or dark, and switches with it
- Tabs, drag and drop, and a saved layout
- Third-party widgets: drop a `.tsx` file into the widgets folder
- Automatic local storage for your drafts

## How It Works

weeggi stores everything under:

```text
$HOME/.config/weeggi/
```

If you used the app before the rename, the first run moves `~/.config/pomodoro/` there and puts your old drafts into the first drafts widget, and prints a short notice when it does.

The interface is made of independent **widgets**. Each one has a blue topbar with its name and status (e.g. `● Pomodoro · Short break (paused)`) above a gray body. `≡` in the topbar opens the widget's settings:

1. **Timer** (`timer`) — The countdown and controls to start, pause, and reset it. The topbar shows its title and the current session.
2. **Drafts** (`drafts`) — A simple text editor plus an explorer listing your saved drafts.

You can put as many widgets as you want on the screen (see [Layout](#layout)). Each one has its own state: every timer runs its own countdown, and every drafts widget has its own drafts.

Start the application by running:

```bash
weeggi
```

## Timer Configuration

By default, the timer uses the following configuration:

| Setting | Default |
|---|---:|
| Pomodoro | 15 minutes |
| Short break | 5 minutes |
| Long break | 15 minutes |
| Long-break interval | Every 3 Pomodoros |

After the configured number of Pomodoro sessions, a long break replaces the next short break and the cycle starts again.

You can customize these values with command-line options. They are the defaults for every timer in the layout; a timer can override them in its `settings` (see [Layout](#layout)).

```bash
weeggi --pomodoro 10 --short-break 3 --long-break 6 --interval 7
```

Short-form options are also available:

```bash
weeggi -p 10 -s 3 -l 6 -i 7
```

### Available Options

| Short option | Long option | Description |
|---|---|---|
| `-p` | `--pomodoro` | Pomodoro duration in minutes |
| `-s` | `--short-break` | Short-break duration in minutes |
| `-l` | `--long-break` | Long-break duration in minutes |
| `-i` | `--interval` | Number of Pomodoros before a long break |
| `-e` | `--export` | Copy a draft (`<file>` or `<widget id>/<file>`) to the current working directory and exit |
| | `--layout` | Layout file, or a preset (`default`, `timer`, `drafts`); see [Layout](#layout) |
| | `--check-widgets` | List the [third-party widgets](#third-party-widgets) and whether they load, then exit |

## Tabs

The top row lists the tabs. Each tab has its own dashboard grid of widgets. Tabs you are not looking at keep running: timers keep counting and editors keep their text.

- Click a tab (or press `Alt+1`…`Alt+9`) to show it; `Alt+[` / `Alt+]` go to the previous / next tab.
- `+ Tab` (or `Ctrl+T`) adds a tab.
- Click the active tab again to rename it; click its `×` to close it (asks first; the last tab cannot be closed).
- `×` at the far right of the bar, after `Arrange`, quits weeggi (asks first; `Ctrl+C` quits at once). Everything is saved.
- When the tabs do not fit, the bar scrolls sideways (mouse wheel over it); `◂` / `▸` show that more tabs are hidden.

## Layout

Widgets sit on a **dashboard grid**. Each widget covers a rectangle of grid cells: columns across, terminal rows down (1 grid row = 1 terminal row, including the 1-row gap below each widget). Widgets never overlap and never leave holes: everything floats up as far as it can.

The number of columns depends on the terminal width:

| Terminal width | Columns |
|---|---|
| 160 or more | 12 |
| 120 – 159 | 8 |
| 80 – 119 | 6 |
| 50 – 79 | 4 |
| under 50 | 1 (widgets stacked in reading order) |

Each column count keeps **its own arrangement**. Until you change the arrangement at a column count, it is derived from the nearest wider one. A widget is never made narrower than it needs (a drafts widget needs 40 characters); when the grid is taller than the terminal it scrolls (`PgUp` / `PgDn`, mouse wheel).

Click a widget to make it the active one (lighter topbar, `●`): its keys work, and the mouse wheel over it scrolls only inside it, never the grid. Click the grid outside every widget to leave none active: the wheel then scrolls the grid, wherever the pointer is. Over a widget that is not active, the wheel always scrolls the grid.

### Adding and removing widgets

- **Add:** `+ Widget` in the tab bar or `Ctrl+N` opens the widget list (`↑`/`↓`, `Enter`). The new widget goes into the first free spot of the tab at every column count.
- **Remove:** `×` in the widget's topbar (or Remove in its `◫` menu in arrange mode), after a confirmation.

Removed widgets and the widgets of a closed tab are moved to `~/.config/weeggi/trash/<id>/`: the widget's files (e.g. a drafts widget's drafts) plus `.weeggi-widget.json` with its type, settings and tab. Nothing empties the trash; delete it by hand when you no longer need it. To bring a drafts widget back, add a new drafts widget and copy the files into its folder (`~/.config/weeggi/widgets/drafts/<new id>/`).

### Arranging widgets

Widgets are moved, resized and removed in **arrange mode**, so they never move by accident: click `Arrange` in the tab bar (or press `Ctrl+L`). The button reads `Done` while it is on; click it, press `Ctrl+L` or `Esc` to leave. In arrange mode each topbar shows the grip `⣿` and the layout menu `◫` (in place of `≡`).

Moving or resizing a widget changes the arrangement for the current column count only, and pushes the widgets in the way down.

With the mouse:

- **Move:** drag a widget by its topbar. Corner marks show where it will land and the other widgets make room as you go. Drop it on a tab label to move it to the bottom of that tab. Near the top or bottom edge the grid scrolls. `Esc` cancels the drag.
- **Resize:** in arrange mode each widget has a trim border on its left, right and bottom edges (`│ ─ ╰ ╯`). Drag a side to change the width or height from that side, or a bottom corner to change both. The part under the pointer turns white.

Without the mouse, use the keyboard (see [Keyboard](#keyboard)) or the `◫` menu in the widget's topbar, which also works in terminals that do not pass `Ctrl+Shift+arrows` through. The `◫` menu can also move the widget to another tab (its state, e.g. a running countdown, starts over there).

### Widget settings

`≡` in a widget's topbar opens its settings, saved to `layout.json`:

- **Timer:** title, the focus / short break / long break minutes, and after how many focus sessions the long break comes. An empty field uses the command-line default. A stopped timer shows new durations at once; a running one uses them from its next stage.
- **Drafts:** the folder it shows (any folder, e.g. `~/notes`; empty = its own folder), which draft is open, and whether the list of drafts is shown next to the editor. In a chosen folder the widget lists its files with an extension (not hidden files or sub-folders), and New / Delete create and delete real files there. Removing the widget never touches a chosen folder; only its own folder goes to the trash.

### Widget defaults

`Defaults` in the tab bar (or `Ctrl+G`) sets the settings of every widget of a type at once, e.g. a 50-minute focus for all timers. Pick a type and press `Enter` (or `Edit`) to open its settings dialog; `Reset` goes back to the widget's built-in defaults. Only types with a settings dialog are listed.

A widget uses the defaults for every setting its own `≡` doesn't change. A field set to the same value as the default follows the default from then on. New widgets start with no settings of their own. The defaults are saved to `~/.config/weeggi/settings.json` and apply to every layout, presets included:

```json
{
  "version": 1,
  "widgets": {
    "timer": { "pomodoro": 50, "title": "Focus" },
    "drafts": { "showList": false }
  }
}
```

Each type takes the same fields as its `settings` in `layout.json` (below). A timer's durations still fall back to the command-line options when neither the timer nor the defaults set them.

### layout.json

weeggi saves the layout to `~/.config/weeggi/layout.json` after every change. You can still edit it by hand while weeggi is closed; mistakes are reported with the path of the wrong field, e.g. `$.tabs[0].widgets[1].settings.pomodoro must be a positive integer, got -1`.

```json
{
  "version": 1,
  "activeTab": "t_main",
  "tabs": [
    {
      "id": "t_main",
      "name": "Main",
      "widgets": [
        { "id": "w_k3f9a", "type": "timer", "settings": { "title": "Focus" } },
        { "id": "w_p01xz", "type": "timer", "settings": { "title": "Study", "pomodoro": 50 } },
        { "id": "w_drafts", "type": "drafts", "settings": { "file": "notes.md" } }
      ],
      "layouts": {
        "12": [
          { "id": "w_k3f9a", "x": 0, "y": 0, "w": 6, "h": 12 },
          { "id": "w_p01xz", "x": 6, "y": 0, "w": 6, "h": 12 },
          { "id": "w_drafts", "x": 0, "y": 12, "w": 12, "h": 20 }
        ]
      }
    }
  ]
}
```

| Field | Description |
|---|---|
| `widgets[].id` | Unique id (letters, digits, `_`, `-`, inner dots). Generated and written back when missing. A drafts widget stores its files in a folder named after it, so don't change it |
| `widgets[].type` | `timer`, `drafts`, or a [third-party widget](#third-party-widgets). A widget whose type is not installed is kept and shown as "Widget not available" |
| `widgets[].settings` | Widget options (below); only the ones that differ from the [widget defaults](#widget-defaults) |
| `widgets[].collapsed` | `true` when collapsed to its topbar |
| `layouts` | Arrangement per column count (`"12"`, `"8"`, `"6"`, `"4"`, `"1"`): `x`, `w` in columns, `y`, `h` in rows. Widgets missing from a layout are placed in the first free spot |

Widget settings:

| Widget | Setting | Description |
|---|---|---|
| `timer` | `title` | Name shown in the topbar (default `Timer`) |
| `timer` | `pomodoro`, `shortBreak`, `longBreak`, `longBreakInterval` | Override the command-line defaults for this timer |
| `drafts` | `file` | Draft opened on start (the last one you opened is remembered) |
| `drafts` | `folder` | Folder whose files it shows: an absolute path or one starting with `~` (default: its own folder) |
| `drafts` | `showList` | `false` hides the list of drafts next to the editor |

A full timer (topbar, countdown and buttons) needs 12 rows. Each drafts widget has its own drafts, stored in `~/.config/weeggi/widgets/drafts/<id>/`, unless its `folder` setting points elsewhere.

A `layout.json` in the old split-tree format (`"split"` / `"children"`) is converted on the first run, keeping widget ids so drafts stay where they are.

### `--layout`

| Value | Effect |
|---|---|
| a file path | Use that file instead of `~/.config/weeggi/layout.json` (changes are saved to it) |
| `default` | A timer above a drafts widget (also used when there is no `layout.json`) |
| `timer`, `drafts` | Only that widget |

The presets are not saved: changes made while using one are lost on exit.

## Third-party widgets

> **Only install widgets you trust.** A widget runs inside weeggi with the same access to your computer as weeggi itself (files, network, everything), like an editor extension. When weeggi starts, a dialog lists the widgets it loaded and the ones that failed (Enter or Esc closes it).

### Installing

Drop the widget into `~/.config/weeggi/widgets/`: either one file (`clock.tsx`, `.ts`, `.jsx`, `.js`) or a folder with an `index.tsx` (or `index.ts`, ...). Restart weeggi and add it with `Ctrl+N`. There is no installer or registry.

Check what loads with:

```bash
weeggi --check-widgets
```

A widget that fails to load, or that needs a newer widget API, is reported and shown as "Widget not available"; its entries in `layout.json` are kept.

### Example widgets

| File | What it does |
|---|---|
| [`examples/widgets/clock.tsx`](./examples/widgets/clock.tsx) | The current time, optionally in another time zone |
| [`examples/widgets/lofi-radio.tsx`](./examples/widgets/lofi-radio.tsx) | Lofi internet radio (MP3 streams). It switches station at once and keeps only about 1.5 s of audio in memory; nothing is saved to disk. `Space` plays or stops, `←`/`→` change station, `1`–`9` jump to a station, `+`/`-` set the volume. Stations and volume are edited in `≡`. **Network:** it connects only to the station URLs, and only while playing. Needs weeggi built with `@opentui/core` 0.4.4 or newer |
| [`examples/widgets/terminal.tsx`](./examples/widgets/terminal.tsx) | A real terminal in a widget: your shell (or any command) in a pseudo-terminal, with colours, full-screen programs, mouse and scrollback. While it is active every key goes to the shell, including `Ctrl+C`, `Ctrl+T`, `Ctrl+N` and `Ctrl+L`; weeggi's `Alt` shortcuts still work (`Alt+N`/`Alt+P` leave it) and `PgUp`/`PgDn` scroll the grid. In `≡` you set the title, the command, the start folder, a command to run at start, and whether it restarts on exit. **Runs** the configured program with weeggi's permissions. Needs weeggi built with `@opentui/core` 0.9 or newer |
| [`examples/widgets/mfp-player/`](./examples/widgets/mfp-player/) | Plays [musicforprogramming.net](https://musicforprogramming.net) episodes, or an endless remix of them (the mfp.eternal engine). A folder widget: copy the whole folder. `Space` plays or pauses, `n`/`p` next / previous, `e` switches between remix and episode, `t` shows the tracklist, `s` cycles the preset, `d` toggles downloads, `+`/`-` set the volume. In `≡` you set the mfp-eternal folder it reads its catalogue and engine from, the preset, the volume and the `ffmpeg` / `ffplay` commands. **Needs** `ffmpeg` and `ffplay` and a local mfp-eternal folder. **Runs** that folder's remix scripts inside weeggi. **Network:** it fetches the episode MP3s, and with downloads on saves every episode into its widget folder in `~/.config/weeggi` |
| [`examples/widgets/hacker-news.tsx`](./examples/widgets/hacker-news.tsx) | Hacker News links (front page, newest, Ask, Show or best), read from the official Hacker News API, or with Bun's headless browser `Bun.WebView` if you choose it in `≡` (it needs Chrome, Edge, Chromium or Brave, and falls back to the API). It also builds a page of the links, `index.html` in its widget folder. The wheel scrolls the list, a click copies a story's link, a double click opens it, and `Load more` (or `m`) adds the next, older page under the list. `↑`/`↓` select, `Enter` opens the link, `y` copies it, `c` opens the comments, `r` refreshes, `o` (or `↗`) opens the built page. In `≡` you set the feed, how many pages it starts with, how often it refreshes and how it reads them (API or WebView). **Runs** a headless Chrome / Edge while loading (WebView only), your browser to open links, and `clip` / `pbcopy` / `wl-copy` / `xclip` to copy them. **Network:** hacker-news.firebaseio.com, or news.ycombinator.com with WebView |
| [`examples/widgets/brazil-news.tsx`](./examples/widgets/brazil-news.tsx) | Brazilian news from the RSS feeds of G1, CNN Brasil, InfoMoney, The News and Poder360, in one list, newest first, with the site and age of each story. The feeds only carry their latest stories, so it keeps what it has seen (up to 500) and the list grows into a history. It also builds a page of the links, `index.html` in its widget folder. The wheel scrolls the list, a click copies a story's link and a double click opens it. `↑`/`↓` select, `Enter` opens the link, `y` copies it, `←`/`→` (or `s`, or `▸`) switch between all sites and one, `Group by site` (or `g`) shows the stories site by site under a header for each, `r` refreshes, `o` (or `↗`) opens the built page. In `≡` you choose the sites and how often it refreshes. **Runs** your browser to open links, and `clip` / `pbcopy` / `wl-copy` / `xclip` to copy them. **Network:** the five sites' feeds only |
| [`examples/widgets/youtube-player.tsx`](./examples/widgets/youtube-player.tsx) | Plays YouTube videos and live streams inside the tile, from lists of URLs: pick a list and it plays its URLs in order (and starts over with "Repeat list"). Nothing has to be installed: on the first play it downloads portable [yt-dlp](https://github.com/yt-dlp/yt-dlp) and ffmpeg (from [yt-dlp/FFmpeg-Builds](https://github.com/yt-dlp/FFmpeg-Builds), or [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de) on macOS) into `~/.config/weeggi/widgets/youtube-player/_tools/`, shared by every copy of the widget (on Windows a 115 MB download, 210 MB unpacked), and checks each against its published SHA-256. yt-dlp finds the stream (using the Bun that runs weeggi for YouTube's checks) and updates itself weekly; ffmpeg cuts it into 10-second MP4 pieces in the widget folder, which OpenTUI's video element plays with sound, two players taking turns so the cuts don't show. Played pieces of a live stream are deleted, and all of them when it stops. `Expand` (or `e`) replaces the selected playlist, video in a playlist (`watch?v=…&list=…`) or channel page (`youtube.com/@name/videos`) with its videos, in order, skipping ones already in the list; a playlist or channel row also expands when its turn comes to play, and the add dialog's `Add videos` expands what you paste (reading a playlist needs only yt-dlp). `Space` plays or pauses (a live stream stops), `s` stops, `n`/`p` next / previous video, `←`/`→` seek 10 s, `↑`/`↓` select and `Enter` plays the selection (or double click it), `[`/`]` switch list (or `◂`/`▸` beside its name), `a` adds URLs (several at once), `e` expands the selected playlist, `x` removes the selected one, `+`/`-` volume, `m` mute, `o` opens it on YouTube, `y` copies its URL. In `≡` you create, rename and delete lists, edit their URLs, and set the quality (144p–720p) and "Repeat list". **Runs** yt-dlp, ffmpeg and `tar` (to unpack ffmpeg once), your browser, and `clip` / `pbcopy` / `wl-copy` / `xclip`. **Network:** GitHub (and ffmpeg.martin-riedl.de on macOS) for the tools, youtube.com for titles and streams. Needs weeggi built with `@opentui/core` 0.9.17 or newer (`<video>`) |

### Writing one

A widget is a module that exports a definition. TypeScript and JSX work without a build step. `react`, `@opentui/react`, `@opentui/core` and their JSX runtimes come from weeggi itself, so you do not install them. The SDK is the `weeggi` module. See [`examples/widgets/clock.tsx`](./examples/widgets/clock.tsx):

```tsx
import { useEffect, useState } from "react";
import { TOKENS, useWidgetTopbar, type WidgetDefinition, type WidgetProps } from "weeggi";

type Settings = { timeZone?: string };

function Clock({ settings }: WidgetProps<Settings>) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  useWidgetTopbar("Clock");
  return <text fg={TOKENS.primary} content={now.toLocaleTimeString("en-GB", { timeZone: settings.timeZone })} />;
}

export default {
  apiVersion: 1,
  type: "clock",              // stored in layout.json; never rename it
  title: "Clock",
  description: "The current time",
  defaultSettings: {},
  minW: 12, minH: 4,          // minimum size: characters, rows
  defaultW: 4, defaultH: 6,   // new widget: columns (of 12), rows
  Component: Clock,
} satisfies WidgetDefinition<Settings>;
```

A factory is also accepted: `export default (sdk) => ({ apiVersion: 1, ... })`, where `sdk` is the `weeggi` module.

| Definition field | Description |
|---|---|
| `apiVersion` | `1` |
| `type` | Lowercase letters, digits and `-`; not `timer` or `drafts` |
| `title`, `description` | Shown in the topbar and the widget list |
| `defaultSettings` | Settings of a new widget; stored settings are merged over them |
| `parseSettings(raw, path)` | Optional: validate settings from `layout.json`, throw an error naming `path` |
| `minW`, `minH`, `defaultW`, `defaultH` | Sizes (see above). Optional |
| `allowMultiple` | `false` to allow only one in the layout |
| `Component` | Gets `instanceId`, `settings` (the widget defaults filled in), `updateSettings(next)` (saved to `layout.json`), `isFocused`, `size`, `setTitle`, `setActions` |
| `Settings` | Optional: the settings dialog opened by `≡` (without it there is no `≡`). Gets `instanceId`, `scope`, `settings`, `save(next)` (saves and closes) and `close()`; render a `<Modal>`. The same dialog edits the [widget defaults](#widget-defaults): then `scope` is `"global"` and `instanceId` is `""`, so hide what only makes sense for one widget |

The SDK (`import { ... } from "weeggi"`):

| Export | Use |
|---|---|
| `useWidgetTopbar(title, actions?)` | Topbar title and up to 4 icon actions (see [Topbar icons](#topbar-icons)) |
| `useWidgetSize()`, `useWidgetBreakpoints(sizes)` | The widget's content size, to adapt the layout |
| `useWidgetKeyboard(handler)` | Keys, only while the widget is active. Runs before weeggi's shortcuts: `key.stopPropagation()` keeps a key from them (see [Keyboard](#keyboard)) |
| `useWidgetFocused()` | Whether the widget is active |
| `useWidgetStorage()` | `{ folder, ensure() }`: the widget's own data folder, moved to the trash when it is removed |
| `useShellModal()` | `show(<Modal ...>)` / `close()`: a dialog above the whole app |
| `Button`, `Modal`, `Show`, `TOKENS`, `SPACING` | The design system (see [Design Gallery](#design-gallery)). Read `TOKENS` while rendering, not into a module-level constant: it follows the terminal's theme (see [Colours](#colours)) |
| `useTokens()` | The current tokens, re-rendering on a theme change. Only needed in memoised components and for colours handed outside React (an effect, an embedded terminal); a new object after each change, so it works as an effect dependency |
| `TextField`, `useFormFocus(count, onLast)` | A labelled input for settings dialogs, and `Tab` / `Enter` between fields |

### Topbar icons

An action is `{ icon, svg?, label, onPress }`. `icon` is one single-width character (`+ ↻ ▷ ✓`). `svg` is optional SVG markup:

```tsx
const PLUS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9" shape-rendering="crispEdges"><path d="M4 0h1v9H4zM0 4h9v1H0z" fill="currentColor"/></svg>`;

useWidgetTopbar("Counter", useMemo(() => [{ icon: "+", svg: PLUS, label: "add", onPress: add }], [add]));
```

On terminals that can show images (Kitty graphics or Sixel: Kitty, Ghostty, WezTerm, foot, Windows Terminal 1.22+), weeggi draws topbar and tab icons as real pixels at the terminal's cell size, which is sharper than a font glyph. The shell's own icons (`▾ ▸ ≡ ◫ ×`) have built-in drawings; an action's `svg` is used for its icon. Elsewhere, and if the SVG doesn't parse, the `icon` character is shown.

- The icon area is a square of about 9×9 px. Draw for it: `viewBox="0 0 9 9"`, whole-pixel coordinates and `shape-rendering="crispEdges"` keep lines sharp. Larger icon sets work but look soft.
- `currentColor` becomes the topbar text colour: a step dimmer at rest, full strength under the mouse. Leave the background empty; the shell fills it, and hovering never changes it.
- Set `WEEGGI_ICONS=glyph` to always use the text characters.

## Keyboard

Widgets react to the keyboard only while they are **active**: a lighter topbar with a `●` before the title. Click a widget to activate it. Each tab remembers its active widget. While a dialog is open, only the dialog gets the keyboard (`Esc` closes it).

The active widget gets each key first, and weeggi's shortcuts only see the keys it lets through. While an editor or terminal inside the widget has the keyboard, it keeps `Ctrl+T`, `Ctrl+N`, `Ctrl+L`, `Ctrl+G` and `PgUp`/`PgDn`; the `Alt` shortcuts and `Ctrl+PgUp`/`Ctrl+PgDn` always work, so `Alt+N`/`Alt+P` can leave any widget. In arrange mode, its keys (`Ctrl+arrows`, `Esc`) go to the layout before the widget.

| Key | Action |
|---|---|
| `Alt+1` … `Alt+9` | Show tab 1 … 9 |
| `Alt+[` / `Alt+]` (or `Ctrl+PgUp` / `Ctrl+PgDn`) | Previous / next tab |
| `Ctrl+T` | New tab |
| `Ctrl+N` | Add a widget to the tab |
| `Ctrl+G` | Widget defaults (settings of every widget of a type) |
| `Alt+N` / `Alt+P` | Activate the next / previous widget of the tab (reading order) |
| `Ctrl+L` | Arrange mode on / off (`Esc` also leaves it) |
| `Ctrl+←/→/↑/↓` | In arrange mode: move the active widget (left/right one column; up/down past the neighbouring widget) |
| `Ctrl+Shift+←/→` | In arrange mode: make the active widget narrower / wider |
| `Ctrl+Shift+↑/↓` | In arrange mode: make the active widget shorter / taller |
| `Space` | Pause or resume the active timer |
| `PgUp` / `PgDn` | Scroll the grid (as does the mouse wheel, except over the active widget) |
| `Alt+I` | Toggle the debug console |

## Exporting Drafts

The `--export` (short: `-e`) flag copies a draft into the directory where the command was executed, then exits without opening the app.

```bash
weeggi --export notes.md
# or, to pick the drafts widget explicitly
weeggi -e w_drafts/notes.md
```

A bare filename is searched in every drafts widget's folder:

- Found in one widget: it is copied to `./notes.md`, overwriting any existing file with the same name.
- Found in several: nothing is copied, and the error lists the widget ids, e.g. `the draft 'notes.md' exists in more than one drafts widget (w_drafts, notes); use -e w_drafts/notes.md`.
- Not found: the command returns an error.

Only `<file>` and `<widget id>/<file>` are accepted (no other paths).

## Compact Mode

Each widget adapts to the space it gets. A timer drops its buttons, then switches to a smaller font. A drafts widget hides its explorer when it is narrow. Use `Space` on the active timer when its buttons are hidden.

Click `▾` in a widget's topbar to collapse it to the topbar; `▸` expands it again. Widgets below a collapsed one move up, and the collapsed state is saved.

## Colours

weeggi takes its colours from your terminal's theme. At startup it asks the terminal for its background, text and ANSI colours, and builds every colour from them: the shell background is the terminal's, widget bodies are a step towards the text colour (lighter on a dark theme, darker on a light one), topbars use the theme's blue, and errors and successes its red and green. When the terminal switches between light and dark, weeggi follows.

A terminal colour that would not read (a blue topbar that blends into the body, a red too close to the background) is replaced by weeggi's own. A terminal that doesn't report its colours gets weeggi's own dark theme, or the light one if it says it is light.

- Set `WEEGGI_THEME=dark` or `WEEGGI_THEME=light` to always use weeggi's own colours.

## Design Gallery

`bun run gallery` opens a screen with every widget state (default, focused, actions, collapsed, error, loading) and every component (buttons, list, text and surfaces), for reviewing the design. The colours are defined in `src/ui/tokens.ts`.

## Build from Source

### Prerequisites

Install the [Bun runtime](https://bun.sh/) before building the project. The project is pinned to Bun **1.4.5** (`packageManager` / `engines` in `package.json`): third-party widget loading depends on Bun's runtime plugin API, and CI checks it with that version.

### Build

Clone the repository, install its dependencies, and compile the executable:

```bash
bun install
bun run compile
```

The compiled executable will be generated as `weeggi.exe` on Windows (`weeggi` elsewhere).

Checks (also run by CI in `.github/workflows/check.yml`):

```bash
bun run typecheck
bun test
bun run compile && ./weeggi --check-widgets
```

Run it from your terminal:

```bash
./weeggi.exe
```

You can optionally add the executable to your system's `PATH` so it can be launched from anywhere with:

```bash
weeggi
```
