# Plan: Widget Container Design Guide

> Status: **done** (phase 2 of [01-widget-shell.md](./01-widget-shell.md)), except the items under [Not done yet](#not-done-yet).
> Build this before the grid, tabs and drag and drop: the shell's drag handle,
> resize corner, focus state and actions all live in the container.

## Goal

One container that every widget is rendered in, so all widgets look the same
no matter who wrote them:

- **Blue topbar** — title, widget actions, drag handle.
- **Borderless** — no `borderStyle`; separation comes from background colours and gaps.
- **Gray body background.**
- **White as the primary colour** for components inside the container (text, primary buttons, focus, selection).

## Anatomy

```
 ┌─ topbar (blue, 1 row) ─────────────────────────────────────┐
 │ ● Pomodoro · Focus 12:31                        ▷  ▾  ≡   │
 ├─ body (gray, padding 1×2) ─────────────────────────────────┤
 │                                                            │
 │   white text, white primary components                     │
 │                                                            │
 └────────────────────────────────────────────────────────────┘
   (1 empty row of shell background between widgets)
```

(The lines above only show regions; the real container draws **no borders**.)

| Part | Spec |
|---|---|
| Topbar | Height 1 row, `paddingX={1}`, background `container.topbar`. Left: drag grip `⣿` + title (bold). Right: action icons, separated by 2 spaces. |
| Body | Background `container.body`, `paddingX={2}`, `paddingY={1}`. |
| Gap between widgets | 1 cell (row and column), shell background showing through. |
| Corners/borders | None (the one exception is the shell's resize border in arrange mode, see "Grid affordances"). Do not use `borderStyle` or `title` on boxes inside widgets either; nest sections with `container.surface`. |

## Colour tokens

Pure RGB (`0,0,255` blue, `0.5` gray) is too harsh and white on mid-gray is hard
to read. Proposed values (true-colour terminals):

| Token | Hex | Use |
|---|---|---|
| `shell.background` | `#1E1F22` | Behind widgets, tab bar background |
| `container.topbar` | `#1F4E9E` | Topbar of a widget |
| `container.topbarFocused` | `#2A64C6` | Topbar of the focused widget |
| `container.topbarText` | `#FFFFFF` | Title and topbar icons |
| `container.body` | `#2B2D31` | Widget body (the "gray") |
| `container.surface` | `#222327` | Inset areas inside a body: editor, lists, inputs |
| `scrollbar.track` | `#3A3C42` | Track of every scrollbar (gray) |
| `scrollbar.thumb` | `#7C7F86` | Thumb of every scrollbar |
| `primary` | `#FFFFFF` | Primary text, primary button background, focus/selection |
| `onPrimary` | `#2C2E33` | Text on a white button/selection |
| `text.muted` | `#B5B8BF` | Secondary text, hints, placeholders |
| `text.disabled` | `#7C7F86` | Disabled controls |
| `danger` | `#E5484D` | Destructive actions (delete, stop) |
| `success` | `#46A758` | Running / done states |
| `dragIndicator` | `#FFFFFF` | Drop line during drag and drop |

Contrast check (WCAG, should stay ≥ 4.5:1 for text): white on `#2B2D31` ≈ 13.8:1,
white on `#1F4E9E` ≈ 8:1 (`#2A64C6` ≈ 5.6:1), `#B5B8BF` on `#2B2D31` ≈ 6.8:1. Re-check if values change.

Accent colours (`danger`, `success`) are for **state only**, never decoration.
White stays the one primary colour.

Store them in `src/ui/tokens.ts` replacing `src/color.ts`:

```ts
export const TOKENS = {
  shell: { background: RGBA.fromHex("#1E1F22") },
  container: {
    topbar: RGBA.fromHex("#1F4E9E"),
    topbarFocused: RGBA.fromHex("#2A64C6"),
    topbarText: RGBA.fromHex("#FFFFFF"),
    body: RGBA.fromHex("#2B2D31"),
    surface: RGBA.fromHex("#222327"),
  },
  primary: RGBA.fromHex("#FFFFFF"),
  onPrimary: RGBA.fromHex("#2C2E33"),
  text: { muted: RGBA.fromHex("#B5B8BF"), disabled: RGBA.fromHex("#7C7F86") },
  danger: RGBA.fromHex("#E5484D"),
  success: RGBA.fromHex("#46A758"),
} as const;
```

Widgets use tokens only — no `RGBA.fromInts` inside `src/widgets/`.

## States

| State | Topbar | Body |
|---|---|---|
| Default | `container.topbar` | `container.body` |
| Hover (mouse over topbar) | `container.topbarFocused`, grip shown | unchanged |
| Focused | `container.topbarFocused`, title gets a `●` marker before it | unchanged |
| Dragging (source) | unchanged | text switches to `text.disabled` (dimmed) |
| Drop target | — | ghost outline of the target cells |
| Collapsed | normal, `▸` action | hidden |
| Error (widget crashed) | `danger` | message in white + "Reload" button |
| Loading | normal | `text.muted` "Loading…" centred |

The focus marker matters because colour alone is not enough on terminals with few colours.

## Components inside the container (white primary)

| Component | Default | Hover / focus | Pressed / active | Disabled |
|---|---|---|---|---|
| Primary button | bg `primary`, text `onPrimary` | text bold | unchanged | bg `surface`, text `text.disabled` |
| Secondary button | bg `surface`, text `primary` | text bold | unchanged | text `text.disabled` |
| Danger button | bg `surface`, text `danger` | text bold | unchanged | — |
| Text input / editor | bg `surface`, text `primary`, cursor `primary` | — | selection bg `primary`, text `onPrimary` | — |
| List item (explorer) | text `primary` | bg `surface` | selected: bg `primary`, text `onPrimary` | — |
| Big display (timer) | `primary` | — | — | paused: `text.muted` |

Buttons are 1 row tall with 1 space padding each side: `[ Play ]` style
without brackets. Use **at most one primary button** per row; others are secondary.

Mapping today's UI:

- Play/Stop/Reset (gray with green/red/blue hover) → Play = primary; Stop, Reset = secondary. Colour only on state (`success` while running).
- `DARK_GRAY` inner boxes + rounded borders → body + `surface` blocks, no borders.
- Box `title=" Editor "` / `" Explorer "` → small `text.muted` labels inside the body, or tabs in the widget topbar.
- Full-screen black modal → shell-level overlay, dialog uses a container (blue topbar with the dialog title, gray body).

## Topbar actions

- Icons are single-width characters (so `≡`, not `⚙`, which many terminals draw two cells wide), `container.topbarText`; hover makes them bold. A button background never changes on hover or click.
- Icons must sit centred in their cell in common terminal fonts (JetBrains Mono, Cascadia Mono) and exist in them, so the terminal does not borrow the glyph from another font: hence `⣿` (not `⠿`, which sits high), `◂ ▸` (not `‹ ›`, which sit low) and `▗` for the resize corner (a block character the terminal draws itself).
- Order from right: `×` remove (always last, asks to confirm), `≡` the widget's settings, `▾` collapse, then widget-specific actions. In arrange mode (tab bar `Arrange`, `Ctrl+L`) `≡` is replaced by `◫` layout menu (size, move, other tab, remove; also resize for terminals without `Ctrl+Shift+arrows`), and the grip `⣿` shows before the title.
- Max 4 actions; extra actions go into a `⋯` menu.
- Title truncates with `…` before actions shrink.

## Typography & spacing

- Terminal only has one font: hierarchy comes from **bold**, colour (`primary` vs `text.muted`) and `ascii-font` for hero numbers.
- Spacing unit = 1 cell. Body padding 1 row / 2 columns; gap between controls 1; between sections 1 row.

## Small terminals

The grid (plan 01) never shrinks a widget below its `minW`/`minH`: the grid
scrolls instead, and below 50 columns it stacks widgets in one column. So the
container has **no automatic collapse and no automatic icon hiding**.

- **Manual collapse:** a `▾` action in the topbar collapses the widget to its
  topbar (1 row); `▸` expands it. The collapsed state is saved per widget.
- The topbar is always visible, so a widget can still be found, moved and closed.
- Widgets still adapt their own content to their size (e.g. the timer drops its
  title, then its buttons, then switches to the small font).

## Grid affordances

- **Drag handle:** the whole topbar (the `⣿` grip is the visual hint).
- **Resize border (arrange mode only):** a trim border over the body's
  padding on the left, right and bottom edges, `│ ─` with `╰ ╯` corners, in
  `text.muted`; the part under the pointer turns `primary`. Dragging a side
  resizes the widget from that side (the left one keeps the right edge in
  place); a bottom corner changes width and height. The topbar stays the
  move handle, so there is no top border.
- **Ghost outline** while dragging/resizing: the target cells drawn with
  `dragIndicator` corners on `shell.background`.

## Low-colour terminals

If the terminal lacks true colour, fall back to the 16-colour palette: topbar =
ANSI blue, body = ANSI bright black, primary = ANSI white. The focused marker `●`
keeps focus visible.

## Deliverables

1. `src/ui/tokens.ts` with the tokens above (replaces `src/color.ts`).
2. `src/ui/WidgetContainer.tsx` — props: `title`, `actions`, `focused`, `dragging`, `state`, `children`; exposes topbar mouse events for the shell's drag handling.
3. Update `Button` to `variant: "primary" | "secondary" | "danger"` instead of free colour props.
4. Restyle Pomodoro and Drafts using the container and tokens (no borders).
5. A `playground` screen (`bun run playground` already exists in `package.json`) showing every state and component for visual review.
6. Screenshots in `docs/` of the new look, updated README.

## Done when

- No `borderStyle` and no raw colour values inside widget code.
- Both current views render inside `WidgetContainer` with blue topbar, gray body, white primary controls.
- All states in the table above are visible in the playground.

## Implementation notes

- Tokens: `src/ui/tokens.ts` (`TOKENS`, `SPACING`); `src/color.ts` is gone.
- Container: `src/ui/WidgetContainer.tsx`. Widgets set their topbar with
  `useWidgetTopbar(title, actions)` and read their content size with
  `useWidgetSize()`. It also catches widget errors (red topbar + Reload) and
  shows "Loading…" while a widget suspends. `defaultCollapsed` is the hook for
  persisting the collapsed state in phase 3.
- `Button` takes `variant: "primary" | "secondary" | "danger"` and `disabled`.
  The timer's Play is primary and disabled while running; Stop is disabled
  while paused. The time is white while running, muted while paused.
- The timer title moved from the body into the topbar, so a full timer needs
  11 rows instead of 15.
- Dialogs (`src/ui/Modal.tsx`) are drawn like a container: topbar with the
  dialog title, gray body. Since phase 4 they are shown above the whole shell
  through `useShellModal()` (`src/ui/modalHost.tsx`).
- Dragging (phase 6): the body is dimmed with a translucent overlay; the
  resize border shows in arrange mode; the ghost outline is four
  corner marks.
- Shell actions: `≡` (the widget's settings) after the collapse toggle; in
  arrange mode `◫` (layout menu: size, move, other tab, remove) and `×`
  (remove) instead.
- Gallery: `bun run gallery` (`src/ui/gallery.tsx`), not the `playground`
  script, because `playground/` is git-ignored.

## Not done yet

- **Low-colour fallback** (16-colour palette): needs tokens that react to
  `renderer.capabilities.rgb`, which is only known some time after start-up.
  The `●` focus marker already keeps focus visible without colour.
- **Hover-only grip**: the `⣿` grip is always shown; hover lightens the topbar.
- **Screenshots** in `docs/` of the new look.

