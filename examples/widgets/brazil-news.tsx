/**
 * Example third-party widget: Brazilian news. Copy this file to
 * ~/.config/weeggi/widgets/ and add it with Ctrl+N.
 *
 * It reads the RSS feeds of G1 (g1.globo.com), CNN Brasil, InfoMoney,
 * The News (thenews.com.br) and Poder360, and shows their stories in one
 * list, newest first, like the Hacker News widget. The feeds only carry the
 * latest stories (Poder360 and InfoMoney only 10), so the widget keeps what
 * it has seen: every refresh adds the new stories to the saved list (up to
 * 500), which grows into a history while it runs.
 *
 * From the list it builds a page, `index.html`, in the widget's folder
 * (~/.config/weeggi/widgets/brazil-news/<id>/), and opens it in your
 * browser with ↗.
 *
 * Network: the five feeds below, nothing else. Runs: your default browser
 * when you open a link, and the clipboard command (clip, pbcopy, wl-copy or
 * xclip) when you copy one.
 *
 * Mouse: the wheel scrolls the list · a click copies the story's link · a
 * double click opens it.
 *
 * "Group by site" (or g) shows the stories site by site, each under a
 * header, instead of one timeline; "Newest first" goes back.
 *
 * Keys (while active): ↑/↓ or k/j select · Enter open the link · y copy it
 * · ←/→ or s change the site shown (All, G1, CNN Brasil, ...) · g group by
 * site · r refresh · o open the built page.
 *
 * Settings (layout.json):
 *   { "sources": ["g1", "cnn", "infomoney", "thenews", "poder360"],
 *     "refreshMinutes": 10, "filter": "all", "group": false }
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

// ------------------------------------------------------------- sources ----

const SOURCES = {
  g1: { name: "G1", feed: "https://g1.globo.com/rss/g1/" },
  cnn: { name: "CNN Brasil", feed: "https://www.cnnbrasil.com.br/feed/" },
  infomoney: { name: "InfoMoney", feed: "https://www.infomoney.com.br/feed/" },
  thenews: { name: "The News", feed: "https://thenews.com.br/feed.xml" },
  poder360: { name: "Poder360", feed: "https://www.poder360.com.br/feed/" },
} as const;

type SourceId = keyof typeof SOURCES;
const SOURCE_IDS = Object.keys(SOURCES) as SourceId[];
const isSource = (v: unknown): v is SourceId =>
  typeof v === "string" && v in SOURCES;

// ------------------------------------------------------------ settings ----

type Filter = "all" | SourceId;

type NewsSettings = {
  /** The sites read, in the order of SOURCES. */
  sources: SourceId[];
  /** 0 = only when you press r / ↻. */
  refreshMinutes: number;
  /** The site shown; "all" mixes them. Changed with ←/→. */
  filter: Filter;
  /** With "all": site by site under headers, instead of one timeline. */
  group: boolean;
};

const DEFAULTS: NewsSettings = {
  sources: SOURCE_IDS,
  refreshMinutes: 10,
  filter: "all",
  group: false,
};

/** Wrong values fall back to the default: none of them can break the widget. */
function parseSettings(raw: RawSettings): NewsSettings {
  const out = { ...DEFAULTS };
  if (Array.isArray(raw.sources)) {
    const chosen = SOURCE_IDS.filter((id) =>
      (raw.sources as unknown[]).includes(id),
    );
    if (chosen.length > 0) out.sources = chosen;
  }
  if (isInt(raw.refreshMinutes, 0, 24 * 60)) {
    out.refreshMinutes = raw.refreshMinutes;
  }
  if (raw.filter === "all" || isSource(raw.filter)) out.filter = raw.filter;
  if (typeof raw.group === "boolean") out.group = raw.group;
  return out;
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

// ---------------------------------------------------------------- feeds ----

type Story = {
  title: string;
  /** The article; also the story's id. */
  url: string;
  source: SourceId;
  /** Published, ms since epoch. */
  date: number;
  category: string | null;
};

type Snapshot = {
  stories: Story[];
  /** ms since epoch of the last refresh */
  fetchedAt: number;
  /** Sites whose feed failed at the last refresh. */
  failed: SourceId[];
};

/** Stories kept across refreshes. */
const MAX_STORIES = 500;
const FEED_TIMEOUT_MS = 15_000;
// Some sites refuse requests without a browser-like User-Agent.
const HEADERS = {
  "user-agent": "Mozilla/5.0 (compatible; weeggi news widget)",
};

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code =
        e[1] === "x" || e[1] === "X"
          ? parseInt(e.slice(2), 16)
          : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : all;
    }
    return NAMED[e.toLowerCase()] ?? all;
  });
}

