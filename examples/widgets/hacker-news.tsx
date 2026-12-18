/**
 * Example third-party widget: Hacker News. Copy this file to
 * ~/.config/weeggi/widgets/ and add it with Ctrl+N.
 *
 * It reads a Hacker News list (front page, newest, Ask, Show or best) from
 * the official Hacker News API. Set "Read with" to WebView in ≡ (or
 * "source": "webview") to read news.ycombinator.com itself with Bun's
 * headless browser, `Bun.WebView`, the way a browser does; that needs
 * Chrome, Edge, Chromium or Brave (or macOS), and falls back to the API
 * when it fails.
 *
 * From the links it builds a page, `index.html`, in the widget's folder
 * (~/.config/weeggi/widgets/hacker-news/<id>/), and opens it in your browser
 * with ↗. The last list is also saved there, so it shows at once after a
 * restart.
 *
 * Network: hacker-news.firebaseio.com (API), or news.ycombinator.com
 * (WebView). Runs: a headless browser while it refreshes or loads more (only
 * with WebView), your default browser when you open a link, and the clipboard command (clip,
 * pbcopy, wl-copy or xclip) when you copy one.
 *
 * Mouse: the wheel scrolls the list · a click copies the story's link · a
 * double click opens it · "Load more" adds the next, older page under the
 * list.
 *
 * Keys (while active): ↑/↓ or k/j select · Enter open the link · y copy it
 * · c open the comments · m load more · r refresh · o open the built page.
 *
 * Settings (layout.json):
 *   { "feed": "news", "pages": 1, "refreshMinutes": 15, "source": "api" }
 */
