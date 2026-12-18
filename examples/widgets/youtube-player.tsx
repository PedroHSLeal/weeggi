/**
 * Example third-party widget: YouTube player. Copy this file to
 * ~/.config/weeggi/widgets/ and add it with Ctrl+N.
 *
 * Plays YouTube videos and live streams inside the tile, from lists of URLs
 * you keep: pick a list and it plays its URLs in order (and starts over at
 * the end with "Repeat list"). Paste URLs with `a` (several at once is fine)
 * or in the settings dialog (≡), where lists are created and renamed.
 *
 * Playlists: "Expand" (or e) replaces the selected playlist, video in a
 * playlist (watch?v=…&list=…) or channel page (youtube.com/@name/videos)
 * with its videos, in order, skipping the ones the list already has. A
 * playlist or channel row also expands by itself when its turn comes to
 * play, and the add dialog's "Add videos" expands what you paste. Reading a
 * playlist needs only yt-dlp, not ffmpeg.
 *
 * Nothing has to be installed. The first time you press play, the widget
 * downloads two portable tools into ~/.config/weeggi/widgets/youtube-player/
 * _tools/ (shared by every copy of the widget; on Windows a 115 MB
 * download, 210 MB unpacked) and checks each download against the SHA-256
 * sums published with it:
 *   - yt-dlp, the official release from github.com/yt-dlp/yt-dlp, finds the
 *     stream behind a URL. It runs YouTube's player checks with the Bun that
 *     runs weeggi, so no Deno or Node is needed.
 *   - ffmpeg, from github.com/yt-dlp/FFmpeg-Builds (Windows and Linux) or
 *     ffmpeg.martin-riedl.de (macOS), reads the stream and cuts it into
 *     10-second MP4 pieces in the widget's folder.
 * OpenTUI's video element plays the pieces (H.264 and AAC) with sound. Two
 * players take turns, the next one starting just before the current one
 * ends, so the cuts don't show. Pieces of a live stream are deleted once
 * played, and all of them when the video stops. yt-dlp updates itself once
 * a week, and when a URL fails to load.
 *
 * Network: GitHub (and ffmpeg.martin-riedl.de on macOS) for the tools,
 * youtube.com for the titles (oEmbed) and the streams. Runs: yt-dlp,
 * ffmpeg, your browser (o) and the clipboard command (y).
 *
 * Mouse: click the video to play or pause · click a video in the list to
 * select it, double click to play it · ◂ ▸ beside the list name switch
 * lists.
 *
 * Keys (while active): Space play/pause (a live stream stops and restarts)
 * · s stop · n/p next/previous video · ←/→ seek 10 s · ↑/↓ or k/j select ·
 * Enter play the selected video · [ and ] previous/next list · a add URLs ·
 * e expand the selected playlist · x remove the selected video · +/-
 * volume · m mute · o open on YouTube · y copy the URL.
 *
 * Settings (layout.json):
 *   { "lists": [{ "name": "Live", "urls": ["https://www.youtube.com/@LofiGirl/live"] }],
 *     "list": 0, "item": 0, "quality": 360, "volume": 0.8, "repeat": true }
 */
import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import fs from "node:fs/promises";
import path from "node:path";
import { TextAttributes, type VideoRenderable } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import {
  Button,
  Modal,
  SPACING,
  Show,
  TextField,
  TOKENS,
  useFormFocus,
  useShellModal,
  useWidgetKeyboard,
  useWidgetSize,
  useWidgetStorage,
  useWidgetTopbar,
  type RawSettings,
  type WidgetAction,
  type WidgetDefinition,
  type WidgetProps,
  type WidgetSettingsProps,
} from "weeggi";

/** Lets `weeggi --check-widgets` confirm this module got the app's React. */
export const hostReact = React;

// ------------------------------------------------------------ settings ----

type Playlist = { name: string; urls: string[] };

const QUALITIES = [144, 240, 360, 480, 720] as const;
type Quality = (typeof QUALITIES)[number];

type PlayerSettings = {
  lists: Playlist[];
  /** The selected list. */
  list: number;
  /** The video of the selected list that plays (or plays next). */
  item: number;
  /** Highest video height fetched. The tile shows far fewer pixels. */
  quality: Quality;
  /** 0..1 */
  volume: number;
  /** Start the list over after its last video. */
  repeat: boolean;
};

const EXAMPLE_LISTS: Playlist[] = [
  { name: "Lofi live", urls: ["https://www.youtube.com/@LofiGirl/live"] },
  {
    name: "Blender films",
    urls: [
      "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
      "https://www.youtube.com/watch?v=eRsGyueVLvQ",
      "https://www.youtube.com/watch?v=R6MlUcmOul8",
      "https://www.youtube.com/watch?v=WhWc3b3KhnY",
    ],
  },
];

const DEFAULTS: PlayerSettings = {
  lists: EXAMPLE_LISTS,
  list: 0,
  item: 0,
  quality: 360,
  volume: 0.8,
  repeat: true,
};

const MAX_LISTS = 20;
const MAX_URLS = 200;
const MAX_NAME = 30;

const YOUTUBE_HOST = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

/** The URL, cleaned, if it is a YouTube one; `null` otherwise. */
function videoUrl(value: string): string | null {
  let text = value.trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!YOUTUBE_HOST.test(url.hostname)) return null;
    url.protocol = "https:";
    return url.toString();
  } catch {
    return null;
  }
}

/** A channel's page (its videos, streams or shorts); not its /live page. */
const CHANNEL_PATH =
  /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(\/(videos|streams|shorts|featured))?\/?$/i;

type UrlKind = "video" | "playlist" | "channel";

/**
 * What a URL points at: one video (or live stream), a playlist (`list=`
 * with no video), or a channel's page. A video can also carry a playlist
 * (`watch?v=…&list=…`): it plays as the video and expands as the playlist.
 */
function urlKind(url: string): UrlKind {
  try {
    const u = new URL(url);
    const shortLink = /(^|\.)youtu\.be$/i.test(u.hostname);
    if (
      u.searchParams.get("list") &&
      !u.searchParams.get("v") &&
      !shortLink &&
      !/^\/(live|shorts|embed)\//.test(u.pathname)
    ) {
      return "playlist";
    }
    if (!shortLink && CHANNEL_PATH.test(u.pathname)) return "channel";
  } catch {
    // Not a URL: treat it as a video, yt-dlp will say what is wrong.
  }
  return "video";
}

/** Whether "Expand" can put the videos behind this URL in the list. */
function canExpand(url: string): boolean {
  if (urlKind(url) !== "video") return true;
  try {
    return Boolean(new URL(url).searchParams.get("list"));
  } catch {
    return false;
  }
}

/**
 * The video a URL plays: its id (so `watch?v=X` and `watch?v=X&list=Y`
 * are the same video), or the URL itself (a channel's /live page).
 */
function videoKey(url: string): string {
  try {
    const u = new URL(url);
    const id = u.searchParams.get("v");
    if (id) return id;
    if (/(^|\.)youtu\.be$/i.test(u.hostname) && u.pathname.length > 1) {
      return u.pathname.slice(1);
    }
    const match = u.pathname.match(/^\/(shorts|live|embed)\/([\w-]{6,})/);
    if (match) return match[2]!;
  } catch {
    // Not a URL.
  }
  return url;
}

/** Splits pasted text into YouTube URLs and the words that are not. */
function parseUrls(text: string): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const word of text.split(/[\s,]+/).filter(Boolean)) {
    const url = videoUrl(word);
    if (url) ok.push(url);
    else bad.push(word);
  }
  return { ok, bad };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

/** Never throws: anything unusable falls back to the default. */
function parseSettings(raw: RawSettings): PlayerSettings {
  const lists = (Array.isArray(raw.lists) ? raw.lists : [])
    .flatMap((value): Playlist[] => {
      if (!value || typeof value !== "object") return [];
      const entry = value as Record<string, unknown>;
      const name =
        typeof entry.name === "string" && entry.name.trim()
          ? entry.name.trim().slice(0, MAX_NAME)
          : "List";
      const urls = (Array.isArray(entry.urls) ? entry.urls : [])
        .flatMap((u) => {
          const url = typeof u === "string" ? videoUrl(u) : null;
          return url ? [url] : [];
        })
        .slice(0, MAX_URLS);
      return [{ name, urls }];
    })
    .slice(0, MAX_LISTS);
  const safe = lists.length > 0 ? lists : EXAMPLE_LISTS;
  return {
    lists: safe,
    list: isInt(raw.list) ? clamp(raw.list, 0, safe.length - 1) : 0,
    item: isInt(raw.item) ? Math.max(0, raw.item) : 0,
    quality: QUALITIES.includes(raw.quality as Quality)
      ? (raw.quality as Quality)
      : DEFAULTS.quality,
    volume:
      typeof raw.volume === "number" && raw.volume >= 0 && raw.volume <= 1
        ? raw.volume
        : DEFAULTS.volume,
    repeat: typeof raw.repeat === "boolean" ? raw.repeat : DEFAULTS.repeat,
  };
}

// ------------------------------------------------------------ processes ----

type Proc = ReturnType<typeof Bun.spawn>;

/**
 * Every yt-dlp, ffmpeg and tar process this widget started and that still
 * runs. They are killed when weeggi exits, so no download outlives it.
 */
const running: Set<Proc> = ((globalThis as Record<symbol, unknown>)[
  Symbol.for("weeggi.youtube-player.running")
] ??= new Set<Proc>()) as Set<Proc>;

