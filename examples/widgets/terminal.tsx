/**
 * Example third-party widget: a real terminal (shell) inside a widget.
 * Copy this file to ~/.config/weeggi/widgets/ and add it with Ctrl+N.
 *
 * It runs a shell in a pseudo-terminal (Bun's PTY, ConPTY on Windows) and
 * draws it with OpenTUI's embedded terminal, so colours, cursor movement,
 * full-screen programs (vim, htop, less), mouse and scrollback all work.
 * Needs weeggi built with @opentui/core 0.9 or newer (EmbeddedTerminal).
 *
 * Keys (while active): everything goes to the shell, Ctrl+C included (it
 * interrupts the running command instead of quitting weeggi). weeggi's own
 * shortcuts keep working: Alt+N / Alt+P to leave the terminal, Ctrl+T,
 * Ctrl+N, Ctrl+L, Alt+1…9, Alt+[ / ]. PgUp/PgDn scroll the dashboard.
 * Mouse wheel scrolls the terminal's history. After the shell exits, Enter
 * starts it again.
 *
 * Settings (layout.json), all optional:
 *   {
 *     "title": "Server",            // topbar title (default: the shell's name)
 *     "shell": "pwsh.exe",          // program to run ("" = pwsh / powershell / $SHELL)
 *     "args": ["-NoLogo"],          // its arguments (used when "shell" is set)
 *     "cwd": "~/projects/api",      // start folder ("" = home folder)
 *     "startup": "bun run dev",     // typed into the shell once it starts
 *     "autoRestart": false,         // start it again when it exits
 *     "scrollback": 2000            // lines of history kept
 *   }
 *
 * What it touches: it starts the configured program with weeggi's
 * permissions and environment, in the configured folder. Nothing else is
 * read, written or sent. The process is stopped when the widget is removed
 * or moved to another tab (collapsing it keeps the shell running).
 */
import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EmbeddedTerminalRenderable, type CliRenderer } from "@opentui/core";
import { extend, useRenderer } from "@opentui/react";
import {
  Button,
  Modal,
  SPACING,
  Show,
  TextField,
  TOKENS,
  useFormFocus,
  useWidgetKeyboard,
  useWidgetSize,
  useWidgetTopbar,
  type RawSettings,
  type WidgetAction,
  type WidgetDefinition,
  type WidgetProps,
  type WidgetSettingsProps,
} from "weeggi";
import * as sdk from "weeggi";

/** Lets `weeggi --check-widgets` confirm this module got the app's React. */
export const hostReact = React;

// `useTokens` arrived after the first weeggi builds with this widget. A
// named import would stop the widget loading on those, so look it up: there
// the colours never change, and a fixed object says so.
const FIXED_TOKENS = {};
const useTokens: () => object =
  (sdk as { useTokens?: () => object }).useTokens ?? (() => FIXED_TOKENS);

// The embedded terminal is not in @opentui/react's default catalogue.
extend({ "embedded-terminal": EmbeddedTerminalRenderable });
declare module "@opentui/react" {
  interface OpenTUIComponents {
    "embedded-terminal": typeof EmbeddedTerminalRenderable;
  }
}

/**
 * Sets the terminal's default text and background colours (OSC 10 / 11) to
 * weeggi's, so blank cells blend into the widget's body. Programs that
 * pick their own colours keep them.
 */
function defaultColours(): string {
  const hex = (c: { toInts(): [number, number, number, number] }) =>
    "#" + c.toInts().slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("");
  return `\x1b]10;${hex(TOKENS.primary)}\x07\x1b]11;${hex(TOKENS.container.body)}\x07`;
}