import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import fs from "node:fs/promises";
import path from "node:path";
import { TextAttributes } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import {
  Button,
  Modal,
  SPACING,
  TextField,
  TOKENS,
  useFormFocus,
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

const FEEDS = {
  news: { label: "Front page", path: "news", api: "topstories" },
  newest: { label: "Newest", path: "newest", api: "newstories" },
  ask: { label: "Ask HN", path: "ask", api: "askstories" },
  show: { label: "Show HN", path: "show", api: "showstories" },
  best: { label: "Best", path: "best", api: "beststories" },
} as const;

type Feed = keyof typeof FEEDS;
type Source = "webview" | "api";

type HnSettings = {
  feed: Feed;
  /** Pages of 30 stories (1-3). */
  pages: number;
  /** 0 = only when you press r / ↻. */
  refreshMinutes: number;
  source: Source;
};

const DEFAULTS: HnSettings = {
  feed: "news",
  pages: 1,
  refreshMinutes: 15,
  source: "api",
};

const MAX_PAGES = 3;

/** Wrong values fall back to the default: none of them can break the widget. */
function parseSettings(raw: RawSettings): HnSettings {
  const out = { ...DEFAULTS };
  if (typeof raw.feed === "string" && raw.feed in FEEDS)
    out.feed = raw.feed as Feed;
  if (isInt(raw.pages, 1, MAX_PAGES)) out.pages = raw.pages;
  if (isInt(raw.refreshMinutes, 0, 24 * 60))
    out.refreshMinutes = raw.refreshMinutes;
  if (raw.source === "webview" || raw.source === "api") out.source = raw.source;
  return out;
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

// ------------------------------------------------------------- stories ----

type Story = {
  id: string;
  title: string;
  /** The link, or the item page for Ask HN posts without one. */
  url: string;
  site: string | null;
  points: number;
  comments: number;
  /** "2 hours ago" */
  age: string | null;
};

type Snapshot = {
  stories: Story[];
  feed: Feed;
  /** ms since epoch */
  fetchedAt: number;
  via: "WebView" | "API";
  /**
   * Where the next, older stories are: the page's "More" link (WebView), or
   * how many story ids of the API list are already loaded. null = no more.
   */
  next: string | number | null;
};

/** A batch of stories and where the batch after it is. */
type Batch = { stories: Story[]; next: string | number | null };

const HN = "https://news.ycombinator.com";
const itemUrl = (id: string) => `${HN}/item?id=${id}`;
const feedUrl = (feed: Feed) => `${HN}/${FEEDS[feed].path}`;
const PAGE_SIZE = 30;
const TIMEOUT_MS = 30_000;

/** Runs inside the page: the story rows, and the "More" link under them. */
const SCRAPE = `({
  more: document.querySelector("a.morelink")?.href ?? null,
  rows: [...document.querySelectorAll("tr.athing")].map(tr => {
    const a = tr.querySelector(".titleline > a");
    const sub = tr.nextElementSibling;
    const links = sub ? [...sub.querySelectorAll("a")] : [];
    const discuss = links.find(l => /comment|discuss/.test(l.textContent));
    return {
      id: tr.id,
      title: a ? a.textContent : "",
      url: a ? a.href : "",
      site: tr.querySelector(".sitestr")?.textContent ?? null,
      points: parseInt(sub?.querySelector(".score")?.textContent ?? "0") || 0,
      comments: discuss ? parseInt(discuss.textContent) || 0 : 0,
      age: sub?.querySelector(".age")?.textContent ?? null,
    };
  }),
})`;

type WebViewLike = {
  navigate(url: string): Promise<void>;
  evaluate(script: string): Promise<unknown>;
  close(): void;
};

/** `Bun.WebView` when this Bun has it (it is still experimental). */
function webViewClass(): (new (options?: object) => WebViewLike) | null {
  const WebView = (Bun as unknown as { WebView?: unknown }).WebView;
  return typeof WebView === "function" ? (WebView as never) : null;
}

/**
 * Reads `pages` pages in a headless browser, from `start` on, following each
 * page's "More" link (it works for every feed, `newest` included).
 */
async function viaWebView(
  start: string,
  pages: number,
  signal: AbortSignal,
): Promise<Batch> {
  const WebView = webViewClass();
  if (!WebView) throw new Error("Bun.WebView is not available in this Bun");
  // Never attach to a Chrome you have open: spawn a private headless one.
  const view = new WebView(
    process.platform === "darwin"
      ? {}
      : { backend: { type: "chrome", url: false } },
  );
  const onAbort = () => view.close();
  signal.addEventListener("abort", onAbort);
  try {
    const stories: Story[] = [];
    let next: string | null = start;
    for (let page = 0; page < pages && next; page++) {
      await view.navigate(next);
      if (signal.aborted) throw signal.reason;
      const result = (await view.evaluate(SCRAPE)) as {
        rows?: unknown;
        more?: unknown;
      } | null;
      if (!result || !Array.isArray(result.rows))
        throw new Error("Unexpected page content");
      stories.push(
        ...result.rows.map(cleanStory).filter((s): s is Story => s !== null),
      );
      next = hnUrl(result.more);
    }
    if (stories.length === 0) throw new Error("No stories on the page");
    return { stories, next };
  } finally {
    signal.removeEventListener("abort", onAbort);
    view.close();
  }
}

/** Only links back to Hacker News are followed for "More". */
function hnUrl(value: unknown): string | null {
  const url = safeUrl(value);
  return url && url.startsWith(`${HN}/`) ? url : null;
}

/** The page's values are untrusted: keep only well-formed stories. */
function cleanStory(row: unknown): Story | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const id = typeof r.id === "string" && /^\d+$/.test(r.id) ? r.id : null;
  const title = typeof r.title === "string" ? r.title.trim() : "";
  if (!id || !title) return null;
  return {
    id,
    title,
    url: safeUrl(r.url) ?? itemUrl(id),
    site: typeof r.site === "string" ? r.site : null,
    points: typeof r.points === "number" ? r.points : 0,
    comments: typeof r.comments === "number" ? r.comments : 0,
    age: typeof r.age === "string" ? r.age : null,
  };
}

function safeUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/**
 * The official API (Firebase): the feed's id list (up to 500), then one
 * request per story for `count` stories from `offset` on.
 */
async function viaApi(
  feed: Feed,
  offset: number,
  count: number,
  signal: AbortSignal,
): Promise<Batch> {
  const base = "https://hacker-news.firebaseio.com/v0";
  const res = await fetch(`${base}/${FEEDS[feed].api}.json`, { signal });
  if (!res.ok) throw new Error(`Hacker News API: HTTP ${res.status}`);
  const all = (await res.json()) as unknown[];
  const ids = all.slice(offset, offset + count);
  const items = await Promise.all(
    ids.map(async (id) => {
      const r = await fetch(`${base}/item/${id}.json`, { signal });
      return r.ok ? ((await r.json()) as Record<string, unknown> | null) : null;
    }),
  );
  const stories = items
    .map((item) => {
      if (!item || typeof item.title !== "string") return null;
      const url = safeUrl(item.url);
      return cleanStory({
        id: String(item.id),
        title: item.title,
        url,
        site: url ? new URL(url).hostname.replace(/^www\./, "") : null,
        points: item.score,
        comments: item.descendants,
        age: typeof item.time === "number" ? timeAgo(item.time * 1000) : null,
      });
    })
    .filter((s): s is Story => s !== null);
  const end = offset + ids.length;
  return { stories, next: end < all.length ? end : null };
}

function timeAgo(ms: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

// ----------------------------------------------------------- the page ----

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A plain page of the links, light and dark, with no outside resources. */
function buildPage(snapshot: Snapshot): string {
  const when = new Date(snapshot.fetchedAt).toLocaleString();
  const items = snapshot.stories
    .map((s) => {
      const meta = [
        `${s.points} point${s.points === 1 ? "" : "s"}`,
        s.age,
        `<a href="${escapeHtml(itemUrl(s.id))}">${s.comments} comment${s.comments === 1 ? "" : "s"}</a>`,
      ]
        .filter(Boolean)
        .join(" · ");
      return `<li><a class="title" href="${escapeHtml(s.url)}">${escapeHtml(s.title)}</a>${
        s.site ? ` <span class="site">${escapeHtml(s.site)}</span>` : ""
      }<div class="meta">${meta}</div></li>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hacker News · ${escapeHtml(FEEDS[snapshot.feed].label)}</title>
<style>
  :root { --bg: #f6f6ef; --fg: #1b1b18; --muted: #6b6b63; --accent: #ff6600; --rule: #e3e3d8; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #1e1f22; --fg: #e8e8e3; --muted: #9a9b95; --accent: #ff8a3d; --rule: #2e3035; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg);
    font: 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
  header { border-bottom: 3px solid var(--accent); padding-bottom: 12px; margin-bottom: 8px; }
  h1 { margin: 0; font-size: 22px; }
  header p { margin: 4px 0 0; color: var(--muted); font-size: 14px; }
  ol { padding-left: 2.2em; margin: 0; }
  li { padding: 10px 0; border-bottom: 1px solid var(--rule); }
  li::marker { color: var(--muted); font-variant-numeric: tabular-nums; }
  a { color: inherit; }
  .title { font-weight: 600; text-decoration: none; }
  .title:visited { color: var(--muted); }
  .title:hover { text-decoration: underline; }
  .site { color: var(--muted); font-size: 13px; }
  .meta { color: var(--muted); font-size: 13px; margin-top: 2px; }
</style>
</head>
<body>
<main>
<header>
  <h1>Hacker News · ${escapeHtml(FEEDS[snapshot.feed].label)}</h1>
  <p>${snapshot.stories.length} stories · ${escapeHtml(when)} · built by weeggi via ${snapshot.via}</p>
</header>
<ol>
${items}
</ol>
</main>
</body>
</html>
`;
}

// -------------------------------------------------------------- helpers ----

/** Opens a link or a file in the default browser. */
function openExternal(target: string) {
  const cmd =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", target]
      : process.platform === "darwin"
        ? ["open", target]
        : ["xdg-open", target];
  try {
    Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  } catch {
    // Nothing to open it with; the list still works.
  }
}

/**
 * Puts `text` on the system clipboard with the system's own command
 * (`clip`, `pbcopy`, `wl-copy` or `xclip`). The widget also sends it through
 * the terminal (OSC 52), which reaches the clipboard over SSH too.
 */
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

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function readSnapshot(text: string): Snapshot | null {
  try {
    const data = JSON.parse(text) as Partial<Snapshot>;
    if (!Array.isArray(data.stories) || typeof data.fetchedAt !== "number")
      return null;
    const next =
      typeof data.next === "number" &&
      Number.isInteger(data.next) &&
      data.next >= 0
        ? data.next
        : hnUrl(data.next);
    return {
      stories: data.stories
        .map(cleanStory)
        .filter((s): s is Story => s !== null),
      feed: data.feed && data.feed in FEEDS ? data.feed : "news",
      fetchedAt: data.fetchedAt,
      via: data.via === "API" ? "API" : "WebView",
      next,
    };
  } catch {
    return null;
  }
}

/** Two clicks on the same story within this many ms open it. */
const DOUBLE_CLICK_MS = 400;
/** Rows the mouse wheel scrolls per step. */
const WHEEL_ROWS = 3;
/** How long "Copied …" stays in the footer. */
const NOTICE_MS = 2500;

// ------------------------------------------------------------- widget ----

const OPEN_ICON = "↗";

type Busy = "refresh" | "more";

function HackerNews({ settings }: WidgetProps<HnSettings>) {
  const { feed, pages, refreshMinutes, source } = settings;
  const { width, height } = useWidgetSize();
  const storage = useWidgetStorage();
  const renderer = useRenderer();

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [top, setTop] = useState(0);

  const pagePath = path.join(storage.folder, "index.html");
  const running = useRef<AbortController | null>(null);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const lastClick = useRef({ id: "", at: 0 });

  // The last list, so a restart shows something before the first refresh.
  useEffect(() => {
    let alive = true;
    fs.readFile(path.join(storage.folder, "stories.json"), "utf8")
      .then((text) => {
        const saved = readSnapshot(text);
        if (alive && saved && saved.feed === feed) {
          setSnapshot((current) => current ?? saved);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [storage.folder, feed]);

  // "Copied …" fades after a moment.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Runs one fetch at a time, saves the result and rebuilds the page. */
  const run = useCallback(
    async (
      kind: Busy,
      task: (signal: AbortSignal) => Promise<Snapshot | null>,
    ) => {
      if (running.current) return;
      const controller = new AbortController();
      running.current = controller;
      const timer = setTimeout(
        () => controller.abort(new Error("Timed out")),
        TIMEOUT_MS,
      );
      setBusy(kind);
      setError(null);
      try {
        const next = await task(controller.signal);
        if (controller.signal.aborted || !next) return;
        setSnapshot(next);
        await storage.ensure();
        await Promise.all([
          Bun.write(
            path.join(storage.folder, "stories.json"),
            JSON.stringify(next),
          ),
          Bun.write(pagePath, buildPage(next)),
        ]);
      } catch (e) {
        if (running.current === controller) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        clearTimeout(timer);
        if (running.current === controller) {
          running.current = null;
          setBusy(null);
        }
      }
    },
    [storage, pagePath],
  );

  /** WebView first when it is chosen and present; the API when it fails. */
  const fetchBatch = useCallback(
    async (
      from: { url: string; pages: number } | null,
      apiOffset: number,
      apiCount: number,
      signal: AbortSignal,
    ): Promise<Batch & { via: Snapshot["via"] }> => {
      if (from && source === "webview" && webViewClass()) {
        try {
          return {
            ...(await viaWebView(from.url, from.pages, signal)),
            via: "WebView",
          };
        } catch (e) {
          if (signal.aborted) throw e;
          // No browser to drive, or the page changed: the API still works.
        }
      }
      return {
        ...(await viaApi(feed, apiOffset, apiCount, signal)),
        via: "API",
      };
    },
    [feed, source],
  );

  const refresh = useCallback(
    () =>
      run("refresh", async (signal) => {
        const batch = await fetchBatch(
          { url: feedUrl(feed), pages },
          0,
          pages * PAGE_SIZE,
          signal,
        );
        return { ...batch, feed, fetchedAt: Date.now() };
      }),
    [run, fetchBatch, feed, pages],
  );

  /** The next, older page, added under the stories already shown. */
  const loadMore = useCallback(
    () =>
      run("more", async (signal) => {
        const current = latest.current;
        if (!current || current.feed !== feed || current.next === null)
          return null;
        const batch = await fetchBatch(
          typeof current.next === "string"
            ? { url: current.next, pages: 1 }
            : null,
          typeof current.next === "number"
            ? current.next
            : current.stories.length,
          PAGE_SIZE,
          signal,
        );
        // The lists move while you read: skip stories already shown.
        const seen = new Set(current.stories.map((s) => s.id));
        const added = batch.stories.filter((s) => !seen.has(s.id));
        return {
          ...current,
          stories: [...current.stories, ...added],
          next: batch.next,
          via: batch.via,
        };
      }),
    [run, fetchBatch, feed],
  );

  // First load, then every `refreshMinutes`. A settings change starts over.
  useEffect(() => {
    void refresh();
    const timer =
      refreshMinutes > 0
        ? setInterval(() => void refresh(), refreshMinutes * 60_000)
        : null;
    return () => {
      if (timer) clearInterval(timer);
      const controller = running.current;
      running.current = null;
      controller?.abort();
    };
  }, [refresh, refreshMinutes]);

  const stories = snapshot?.feed === feed ? snapshot.stories : [];
  const canLoadMore =
    !!snapshot && snapshot.feed === feed && snapshot.next !== null;

  const openPage = useCallback(() => {
    if (snapshot) openExternal(pagePath);
  }, [snapshot, pagePath]);

  const copyLink = useCallback(
    (story: Story) => {
      try {
        // Through the terminal; it can refuse, the system command still runs.
        renderer.copyToClipboardOSC52(story.url);
      } catch {
        // Not supported here.
      }
      void copyWithSystem(story.url).then((ok) =>
        setNotice(ok ? `Copied ${story.url}` : "Could not reach the clipboard"),
      );
    },
    [renderer],
  );

  const actions = useMemo<WidgetAction[]>(
    () => [
      { icon: "↻", label: "refresh", onPress: () => void refresh() },
      { icon: OPEN_ICON, label: "open page", onPress: openPage },
    ],
    [refresh, openPage],
  );
  const status =
    busy === "refresh"
      ? " · updating…"
      : busy === "more"
        ? " · loading more…"
        : "";
  useWidgetTopbar(`HN · ${FEEDS[feed].label}${status}`, actions);

  // One row per story, and the footer (status + More) at the bottom.
  const rows = Math.max(1, height - 1);
  const maxTop = Math.max(0, stories.length - rows);
  const current = Math.min(selected, Math.max(0, stories.length - 1));
  const first = Math.min(top, maxTop);

  /** Moves the highlight and scrolls just enough to keep it on screen. */
  const select = (index: number) => {
    const next = Math.max(0, Math.min(stories.length - 1, index));
    setSelected(next);
    setTop((t) => {
      const shown = Math.min(t, maxTop);
      return next < shown
        ? next
        : next >= shown + rows
          ? next - rows + 1
          : shown;
    });
  };

  /** One click copies the link, a second one on the same story opens it. */
  const click = (index: number) => {
    const story = stories[index];
    if (!story) return;
    const now = Date.now();
    const double =
      lastClick.current.id === story.id &&
      now - lastClick.current.at < DOUBLE_CLICK_MS;
    lastClick.current = { id: double ? "" : story.id, at: now };
    select(index);
    if (double) {
      openExternal(story.url);
      setNotice(`Opened ${story.url}`);
    } else {
      copyLink(story);
    }
  };

  useWidgetKeyboard((key) => {
    const story = stories[current];
    if (key.name === "up" || key.name === "k") select(current - 1);
    else if (key.name === "down" || key.name === "j") select(current + 1);
    else if (key.name === "home") select(0);
    else if (key.name === "end") select(stories.length - 1);
    else if (key.name === "return" && story) openExternal(story.url);
    else if (key.name === "y" && story) copyLink(story);
    else if (key.name === "c" && story) openExternal(itemUrl(story.id));
    else if (key.name === "m" && canLoadMore) void loadMore();
    else if (key.name === "r") void refresh();
    else if (key.name === "o") openPage();
  });

  if (stories.length === 0) {
    return (
      <box
        flexDirection="column"
        flexGrow={1}
        justifyContent="center"
        alignItems="center"
      >
        {error ? (
          <>
            <text
              fg={TOKENS.danger}
              wrapMode="none"
              content={fit(error, width)}
            />
            <text
              fg={TOKENS.text.muted}
              wrapMode="none"
              content={fit("r to try again", width)}
            />
          </>
        ) : (
          <text fg={TOKENS.text.muted} content="Loading…" />
        )}
      </box>
    );
  }

  const rankWidth = String(stories.length).length + 1;
  // The points and comments column, when there is room for it.
  const showMeta = width >= 56;
  const moreLabel =
    busy === "more" ? "Loading…" : width >= 44 ? "Load more" : "More";
  const moreWidth = moreLabel.length + 2 + SPACING.gap;
  const footer =
    notice ??
    (error
      ? `${error} · r to retry`
      : `${stories.length} stories · ${clock(snapshot!.fetchedAt)} via ${snapshot!.via} · click copy · double-click open`);

  return (
    <box flexDirection="column" flexGrow={1}>
      <box
        flexDirection="column"
        flexGrow={1}
        overflow="hidden"
        onMouseScroll={(event) => {
          const up = event.scroll?.direction === "up";
          setTop((t) =>
            Math.max(
              0,
              Math.min(
                maxTop,
                Math.min(t, maxTop) + (up ? -WHEEL_ROWS : WHEEL_ROWS),
              ),
            ),
          );
        }}
      >
        {stories.slice(first, first + rows).map((story, i) => (
          <StoryRow
            key={story.id}
            story={story}
            rank={`${first + i + 1}.`.padStart(rankWidth)}
            width={width}
            showMeta={showMeta}
            selected={first + i === current}
            onPress={() => click(first + i)}
          />
        ))}
      </box>
      <box flexDirection="row" flexShrink={0} height={1} gap={SPACING.gap}>
        <text
          flexGrow={1}
          wrapMode="none"
          fg={error && !notice ? TOKENS.danger : TOKENS.text.muted}
          content={fit(footer, width - (canLoadMore ? moreWidth : 0))}
        />
        {canLoadMore && (
          <Button
            label={moreLabel}
            disabled={busy !== null}
            onPress={() => void loadMore()}
          />
        )}
      </box>
    </box>
  );
}

function StoryRow({
  story,
  rank,
  width,
  showMeta,
  selected,
  onPress,
}: {
  story: Story;
  rank: string;
  width: number;
  showMeta: boolean;
  selected: boolean;
  onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const meta = showMeta ? ` ${story.points}▲ ${story.comments}c` : "";
  const titleRoom = width - rank.length - 1 - meta.length;
  const site = story.site ? ` (${story.site})` : "";
  const title =
    story.title.length + site.length <= titleRoom
      ? story.title + site
      : fit(story.title, titleRoom);

  const bg = selected
    ? TOKENS.primary
    : hovered
      ? TOKENS.container.surface
      : TOKENS.container.body;
  const fg = selected ? TOKENS.onPrimary : TOKENS.primary;
  const muted = selected ? TOKENS.onPrimary : TOKENS.text.muted;

  return (
    <box
      height={1}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={bg}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseDown={onPress}
    >
      <text
        flexShrink={0}
        wrapMode="none"
        fg={muted}
        content={`${rank} `}
        selectable={false}
      />
      <text
        flexGrow={1}
        wrapMode="none"
        fg={fg}
        attributes={selected ? TextAttributes.BOLD : TextAttributes.NONE}
        content={title.padEnd(Math.max(0, titleRoom))}
        selectable={false}
      />
      {showMeta && (
        <text
          flexShrink={0}
          wrapMode="none"
          fg={muted}
          content={meta}
          selectable={false}
        />
      )}
    </box>
  );
}

// ----------------------------------------------------- settings dialog ----

function HnSettingsDialog({
  settings,
  save,
  close,
}: WidgetSettingsProps<HnSettings>) {
  const [feed, setFeed] = useState<string>(settings.feed);
  const [pages, setPages] = useState(String(settings.pages));
  const [refresh, setRefresh] = useState(String(settings.refreshMinutes));
  const [source, setSource] = useState<Source>(settings.source);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = () => {
    const next: Record<string, string> = {};
    const feedValue = feed.trim().toLowerCase();
    if (!(feedValue in FEEDS))
      next.feed = `One of: ${Object.keys(FEEDS).join(", ")}`;
    const pagesValue = Number(pages.trim());
    if (!isInt(pagesValue, 1, MAX_PAGES))
      next.pages = `A whole number from 1 to ${MAX_PAGES}`;
    const refreshValue = refresh.trim() === "" ? 0 : Number(refresh.trim());
    if (!isInt(refreshValue, 0, 24 * 60))
      next.refresh = "Minutes, or 0 to refresh only by hand";
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    save({
      feed: feedValue as Feed,
      pages: pagesValue,
      refreshMinutes: refreshValue,
      source,
    });
  };

  const form = useFormFocus(3, submit);

  return (
    <Modal title="Hacker News settings">
      <TextField
        label="Feed: news, newest, ask, show or best"
        value={feed}
        placeholder="news"
        maxLength={10}
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={setFeed}
        onSubmit={form.next}
        error={errors.feed}
      />
      <TextField
        label={`Pages of 30 stories (1–${MAX_PAGES})`}
        value={pages}
        placeholder="1"
        maxLength={1}
        focused={form.index === 1}
        onFocus={() => form.focus(1)}
        onChange={setPages}
        onSubmit={form.next}
        error={errors.pages}
      />
      <TextField
        label="Refresh every (minutes, 0 = by hand)"
        value={refresh}
        placeholder="15"
        maxLength={4}
        focused={form.index === 2}
        onFocus={() => form.focus(2)}
        onChange={setRefresh}
        onSubmit={form.next}
        error={errors.refresh}
      />
      <box flexDirection="row" gap={SPACING.gap}>
        <text fg={TOKENS.text.muted} content="Read with" />
        <Button
          label={source === "webview" ? "WebView (browser)" : "API (default)"}
          onPress={() => setSource(source === "webview" ? "api" : "webview")}
        />
      </box>
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}

// ---------------------------------------------------------- definition ----

const hackerNews: WidgetDefinition<HnSettings> = {
  apiVersion: 1,
  // Stored in every layout.json that uses this widget: never rename it.
  type: "hacker-news",
  title: "Hacker News",
  description:
    "Hacker News links from its API (or Bun's WebView), and a page built from them",
  defaultSettings: DEFAULTS,
  minW: 30,
  minH: 6,
  defaultW: 6,
  defaultH: 16,
  parseSettings,
  Component: HackerNews,
  Settings: HnSettingsDialog,
};

export default hackerNews;
