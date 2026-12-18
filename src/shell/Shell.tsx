import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  BoxRenderable,
  KeyEvent,
  ScrollBoxRenderable,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { FocusProvider, useShellKeyboard } from "../context/focusContext";
import { ModalHostProvider, useShellModal } from "../ui/modalHost";
import { TOKENS } from "../ui/tokens";
import { getWidget } from "../widgets/registry";
import type { RawSettings } from "../widgets/types";
import { instanceOverrides, resolveSettings } from "../widgets/settings";
import { useWidgetDefaults } from "./widgetDefaults";
import { columnsFor, type Columns } from "./grid/breakpoints";
import { gridHeight, readingOrder, type Placement } from "./grid/engine";
import { resolveLayout } from "./layout/resolve";
import { newTab, useLayout } from "./layout/store";
import type { LayoutFile, Tab } from "./layout/types";
import { ConfirmDialog } from "./dialogs/ConfirmDialog";
import { RenameTabDialog } from "./dialogs/RenameTabDialog";
import { WidgetMenuDialog } from "./dialogs/WidgetMenuDialog";
import { WidgetWarningDialog } from "./dialogs/WidgetWarningDialog";
import { THIRD_PARTY_PATH, type LoadReport } from "./plugins/loader";
import {
  ArrangeModeProvider,
  ArrangeProvider,
  useArrange,
  useArrangeMode,
} from "./arrange";
import { useFocus } from "../context/focusContext";
import type { Direction } from "./grid/engine";
import type { WidgetAction } from "../ui/WidgetContainer";
import {
  DragProvider,
  useDrag,
  useRootPointerHandlers,
} from "./dnd/DragContext";
import { GhostOutline } from "./dnd/GhostOutline";
import { useGridDrag } from "./dnd/useGridDrag";
import { useShellCommands } from "./commands";
import { TabBar } from "./TabBar";
import { displayPlacements, frameOf, TabGrid } from "./TabGrid";
import { WidgetSlot } from "./WidgetSlot";

/** The vertical scrollbar of a tab's grid takes one column, when it shows. */
const SCROLLBAR_WIDTH = 1;

export type GridGeometry = {
  /** Width of the grid in cells. */
  width: number;
  columns: Columns;
  /** Per tab: placements at this breakpoint (saved or derived). */
  placements: Record<string, Placement[]>;
  /** Per tab: where widgets are drawn (collapsed ones shrunk). */
  display: Record<string, Placement[]>;
};

function geometryAt(tabs: Tab[], areaWidth: number): GridGeometry {
  const width = Math.max(1, areaWidth);
  const columns = columnsFor(width);
  const placements: Record<string, Placement[]> = {};
  const display: Record<string, Placement[]> = {};
  for (const tab of tabs) {
    const resolved = resolveLayout(tab, columns, width);
    placements[tab.id] = resolved;
    display[tab.id] = displayPlacements(tab, resolved);
  }
  return { width, columns, placements, display };
}

/**
 * The grid uses the whole width of the area. Only when the active tab is
 * taller than the area does it give up the last column to the scrollbar.
 */
export function useGridGeometry(
  layout: LayoutFile,
  areaWidth: number,
  areaHeight: number,
): GridGeometry {
  const activeTab = layout.activeTab;
  return useMemo(() => {
    const full = geometryAt(layout.tabs, areaWidth);
    const scrolls = gridHeight(full.display[activeTab] ?? []) > areaHeight;
    return scrolls
      ? geometryAt(layout.tabs, areaWidth - SCROLLBAR_WIDTH)
      : full;
  }, [layout.tabs, activeTab, areaWidth, areaHeight]);
}

/**
 * weeggi's shell: the tab bar above the active tab's dashboard grid. All
 * tabs stay mounted, so hidden timers keep running.
 */
export function Shell({ widgets }: { widgets?: LoadReport }) {
  return (
    <ArrangeModeProvider>
      <ModalHostProvider>
        {(host, dialog) => (
          <ShellFrame
            suspended={host.isOpen}
            dialog={dialog}
            widgets={widgets}
          />
        )}
      </ModalHostProvider>
    </ArrangeModeProvider>
  );
}

/**
 * Once at startup, after the dashboard has mounted: warns about the
 * third-party widgets that were found.
 */