const EXIT_HOOK = Symbol.for("weeggi.youtube-player.exit-hook");
if (!(globalThis as Record<symbol, unknown>)[EXIT_HOOK]) {
  (globalThis as Record<symbol, unknown>)[EXIT_HOOK] = true;
  process.once("exit", () => {
    for (const proc of running) {
      try {
        proc.kill();
      } catch {
        // Already gone.
      }
    }
  });
}

type RunResult = { code: number; stdout: string; stderr: string };

/** Runs a command to its end (or the timeout, or the signal) and reads its output. */
async function run(
  cmd: string[],
  options: {
    signal?: AbortSignal;
    timeoutMs: number;
    env?: Record<string, string | undefined>;
  },
): Promise<RunResult> {
  if (options.signal?.aborted) throw abortError();
  const proc = Bun.spawn(cmd, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: options.env,
  });
  running.add(proc);
  const kill = () => proc.kill();
  options.signal?.addEventListener("abort", kill);
  const timer = setTimeout(kill, options.timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (options.signal?.aborted) throw abortError();
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", kill);
    running.delete(proc);
  }
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The last non-empty line of a tool's output, for an error message. */
function lastLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? "";
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.stat(file);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- tools ----

const IS_WIN = process.platform === "win32";
const EXE = IS_WIN ? ".exe" : "";
const UPDATE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
/** Sent to GitHub and YouTube; names the app, nothing about the user. */
const USER_AGENT = "weeggi-youtube-player";

type Tools = { ytdlp: string; ffmpeg: string; cache: string };
type ToolsProgress = { label: string; fraction: number | null };

/**
 * Shared by every copy of the widget: each tool is set up once per weeggi
 * run. A failed setup is forgotten, so the next play tries again.
 */
let ytdlpReady: Promise<void> | null = null;
let ffmpegReady: Promise<void> | null = null;
const progressListeners = new Set<(progress: ToolsProgress) => void>();

function report(label: string, fraction: number | null = null): void {
  for (const listener of progressListeners) listener({ label, fraction });
}

function toolPaths(folder: string): Tools {
  return {
    ytdlp: path.join(folder, `yt-dlp${EXE}`),
    ffmpeg: path.join(folder, "ffmpeg", `ffmpeg${EXE}`),
    cache: path.join(folder, "cache"),
  };
}

/**
 * The tools in `folder`, downloading the missing ones first (and updating
 * yt-dlp when its last check is a week old). Reading a playlist needs only
 * yt-dlp (`withFfmpeg` false); playing needs both. Copies of the widget that
 * ask at the same time share one install and all see its progress.
 */
async function ensureTools(
  folder: string,
  onProgress: (progress: ToolsProgress) => void,
  withFfmpeg = true,
): Promise<Tools> {
  const tools = toolPaths(folder);
  progressListeners.add(onProgress);
  try {
    if (!ytdlpReady) {
      const task = setUpYtDlp(folder, tools);
      ytdlpReady = task;
      task.catch(() => {
        if (ytdlpReady === task) ytdlpReady = null;
      });
    }
    await ytdlpReady;
    if (withFfmpeg) {
      if (!ffmpegReady) {
        const task = (async () => {
          if (!(await exists(tools.ffmpeg))) {
            await installFfmpeg(path.dirname(tools.ffmpeg));
          }
        })();
        ffmpegReady = task;
        task.catch(() => {
          if (ffmpegReady === task) ffmpegReady = null;
        });
      }
      await ffmpegReady;
    }
    return tools;
  } finally {
    progressListeners.delete(onProgress);
  }
}

async function setUpYtDlp(folder: string, tools: Tools): Promise<void> {
  await fs.mkdir(folder, { recursive: true });
  const statePath = path.join(folder, "state.json");
  const state = (await readJson(statePath)) as { checked?: number } | null;
  const markChecked = () =>
    fs.writeFile(statePath, JSON.stringify({ checked: Date.now() }));

  if (!(await exists(tools.ytdlp))) {
    await installYtDlp(tools.ytdlp);
    await markChecked();
  } else if (
    typeof state?.checked !== "number" ||
    Date.now() - state.checked > UPDATE_EVERY_MS
  ) {
    await updateYtDlp(tools);
    await markChecked();
  }
}

/** yt-dlp's single-file build for this system. */
function ytdlpAsset(): string {
  const { platform, arch } = process;
  if (platform === "win32") {
    return arch === "arm64"
      ? "yt-dlp_arm64.exe"
      : arch === "ia32"
        ? "yt-dlp_x86.exe"
        : "yt-dlp.exe";
  }
  if (platform === "darwin") return "yt-dlp_macos";
  if (platform === "linux") {
    return arch === "arm64" ? "yt-dlp_linux_aarch64" : "yt-dlp_linux";
  }
  throw new Error(`There is no yt-dlp build for ${platform}`);
}

async function installYtDlp(target: string): Promise<void> {
  const asset = ytdlpAsset();
  const base = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
  report("Getting yt-dlp…");
  const expected = checksumIn(await fetchText(`${base}SHA2-256SUMS`), asset);
  const partial = `${target}.download`;
  await download(`${base}${asset}`, partial, expected, "yt-dlp");
  if (!IS_WIN) await fs.chmod(partial, 0o755);
  await fs.rename(partial, target);
}

/** yt-dlp's own updater (it checks the release's sums and signature). */
async function updateYtDlp(tools: Tools): Promise<void> {
  report("Updating yt-dlp…");
  try {
    await run([tools.ytdlp, "-U"], { timeoutMs: 180_000 });
  } catch {
    // Offline or GitHub unreachable: keep the current one.
  }
}

type FfmpegSource = { url: string; sums: string; name: string };

/** Where this system's portable ffmpeg comes from. */
async function ffmpegSource(): Promise<FfmpegSource> {
  const { platform, arch } = process;
  if (platform === "darwin") {
    // yt-dlp's builds have no macOS one; this site publishes signed static
    // builds with a .sha256 next to each. The newest release build wins.
    const host = "https://ffmpeg.martin-riedl.de";
    const page = await fetchText(`${host}/`);
    const cpu = arch === "arm64" ? "arm64" : "amd64";
    const pattern = new RegExp(
      `/download/macos/${cpu}/(\\d+)_\\d+(?:\\.\\d+)*/ffmpeg\\.zip(?=")`,
      "g",
    );
    let best: { n: number; href: string } | null = null;
    for (const match of page.matchAll(pattern)) {
      const n = Number(match[1]);
      if (!best || n > best.n) best = { n, href: match[0] };
    }
    if (!best) throw new Error("Could not find an ffmpeg build for macOS");
    return {
      url: host + best.href,
      sums: `${host}${best.href}.sha256`,
      name: "ffmpeg.zip",
    };
  }
  const builds =
    "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/";
  const name =
    platform === "win32"
      ? arch === "arm64"
        ? "ffmpeg-master-latest-winarm64-gpl-shared.zip"
        : arch === "ia32"
          ? "ffmpeg-master-latest-win32-gpl-shared.zip"
          : "ffmpeg-master-latest-win64-gpl-shared.zip"
      : platform === "linux"
        ? arch === "arm64"
          ? "ffmpeg-master-latest-linuxarm64-gpl.tar.xz"
          : "ffmpeg-master-latest-linux64-gpl.tar.xz"
        : null;
  if (!name) throw new Error(`There is no ffmpeg build for ${platform}`);
  return { url: builds + name, sums: `${builds}checksums.sha256`, name };
}

/**
 * Downloads and unpacks ffmpeg into `dir`: only the program (and, on
 * Windows, the DLLs next to it), not ffprobe, ffplay or the docs.
 */
async function installFfmpeg(dir: string): Promise<void> {
  report("Getting ffmpeg…");
  const source = await ffmpegSource();
  const expected = checksumIn(await fetchText(source.sums), source.name);
  const work = `${dir}.download`;
  await fs.rm(work, { recursive: true, force: true });
  const unpacked = path.join(work, "unpacked");
  await fs.mkdir(unpacked, { recursive: true });
  const archive = path.join(work, source.name);
  await download(source.url, archive, expected, "ffmpeg");

  report("Unpacking ffmpeg…");
  await extract(archive, unpacked);
  const binary = await findFile(unpacked, `ffmpeg${EXE}`);
  if (!binary) throw new Error("ffmpeg was not in the download");
  const staged = path.join(work, "bin");
  await fs.mkdir(staged);
  const from = path.dirname(binary);
  for (const name of await fs.readdir(from)) {
    if (
      name === `ffmpeg${EXE}` ||
      (IS_WIN && name.toLowerCase().endsWith(".dll"))
    ) {
      await fs.rename(path.join(from, name), path.join(staged, name));
    }
  }
  if (!IS_WIN) await fs.chmod(path.join(staged, "ffmpeg"), 0o755);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rename(staged, dir);
  await fs.rm(work, { recursive: true, force: true });
}

/** Unpacks with the system's tar (Windows 10+ ships bsdtar, which reads zip). */
async function extract(archive: string, dest: string): Promise<void> {
  const tar = IS_WIN
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : process.platform === "darwin"
      ? "/usr/bin/tar"
      : "tar";
  const only = IS_WIN
    ? ["*/bin/*"]
    : process.platform === "linux"
      ? ["--wildcards", "*/bin/ffmpeg"]
      : [];
  const { code, stderr } = await run(
    [tar, "-xf", archive, "-C", dest, ...only],
    { timeoutMs: 10 * 60_000 },
  );
  if (code !== 0) {
    throw new Error(`Could not unpack ffmpeg: ${lastLine(stderr) || code}`);
  }
}