/** A full reset (RIS, or OSC 110/111) drops the default colours set above. */
function resetsColours(data: Uint8Array): boolean {
  // Scans the bytes (no decode): ESC c, or ESC ] 1 1 0 / ESC ] 1 1 1.
  for (let i = data.indexOf(0x1b); i !== -1; i = data.indexOf(0x1b, i + 1)) {
    if (data[i + 1] === 0x63) return true;
    if (data[i + 1] === 0x5d && data[i + 2] === 0x31 && data[i + 3] === 0x31) {
      const last = data[i + 4];
      if (last === 0x30 || last === 0x31) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------ settings ----

type TerminalSettings = {
  /** Topbar title; "" = the shell's name. */
  title: string;
  /** Program to run; "" = the platform's default shell. */
  shell: string;
  /** Arguments for `shell` (ignored while `shell` is ""). */
  args: string[];
  /** Start folder, "~" allowed; "" = home folder. */
  cwd: string;
  /** A command typed into the shell once it has started. */
  startup: string;
  /** Start the shell again when it exits. */
  autoRestart: boolean;
  /** Lines of history kept above the screen. */
  scrollback: number;
};

const DEFAULTS: TerminalSettings = {
  title: "",
  shell: "",
  args: [],
  cwd: "",
  startup: "",
  autoRestart: false,
  scrollback: 2000,
};

const MAX_SCROLLBACK = 100_000;

function parseSettings(raw: RawSettings, at: string): TerminalSettings {
  const out: TerminalSettings = { ...DEFAULTS, args: [] };
  // What runs, and where: a wrong value here must not silently run
  // something else, so these throw.
  for (const key of ["shell", "cwd"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v !== "string") throw new Error(`${at}.${key} must be a string`);
    out[key] = v.trim();
  }
  if (raw.args !== undefined) {
    if (!Array.isArray(raw.args) || raw.args.some((a) => typeof a !== "string")) {
      throw new Error(`${at}.args must be a list of strings, e.g. ["-NoLogo"]`);
    }
    out.args = raw.args as string[];
  }
  // Harmless ones fall back to the default.
  if (typeof raw.title === "string") out.title = raw.title.trim();
  if (typeof raw.startup === "string") out.startup = raw.startup;
  if (typeof raw.autoRestart === "boolean") out.autoRestart = raw.autoRestart;
  if (typeof raw.scrollback === "number" && Number.isInteger(raw.scrollback)) {
    out.scrollback = Math.min(MAX_SCROLLBACK, Math.max(0, raw.scrollback));
  }
  return out;
}

/** The program and arguments that actually run. */
type Command = { shell: string; args: string[] };

function resolveCommand(s: TerminalSettings): Command {
  return s.shell ? { shell: s.shell, args: s.args } : defaultCommand();
}

/** The shell used when none is set: looked up once (`Bun.which` searches PATH). */
let defaultShell: Command | undefined;
function defaultCommand(): Command {
  defaultShell ??=
    process.platform === "win32"
      ? { shell: Bun.which("pwsh") ? "pwsh.exe" : "powershell.exe", args: ["-NoLogo"] }
      : { shell: process.env.SHELL || "/bin/sh", args: [] };
  return defaultShell;
}

function resolveCwd(cwd: string): string {
  if (!cwd || cwd === "~") return os.homedir();
  if (cwd.startsWith("~/") || cwd.startsWith("~\\")) return path.join(os.homedir(), cwd.slice(2));
  return path.resolve(os.homedir(), cwd);
}

function isDir(p: string): boolean {
  return existsSync(p) && statSync(p).isDirectory();
}

function shellName(shell: string): string {
  return path.basename(shell).replace(/\.(exe|cmd|bat)$/i, "");
}

/** Splits `a "b c" d` into ["a", "b c", "d"]; quotes group words. */
function splitCommand(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of text.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

function joinCommand(parts: string[]): string {
  return parts.map((p) => (p === "" || /\s/.test(p) ? `"${p}"` : p)).join(" ");
}

// ---------------------------------------------------------- Ctrl+C hold ----

// weeggi quits on Ctrl+C. While a terminal is active and its shell runs,
// Ctrl+C belongs to the shell; it is given back as soon as that ends.
let ctrlCHolds = 0;
let ctrlCBefore = true;

function holdCtrlC(cli: CliRenderer): () => void {
  // `exitOnCtrlC` is a plain field on the renderer, typed as private.
  const renderer = cli as unknown as { exitOnCtrlC: boolean };
  if (ctrlCHolds++ === 0) {
    ctrlCBefore = renderer.exitOnCtrlC;
    renderer.exitOnCtrlC = false;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--ctrlCHolds === 0) renderer.exitOnCtrlC = ctrlCBefore;
  };
}

// ------------------------------------------------------------- widget ----

type Status =
  | { kind: "running" }
  | { kind: "exited"; code: number | null; quick: boolean }
  | { kind: "error"; message: string };

/** A shell that exits faster than this is not restarted automatically. */
const QUICK_EXIT_MS = 2000;

function Terminal({ settings, isFocused }: WidgetProps<TerminalSettings>) {
  const renderer = useRenderer();
  const size = useWidgetSize();
  const termRef = useRef<EmbeddedTerminalRenderable | null>(null);
  const procRef = useRef<Bun.Subprocess | null>(null);
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<Status>({ kind: "running" });

  const { shell, args } = resolveCommand(settings);
  const cwd = resolveCwd(settings.cwd);
  const { startup, autoRestart, scrollback } = settings;

  // A change to any of these starts a fresh shell on a fresh screen.
  const sessionKey = JSON.stringify([shell, args, cwd, startup, scrollback, generation]);

  const running = status.kind === "running";
  const statusRow = !running;
  const termWidth = Math.max(1, size.width);
  const termHeight = Math.max(1, size.height - (statusRow ? 1 + SPACING.gap : 0));
  // The first render happens before layout (size 0x0). A shell started at
  // that size would lay out its first screen 1 column wide.
  const ready = size.width > 0 && size.height > 0;

  // The size the shell starts with; later changes go through onTerminalResize.
  const sizeRef = useRef({ cols: termWidth, rows: termHeight });
  sizeRef.current = { cols: termWidth, rows: termHeight };

  const restart = useCallback(() => setGeneration((g) => g + 1), []);
  const stop = useCallback(() => procRef.current?.kill(), []);

  // ------------------------------------------------ the shell process --
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    let proc: Bun.Subprocess | null = null;
    const pending: Uint8Array[] = [];
    let startupSent = !startup;

    // A fresh screen for every session (the element is keyed by sessionKey).
    termRef.current?.write(defaultColours());

    if (!isDir(cwd)) {
      setStatus({ kind: "error", message: `Folder not found: ${cwd}` });
      return;
    }

    const startedAt = Date.now();
    try {
      const { cols, rows } = sizeRef.current;
      proc = Bun.spawn([shell, ...args], {
        cwd,
        env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
        terminal: {
          cols,
          rows,
          data(_term, data) {
            if (disposed) return;
            const term = termRef.current;
            if (term) {
              term.write(data);
              if (resetsColours(data)) term.write(defaultColours());
            } else pending.push(data.slice());
            // Type the startup command once the shell has said something.
            if (!startupSent) {
              startupSent = true;
              try {
                proc?.terminal?.write(startup + "\r");
              } catch {}
            }
          },
        },
      });
    } catch (err) {
      setStatus({ kind: "error", message: `Could not start ${shellName(shell)}: ${(err as Error).message}` });
      return;
    }

    procRef.current = proc;
    setStatus({ kind: "running" });
    for (const chunk of pending.splice(0)) termRef.current?.write(chunk);

    proc.exited.then((code) => {
      if (disposed) return;
      const quick = Date.now() - startedAt < QUICK_EXIT_MS;
      procRef.current = null;
      try {
        proc?.terminal?.close();
      } catch {}
      if (autoRestart && !quick) setGeneration((g) => g + 1);
      else setStatus({ kind: "exited", code, quick });
    });

    return () => {
      disposed = true;
      if (procRef.current === proc) procRef.current = null;
      try {
        proc?.kill();
      } catch {}
      try {
        proc?.terminal?.close();
      } catch {}
    };
    // sessionKey covers every input of the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, autoRestart, ready]);

  // weeggi follows the terminal's theme: give the shell the new defaults.
  const tokens = useTokens();
  useEffect(() => {
    termRef.current?.write(defaultColours());
  }, [tokens]);

  // Keys and focus go to the terminal only while this widget is active.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (isFocused && running) term.focus();
    else term.blur();
  }, [isFocused, running, sessionKey, ready]);

  useEffect(() => {
    if (!isFocused || !running) return;
    return holdCtrlC(renderer);
  }, [isFocused, running, renderer]);

  useWidgetKeyboard((key) => {
    if (running) {
      // Keys weeggi uses but does not claim: don't type them into the shell.
      const shellFocusKey = key.meta && !key.ctrl && (key.name === "n" || key.name === "p");
      if (shellFocusKey || key.name === "pageup" || key.name === "pagedown") key.preventDefault();
      return;
    }
    if (key.name === "return") restart();
  });

  // ------------------------------------------------------------ topbar --
  const actions = useMemo<WidgetAction[]>(
    () =>
      running
        ? [
            { icon: "↻", label: "restart", onPress: restart },
            { icon: "◼", label: "stop", onPress: stop },
          ]
        : [{ icon: "▷", label: "start", onPress: restart }],
    [running, restart, stop],
  );
  useWidgetTopbar(settings.title || shellName(shell), actions);

  // ------------------------------------------------------------ layout --
  const onData = useCallback((data: Uint8Array) => {
    try {
      procRef.current?.terminal?.write(data);
    } catch {}
  }, []);
  const onTerminalResize = useCallback((cols: number, rows: number) => {
    try {
      procRef.current?.terminal?.resize(cols, rows);
    } catch {}
  }, []);

  if (status.kind === "error") {
    // 3 rows at the minimum size: message, gap, button.
    const roomy = size.height >= 6;
    return (
      <box flexDirection="column" flexGrow={1} gap={SPACING.gap}>
        {roomy ? (
          <text fg={TOKENS.danger} content={status.message} />
        ) : (
          <text fg={TOKENS.danger} wrapMode="none" flexShrink={0} content={fit(status.message, size.width)} />
        )}
        <Show when={roomy}>
          <text fg={TOKENS.text.muted} content="Change the command or folder in ≡ Settings." />
        </Show>
        <box flexDirection="row" flexShrink={0}>
          <Button label="Try again" variant="primary" onPress={restart} />
        </box>
      </box>
    );
  }

  const exitText =
    status.kind === "exited"
      ? status.quick && autoRestart
        ? `exited right away (code ${status.code ?? "?"}), not restarted`
        : `exited · code ${status.code ?? "?"}`
      : "";
  const failed = status.kind === "exited" && status.code !== 0;
  const hint = " · Enter to restart";
  const buttonWidth = " Restart ".length + SPACING.gap;

  return (
    <box flexDirection="column" flexGrow={1} gap={SPACING.gap}>
      <box width={termWidth} height={termHeight} flexShrink={0} backgroundColor={TOKENS.container.body}>
        {ready && (
          <embedded-terminal
            key={sessionKey}
            ref={termRef}
            width={termWidth}
            height={termHeight}
            cols={termWidth}
            rows={termHeight}
            maxScrollback={scrollback}
            onData={onData}
            onTerminalResize={onTerminalResize}
          />
        )}
      </box>
      <Show when={statusRow}>
        <box flexDirection="row" height={1} flexShrink={0} gap={SPACING.gap}>
          <text flexGrow={1} wrapMode="none">
            <span fg={failed ? TOKENS.danger : TOKENS.text.muted}>{fit(exitText, termWidth - buttonWidth)}</span>
            <span fg={TOKENS.text.muted}>
              {termWidth - buttonWidth > exitText.length + hint.length ? hint : ""}
            </span>
          </text>
          <Button label="Restart" variant="primary" onPress={restart} />
        </box>
      </Show>
    </box>
  );
}

/** Cuts `text` to `width` cells with a trailing "…" (rows must not wrap). */
function fit(text: string, width: number): string {
  if (width <= 0) return "";
  return text.length <= width ? text : text.slice(0, Math.max(0, width - 1)) + "…";
}

// ----------------------------------------------------- settings dialog ----

function TerminalSettingsDialog({ settings, save, close }: WidgetSettingsProps<TerminalSettings>) {
  const auto = defaultCommand();
  const [title, setTitle] = useState(settings.title);
  const [command, setCommand] = useState(settings.shell ? joinCommand([settings.shell, ...settings.args]) : "");
  const [cwd, setCwd] = useState(settings.cwd);
  const [startup, setStartup] = useState(settings.startup);
  const [autoRestart, setAutoRestart] = useState(settings.autoRestart);
  const [commandError, setCommandError] = useState<string | undefined>();
  const [cwdError, setCwdError] = useState<string | undefined>();

  const submit = () => {
    const parts = splitCommand(command.trim());
    const folder = cwd.trim();
    const resolved = resolveCwd(folder);
    const badCommand = parts.length > 0 && !Bun.which(parts[0]!) && !existsSync(parts[0]!);
    const badFolder = !!folder && !isDir(resolved);
    setCommandError(badCommand ? `"${parts[0]}" was not found on PATH` : undefined);
    setCwdError(badFolder ? `Not a folder: ${resolved}` : undefined);
    if (badCommand || badFolder) return;
    save({
      ...settings,
      title: title.trim(),
      shell: parts[0] ?? "",
      args: parts.slice(1),
      cwd: folder,
      startup,
      autoRestart,
    });
  };

  const form = useFormFocus(4, submit);

  return (
    <Modal title="Terminal settings">
      <TextField
        label="Title"
        value={title}
        placeholder={shellName(resolveCommand(settings).shell)}
        maxLength={40}
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={setTitle}
        onSubmit={form.next}
      />
      <TextField
        label="Command"
        value={command}
        placeholder={joinCommand([auto.shell, ...auto.args])}
        focused={form.index === 1}
        onFocus={() => form.focus(1)}
        onChange={setCommand}
        onSubmit={form.next}
        error={commandError}
      />
      <TextField
        label="Start in"
        value={cwd}
        placeholder="~ (home folder)"
        focused={form.index === 2}
        onFocus={() => form.focus(2)}
        onChange={setCwd}
        onSubmit={form.next}
        error={cwdError}
      />
      <TextField
        label="Run at start"
        value={startup}
        placeholder="nothing"
        focused={form.index === 3}
        onFocus={() => form.focus(3)}
        onChange={setStartup}
        onSubmit={form.next}
      />
      <box flexDirection="row" gap={SPACING.gap}>
        <Button
          label={autoRestart ? "■ Restart on exit" : "□ Restart on exit"}
          onPress={() => setAutoRestart((v) => !v)}
        />
        <box flexGrow={1} />
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}

// ---------------------------------------------------------- definition ----

const terminal: WidgetDefinition<TerminalSettings> = {
  apiVersion: 1,
  // Stored in every layout.json that uses this widget: never rename it.
  type: "terminal",
  title: "Terminal",
  description: "A shell (or any command) running inside a widget",
  defaultSettings: DEFAULTS,
  minW: 24,
  minH: 6,
  defaultW: 6,
  defaultH: 16,
  parseSettings,
  Component: Terminal,
  Settings: TerminalSettingsDialog,
};

export default terminal;