function WidgetWarning({ report }: { report?: LoadReport }) {
  const modal = useShellModal();
  const shown = useRef(false);

  useEffect(() => {
    if (shown.current || !report) return;
    if (report.loaded.length + report.failed.length === 0) return;
    shown.current = true;
    modal.show(
      <WidgetWarningDialog
        folder={THIRD_PARTY_PATH}
        report={report}
        onClose={modal.close}
      />,
    );
  }, [report, modal]);

  return null;
}

function ShellFrame({
  suspended,
  dialog,
  widgets,
}: {
  suspended: boolean;
  dialog: ReactNode;
  widgets?: LoadReport;
}) {
  const { layout } = useLayout();
  const [area, setArea] = useState({ width: 0, height: 0 });
  const areaWidth = area.width;
  const geometry = useGridGeometry(layout, area.width, area.height);

  const activeTab =
    layout.tabs.find((t) => t.id === layout.activeTab) ?? layout.tabs[0]!;
  const order = useMemo(
    () => readingOrder(geometry.display[activeTab.id] ?? []),
    [geometry, activeTab.id],
  );

  return (
    <FocusProvider tabId={activeTab.id} order={order} suspended={suspended}>
      <ArrangeProvider geometry={geometry}>
        <DragProvider>
          <ArrangeKeys suspended={suspended} />
          <PointerRoot>
            <ShellTabBar activeTab={activeTab} suspended={suspended} />
            <box
              flexDirection="column"
              flexGrow={1}
              flexShrink={1}
              marginTop={1}
              onSizeChange={function (this: BoxRenderable) {
                const { width, height } = this;
                setArea((a) =>
                  a.width === width && a.height === height
                    ? a
                    : { width, height },
                );
              }}
            >
              {areaWidth > 0 &&
                layout.tabs.map((tab) => (
                  <TabView
                    key={tab.id}
                    tab={tab}
                    visible={tab.id === activeTab.id}
                    suspended={suspended}
                    geometry={geometry}
                  />
                ))}
              {/* After the tabs, so it opens once the dashboard has mounted. */}
              {areaWidth > 0 && <WidgetWarning report={widgets} />}
            </box>
            {dialog}
          </PointerRoot>
        </DragProvider>
      </ArrangeProvider>
    </FocusProvider>
  );
}

/** The shell's root box; catches drags for the widget that was pressed. */
function PointerRoot({ children }: { children: ReactNode }) {
  const handlers = useRootPointerHandlers();
  return (
    <box
      flexDirection="column"
      flexGrow={1}
      backgroundColor={TOKENS.shell.background}
      {...handlers}
    >
      {children}
    </box>
  );
}

const ARROWS: Record<string, Direction> = {
  up: "up",
  down: "down",
  left: "left",
  right: "right",
};

/**
 * In arrange mode, Ctrl+arrows move the focused widget and Ctrl+Shift+arrows
 * resize it. Outside it the keys reach the widget (word jumps in an editor).
 */
function ArrangeKeys({ suspended }: { suspended: boolean }) {
  const { activeWidgetId, setActiveWidget } = useFocus();
  const { moveWidget, resizeWidget } = useArrange();
  const { arranging } = useArrangeMode();

  useShellKeyboard(
    (key) => {
      const direction = ARROWS[key.name];
      if (!arranging || suspended || !activeWidgetId) return;
      if (!direction || !key.ctrl || key.meta) return;
      // Arrange mode owns these: keep them from the widget and its editor.
      key.preventDefault();
      key.stopPropagation();
      // Until one is chosen, the focus is the first widget in reading order;
      // pin it, so it stays on the widget that moves.
      setActiveWidget(activeWidgetId);
      if (key.shift) resizeWidget(activeWidgetId, direction);
      else moveWidget(activeWidgetId, direction);
    },
    { capture: true },
  );

  return null;
}

/**
 * Alt+1..9 / Alt+[ / Alt+] (also Ctrl+PgUp / Ctrl+PgDn), Ctrl+T, Ctrl+N,
 * Ctrl+L (arrange mode), Ctrl+G (widget defaults).
 */