async function findFile(dir: string, name: string): Promise<string | null> {
  const entries = await fs.readdir(dir, { recursive: true });
  const found = entries.find((entry) => path.basename(entry) === name);
  return found ? path.join(dir, found) : null;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
  return res.text();
}

/** The SHA-256 listed for `name` in a sums file (`<hex>  <name>` lines). */
function checksumIn(sums: string, name: string): string {
  for (const line of sums.split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (match && path.basename(match[2]!.trim()) === name) {
      return match[1]!.toLowerCase();
    }
  }
  throw new Error(`No published checksum for ${name}`);
}

/** Streams `url` to `file`, reporting progress, and checks its SHA-256. */
async function download(
  url: string,
  file: string,
  expected: string,
  label: string,
): Promise<void> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT } });
  if (!res.ok || !res.body) {
    throw new Error(`Downloading ${label} failed (HTTP ${res.status})`);
  }
  const total = Number(res.headers.get("content-length")) || 0;
  const size = total ? ` (${Math.round(total / 1e6)} MB)` : "";
  const hash = new Bun.CryptoHasher("sha256");
  const sink = Bun.file(file).writer();
  let received = 0;
  let shown = -1;
  try {
    for await (const chunk of res.body) {
      sink.write(chunk);
      hash.update(chunk);
      received += chunk.length;
      const percent = total ? Math.floor((received / total) * 100) : -1;
      if (percent !== shown) {
        shown = percent;
        report(`Downloading ${label}${size}`, total ? received / total : null);
      }
    }
  } finally {
    await sink.end();
  }
  if (hash.digest("hex") !== expected) {
    await fs.rm(file, { force: true });
    throw new Error(`The ${label} download did not match its checksum`);
  }
}

// ---------------------------------------------------------------- media ----

type Input = { url: string; headers: Record<string, string>; hls: boolean };

type Media = {
  title: string;
  live: boolean;
  /** Seconds; null for live streams. */
  duration: number | null;
  /** One input, or a video and an audio one. */
  inputs: Input[];
  /** Already H.264 and AAC: ffmpeg only repackages, it doesn't re-encode. */
  copy: boolean;
};

/**
 * Prefers H.264 + AAC at or under `quality` (what the video element plays,
 * with no re-encoding): one file with both, or a video and an audio stream.
 * Anything else is re-encoded by ffmpeg.
 */
function formatFor(quality: Quality): string {
  const h = `[height<=${quality}]`;
  return [
    `b${h}[vcodec^=avc1][acodec^=mp4a]`,
    `bv*${h}[vcodec^=avc1]+ba[acodec^=mp4a]`,
    `b${h}`,
    `bv*${h}+ba`,
    "b",
    "bv*+ba",
  ].join("/");
}

function ytdlpArgs(tools: Tools): string[] {
  return [
    "--ignore-config",
    "--no-playlist",
    "--no-warnings",
    "--no-progress",
    "--cache-dir",
    tools.cache,
    // yt-dlp needs a JavaScript runtime for YouTube; weeggi runs on Bun.
    "--no-js-runtimes",
    "--js-runtimes",
    `bun:${process.execPath}`,
  ];
}

/** A compiled weeggi binary acts as the `bun` command with this set. */
const YTDLP_ENV = { ...process.env, BUN_BE_BUN: "1" };

/** yt-dlp's last `ERROR:` line, without its prefixes. */
function ytdlpError(stderr: string): string | null {
  const line = stderr
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.startsWith("ERROR:"));
  return line
    ? line
        .replace(/^ERROR:\s*/, "")
        .replace(/^\[[^\]]+\]\s*[\w-]+:\s*/, "")
        .trim()
    : null;
}

async function resolveMedia(
  tools: Tools,
  url: string,
  quality: Quality,
  signal: AbortSignal,
): Promise<Media> {
  const { code, stdout, stderr } = await run(
    [tools.ytdlp, ...ytdlpArgs(tools), "-J", "-f", formatFor(quality), url],
    { signal, timeoutMs: 120_000, env: YTDLP_ENV },
  );
  if (code !== 0) {
    throw new Error(ytdlpError(stderr) ?? `yt-dlp exited with code ${code}`);
  }
  const info = JSON.parse(stdout) as Record<string, unknown>;
  const formats = (
    Array.isArray(info.requested_formats) && info.requested_formats.length > 0
      ? info.requested_formats
      : [info]
  ) as Record<string, unknown>[];
  const inputs = formats.map((f) => ({
    url: String(f.url ?? ""),
    headers: (f.http_headers ?? info.http_headers ?? {}) as Record<
      string,
      string
    >,
    hls: String(f.protocol ?? "").startsWith("m3u8"),
  }));
  if (inputs.some((i) => !/^https?:\/\//.test(i.url))) {
    throw new Error("No playable stream found");
  }
  const codec = (value: unknown) => String(value ?? "none");
  const copy = formats.every(
    (f) =>
      /^(none|avc1|h264)/.test(codec(f.vcodec)) &&
      /^(none|mp4a|aac)/.test(codec(f.acodec)),
  );
  return {
    title: typeof info.title === "string" ? info.title : url,
    live: info.is_live === true,
    duration: typeof info.duration === "number" ? info.duration : null,
    inputs,
    copy,
  };
}

/** Updated once per weeggi run, when a URL first fails to load. */
let updatedAfterFailure = false;

/** Resolves; on a failure, updates yt-dlp once and tries again. */
async function resolveWithUpdate(
  tools: Tools,
  url: string,
  quality: Quality,
  signal: AbortSignal,
  onUpdate: () => void,
): Promise<Media> {
  try {
    return await resolveMedia(tools, url, quality, signal);
  } catch (error) {
    if (isAbort(error) || updatedAfterFailure) throw error;
    updatedAfterFailure = true;
    onUpdate();
    await updateYtDlp(tools);
    return resolveMedia(tools, url, quality, signal);
  }
}

type Expanded = {
  /** The playlist's or the channel page's name. */
  title: string;
  /** In the playlist's order, at most `limit`. */
  videos: { url: string; title: string | null }[];
};

const UNAVAILABLE = /^\[(private|deleted) video\]$/i;

/**
 * The videos of a playlist or a channel page, read with yt-dlp without
 * opening any of them (`--flat-playlist`): one request per 100 videos.
 */
async function expandPlaylist(
  tools: Tools,
  url: string,
  limit: number,
  signal: AbortSignal,
): Promise<Expanded> {
  const { code, stdout, stderr } = await run(
    [
      tools.ytdlp,
      ...ytdlpArgs(tools),
      // After ytdlpArgs' --no-playlist: the last one wins.
      "--yes-playlist",
      "--flat-playlist",
      "--playlist-items",
      `1:${Math.max(1, limit)}`,
      "-J",
      url,
    ],
    { signal, timeoutMs: 180_000, env: YTDLP_ENV },
  );
  if (code !== 0) {
    throw new Error(ytdlpError(stderr) ?? `yt-dlp exited with code ${code}`);
  }
  const info = JSON.parse(stdout) as Record<string, unknown>;
  const entries = Array.isArray(info.entries) ? info.entries : [];
  const videos: Expanded["videos"] = [];
  for (const value of entries) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const title = typeof entry.title === "string" ? entry.title : null;
    if (title && UNAVAILABLE.test(title)) continue;
    const raw =
      typeof entry.url === "string"
        ? entry.url
        : typeof entry.id === "string"
          ? `https://www.youtube.com/watch?v=${entry.id}`
          : null;
    const clean = raw ? videoUrl(raw) : null;
    if (clean) videos.push({ url: clean, title });
  }
  return {
    title: typeof info.title === "string" ? info.title : "the playlist",
    videos: videos.slice(0, limit),
  };
}

// --------------------------------------------------------------- stream ----

const PIECE_SECONDS = 10;

type Piece = { file: string; start: number; end: number };

/**
 * One ffmpeg cutting a stream into MP4 pieces in `dir`. It lists each piece
 * in list.csv once the piece is complete; `pieces` follows that list.
 */
class Stream {
  pieces: Piece[] = [];
  done = false;
  error: string | null = null;
  private proc: Proc | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private polling = false;
  private released = 0;

  constructor(
    private readonly tools: Tools,
    private readonly media: Media,
    readonly dir: string,
    private readonly quality: Quality,
    private readonly onChange: () => void,
  ) {}

  async start(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    if (this.stopped) return;
    const proc = Bun.spawn([this.tools.ffmpeg, ...this.args()], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    running.add(proc);
    this.proc = proc;
    const stderr = new Response(proc.stderr).text();
    this.timer = setInterval(() => void this.poll(), 400);
    const code = await proc.exited;
    running.delete(proc);
    if (this.timer) clearInterval(this.timer);
    if (this.stopped) return;
    await this.poll(true);
    if (code !== 0) {
      this.error = lastLine(await stderr) || `ffmpeg exited with code ${code}`;
    }
    this.done = true;
    this.onChange();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    try {
      this.proc?.kill();
    } catch {
      // Already gone.
    }
  }

  /** Deletes the pieces before `index` (live streams: they were played). */
  release(index: number): void {
    for (; this.released < index; this.released++) {
      const piece = this.pieces[this.released];
      if (piece) void fs.rm(piece.file, { force: true }).catch(() => {});
    }
  }

  private args(): string[] {
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
    for (const input of this.media.inputs) {
      const extra: string[] = [];
      for (const [name, value] of Object.entries(input.headers)) {
        if (name.toLowerCase() === "user-agent") args.push("-user_agent", value);
        else extra.push(`${name}: ${value}\r\n`);
      }
      if (extra.length > 0) args.push("-headers", extra.join(""));
      if (!input.hls) {
        args.push("-reconnect", "1", "-reconnect_streamed", "1");
        args.push("-reconnect_delay_max", "5");
      }
      args.push("-i", input.url);
    }
    if (this.media.inputs.length > 1) {
      args.push("-map", "0:v:0", "-map", "1:a:0");
    } else {
      args.push("-map", "0:v:0", "-map", "0:a:0?");
    }
    if (this.media.copy) {
      args.push("-c", "copy");
    } else {
      args.push(
        ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "26"],
        ...["-pix_fmt", "yuv420p"],
        ...["-vf", `scale=-2:'min(${this.quality},ih)'`],
        ...["-force_key_frames", `expr:gte(t,n_forced*${PIECE_SECONDS})`],
        ...["-c:a", "aac", "-b:a", "128k"],
      );
    }
    args.push(
      ...["-f", "segment", "-segment_time", String(PIECE_SECONDS)],
      ...["-segment_format", "mp4", "-reset_timestamps", "1"],
      ...["-segment_list", path.join(this.dir, "list.csv")],
      ...["-segment_list_type", "csv"],
      path.join(this.dir, "%05d.mp4"),
    );
    return args;
  }