/** The text of an RSS field: no CDATA, tags or entities, one line. */
function cleanText(raw: string): string {
  const text = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // Some feeds encode twice (&amp;#8220;).
  const decoded = decodeEntities(decodeEntities(text));
  return decoded
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const FIELDS = ["title", "link", "pubDate", "category"] as const;
type Field = (typeof FIELDS)[number];

/** One pattern per RSS field read, built once. */
const FIELD_PATTERNS = Object.fromEntries(
  FIELDS.map((name) => [
    name,
    new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`),
  ]),
) as Record<Field, RegExp>;

function field(item: string, name: Field): string | null {
  const match = item.match(FIELD_PATTERNS[name]);
  return match ? cleanText(match[1]!) : null;
}

function safeUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** The stories of one feed. Feed content is untrusted: bad items are dropped. */
function parseFeed(xml: string, source: SourceId, now: number): Story[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/g) ?? [];
  const stories: Story[] = [];
  for (const item of items) {
    const title = field(item, "title");
    const url = safeUrl(field(item, "link"));
    if (!title || !url) continue;
    const published = Date.parse(field(item, "pubDate") ?? "");
    stories.push({
      title,
      url,
      source,
      // A future date (a wrong clock or time zone) would pin it on top.
      date: Number.isFinite(published) ? Math.min(published, now) : now,
      category: field(item, "category"),
    });
  }
  return stories;
}

async function fetchFeed(
  source: SourceId,
  signal: AbortSignal,
): Promise<Story[]> {
  const res = await fetch(SOURCES[source].feed, {
    headers: HEADERS,
    signal: AbortSignal.any([signal, AbortSignal.timeout(FEED_TIMEOUT_MS)]),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const stories = parseFeed(await res.text(), source, Date.now());
  if (stories.length === 0) throw new Error("no stories in the feed");
  return stories;
}

/** New stories first in their slot by date; the same link is kept once. */
function merge(older: Story[], newer: Story[]): Story[] {
  const byUrl = new Map<string, Story>();
  for (const story of older) byUrl.set(story.url, story);
  // A story seen again keeps its newest title.
  for (const story of newer) byUrl.set(story.url, story);
  return [...byUrl.values()]
    .sort((a, b) => b.date - a.date)
    .slice(0, MAX_STORIES);
}

function readSnapshot(text: string): Snapshot | null {
  try {
    const data = JSON.parse(text) as Partial<Snapshot>;
    if (!Array.isArray(data.stories) || typeof data.fetchedAt !== "number") {
      return null;
    }
    const stories = data.stories.filter(
      (s): s is Story =>
        !!s &&
        typeof s.title === "string" &&
        safeUrl(s.url) !== null &&
        isSource(s.source) &&
        typeof s.date === "number",
    );
    return { stories, fetchedAt: data.fetchedAt, failed: [] };
  } catch {
    return null;
  }
}

// ----------------------------------------------------------- the page ----

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** One story of the page. */
function pageItem(s: Story): string {
  const meta = [
    SOURCES[s.source].name,
    s.category,
    new Date(s.date).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }),
  ]
    .filter(Boolean)
    .map((part) => escapeHtml(part!))
    .join(" · ");
  return `<li><a class="title" href="${escapeHtml(s.url)}">${escapeHtml(
    s.title,
  )}</a><div class="meta">${meta}</div></li>`;
}

/**
 * A plain page of the links, light and dark, with no outside resources:
 * one timeline, or (grouped) a section per site.
 */
function buildPage(
  snapshot: Snapshot,
  sources: SourceId[],
  grouped: boolean,
): string {
  const when = new Date(snapshot.fetchedAt).toLocaleString("pt-BR");
  const shown = snapshot.stories.filter((s) => sources.includes(s.source));
  const body = grouped
    ? sources
        .map((id) => {
          const own = shown.filter((s) => s.source === id);
          if (own.length === 0) return "";
          return `<h2>${escapeHtml(SOURCES[id].name)} <span>${own.length}</span></h2>
<ol>
${own.map(pageItem).join("\n")}
</ol>`;
        })
        .join("\n")
    : `<ol>
${shown.map(pageItem).join("\n")}
</ol>`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Notícias</title>
<style>
  :root { --bg: #f7f7f4; --fg: #1b1b18; --muted: #6b6b63; --accent: #c4170c; --rule: #e3e3dc; }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #1e1f22; --fg: #e8e8e3; --muted: #9a9b95; --accent: #ff5a4f; --rule: #2e3035; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg);
    font: 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
  header { border-bottom: 3px solid var(--accent); padding-bottom: 12px; margin-bottom: 8px; }
  h1 { margin: 0; font-size: 22px; }
  header p { margin: 4px 0 0; color: var(--muted); font-size: 14px; }
  ol { padding-left: 2.6em; margin: 0; }
  li { padding: 10px 0; border-bottom: 1px solid var(--rule); }
  li::marker { color: var(--muted); font-variant-numeric: tabular-nums; }
  a { color: inherit; }
  .title { font-weight: 600; text-decoration: none; }
  .title:visited { color: var(--muted); }
  .title:hover { text-decoration: underline; }
  .meta { color: var(--muted); font-size: 13px; margin-top: 2px; }
  h2 { margin: 32px 0 4px; font-size: 18px; }
  h2 span { color: var(--muted); font-weight: 400; font-size: 14px; }
</style>
</head>
<body>
<main>
<header>
  <h1>Notícias</h1>
  <p>${escapeHtml(sources.map((id) => SOURCES[id].name).join(", "))} · ${escapeHtml(when)} · built by weeggi</p>
</header>
${body}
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

/** "4m", "3h", "2d": short enough for a column. */
function age(ms: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - ms) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Two clicks on the same story within this many ms open it. */
const DOUBLE_CLICK_MS = 400;
/** Rows the mouse wheel scrolls per step. */
const WHEEL_ROWS = 3;
/** How long "Copied …" stays in the footer. */
const NOTICE_MS = 2500;
/** The widest site name, for the site column. */
const NAME_WIDTH = Math.max(...SOURCE_IDS.map((id) => SOURCES[id].name.length));

// ------------------------------------------------------------- widget ----

const OPEN_ICON = "↗";

function BrazilNews({ settings, updateSettings }: WidgetProps<NewsSettings>) {
  const { sources, refreshMinutes } = settings;
  const filter: Filter =
    settings.filter === "all" || sources.includes(settings.filter)
      ? settings.filter
      : "all";
  // Grouping only means something while the sites are mixed.
  const grouped = settings.group && filter === "all";
  const { width, height } = useWidgetSize();
  const storage = useWidgetStorage();
  const renderer = useRenderer();

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [top, setTop] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const pagePath = path.join(storage.folder, "index.html");
  const running = useRef<AbortController | null>(null);
  // Every story known, saved and fetched: the one list both add to.
  const known = useRef<Story[]>([]);
  // Settles once the saved list is read (or found missing).
  const restored = useRef<Promise<void>>(Promise.resolve());
  const lastClick = useRef({ url: "", at: 0 });
  // Read by refresh, so toggling the grouping does not refetch the feeds.
  const groupedPage = useRef(settings.group);
  groupedPage.current = settings.group;

  // The saved list, so a restart shows something before the first refresh.
  // A refresh waits for it: merging into an empty list and saving that
  // would lose the history.
  useEffect(() => {
    let alive = true;
    restored.current = fs
      .readFile(path.join(storage.folder, "stories.json"), "utf8")
      .then((text) => {
        const saved = readSnapshot(text);
        if (!alive || !saved) return;
        known.current = merge(saved.stories, known.current);
        setSnapshot((current) => ({
          stories: known.current,
          fetchedAt: current?.fetchedAt ?? saved.fetchedAt,
          failed: current?.failed ?? [],
        }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [storage.folder]);

  // Keeps the ages ("4m") current between refreshes.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // "Copied …" fades after a moment.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const refresh = useCallback(async () => {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setLoading(true);
    setError(null);
    try {
      // Every site at once; one that fails does not hold up the others.
      const results = await Promise.allSettled(
        sources.map((id) => fetchFeed(id, controller.signal)),
      );
      if (controller.signal.aborted) return;
      const fresh = results.flatMap((r) =>
        r.status === "fulfilled" ? r.value : [],
      );
      const failed = sources.filter(
        (_, i) => results[i]!.status === "rejected",
      );
      if (fresh.length === 0) {
        setError("Could not read any feed");
        return;
      }
      await restored.current;
      if (controller.signal.aborted) return;
      known.current = merge(known.current, fresh);
      const next: Snapshot = {
        stories: known.current,
        fetchedAt: Date.now(),
        failed,
      };
      setSnapshot(next);
      setNow(next.fetchedAt);
      await storage.ensure();
      await Promise.all([
        Bun.write(
          path.join(storage.folder, "stories.json"),
          JSON.stringify({ stories: next.stories, fetchedAt: next.fetchedAt }),
        ),
        Bun.write(pagePath, buildPage(next, sources, groupedPage.current)),
      ]);
    } catch (e) {
      if (running.current === controller) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (running.current === controller) {
        running.current = null;
        setLoading(false);
      }
    }
  }, [sources, storage, pagePath]);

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

  // `stories` in the order they are shown (selection indexes into it), and
  // `lines`, the rows drawn: the stories, plus a header per site if grouped.
  const { stories, lines, rowOf } = useMemo(() => {
    const all = snapshot?.stories ?? [];
    const shown =
      filter === "all"
        ? all.filter((s) => sources.includes(s.source))
        : all.filter((s) => s.source === filter);
    if (!grouped) {
      return {
        stories: shown,
        lines: shown.map((_, index): Line => ({
          kind: "story",
          index,
          rank: index + 1,
        })),
        rowOf: shown.map((_, index) => index),
      };
    }
    const stories: Story[] = [];
    const lines: Line[] = [];
    const rowOf: number[] = [];
    for (const source of sources) {
      const own = shown.filter((s) => s.source === source);
      if (own.length === 0) continue;
      lines.push({ kind: "header", source, count: own.length });
      own.forEach((story, i) => {
        rowOf.push(lines.length);
        lines.push({ kind: "story", index: stories.length, rank: i + 1 });
        stories.push(story);
      });
    }
    return { stories, lines, rowOf };
  }, [snapshot, filter, sources, grouped]);

  const openPage = useCallback(() => {
    if (!snapshot) return;
    // Rebuilt first, so the page follows the grouping chosen since.
    void storage
      .ensure()
      .then(() =>
        Bun.write(pagePath, buildPage(snapshot, sources, settings.group)),
      )
      .then(
        () => openExternal(pagePath),
        () => setNotice("Could not write the page"),
      );
  }, [snapshot, pagePath, sources, settings.group, storage]);

  /** Another view of the list: it starts again from the top. */
  const changeView = useCallback(
    (patch: Partial<NewsSettings>) => {
      setSelected(0);
      setTop(0);
      updateSettings({ ...settings, ...patch });
    },
    [settings, updateSettings],
  );

  const toggleGroup = useCallback(
    () => changeView({ group: !settings.group }),
    [changeView, settings.group],
  );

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

  /** All → each site → All. */
  const cycleFilter = useCallback(
    (step: 1 | -1) => {
      const order: Filter[] = ["all", ...sources];
      const index = order.indexOf(filter);
      changeView({
        filter: order[(index + step + order.length) % order.length]!,
      });
    },
    [sources, filter, changeView],
  );

  const actions = useMemo<WidgetAction[]>(
    () => [
      { icon: "▸", label: "next site", onPress: () => cycleFilter(1) },
      { icon: "↻", label: "refresh", onPress: () => void refresh() },
      { icon: OPEN_ICON, label: "open page", onPress: openPage },
    ],
    [cycleFilter, refresh, openPage],
  );
  const shown = filter === "all" ? "All" : SOURCES[filter].name;
  useWidgetTopbar(`News · ${shown}${loading ? " · updating…" : ""}`, actions);

  // One row per line (story or site header), and the footer at the bottom.
  const rows = Math.max(1, height - 1);
  const maxTop = Math.max(0, lines.length - rows);
  const current = Math.min(selected, Math.max(0, stories.length - 1));
  const first = Math.min(top, maxTop);

  /** Moves the highlight and scrolls just enough to keep it on screen. */
  const select = (index: number) => {
    const next = Math.max(0, Math.min(stories.length - 1, index));
    const row = rowOf[next] ?? 0;
    // Going up onto a site's first story also shows its header.
    const above = lines[row - 1]?.kind === "header" ? row - 1 : row;
    setSelected(next);
    setTop((t) => {
      const shownTop = Math.min(t, maxTop);
      return above < shownTop
        ? above
        : row >= shownTop + rows
          ? row - rows + 1
          : shownTop;
    });
  };

  /** One click copies the link, a second one on the same story opens it. */
  const click = (index: number) => {
    const story = stories[index];
    if (!story) return;
    const at = Date.now();
    const double =
      lastClick.current.url === story.url &&
      at - lastClick.current.at < DOUBLE_CLICK_MS;
    lastClick.current = { url: double ? "" : story.url, at };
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
    else if (key.name === "right" || key.name === "s") cycleFilter(1);
    else if (key.name === "left") cycleFilter(-1);
    else if (key.name === "g" && filter === "all") toggleGroup();
    else if (key.name === "return" && story) openExternal(story.url);
    else if (key.name === "y" && story) copyLink(story);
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
          <text
            fg={TOKENS.text.muted}
            content={
              snapshot && !loading ? `No ${shown} stories yet` : "Loading…"
            }
          />
        )}
      </box>
    );
  }

  const longest = grouped
    ? Math.max(...lines.map((l) => (l.kind === "header" ? l.count : 0)))
    : stories.length;
  const rankWidth = String(longest).length + 1;
  // The site column only while sites are mixed in one timeline, and when
  // there is room.
  const showSite = filter === "all" && !grouped && width >= 56;
  const showAge = width >= 40;
  const failedNames = (snapshot?.failed ?? [])
    .map((id) => SOURCES[id].name)
    .join(", ");
  const footer =
    notice ??
    (error
      ? `${error} · r to retry`
      : [
          `${stories.length} stories`,
          snapshot ? clock(snapshot.fetchedAt) : null,
          failedNames ? `${failedNames} failed` : null,
          "click copy · double-click open",
        ]
          .filter(Boolean)
          .join(" · "));
  const wide = width >= 50;
  const groupLabel = settings.group
    ? wide ? "Newest first" : "Mix"
    : wide ? "Group by site" : "Group";
  // The button, with its padding and the gap before it.
  const groupWidth = filter === "all" ? groupLabel.length + 2 + SPACING.gap : 0;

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
        {lines.slice(first, first + rows).map((line) => {
          if (line.kind === "header") {
            return (
              <SiteHeader
                key={`h-${line.source}`}
                name={SOURCES[line.source].name}
                count={line.count}
                width={width}
              />
            );
          }
          const story = stories[line.index]!;
          return (
            <StoryRow
              key={story.url}
              story={story}
              rank={`${line.rank}.`.padStart(rankWidth)}
              width={width}
              meta={
                (showSite
                  ? ` ${SOURCES[story.source].name.padEnd(NAME_WIDTH)}`
                  : "") +
                (showAge ? ` ${age(story.date, now).padStart(3)}` : "")
              }
              selected={line.index === current}
              onPress={() => click(line.index)}
            />
          );
        })}
      </box>
      <box flexDirection="row" flexShrink={0} height={1} gap={SPACING.gap}>
        <text
          flexGrow={1}
          wrapMode="none"
          fg={!notice && (error || failedNames) ? TOKENS.danger : TOKENS.text.muted}
          content={fit(footer, width - groupWidth)}
        />
        {filter === "all" && (
          <Button label={groupLabel} onPress={toggleGroup} />
        )}
      </box>
    </box>
  );
}

/** A row of the list: a story, or (grouped) the header of a site. */
type Line =
  | { kind: "story"; index: number; rank: number }
  | { kind: "header"; source: SourceId; count: number };

/** `G1 · 100 stories`, on the inset colour so each site stands apart. */
function SiteHeader({
  name,
  count,
  width,
}: {
  name: string;
  count: number;
  width: number;
}) {
  const detail = ` · ${count} ${count === 1 ? "story" : "stories"}`;
  return (
    <box
      height={1}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={TOKENS.container.surface}
    >
      <text
        flexShrink={0}
        wrapMode="none"
        fg={TOKENS.primary}
        attributes={TextAttributes.BOLD}
        content={fit(` ${name}`, width)}
        selectable={false}
      />
      <text
        flexGrow={1}
        wrapMode="none"
        fg={TOKENS.text.muted}
        content={fit(detail, Math.max(0, width - name.length - 1))}
        selectable={false}
      />
    </box>
  );
}

function StoryRow({
  story,
  rank,
  width,
  meta,
  selected,
  onPress,
}: {
  story: Story;
  rank: string;
  width: number;
  /** The right-hand columns (site, age), already padded. */
  meta: string;
  selected: boolean;
  onPress: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const titleRoom = width - rank.length - 1 - meta.length;
  const title = fit(story.title, titleRoom);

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
      {meta && (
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

function NewsSettingsDialog({
  settings,
  save,
  close,
}: WidgetSettingsProps<NewsSettings>) {
  const [sources, setSources] = useState<SourceId[]>(settings.sources);
  const [refresh, setRefresh] = useState(String(settings.refreshMinutes));
  const [errors, setErrors] = useState<{ sources?: string; refresh?: string }>(
    {},
  );

  const toggle = (id: SourceId) =>
    setSources((current) =>
      current.includes(id)
        ? current.filter((s) => s !== id)
        : SOURCE_IDS.filter((s) => s === id || current.includes(s)),
    );

  const submit = () => {
    const next: typeof errors = {};
    if (sources.length === 0) next.sources = "Choose at least one site";
    const value = refresh.trim() === "" ? 0 : Number(refresh.trim());
    if (!isInt(value, 0, 24 * 60)) {
      next.refresh = "Minutes, or 0 to refresh only by hand";
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    save({ ...settings, sources, refreshMinutes: value });
  };

  const form = useFormFocus(1, submit);

  return (
    <Modal title="News settings">
      <box flexDirection="column">
        <text
          fg={TOKENS.text.muted}
          content="Sites (click to turn on or off)"
        />
        {SOURCE_IDS.map((id) => (
          <box key={id} flexDirection="row">
            <Button
              label={`${sources.includes(id) ? "✓" : " "} ${SOURCES[id].name}`}
              onPress={() => toggle(id)}
            />
          </box>
        ))}
        {errors.sources && <text fg={TOKENS.danger} content={errors.sources} />}
      </box>
      <TextField
        label="Refresh every (minutes, 0 = by hand)"
        value={refresh}
        placeholder="10"
        maxLength={4}
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={setRefresh}
        onSubmit={form.next}
        error={errors.refresh}
      />
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}

// ---------------------------------------------------------- definition ----

const brazilNews: WidgetDefinition<NewsSettings> = {
  apiVersion: 1,
  // Stored in every layout.json that uses this widget: never rename it.
  type: "brazil-news",
  title: "Brazilian news",
  description:
    "G1, CNN Brasil, InfoMoney, The News and Poder360 in one list, from their RSS feeds",
  defaultSettings: DEFAULTS,
  minW: 30,
  minH: 6,
  defaultW: 6,
  defaultH: 16,
  parseSettings,
  Component: BrazilNews,
  Settings: NewsSettingsDialog,
};

export default brazilNews;