function tabKey(
  key: KeyEvent,
): "prev" | "next" | "new" | "widget" | "arrange" | "defaults" | number | null {
  if (key.ctrl && !key.meta && key.name === "t") return "new";
  if (key.ctrl && !key.meta && !key.shift && key.name === "g") {
    return "defaults";
  }
  if (key.ctrl && !key.meta && !key.shift && key.name === "l") return "arrange";
  if (key.ctrl && !key.meta && !key.shift && key.name === "n") return "widget";
  if (key.ctrl && key.name === "pageup") return "prev";
  if (key.ctrl && key.name === "pagedown") return "next";
  if (!key.meta || key.ctrl) return null;
  if (key.name === "[") return "prev";
  if (key.name === "]") return "next";
  if (/^[1-9]$/.test(key.name)) return Number(key.name) - 1;
  return null;
}

function ShellTabBar({
  activeTab,
  suspended,
}: {
  activeTab: Tab;
  suspended: boolean;
}) {
  const { layout, dispatch } = useLayout();
  const modal = useShellModal();
  const { drag, setDropTab } = useDrag();
  const commands = useShellCommands();
  const { arranging, setArranging } = useArrangeMode();
  const renderer = useRenderer();

  const select = useCallback(
    (tabId: string) => dispatch({ type: "setActiveTab", tabId }),
    [dispatch],
  );

  const add = useCallback(
    () => dispatch({ type: "addTab", tab: newTab(layout) }),
    [dispatch, layout],
  );

  const rename = useCallback(
    (tabId: string) => {
      const tab = layout.tabs.find((t) => t.id === tabId);
      if (!tab) return;
      modal.show(
        <RenameTabDialog
          name={tab.name}
          onCancel={modal.close}
          onSubmit={(name) => {
            dispatch({ type: "renameTab", tabId, name });
            modal.close();
          }}
        />,
      );
    },
    [layout.tabs, dispatch, modal],
  );

  // The tab bar's `×`: quits like Ctrl+C (the renderer's onDestroy saves
  // what is still waiting to be written).
  const quit = useCallback(() => {
    modal.show(
      <ConfirmDialog
        title="Quit weeggi"
        lines={["Close weeggi? Your layout and widgets are saved."]}
        confirmLabel="Quit"
        onCancel={modal.close}
        onConfirm={() => {
          modal.close();
          renderer.destroy();
        }}
      />,
    );
  }, [modal, renderer]);

  // Esc leaves arrange mode (while dragging it cancels the drag instead),
  // before the widget sees it.
  useShellKeyboard(
    (key) => {
      if (suspended || key.name !== "escape" || !arranging || drag) return;
      key.preventDefault();
      key.stopPropagation();
      setArranging(false);
    },
    { capture: true },
  );

  useShellKeyboard((key, { typing }) => {
    if (suspended) return;
    const action = tabKey(key);
    if (action === null) return;
    // Ctrl+T / Ctrl+N / Ctrl+L / Ctrl+G belong to an editor or terminal
    // that has the keyboard; the Alt keys and Ctrl+PgUp/PgDn always switch
    // tabs.
    if (
      typing &&
      (action === "new" ||
        action === "widget" ||
        action === "arrange" ||
        action === "defaults")
    ) {
      return;
    }
    key.preventDefault();

    const index = layout.tabs.findIndex((t) => t.id === activeTab.id);
    const count = layout.tabs.length;
    if (action === "new") add();
    else if (action === "arrange") setArranging(!arranging);
    else if (action === "widget") commands.openPicker();
    else if (action === "defaults") commands.openDefaults();
    else if (action === "prev") {
      select(layout.tabs[(index - 1 + count) % count]!.id);
    } else if (action === "next") select(layout.tabs[(index + 1) % count]!.id);
    else if (layout.tabs[action]) select(layout.tabs[action].id);
  });

  return (
    <TabBar
      tabs={layout.tabs}
      activeTab={activeTab.id}
      onSelect={select}
      onRename={rename}
      onAdd={add}
      onAddWidget={commands.openPicker}
      onWidgetDefaults={commands.openDefaults}
      arranging={arranging}
      onToggleArrange={() => setArranging(!arranging)}
      onQuit={quit}
      onClose={layout.tabs.length > 1 ? commands.closeTab : undefined}
      dropTarget={drag?.kind === "move" ? drag.dropTab : null}
      onHoverTab={setDropTab}
    />
  );
}