  private async poll(final = false): Promise<void> {
    if (this.polling && !final) return;
    this.polling = true;
    try {
      const text = await fs
        .readFile(path.join(this.dir, "list.csv"), "utf8")
        .catch(() => "");
      const lines = text.split(/\r?\n/).filter(Boolean);
      if (lines.length <= this.pieces.length) return;
      for (const line of lines.slice(this.pieces.length)) {
        const [name = "", start = "0", end = "0"] = line.split(",");
        this.pieces.push({
          file: path.join(this.dir, path.basename(name)),
          start: Number(start) || 0,
          end: Number(end) || 0,
        });
      }
      if (!this.stopped && !final) this.onChange();
    } finally {
      this.polling = false;
    }
  }
}

// ----------------------------------------------------------------- deck ----

type DeckEvents = {
  /** A frame is on screen (true) or the screen was cleared (false). */
  picture: (on: boolean) => void;
  /** Waiting for ffmpeg to finish the next piece. */
  waiting: (on: boolean) => void;
  /** Seconds since the start of the video, about once a second. */
  position: (seconds: number) => void;
  /** The last piece of a finished stream ended. */
  finished: () => void;
  failed: (message: string) => void;
};

/**
 * Two video players taking turns through a stream's pieces. While one is
 * shown and plays piece N, the other (hidden) has piece N+1 open, and
 * starts it just before N ends: opening the audio output takes about half
 * a second, which would otherwise be a pause at every cut. That lead time
 * is measured as it plays.
 */
class Deck {
  events: DeckEvents | null = null;
  private players: [VideoRenderable | null, VideoRenderable | null] = [
    null,
    null,
  ];
  private active: 0 | 1 = 0;
  private stream: Stream | null = null;
  private live = false;
  /** The piece the active player has open. */
  private index = -1;
  /** The piece the other player has open, or -1. */
  private preloaded = -1;
  /** The other player was started before the active one ended. */
  private early = false;
  private earlyAt = 0;
  private measuring = false;
  private lead = 0.6;
  private playing = false;
  private waiting = false;
  private shown = false;
  private lastSecond = -1;

  attach(k: 0 | 1, node: VideoRenderable | null): void {
    this.players[k] = node;
    if (!node) return;
    node.visible = k === this.active;
    node.onTimeUpdate = (t) => this.time(k, t);
    node.onEnd = () => this.end(k);
    node.onError = (error) => this.fail(k, error);
  }

  /** Plays `stream` from its first piece; `null` clears the screen. */
  load(stream: Stream | null, live = false): void {
    this.stream = stream;
    this.live = live;
    this.index = -1;
    this.preloaded = -1;
    this.early = false;
    this.lastSecond = -1;
    this.setWaiting(false);
    for (const player of this.players) {
      if (!player) continue;
      player.pause();
      player.source = undefined;
    }
    this.setActive(0);
    if (this.shown) {
      this.shown = false;
      this.events?.picture(false);
    }
    this.update();
  }

  /** Called when the stream has news: a new piece, or its end. */
  update(): void {
    const s = this.stream;
    if (!s) return;
    if (this.index < 0) {
      if (s.pieces.length > 0) this.show(0, 0);
      else if (s.done) {
        this.events?.failed(s.error ?? "The stream ended before it started");
      }
      return;
    }
    if (this.waiting) {
      if (s.pieces.length > this.index + 1) this.show(this.index + 1, 0);
      else if (s.done) this.finish();
      return;
    }
    this.preload();
  }

  setPlaying(on: boolean): void {
    this.playing = on;
    const player = this.players[this.active];
    if (!player) return;
    if (on) {
      if (this.index >= 0 && !this.waiting) player.play();
    } else {
      player.pause();
      this.cancelEarly();
    }
  }

  /** Seeks a video (not a live stream) within the pieces already cut. */
  seekBy(delta: number): void {
    const s = this.stream;
    const player = this.players[this.active];
    const piece = s?.pieces[this.index];
    if (!s || !player || !piece || this.live) return;
    const last = s.pieces[s.pieces.length - 1]!;
    const target = clamp(
      piece.start + player.currentTime + delta,
      0,
      Math.max(0, last.end - 0.5),
    );
    const i = s.pieces.findIndex((p) => target >= p.start && target < p.end);
    if (i < 0) return;
    this.cancelEarly();
    this.lastSecond = -1;
    if (i === this.index) player.seek(target - piece.start);
    else this.show(i, target - s.pieces[i]!.start);
  }

  private setActive(k: 0 | 1): void {
    this.active = k;
    this.players.forEach((player, i) => {
      if (player) player.visible = i === k;
    });
  }

  private setWaiting(on: boolean): void {
    if (this.waiting === on) return;
    this.waiting = on;
    this.events?.waiting(on);
  }

  private finish(): void {
    this.setWaiting(false);
    const error = this.stream?.error;
    if (error) this.events?.failed(error);
    else this.events?.finished();
  }

  /** Opens piece `i` in the active player, `offset` seconds in. */
  private show(i: number, offset: number): void {
    const player = this.players[this.active];
    const piece = this.stream?.pieces[i];
    if (!player || !piece) return;
    this.setWaiting(false);
    this.cancelEarly();
    player.source = piece.file;
    if (offset > 0) player.seek(offset);
    if (this.playing) player.play();
    this.index = i;
    this.preloaded = -1;
    this.release();
    this.preload();
  }

  /** Opens the next piece, paused, in the hidden player. */
  private preload(): void {
    const next = this.index + 1;
    const piece = this.stream?.pieces[next];
    const other = this.players[this.active === 0 ? 1 : 0];
    if (!piece || !other || this.preloaded === next) return;
    other.pause();
    if (other.source === piece.file) other.seek(0);
    else other.source = piece.file;
    this.preloaded = next;
    this.early = false;
  }

  private cancelEarly(): void {
    if (!this.early) return;
    const other = this.players[this.active === 0 ? 1 : 0];
    other?.pause();
    other?.seek(0);
    this.early = false;
    this.measuring = false;
  }

  private time(k: 0 | 1, t: number): void {
    if (k !== this.active) {
      // The hidden player started early: how long until its clock moved?
      if (this.early && this.measuring && t > 0) {
        this.measuring = false;
        const took = (performance.now() - this.earlyAt) / 1000 - t;
        this.lead = clamp(this.lead * 0.7 + took * 0.3, 0.1, 1.5);
      }
      return;
    }
    if (!this.shown && t > 0) {
      this.shown = true;
      this.events?.picture(true);
    }
    const piece = this.stream?.pieces[this.index];
    const player = this.players[k];
    if (!piece || !player) return;
    const second = Math.floor(piece.start + t);
    if (second !== this.lastSecond) {
      this.lastSecond = second;
      this.events?.position(piece.start + t);
    }
    if (
      this.playing &&
      !this.early &&
      this.preloaded === this.index + 1 &&
      player.duration - t <= this.lead
    ) {
      const other = this.players[k === 0 ? 1 : 0];
      if (!other) return;
      this.early = true;
      this.measuring = true;
      this.earlyAt = performance.now();
      other.play();
    }
  }

  private end(k: 0 | 1): void {
    const s = this.stream;
    if (k !== this.active || !s) return;
    if (this.preloaded === this.index + 1) {
      const next: 0 | 1 = k === 0 ? 1 : 0;
      this.setActive(next);
      if (!this.early && this.playing) this.players[next]?.play();
      this.early = false;
      this.index++;
      this.preloaded = -1;
      this.release();
      this.preload();
      return;
    }
    if (s.done && this.index >= s.pieces.length - 1) {
      this.finish();
      return;
    }
    this.setWaiting(true);
    this.update();
  }

  private fail(k: 0 | 1, error: Error): void {
    if (k !== this.active) {
      this.preloaded = -1; // Tried again on the next update.
      return;
    }
    this.events?.failed(error.message);
  }

  private release(): void {
    if (this.live) this.stream?.release(this.index - 1);
  }
}

// ------------------------------------------------------------- helpers ----

type Known = { title: string; live?: boolean };

async function fetchTitle(
  url: string,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
      { signal, headers: { "user-agent": USER_AGENT } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { title?: unknown };
    return typeof data.title === "string" ? data.title : null;
  } catch {
    return null;
  }
}

/**
 * "aqz-KE-bpKQ", "list=PLav47…" or "youtube.com/@LofiGirl/live": a URL
 * short enough for a row.
 */
