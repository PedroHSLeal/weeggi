/**
 * Design gallery (plan 02): every container state and component, for visual
 * review. Run with `bun run gallery`; Ctrl+C quits, Alt+N/P moves focus.
 */
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { useMemo, useState, type ReactNode } from "react";
import { FocusProvider } from "../context/focusContext";
import { DraftExplorer } from "../widgets/drafts/DraftExplorer";
import { Button } from "./Button";
import { WidgetContainer, useWidgetTopbar } from "./WidgetContainer";
import { SPACING, TOKENS } from "./tokens";

/** Focus order for Alt+N/P; the first one starts focused. */
const IDS = [
  "focused",
  "default",
  "actions",
  "list",
  "error",
  "loading",
  "collapsed",
];

function Row({ children }: { children: ReactNode }) {
  return (
    <box flexDirection="row" gap={SPACING.gap} flexGrow={1} flexBasis={0}>
      {children}
    </box>
  );
}

function Cell({ children }: { children: ReactNode }) {
  return (
    <box flexDirection="column" flexGrow={1} flexBasis={0}>
      {children}
    </box>
  );
}

function Muted({ content }: { content: string }) {
  return <text fg={TOKENS.text.muted} content={content} />;
}

function Buttons() {
  const [presses, setPresses] = useState(0);
  const press = () => setPresses((n) => n + 1);

  return (
    <box flexDirection="column" gap={SPACING.gap}>
      <box flexDirection="row" gap={SPACING.gap}>
        <Button label="Primary" variant="primary" onPress={press} />
        <Button label="Secondary" onPress={press} />
        <Button label="Danger" variant="danger" onPress={press} />
      </box>
      <box flexDirection="row" gap={SPACING.gap}>
        <Button label="Primary" variant="primary" disabled />
        <Button label="Secondary" disabled />
        <Button label="Danger" variant="danger" disabled />
      </box>
      <Muted content={`hover / press them · pressed ${presses}×`} />
    </box>
  );
}

function WithActions() {
  const [count, setCount] = useState(0);
  const actions = useMemo(
    () => [
      { icon: "○", label: "reset", onPress: () => setCount(0) },
      { icon: "▷", label: "add", onPress: () => setCount((n) => n + 1) },
      {
        icon: "+",
        // SVG icon: a pixel-aligned plus, on terminals that show images.
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9" shape-rendering="crispEdges"><path d="M4 0h1v9H4zM0 4h9v1H0z" fill="currentColor"/></svg>`,
        label: "add ten",
        onPress: () => setCount((n) => n + 10),
      },
    ],
    [],
  );
  useWidgetTopbar(`Actions · ${count}`, actions);
  return <Muted content="Topbar icons: hover them, click ▷ / ○ / + (SVG)" />;
}

function Crash(): ReactNode {
  throw new Error("Something went wrong in this widget.");
}

const never = new Promise<never>(() => {});
function Suspends(): ReactNode {
  throw never;
}

function Surfaces() {
  return (
    <box flexDirection="column" gap={SPACING.gap}>
      <text fg={TOKENS.primary} content="Primary text" />
      <Muted content="Muted text: hints, placeholders" />
      <text fg={TOKENS.text.disabled} content="Disabled text" />
      <box backgroundColor={TOKENS.container.surface} paddingX={1}>
        <text fg={TOKENS.primary} content="surface: editor, inputs" />
      </box>
      <box flexDirection="row" gap={SPACING.gap}>
        <text fg={TOKENS.success} content="● running" />
        <text fg={TOKENS.danger} content="● error" />
      </box>
    </box>
  );
}

function Gallery() {
  const [active, setActive] = useState<string | undefined>("b.md");

  return (
    <FocusProvider tabId="gallery" order={IDS}>
      <box
        flexDirection="column"
        flexGrow={1}
        padding={1}
        gap={SPACING.gap}
        backgroundColor={TOKENS.shell.background}
      >
        <Row>
          <Cell>
            <WidgetContainer id="focused" defaultTitle="Focused (● marker)">
              <Buttons />
            </WidgetContainer>
          </Cell>
          <Cell>
            <WidgetContainer id="default" defaultTitle="Default">
              <Surfaces />
            </WidgetContainer>
          </Cell>
          <Cell>
            <WidgetContainer id="actions" defaultTitle="Actions">
              <WithActions />
            </WidgetContainer>
          </Cell>
        </Row>
        <Row>
          <Cell>
            <WidgetContainer id="list" defaultTitle="List (explorer)">
              <DraftExplorer
                files={["a.md", "b.md", "c.md"]}
                activeFile={active}
                compact={false}
                onSelect={setActive}
                onNew={() => {}}
                onDelete={() => setActive(undefined)}
              />
            </WidgetContainer>
          </Cell>
          <Cell>
            <WidgetContainer id="error" defaultTitle="Error">
              <Crash />
            </WidgetContainer>
          </Cell>
          <Cell>
            <WidgetContainer id="loading" defaultTitle="Loading">
              <Suspends />
            </WidgetContainer>
            <box height={SPACING.gap} />
            <WidgetContainer
              id="collapsed"
              defaultTitle="Collapsed (click ▸)"
              collapsed
            >
              <Muted content="Expanded body" />
            </WidgetContainer>
          </Cell>
        </Row>
      </box>
    </FocusProvider>
  );
}

if (import.meta.main) {
  const renderer = await createCliRenderer({ exitOnCtrlC: true });
  createRoot(renderer).render(<Gallery />);
}

export { Gallery };