function TabView({
  tab,
  visible,
  suspended,
  geometry,
}: {
  tab: Tab;
  visible: boolean;
  suspended: boolean;
  geometry: GridGeometry;
}) {
  const { dispatch } = useLayout();
  const { defaults } = useWidgetDefaults();
  const modal = useShellModal();
  const { drag } = useDrag();
  const commands = useShellCommands();
  const { arranging } = useArrangeMode();
  const contentRef = useRef<BoxRenderable | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const dragHandlers = useGridDrag({ tab, geometry, contentRef, scrollRef });

  const onCollapsedChange = useCallback(
    (widgetId: string, collapsed: boolean) =>
      dispatch({ type: "setCollapsed", widgetId, collapsed }),
    [dispatch],
  );
  const onSettingsChange = useCallback(
    (widgetId: string, settings: RawSettings) =>
      dispatch({ type: "updateSettings", widgetId, settings }),
    [dispatch],
  );

  const byId = useMemo(
    () => new Map(tab.widgets.map((w) => [w.id, w])),
    [tab.widgets],
  );

  // Stable per widget, so the memoized slots do not re-render. Arrange mode:
  // the layout menu. Otherwise: the widget's own settings. Remove (`×`) is
  // always there, last.
  const shellActions = useMemo(() => {
    const actions = new Map<string, WidgetAction[]>();
    for (const w of tab.widgets) {
      const remove: WidgetAction = {
        icon: "×",
        label: "remove",
        onPress: () => commands.removeWidget(w.id),
      };
      if (arranging) {
        actions.set(w.id, [
          {
            icon: "◫",
            label: "layout",
            onPress: () =>
              modal.show(
                <WidgetMenuDialog
                  widgetId={w.id}
                  onRemove={commands.removeWidget}
                />,
              ),
          },
          remove,
        ]);
        continue;
      }

      const Settings = getWidget(w.type)?.Settings;
      const global = defaults[w.type];
      actions.set(
        w.id,
        Settings
          ? [
              {
                // Single-width, so it sits centred like the other icons.
                icon: "≡",
                label: "settings",
                onPress: () =>
                  modal.show(
                    <Settings
                      instanceId={w.id}
                      scope="instance"
                      settings={resolveSettings(w.type, global, w.settings)}
                      save={(next: RawSettings) => {
                        onSettingsChange(
                          w.id,
                          instanceOverrides(w.type, global, next),
                        );
                        modal.close();
                      }}
                      close={modal.close}
                    />,
                  ),
              },
              remove,
            ]
          : [remove],
      );
    }
    return actions;
  }, [tab.widgets, defaults, arranging, modal, commands, onSettingsChange]);

  // While a widget of this tab is dragged, draw the preview (live reflow).
  const dragging = drag?.tabId === tab.id ? drag : null;
  const shown = useMemo(
    () =>
      dragging
        ? displayPlacements(tab, dragging.preview)
        : (geometry.display[tab.id] ?? []),
    [dragging, tab, geometry],
  );
  const target =
    dragging && !dragging.dropTab
      ? shown.find((p) => p.id === dragging.widgetId)
      : undefined;

  return (
    <TabGrid
      tab={tab}
      visible={visible}
      placements={shown}
      suspended={suspended}
      emptyHint="This tab is empty. Press Ctrl+N or click + Widget to add one."
      scrollRef={scrollRef}
      contentRef={contentRef}
      overlay={
        target && (
          <GhostOutline
            frame={frameOf(target, geometry.columns, geometry.width)}
          />
        )
      }
      renderWidget={(widgetId, placement) => {
        // Drag and resize only in arrange mode.
        const handlers = arranging ? dragHandlers(widgetId) : NO_HANDLERS;
        return (
          <WidgetSlot
            key={widgetId}
            instance={byId.get(widgetId)!}
            globalSettings={defaults[byId.get(widgetId)!.type]}
            frame={frameOf(placement, geometry.columns, geometry.width)}
            onCollapsedChange={onCollapsedChange}
            onSettingsChange={onSettingsChange}
            shellActions={shellActions.get(widgetId)}
            arranging={arranging}
            dragging={dragging?.widgetId === widgetId}
            topbarHandlers={handlers.topbar}
            resizeHandlers={handlers.resize}
          />
        );
      }}
    />
  );
}

const NO_HANDLERS = { topbar: undefined, resize: undefined };