function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const id = u.searchParams.get("v");
    if (id) return id;
    const list = u.searchParams.get("list");
    if (list && urlKind(url) === "playlist") return `list=${list}`;
    return (u.hostname.replace(/^www\./, "") + u.pathname).replace(/\/$/, "");
  } catch {
    return url;
  }
}

/** A row's name: the title if known, marking playlists and channel pages. */
function rowName(url: string, known: Known | undefined): string {
  const name = known?.title ?? shortUrl(url);
  const kind = urlKind(url);
  if (kind === "playlist") return `Playlist · ${name}`;
  if (kind === "channel") return `Channel · ${name}`;
  return known?.live ? `● ${name}` : name;
}

function openExternal(target: string): void {
  const cmd =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", target]
      : process.platform === "darwin"
        ? ["open", target]
        : ["xdg-open", target];
  try {
    Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  } catch {
    // Nothing to open it with.
  }
}

/** The system's own clipboard command (`clip`, `pbcopy`, `wl-copy`, `xclip`). */
async function copyWithSystem(text: string): Promise<boolean> {
  const commands =
    process.platform === "win32"
      ? [["clip"]]
      : process.platform === "darwin"
        ? [["pbcopy"]]
        : [["wl-copy"], ["xclip", "-selection", "clipboard"]];
  for (const cmd of commands) {
    try {
      const proc = Bun.spawn(cmd, {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
      });
      proc.stdin.write(text);
      await proc.stdin.end();
      if ((await proc.exited) === 0) return true;
    } catch {
      // Not installed: try the next one.
    }
  }
  return false;
}

/** Cuts `text` to `width` cells with a trailing "…" (rows must not wrap). */
function fit(text: string, width: number): string {
  if (width <= 0) return "";
  return text.length <= width
    ? text
    : text.slice(0, Math.max(0, width - 1)) + "…";
}

/** 83 → "1:23", 3723 → "1:02:03". */
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

function bar(fraction: number, width: number): string {
  const filled = Math.round(clamp(fraction, 0, 1) * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

// --------------------------------------------------------------- widget ----

type Phase =
  | { kind: "idle" }
  | { kind: "tools"; label: string; fraction: number | null }
  | { kind: "loading" }
  | { kind: "buffering" }
  | { kind: "playing" }
  | { kind: "error"; message: string };

type Color = typeof TOKENS.primary;

const DOUBLE_CLICK_MS = 400;
const NOTICE_MS = 2500;
const SEEK_SECONDS = 10;
/** Errors in a row before the list stops skipping to the next video. */
const MAX_SKIPS = 3;

function YouTubePlayer({
  settings,
  updateSettings,
}: WidgetProps<PlayerSettings>) {
  const { lists, quality, volume } = settings;
  const listIndex = clamp(settings.list, 0, lists.length - 1);
  const list = lists[listIndex]!;
  const count = list.urls.length;
  const item = count > 0 ? clamp(settings.item, 0, count - 1) : 0;
  const url = list.urls[item] ?? null;

  const storage = useWidgetStorage();
  const renderer = useRenderer();
  const modal = useShellModal();
  const { width, height } = useWidgetSize();

  // Latest settings, for callbacks that outlive a render (dialogs, the deck).
  const latest = useRef(settings);
  latest.current = settings;
  const save = useCallback(
    (patch: Partial<PlayerSettings>) =>
      updateSettings({ ...latest.current, ...patch }),
    [updateSettings],
  );

  /** Bumped to (re)start playback; null while stopped. */
  const [run, setRun] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [media, setMedia] = useState<Media | null>(null);
  const [picture, setPicture] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [position, setPosition] = useState(0);
  const [muted, setMuted] = useState(false);
  const [cursor, setCursor] = useState(item);
  const [top, setTop] = useState(0);
  const [titles, setTitles] = useState<Record<string, Known>>({});
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  /** What "Expand" is doing, while it reads a playlist. */
  const [expanding, setExpanding] = useState<string | null>(null);
  const skips = useRef(0);
  const lastClick = useRef({ at: 0, index: -1 });

  const deck = useMemo(() => new Deck(), []);
  const attachA = useCallback(
    (node: VideoRenderable | null) => deck.attach(0, node),
    [deck],
  );
  const attachB = useCallback(
    (node: VideoRenderable | null) => deck.attach(1, node),
    [deck],
  );

  const flash = useCallback(
    (text: string, error = false) => setNotice({ text, error }),
    [],
  );
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  // ---- moving through the list

  /** Plays video `index` of the selected list. */
  const playAt = useCallback(
    (index: number) => {
      save({ item: index });
      setCursor(index);
      setPaused(false);
      setRun((r) => (r ?? 0) + 1);
    },
    [save],
  );

  /** Next (1) or previous (-1) video; `auto` when the current one ended. */
  const advance = useCallback(
    (step: number, auto = false) => {
      const s = latest.current;
      const l = s.lists[clamp(s.list, 0, s.lists.length - 1)]!;
      const n = l.urls.length;
      if (n === 0) return;
      let next = clamp(s.item, 0, n - 1) + step;
      if (next >= n) {
        if (auto && !s.repeat) {
          save({ item: 0 });
          setCursor(0);
          setRun(null);
          return;
        }
        next = 0;
      }
      if (next < 0) next = n - 1;
      save({ item: next });
      setCursor(next);
      setPaused(false);
      setRun((r) => (r === null ? null : r + 1));
    },
    [save],
  );

  const stop = useCallback(() => {
    setRun(null);
    setPaused(false);
  }, []);

  const togglePlay = useCallback(() => {
    if (run === null) {
      if (count > 0) playAt(item);
    } else if (media?.live) {
      stop(); // Pausing a live stream would fall behind it: stop instead.
    } else {
      setPaused((p) => !p);
    }
  }, [run, count, item, media, playAt, stop]);

  const switchList = useCallback(
    (step: number) => {
      const s = latest.current;
      const next = (clamp(s.list, 0, s.lists.length - 1) + step + s.lists.length) % s.lists.length;
      save({ list: next, item: 0 });
      setCursor(0);
      setTop(0);
      setPaused(false);
      setRun((r) => (r === null ? null : r + 1));
    },
    [save],
  );

  const removeAt = useCallback(
    (index: number) => {
      const s = latest.current;
      const at = clamp(s.list, 0, s.lists.length - 1);
      const l = s.lists[at]!;
      if (index < 0 || index >= l.urls.length) return;
      const lists = s.lists.map((x, i) =>
        i === at ? { ...x, urls: x.urls.filter((_, j) => j !== index) } : x,
      );
      const current = clamp(s.item, 0, Math.max(0, l.urls.length - 1));
      save({ lists, item: index < current ? current - 1 : current });
      setCursor((c) => clamp(c, 0, Math.max(0, l.urls.length - 2)));
    },
    [save],
  );

  // ---- expanding playlists

  const expandBusy = useRef(false);
  const expandAbort = useRef<AbortController | null>(null);
  useEffect(() => () => expandAbort.current?.abort(), []);

  /**
   * Puts the videos behind `target` (a playlist, a video in a playlist, or
   * a channel page) in the selected list, in place of `target` and in the
   * playlist's order. Videos the list already has are skipped. Needs only
   * yt-dlp. Resolves to an error message, or null when it worked.
   */
  const expand = useCallback(
    async (target: string): Promise<string | null> => {
      if (expandBusy.current) return "Already reading a playlist";
      expandBusy.current = true;
      const controller = new AbortController();
      expandAbort.current = controller;
      const { signal } = controller;
      const toolsDir = path.join(path.dirname(storage.folder), "_tools");
      try {
        setExpanding("Getting yt-dlp…");
        const tools = await ensureTools(
          toolsDir,
          (p) => {
            if (signal.aborted) return;
            setExpanding(
              p.fraction === null
                ? p.label
                : `${p.label} ${Math.floor(p.fraction * 100)}%`,
            );
          },
          false,
        );
        setExpanding("Reading the playlist…");
        const before = latest.current;
        const size =
          before.lists[clamp(before.list, 0, before.lists.length - 1)]!.urls
            .length;
        // Room for the videos where the playlist's own row was.
        const room = MAX_URLS - size + 1;
        if (room < 1) return `A list holds up to ${MAX_URLS} videos`;
        const found = await expandPlaylist(tools, target, room, signal);
        if (signal.aborted) return "Stopped";

        // The list may have changed while yt-dlp read: use it as it is now.
        const s = latest.current;
        const at = clamp(s.list, 0, s.lists.length - 1);
        const l = s.lists[at]!;
        const index = l.urls.indexOf(target);
        if (index < 0) return "The playlist is no longer in the list";
        if (found.videos.length === 0) return `No videos in ${found.title}`;

        const already = new Set(
          l.urls.filter((_, i) => i !== index).map(videoKey),
        );
        const added: Expanded["videos"] = [];
        for (const video of found.videos) {
          const key = videoKey(video.url);
          if (already.has(key)) continue;
          already.add(key);
          added.push(video);
        }
        const fits = added.slice(0, MAX_URLS - (l.urls.length - 1));
        const urls = [
          ...l.urls.slice(0, index),
          ...fits.map((v) => v.url),
          ...l.urls.slice(index + 1),
        ];
        // The video that plays stays the same. If it was the playlist's
        // row, the video that row played (watch?v=…&list=…), or the first.
        const current = clamp(s.item, 0, Math.max(0, l.urls.length - 1));
        const played = fits.findIndex((v) => videoKey(v.url) === videoKey(target));
        const item =
          current < index
            ? current
            : current > index
              ? current - 1 + fits.length
              : index + Math.max(0, played);
        save({
          lists: s.lists.map((x, i) => (i === at ? { ...x, urls } : x)),
          item: clamp(item, 0, Math.max(0, urls.length - 1)),
        });
        setCursor(clamp(index, 0, Math.max(0, urls.length - 1)));
        setTitles((t) => {
          const next = { ...t };
          for (const v of fits) {
            if (v.title && !next[v.url]) next[v.url] = { title: v.title };
          }
          return next;
        });
        const skipped = found.videos.length - fits.length;
        flash(
          fits.length === 0
            ? `${found.title}: its videos were already in the list`
            : `Added ${fits.length} video${fits.length === 1 ? "" : "s"} from ${found.title}` +
                (skipped > 0 ? ` (${skipped} already here or over the limit)` : ""),
        );
        return null;
      } catch (error) {
        return isAbort(error) ? "Stopped" : messageOf(error);
      } finally {
        expandBusy.current = false;
        if (expandAbort.current === controller) expandAbort.current = null;
        if (!signal.aborted) setExpanding(null);
      }
    },
    [save, storage, flash],
  );
  // The play effect and the add dialog call it without depending on it.
  const expandNow = useRef(expand);
  expandNow.current = expand;

  /** "Expand" (e): the selected row's playlist. */
  const expandSelected = useCallback(
    (index: number) => {
      const target = latest.current.lists[
        clamp(latest.current.list, 0, latest.current.lists.length - 1)
      ]!.urls[index];
      if (!target || !canExpand(target)) {
        flash("Select a playlist or a channel to expand it", true);
        return;
      }
      void expandNow.current(target).then((error) => {
        if (error) flash(error, true);
      });
    },
    [flash],
  );

  /** From the add dialog; with `expandThem`, playlists become their videos. */
  const addUrls = useCallback(
    (urls: string[], expandThem: boolean) => {
      const s = latest.current;
      const at = clamp(s.list, 0, s.lists.length - 1);
      const lists = s.lists.map((l, i) =>
        i === at ? { ...l, urls: [...l.urls, ...urls].slice(0, MAX_URLS) } : l,
      );
      save({ lists });
      flash(urls.length === 1 ? "Added 1 URL" : `Added ${urls.length} URLs`);
      if (!expandThem) return;
      void (async () => {
        for (const target of urls.filter(canExpand)) {
          const error = await expandNow.current(target);
          if (error) flash(error, true);
        }
      })();
    },
    [save, flash],
  );

  const openAdd = useCallback(() => {
    modal.show(
      <AddDialog
        listName={list.name}
        onAdd={addUrls}
        onClose={() => modal.close()}
      />,
    );
  }, [modal, list.name, addUrls]);

  const copyUrl = useCallback(
    (target: string) => {
      try {
        renderer.copyToClipboardOSC52(target);
      } catch {
        // The terminal can't; the system command below still can.
      }
      void copyWithSystem(target);
      flash("Copied the URL");
    },
    [renderer, flash],
  );

  // ---- playback

  deck.events = {
    picture: setPicture,
    waiting: setWaiting,
    position: setPosition,
    finished: () => advance(1, true),
    failed: (message) => setPhase({ kind: "error", message }),
  };

  // Restarts only when the video changes: expanding the playlist of the
  // video that plays (watch?v=X&list=Y becomes watch?v=X) doesn't stop it.
  const playKey = url ? videoKey(url) : null;
  const playUrl = useRef(url);
  playUrl.current = url;

  useEffect(() => {
    const url = playUrl.current;
    if (run === null || !url) {
      setPhase({ kind: "idle" });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const dir = path.join(storage.folder, `stream-${run}`);
    const toolsDir = path.join(path.dirname(storage.folder), "_tools");
    let stream: Stream | null = null;
    setMedia(null);
    setPosition(0);
    setWaiting(false);

    void (async () => {
      if (urlKind(url) !== "video") {
        // A playlist or a channel: its videos take its place in the list,
        // and the first one plays (this effect runs again for it).
        setPhase({ kind: "loading" });
        const error = await expandNow.current(url);
        if (error && !signal.aborted) setPhase({ kind: "error", message: error });
        return;
      }
      setPhase({ kind: "tools", label: "Getting ready…", fraction: null });
      const tools = await ensureTools(toolsDir, (progress) => {
        if (!signal.aborted) setPhase({ kind: "tools", ...progress });
      });
      if (signal.aborted) return;
      setPhase({ kind: "loading" });
      const found = await resolveWithUpdate(tools, url, quality, signal, () =>
        setPhase({ kind: "tools", label: "Updating yt-dlp…", fraction: null }),
      );
      if (signal.aborted) return;
      setMedia(found);
      setTitles((t) => ({ ...t, [url]: { title: found.title, live: found.live } }));
      setPhase({ kind: "buffering" });
      await storage.ensure();
      await fs.rm(dir, { recursive: true, force: true });
      if (signal.aborted) return;
      stream = new Stream(tools, found, dir, quality, () => deck.update());
      deck.load(stream, found.live);
      void stream.start();
    })().catch((error) => {
      if (!signal.aborted && !isAbort(error)) {
        setPhase({ kind: "error", message: messageOf(error) });
      }
    });

    return () => {
      controller.abort();
      deck.load(null);
      stream?.stop();
      // The players have let go of the files by now; ffmpeg may need a moment.
      setTimeout(() => {
        void fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }, 1000);
    };
  }, [run, playKey, quality, storage, deck]);

  // Playing once the first frame shows.
  useEffect(() => {
    if (picture && (phase.kind === "buffering" || phase.kind === "loading")) {
      setPhase({ kind: "playing" });
      skips.current = 0;
    }
  }, [picture, phase.kind]);

  useEffect(() => {
    deck.setPlaying(run !== null && !paused);
  }, [deck, run, paused, picture]);

  // A video that fails is skipped after a few seconds, unless several in a
  // row did (then the list stops on the error).
  useEffect(() => {
    if (phase.kind !== "error" || run === null || count < 2) return;
    if (skips.current >= MAX_SKIPS) return;
    const t = setTimeout(() => {
      skips.current++;
      advance(1, true);
    }, 5000);
    return () => clearTimeout(t);
  }, [phase, run, count, advance]);

  // Leftover pieces from a previous run (weeggi closed while playing).
  useEffect(() => {
    void (async () => {
      const entries = await fs.readdir(storage.folder).catch(() => []);
      for (const name of entries) {
        if (name.startsWith("stream-")) {
          await fs
            .rm(path.join(storage.folder, name), { recursive: true, force: true })
            .catch(() => {});
        }
      }
    })();
  }, [storage]);

  // ---- titles: saved ones, then YouTube's oEmbed for the rest

  const titlesFile = path.join(storage.folder, "titles.json");
  const [titlesLoaded, setTitlesLoaded] = useState(false);
  useEffect(() => {
    let gone = false;
    void readJson(titlesFile).then((saved) => {
      if (gone) return;
      if (saved && typeof saved === "object") {
        setTitles((t) => ({ ...(saved as Record<string, Known>), ...t }));
      }
      setTitlesLoaded(true);
    });
    return () => {
      gone = true;
    };
  }, [titlesFile]);

  // Asked once per URL (oEmbed has no title for a channel's /live page;
  // yt-dlp gives one when it plays). Runs again only when the list changes.
  const asked = useRef(new Set<string>());
  const titlesNow = useRef(titles);
  titlesNow.current = titles;
  useEffect(() => {
    if (!titlesLoaded) return;
    const missing = list.urls.filter(
      (u) => !titlesNow.current[u] && !asked.current.has(u),
    );
    if (missing.length === 0) return;
    const controller = new AbortController();
    void (async () => {
      for (const u of missing) {
        asked.current.add(u);
        const title = await fetchTitle(u, controller.signal);
        if (controller.signal.aborted) {
          asked.current.delete(u); // Interrupted: ask again next time.
          return;
        }
        if (title) setTitles((t) => (t[u] ? t : { ...t, [u]: { title } }));
      }
    })();
    return () => controller.abort();
  }, [titlesLoaded, list.urls]);

  useEffect(() => {
    if (!titlesLoaded) return;
    const t = setTimeout(() => {
      void (async () => {
        await storage.ensure();
        await fs.writeFile(titlesFile, JSON.stringify(titles, null, 2));
      })().catch(() => {});
    }, 1000);
    return () => clearTimeout(t);
  }, [titles, titlesLoaded, titlesFile, storage]);

  // ---- topbar and keys

  const playing = run !== null;
  const actions = useMemo<WidgetAction[]>(
    () => [
      { icon: "+", label: "add URLs", onPress: openAdd },
      { icon: "◂", label: "previous video", onPress: () => advance(-1) },
      playing
        ? { icon: "◼", label: "stop", onPress: stop }
        : { icon: "▷", label: "play", onPress: togglePlay },
      { icon: "▸", label: "next video", onPress: () => advance(1) },
    ],
    [openAdd, advance, playing, stop, togglePlay],
  );
  useWidgetTopbar(`YouTube · ${list.name}`, actions);

  const moveCursor = (next: number) => {
    if (count === 0) return;
    setCursor(clamp(next, 0, count - 1));
  };

  useWidgetKeyboard((key) => {
    const ch = key.sequence;
    if (key.name === "space") togglePlay();
    else if (ch === "s") stop();
    else if (ch === "n") advance(1);
    else if (ch === "p") advance(-1);
    else if (key.name === "left") deck.seekBy(-SEEK_SECONDS);
    else if (key.name === "right") deck.seekBy(SEEK_SECONDS);
    else if (key.name === "up" || ch === "k") moveCursor(cursor - 1);
    else if (key.name === "down" || ch === "j") moveCursor(cursor + 1);
    else if (key.name === "home") moveCursor(0);
    else if (key.name === "end") moveCursor(count - 1);
    else if (key.name === "return") {
      if (count > 0) playAt(clamp(cursor, 0, count - 1));
    } else if (ch === "[") switchList(-1);
    else if (ch === "]") switchList(1);
    else if (ch === "a") openAdd();
    else if (ch === "e") expandSelected(cursor);
    else if (ch === "x" || key.name === "delete") removeAt(cursor);
    else if (ch === "+" || ch === "=") {
      save({ volume: Math.round(clamp(volume + 0.1, 0, 1) * 10) / 10 });
      setMuted(false);
    } else if (ch === "-" || ch === "_") {
      save({ volume: Math.round(clamp(volume - 0.1, 0, 1) * 10) / 10 });
    } else if (ch === "m") setMuted((m) => !m);
    else if (ch === "o") {
      const target = list.urls[cursor] ?? url;
      if (target) openExternal(target);
    } else if (ch === "y") {
      const target = list.urls[cursor] ?? url;
      if (target) copyUrl(target);
    }
  });

  // ---- layout

  const narrow = width < 40;
  const wide = width >= 72 && height >= 8;
  const queueWidth = wide ? clamp(Math.floor(width * 0.36), 24, 44) : width;
  const playerWidth = wide ? width - queueWidth - SPACING.gap : width;
  const showButtons = height >= 12;
  // Column layout: the list takes about a third of the rows, if there is room.
  const queueRows = wide
    ? Math.max(1, height - 1)
    : height >= 16
      ? Math.max(2, Math.min(count || 1, Math.floor(height * 0.3)))
      : 0;
  const showQueue = queueRows > 0;

  const shownCursor = clamp(cursor, 0, Math.max(0, count - 1));
  const selectedUrl = list.urls[shownCursor];
  const selectedExpands = selectedUrl ? canExpand(selectedUrl) : false;
  const queueTop = clamp(
    Math.max(Math.min(top, shownCursor), shownCursor - queueRows + 1),
    0,
    Math.max(0, count - queueRows),
  );
  useEffect(() => {
    if (queueTop !== top) setTop(queueTop);
  }, [queueTop, top]);

  const known = url ? titles[url] : undefined;
  const title =
    media?.title ??
    (!url ? "" : urlKind(url) === "video" ? (known?.title ?? shortUrl(url)) : rowName(url, known));
  const live = media?.live ?? known?.live ?? false;

  const status = ((): { text: string; color: Color } => {
    if (notice) {
      return {
        text: notice.text,
        color: notice.error ? TOKENS.danger : TOKENS.primary,
      };
    }
    if (expanding) return { text: expanding, color: TOKENS.text.muted };
    if (count === 0) return { text: "This list is empty", color: TOKENS.text.muted };
    switch (phase.kind) {
      case "idle":
        return {
          text: narrow ? "Stopped" : "Stopped · Space to play",
          color: TOKENS.text.muted,
        };
      case "tools":
        return {
          text:
            phase.fraction === null
              ? phase.label
              : `${phase.label} ${Math.floor(phase.fraction * 100)}%`,
          color: TOKENS.text.muted,
        };
      case "loading":
        return { text: "Loading…", color: TOKENS.text.muted };
      case "buffering":
        return { text: "Buffering…", color: TOKENS.text.muted };
      case "error":
        return { text: phase.message, color: TOKENS.danger };
      case "playing": {
        if (waiting) return { text: "Buffering…", color: TOKENS.text.muted };
        if (live) return { text: "● Live", color: TOKENS.success };
        const time = media?.duration
          ? `${clock(position)} / ${clock(media.duration)}`
          : clock(position);
        return {
          text: paused ? `Paused · ${time}` : time,
          color: paused ? TOKENS.text.muted : TOKENS.primary,
        };
      }
    }
  })();
  const volumeText = muted ? "muted" : `vol ${Math.round(volume * 100)}%`;
  const rightText = narrow ? volumeText : `${quality}p · ${volumeText}`;

  // What the video area says while there is no picture.
  const overlay = ((): { lines: string[]; color: Color } | null => {
    if (picture) return null;
    if (count === 0) {
      return { lines: ["This list is empty", "a to add YouTube URLs"], color: TOKENS.text.muted };
    }
    switch (phase.kind) {
      case "idle":
        return { lines: ["▷", "Space or click to play"], color: TOKENS.text.muted };
      case "tools": {
        const lines = [phase.label];
        if (phase.fraction !== null) {
          const w = clamp(playerWidth - 10, 6, 30);
          lines.push(`${bar(phase.fraction, w)} ${Math.floor(phase.fraction * 100)}%`);
        } else lines.push("One-time setup of yt-dlp and ffmpeg");
        return { lines, color: TOKENS.text.muted };
      }
      case "loading":
        return { lines: ["Loading…"], color: TOKENS.text.muted };
      case "buffering":
      case "playing":
        return { lines: ["Buffering…"], color: TOKENS.text.muted };
      case "error":
        return {
          lines: [phase.message, count > 1 ? "n for the next video" : "Space to try again"],
          color: TOKENS.danger,
        };
    }
  })();

  const onRowPress = (index: number) => {
    const now = Date.now();
    const double =
      lastClick.current.index === index &&
      now - lastClick.current.at < DOUBLE_CLICK_MS;
    lastClick.current = { at: now, index };
    setCursor(index);
    if (double) playAt(index);
  };

  const player = (
    <box flexDirection="column" flexGrow={1} flexShrink={1} width={playerWidth}>
      <box
        flexGrow={1}
        flexShrink={1}
        position="relative"
        backgroundColor={TOKENS.container.surface}
        onMouseDown={togglePlay}
      >
        <video
          ref={attachA}
          position="absolute"
          left={0}
          top={0}
          width="100%"
          height="100%"
          volume={volume}
          muted={muted}
        />
        <video
          ref={attachB}
          position="absolute"
          left={0}
          top={0}
          width="100%"
          height="100%"
          volume={volume}
          muted={muted}
        />
        {overlay && (
          <box
            position="absolute"
            left={0}
            top={0}
            width="100%"
            height="100%"
            zIndex={1}
            flexDirection="column"
            justifyContent="center"
            alignItems="center"
          >
            {overlay.lines.map((line, i) => (
              <text
                key={i}
                fg={overlay.color}
                wrapMode="none"
                content={fit(line, playerWidth - 2)}
              />
            ))}
          </box>
        )}
      </box>
      <text
        fg={TOKENS.primary}
        attributes={TextAttributes.BOLD}
        wrapMode="none"
        content={fit(title || " ", playerWidth)}
      />
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text
          fg={status.color}
          wrapMode="none"
          content={fit(status.text, playerWidth - rightText.length - 1)}
        />
        <text fg={TOKENS.text.muted} wrapMode="none" content={rightText} />
      </box>
      <Show when={showButtons}>
        <box flexDirection="row" gap={SPACING.gap} flexShrink={0} marginTop={SPACING.gap}>
          <Button label={narrow ? "◂" : "◂ Prev"} grow onPress={() => advance(-1)} />
          <Button
            label={
              !playing ? "Play" : live ? "Stop" : paused ? "Resume" : "Pause"
            }
            variant="primary"
            grow
            onPress={togglePlay}
          />
          <Button label={narrow ? "▸" : "Next ▸"} grow onPress={() => advance(1)} />
          <Button label={narrow ? "+" : "+ Add"} grow onPress={openAdd} />
          <Button
            label={expanding ? "Reading…" : "Expand"}
            grow
            disabled={!selectedExpands || expanding !== null}
            onPress={() => expandSelected(shownCursor)}
          />
        </box>
      </Show>
    </box>
  );

  const queue = showQueue && (
    <Queue
      lists={lists}
      listIndex={listIndex}
      titles={titles}
      current={item}
      playing={playing}
      cursor={shownCursor}
      top={queueTop}
      rows={queueRows}
      width={queueWidth}
      onList={switchList}
      onPress={onRowPress}
      onScroll={(step) =>
        setTop(clamp(queueTop + step, 0, Math.max(0, count - queueRows)))
      }
    />
  );

  return (
    <box flexDirection={wide ? "row" : "column"} flexGrow={1} gap={SPACING.gap}>
      {player}
      {queue}
    </box>
  );
}

function Queue({
  lists,
  listIndex,
  titles,
  current,
  playing,
  cursor,
  top,
  rows,
  width,
  onList,
  onPress,
  onScroll,
}: {
  lists: Playlist[];
  listIndex: number;
  titles: Record<string, Known>;
  current: number;
  playing: boolean;
  cursor: number;
  top: number;
  rows: number;
  width: number;
  onList: (step: number) => void;
  onPress: (index: number) => void;
  onScroll: (step: number) => void;
}) {
  const list = lists[listIndex]!;
  const urls = list.urls;
  const counter = `${listIndex + 1}/${lists.length}`;
  const many = lists.length > 1;
  const nameWidth = width - (many ? 4 : 0) - counter.length - 1;
  const digits = String(urls.length).length;

  return (
    <box flexDirection="column" flexShrink={0} width={width}>
      <box flexDirection="row" height={1} flexShrink={0}>
        {many && (
          <box onMouseDown={() => onList(-1)}>
            <text fg={TOKENS.primary} content="◂ " selectable={false} />
          </box>
        )}
        <box flexGrow={1} flexShrink={1}>
          <text
            fg={TOKENS.primary}
            attributes={TextAttributes.BOLD}
            wrapMode="none"
            content={fit(list.name, nameWidth)}
          />
        </box>
        {many && (
          <box onMouseDown={() => onList(1)}>
            <text fg={TOKENS.primary} content=" ▸" selectable={false} />
          </box>
        )}
        <text fg={TOKENS.text.muted} content={` ${counter}`} />
      </box>
      <box
        flexDirection="column"
        flexShrink={0}
        height={rows}
        onMouseScroll={(event) =>
          onScroll(event.scroll?.direction === "up" ? -1 : 1)
        }
      >
        {urls.length === 0 ? (
          <text fg={TOKENS.text.muted} content={fit("Empty · a adds URLs", width)} />
        ) : (
          urls.slice(top, top + rows).map((u, i) => {
            const at = top + i;
            const isCurrent = at === current;
            const name = rowName(u, titles[u]);
            const marker = isCurrent ? (playing ? "▶" : "▷") : " ";
            const label = `${marker} ${String(at + 1).padStart(digits)} ${name}`;
            return (
              <box
                key={`${at}-${u}`}
                height={1}
                flexShrink={0}
                backgroundColor={at === cursor ? TOKENS.container.surface : undefined}
                onMouseDown={() => onPress(at)}
              >
                <text
                  fg={isCurrent ? TOKENS.primary : TOKENS.text.muted}
                  attributes={isCurrent ? TextAttributes.BOLD : TextAttributes.NONE}
                  wrapMode="none"
                  selectable={false}
                  content={fit(label, width)}
                />
              </box>
            );
          })
        )}
      </box>
    </box>
  );
}

// ----------------------------------------------------------- add dialog ----

function AddDialog({
  listName,
  onAdd,
  onClose,
}: {
  listName: string;
  /** `expandThem`: playlists and channels become their videos. */
  onAdd: (urls: string[], expandThem: boolean) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>();
  const playlists = parseUrls(text).ok.filter(canExpand).length;

  const submit = (expandThem: boolean) => {
    const { ok, bad } = parseUrls(text);
    if (bad.length > 0) {
      setError(`Not a YouTube URL: ${fit(bad[0]!, 40)}`);
      return;
    }
    if (ok.length === 0) {
      setError("Paste one or more YouTube URLs");
      return;
    }
    onAdd(ok, expandThem);
    onClose();
  };
  // Enter does what the primary button says.
  const form = useFormFocus(1, () => submit(playlists > 0));

  return (
    <Modal title={`Add to ${listName}`}>
      <TextField
        label="YouTube URLs (several: separate them with spaces)"
        value={text}
        placeholder="https://www.youtube.com/watch?v=…"
        maxLength={4000}
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={(value) => {
          setText(value);
          setError(undefined);
        }}
        onSubmit={() => submit(playlists > 0)}
        error={error}
      />
      <text
        fg={TOKENS.text.muted}
        content={
          playlists > 0
            ? "Add videos puts the videos of each playlist or channel in the list; Add keeps the URL as one row."
            : "Videos, live streams, a channel's /live page, playlists and channels."
        }
      />
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={onClose} />
        {playlists > 0 ? (
          <>
            <Button label="Add" onPress={() => submit(false)} />
            <Button
              label="Add videos"
              variant="primary"
              onPress={() => submit(true)}
            />
          </>
        ) : (
          <Button label="Add" variant="primary" onPress={() => submit(false)} />
        )}
      </box>
    </Modal>
  );
}

// ------------------------------------------------------ settings dialog ----

function PlayerSettingsDialog({
  settings,
  save,
  close,
}: WidgetSettingsProps<PlayerSettings>) {
  const [lists, setLists] = useState<Playlist[]>(settings.lists);
  const [at, setAt] = useState(
    clamp(settings.list, 0, settings.lists.length - 1),
  );
  const [adding, setAdding] = useState("");
  const [addError, setAddError] = useState<string | undefined>();
  const [quality, setQuality] = useState<Quality>(settings.quality);
  const [repeat, setRepeat] = useState(settings.repeat);
  const current = lists[at]!;

  const patch = (next: Playlist) =>
    setLists(lists.map((l, i) => (i === at ? next : l)));

  const add = () => {
    const { ok, bad } = parseUrls(adding);
    if (bad.length > 0) {
      setAddError(`Not a YouTube URL: ${fit(bad[0]!, 40)}`);
      return false;
    }
    if (ok.length === 0) {
      setAddError("Paste one or more YouTube URLs");
      return false;
    }
    if (current.urls.length + ok.length > MAX_URLS) {
      setAddError(`At most ${MAX_URLS} videos in a list`);
      return false;
    }
    patch({ ...current, urls: [...current.urls, ...ok] });
    setAdding("");
    setAddError(undefined);
    return true;
  };

  const newList = () => {
    if (lists.length >= MAX_LISTS) return;
    setLists([...lists, { name: `List ${lists.length + 1}`, urls: [] }]);
    setAt(lists.length);
  };

  const deleteList = () => {
    if (lists.length <= 1) return;
    const next = lists.filter((_, i) => i !== at);
    setLists(next);
    setAt(Math.min(at, next.length - 1));
  };

  const submit = () => {
    // The list shown here becomes the selected one. Its video stays
    // selected if it is still in it.
    const oldUrl = settings.lists[settings.list]?.urls[settings.item];
    const found =
      at === settings.list && oldUrl ? lists[at]!.urls.indexOf(oldUrl) : -1;
    save({
      lists: lists.map((l) => ({
        name: l.name.trim().slice(0, MAX_NAME) || "List",
        urls: l.urls,
      })),
      list: at,
      item: Math.max(0, found),
      quality,
      volume: settings.volume,
      repeat,
    });
  };

  // Fields: 0 list name, 1 URLs to add (Enter adds them).
  const form = useFormFocus(2, submit);
  const visibleUrls = Math.max(1, Math.min(current.urls.length, 6));

  return (
    <Modal title="YouTube Player settings">
      <box flexDirection="row" gap={SPACING.gap} flexShrink={0}>
        <Button
          label="◂"
          disabled={lists.length < 2}
          onPress={() => setAt((at - 1 + lists.length) % lists.length)}
        />
        <box flexGrow={1} justifyContent="center">
          <text
            fg={TOKENS.text.muted}
            wrapMode="none"
            content={`List ${at + 1} of ${lists.length}`}
          />
        </box>
        <Button
          label="▸"
          disabled={lists.length < 2}
          onPress={() => setAt((at + 1) % lists.length)}
        />
        <Button
          label="New list"
          disabled={lists.length >= MAX_LISTS}
          onPress={newList}
        />
        <Button
          label="Delete list"
          variant="danger"
          disabled={lists.length <= 1}
          onPress={deleteList}
        />
      </box>
      <TextField
        key={`name-${at}`}
        label="List name"
        value={current.name}
        maxLength={MAX_NAME}
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={(value) => patch({ ...current, name: value })}
        onSubmit={form.next}
      />
      <box flexDirection="column" flexShrink={0}>
        <text
          fg={TOKENS.text.muted}
          content={`Videos (${current.urls.length})`}
        />
        <scrollbox height={visibleUrls}>
          {current.urls.length === 0 ? (
            <text fg={TOKENS.text.muted} content="None yet: add URLs below" />
          ) : (
            current.urls.map((u, i) => (
              <box
                key={`${i}-${u}`}
                flexDirection="row"
                height={1}
                gap={SPACING.gap}
              >
                <box flexGrow={1} flexShrink={1} overflow="hidden">
                  <text
                    fg={TOKENS.primary}
                    wrapMode="none"
                    content={`${i + 1}. ${shortUrl(u)}`}
                  />
                </box>
                <Button
                  label="Remove"
                  variant="danger"
                  onPress={() =>
                    patch({
                      ...current,
                      urls: current.urls.filter((_, j) => j !== i),
                    })
                  }
                />
              </box>
            ))
          )}
        </scrollbox>
      </box>
      <TextField
        label="Add URLs (Enter adds them)"
        value={adding}
        placeholder="https://www.youtube.com/watch?v=…"
        maxLength={4000}
        focused={form.index === 1}
        onFocus={() => form.focus(1)}
        onChange={(value) => {
          setAdding(value);
          setAddError(undefined);
        }}
        onSubmit={() => {
          if (adding.trim() === "") form.next();
          else add();
        }}
        error={addError}
      />
      <box flexDirection="row" gap={SPACING.gap} flexShrink={0}>
        <box justifyContent="center">
          <text fg={TOKENS.text.muted} content="Quality" />
        </box>
        {QUALITIES.map((q) => (
          <Button
            key={q}
            label={`${q}p`}
            variant={q === quality ? "primary" : "secondary"}
            onPress={() => setQuality(q)}
          />
        ))}
      </box>
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button
          label={repeat ? "Repeat list: on" : "Repeat list: off"}
          onPress={() => setRepeat(!repeat)}
        />
        <Button
          label="Examples"
          onPress={() => {
            setLists(EXAMPLE_LISTS);
            setAt(0);
          }}
        />
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}

// ---------------------------------------------------------- definition ----

const youtubePlayer: WidgetDefinition<PlayerSettings> = {
  apiVersion: 1,
  // Stored in every layout.json that uses this widget: never rename it.
  type: "youtube-player",
  title: "YouTube Player",
  description:
    "Plays YouTube videos and live streams from lists of URLs, in the tile",
  defaultSettings: DEFAULTS,
  minW: 30,
  minH: 8, // topbar + 2 padding + video, title, status
  defaultW: 8,
  defaultH: 22,
  parseSettings,
  Component: YouTubePlayer,
  Settings: PlayerSettingsDialog,
};

export default youtubePlayer;
