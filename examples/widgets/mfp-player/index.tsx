/**
 * mfp player: musicforprogramming.net episodes and the mfp.eternal remix
 * engine, played in the terminal.
 *
 * Reads (never writes) an mfp-eternal folder: readable/episodes.json,
 * readable/params.json, readable/remix-seed.js and readable/remix-worklet.js.
 * Audio is fetched from the episode URLs with ffmpeg and played with ffplay,
 * so both must be installed. With `download` on, every episode is downloaded
 * in the background into this widget's folder in ~/.config/weeggi
 * (widgets/mfp-player/<id>/episodes/) and played from disk once complete.
 *
 * Install: copy this folder to ~/.config/weeggi/widgets/, restart weeggi, Ctrl+N.
 */
import * as React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { TextAttributes } from "@opentui/core";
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
import { acquirePlayer, durationSeconds, releasePlayer, type Mode, type Snapshot, type Status } from "./engine";

/** Lets `weeggi --check-widgets` confirm this module got the app's React. */
export const hostReact = React;

// ------------------------------------------------------------ settings ----

type Settings = {
  /** The mfp-eternal folder (only read); "" until it is set in ≡. */
  folder: string;
  /** recommended, glacial, dark, chaotic, extreme or brittle. */
  preset: string;
  /** 0–100. */
  volume: number;
  ffmpeg: string;
  ffplay: string;
  /** Download every episode into the widget's folder in ~/.config/weeggi. */
  download: boolean;
  // Where playback was, so a restart picks up there.
  mode: Mode;
  episode: number;
  position: number;
  seed: string | null;
};

const PRESETS = ["recommended", "glacial", "dark", "chaotic", "extreme", "brittle"];

const DEFAULTS: Settings = {
  folder: "",
  preset: "recommended",
  volume: 80,
  ffmpeg: "ffmpeg",
  ffplay: "ffplay",
  download: true,
  mode: "eternal",
  episode: 1,
  position: 0,
  seed: null,
};

function parseSettings(raw: RawSettings, p: string): Settings {
  const out = { ...DEFAULTS };
  for (const key of ["folder", "ffmpeg", "ffplay"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v !== "string") throw new Error(`${p}.${key} must be a string`);
    if (v.trim()) out[key] = v;
  }
  if (typeof raw.download === "boolean") out.download = raw.download;
  // Harmless values: fall back quietly.
  if (typeof raw.preset === "string" && raw.preset) out.preset = raw.preset;
  if (typeof raw.volume === "number" && raw.volume >= 0 && raw.volume <= 100) out.volume = Math.round(raw.volume);
  if (raw.mode === "eternal" || raw.mode === "episode") out.mode = raw.mode;
  if (typeof raw.episode === "number" && Number.isInteger(raw.episode) && raw.episode > 0) out.episode = raw.episode;
  if (typeof raw.position === "number" && raw.position >= 0) out.position = Math.floor(raw.position);
  if (typeof raw.seed === "string" && /^[0-9a-f]{8}$/.test(raw.seed)) out.seed = raw.seed;
  return out;
}

// --------------------------------------------------------------- helpers ----

function fit(text: string, width: number): string {
  if (width <= 0) return "";
  return text.length <= width ? text : text.slice(0, Math.max(0, width - 1)) + "…";
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const semitones = (n: number) => (n === 0 ? "original pitch" : `${n > 0 ? "+" : "−"}${Math.abs(n)} st`);

function mb(bytes: number) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

/** One line about the background downloads, or null when there is nothing to say. */
function downloadLine(s: Status): { text: string; error: boolean } | null {
  const d = s.download;
  if (!d) return null;
  const count = `${d.done}/${d.total} on disk`;
  if (d.error && d.enabled) return { text: `↓ ${count} · retrying: ${d.error}`, error: true };
  if (d.current) {
    const pct = d.current.size ? Math.floor((d.current.received / d.current.size) * 100) : 0;
    return { text: `↓ ${count} · ${d.current.title} ${pct}% of ${mb(d.current.size)}`, error: false };
  }
  if (d.done >= d.total) return { text: `✓ all ${d.total} episodes on disk`, error: false };
  return { text: d.enabled ? `↓ ${count}` : `${count} · downloads off (d)`, error: false };
}

// --------------------------------------------------------------- widget ----

type View = "episodes" | "tracks";

function MfpPlayer({ instanceId, settings, updateSettings }: WidgetProps<Settings>) {
  const { width, height } = useWidgetSize();
  const [player] = useState(() => acquirePlayer(instanceId));
  const [s, setS] = useState<Status>(() => player.status());
  const [cursor, setCursor] = useState(settings.episode);
  const [view, setView] = useState<View>("episodes");
  const [trackOffset, setTrackOffset] = useState(0);

  // Always the latest settings, for callbacks the player keeps.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    const unsubscribe = player.subscribe(setS);
    return () => {
      unsubscribe();
    };
  }, [player]);
  useEffect(() => () => releasePlayer(instanceId), [instanceId]);

  useEffect(() => {
    player.onSnapshot = (snap: Snapshot) => {
      const cur = settingsRef.current;
      if (cur.mode === snap.mode && cur.episode === snap.episode && cur.position === snap.position && cur.seed === snap.seed) return;
      updateSettings({ ...cur, ...snap });
    };
    if (!player.restored) player.restore(settings, settings.volume);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player]);

  // Episodes are saved in this widget's own folder: ~/.config/weeggi/widgets/mfp-player/<id>/episodes
  const storage = useWidgetStorage();
  const [storageDir, setStorageDir] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    storage.ensure().then(
      (dir) => live && setStorageDir(dir),
      () => live && setStorageDir(null),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storage.folder]);

  useEffect(() => {
    // Without a folder there is nothing to load (an empty path would read
    // from wherever weeggi was started).
    if (!settings.folder) {
      player.pause();
      return;
    }
    player.configure({
      dir: settings.folder,
      preset: settings.preset,
      ffmpeg: settings.ffmpeg,
      ffplay: settings.ffplay,
      storage: storageDir,
      download: settings.download,
    });
  }, [player, settings.folder, settings.preset, settings.ffmpeg, settings.ffplay, settings.download, storageDir]);

  useEffect(() => player.setVolume(settings.volume), [player, settings.volume]);

  // Volume keys change the sound at once and save a moment later.
  const volumeSave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (volumeSave.current && clearTimeout(volumeSave.current)), []);
  const nudgeVolume = (delta: number) => {
    const next = Math.min(100, Math.max(0, s.volume + delta));
    player.setVolume(next);
    if (volumeSave.current) clearTimeout(volumeSave.current);
    volumeSave.current = setTimeout(() => updateSettings({ ...settingsRef.current, volume: next }), 600);
  };

  const cyclePreset = () => {
    const list = s.presets.length ? s.presets : PRESETS;
    const i = list.indexOf(settings.preset);
    updateSettings({ ...settings, preset: list[(i + 1) % list.length]! });
  };

  // Follow the playing episode with the list cursor.
  const playingOrder = s.mode === "episode" ? s.episode?.order : s.plan ? s.episodes.find((e) => e.title === s.plan!.episode)?.order : undefined;
  useEffect(() => {
    if (playingOrder != null) setCursor(playingOrder);
    setTrackOffset(0);
  }, [playingOrder]);

  const activate = (order: number) => {
    if (s.mode === "episode") player.playEpisode(order, 0);
    else {
      const ep = s.episodes.find((e) => e.order === order);
      if (ep) player.eternalFrom(order, Math.random() * durationSeconds(ep.duration));
    }
  };

  const moveCursor = (step: number) => {
    if (view === "tracks") return setTrackOffset((o) => Math.max(0, o + step));
    const i = s.episodes.findIndex((e) => e.order === cursor);
    const next = s.episodes[Math.min(Math.max((i < 0 ? 0 : i) + step, 0), s.episodes.length - 1)];
    if (next) setCursor(next.order);
  };

  useWidgetKeyboard((key) => {
    const k = key.name;
    const seq = key.sequence;
    if (k === "space") player.toggle();
    else if (k === "n") player.next();
    else if (k === "p") player.prev();
    else if (k === "right") s.mode === "episode" ? player.seek(30) : player.next();
    else if (k === "left") s.mode === "episode" ? player.seek(-30) : player.prev();
    else if (k === "up" || k === "k") moveCursor(-1);
    else if (k === "down" || k === "j") moveCursor(1);
    else if (k === "home") moveCursor(-1000);
    else if (k === "end") moveCursor(1000);
    else if (k === "return" && view === "episodes") activate(cursor);
    else if (k === "e") player.switchMode();
    else if (k === "t") setView((v) => (v === "episodes" ? "tracks" : "episodes"));
    else if (k === "s") cyclePreset();
    else if (k === "d") updateSettings({ ...settings, download: !settings.download });
    else if (seq === "+" || seq === "=") nudgeVolume(5);
    else if (seq === "-" || seq === "_") nudgeVolume(-5);
  });

  const actions = useMemo<WidgetAction[]>(
    () => [
      { icon: "◂", label: "previous", onPress: () => player.prev() },
      s.playing ? { icon: "◼", label: "pause", onPress: () => player.pause() } : { icon: "▷", label: "play", onPress: () => player.play() },
      { icon: "▸", label: "next", onPress: () => player.next() },
    ],
    [player, s.playing],
  );
  useWidgetTopbar(s.mode === "eternal" ? `mfp.eternal · ${settings.preset}` : "mfp · episodes", actions);

  // ---- error / loading states

  if (!settings.folder) {
    return (
      <box flexDirection="column" flexGrow={1}>
        <text fg={TOKENS.text.muted} content={fit("No mfp-eternal folder yet.", width)} wrapMode="none" />
        <text fg={TOKENS.text.muted} content={fit("Set it in ≡ Settings.", width)} wrapMode="none" />
      </box>
    );
  }

  if (!s.ready) {
    return (
      <box flexDirection="column" flexGrow={1}>
        {s.error ? (
          <>
            <text fg={TOKENS.danger} content={fit(s.error, width)} wrapMode="none" />
            <text fg={TOKENS.text.muted} content={fit("Set the mfp-eternal folder in ≡ Settings", width)} wrapMode="none" />
          </>
        ) : (
          <text fg={TOKENS.text.muted} content="Loading…" />
        )}
      </box>
    );
  }

  // ---- rows

  const eternal = s.mode === "eternal";
  const ep = s.episode;
  const title = eternal ? (s.plan?.episode ?? "Press space to start") : (ep?.title ?? "");
  const dot = s.loading ? "…" : s.playing ? "●" : "○";
  const vol = `vol ${s.volume}`;

  let info: string;
  if (eternal) {
    const plan = s.plan;
    const parts: string[] = [];
    if (plan) {
      parts.push(plan.seed, `from ${clock(plan.start)}`, semitones(s.scene?.pitch ?? plan.root));
      if (s.scene?.mode) parts.push(s.scene.mode);
      if (plan.reverse) parts.push("reversed");
    } else parts.push("endless remix of random episode slices");
    info = parts.join(" · ");
  } else {
    info = ep ? `released ${ep.released.slice(0, 10)} · ${ep.tracklist.length} tracks` : "";
  }

  // progress: scene time (eternal) or episode position
  let done = 0;
  let timeText = "";
  if (eternal) {
    const elapsed = s.scene && s.scene.elapsed >= 0 ? s.scene.elapsed : 0;
    done = s.sceneLength > 0 ? elapsed / s.sceneLength : 0;
    timeText = s.scene && s.scene.fading > 0 ? `crossfade ${Math.ceil(s.scene.fading)}s` : `${clock(elapsed)} / ${clock(s.sceneLength)}`;
  } else if (ep) {
    const total = durationSeconds(ep.duration);
    done = total > 0 ? s.position / total : 0;
    timeText = `${clock(s.position)} / ${clock(total)}`;
  }
  const barW = Math.max(0, width - timeText.length - 1);
  const filled = Math.round(Math.min(Math.max(done, 0), 1) * barW);

  // grain field: where in the slice the grains are, and the scan head
  let field: { text: string; head: number } | null = null;
  if (eternal && s.scene && s.scene.sample > 0 && width > 0) {
    const counts = new Array(width).fill(0);
    for (const mid of s.grainMids) {
      const i = Math.floor((mid / s.scene.sample) * width);
      if (i >= 0 && i < width) counts[i]++;
    }
    const head = Math.min(width - 1, Math.max(0, Math.floor((s.scene.scan / s.scene.sample) * width)));
    field = { text: counts.map((c) => (c === 0 ? " " : c === 1 ? "·" : c === 2 ? ":" : "•")).join(""), head };
  }

  // Layout budget, top to bottom; less important parts drop first.
  const topRows = 3 + (eternal ? 1 : 0);
  const showButtons = height >= topRows + 2;
  const hint = "space · n/p · e mode · t tracks · s preset · d download · ± vol";
  const dl = downloadLine(s);
  const showHint = height >= topRows + 2 + 7;
  const showDl = !!dl && height >= topRows + 2 + 4;
  const listRows = height - topRows - (showButtons ? 2 : 0) - (showDl ? 2 : 0) - (showHint ? 1 : 0) - 1;
  const showList = listRows >= 2;

  return (
    <box flexDirection="column" flexGrow={1}>
      {/* header */}
      <box flexDirection="row" flexShrink={0} justifyContent="space-between">
        <text wrapMode="none" selectable={false}>
          <span fg={s.playing ? TOKENS.success : TOKENS.text.muted}>{dot} </span>
          <b fg={TOKENS.primary}>{fit(title, Math.max(0, width - vol.length - 3))}</b>
        </text>
        <text fg={TOKENS.text.muted} wrapMode="none" content={vol} selectable={false} />
      </box>

      {s.error ? (
        <text fg={TOKENS.danger} wrapMode="none" content={fit(s.error, width)} flexShrink={0} />
      ) : (
        <text fg={TOKENS.text.muted} wrapMode="none" content={fit(info, width)} flexShrink={0} />
      )}

      <box flexDirection="row" flexShrink={0} gap={1}>
        <text wrapMode="none" selectable={false}>
          <span fg={TOKENS.primary}>{"━".repeat(filled)}</span>
          <span fg={TOKENS.text.disabled}>{"─".repeat(barW - filled)}</span>
        </text>
        <text fg={TOKENS.text.muted} wrapMode="none" content={timeText} selectable={false} />
      </box>

      {eternal && (
        <box flexShrink={0} backgroundColor={TOKENS.container.surface}>
          {/* Different keys: OpenTUI crashes if one <text> switches from `content` to span children. */}
          {field ? (
            <text key="field" wrapMode="none" selectable={false}>
              <span fg={TOKENS.text.muted}>{field.text.slice(0, field.head)}</span>
              <span fg={TOKENS.primary}>│</span>
              <span fg={TOKENS.text.muted}>{field.text.slice(field.head + 1)}</span>
            </text>
          ) : (
            <text key="placeholder" fg={TOKENS.text.disabled} wrapMode="none" content={fit(s.loading ? " fetching a slice…" : " ", width)} />
          )}
        </box>
      )}

      {showButtons && (
        <box flexDirection="row" gap={SPACING.gap} flexShrink={0} marginTop={1}>
          <Button label={s.playing ? "Pause" : "Play"} variant="primary" onPress={() => player.toggle()} />
          <Button label="Prev" disabled={!s.canPrev} onPress={() => player.prev()} />
          <Button label="Next" onPress={() => player.next()} />
          {width >= 44 && <Button label={eternal ? "Episode" : "Eternal"} onPress={() => player.switchMode()} />}
        </box>
      )}

      {showList && (
        <box flexDirection="column" flexGrow={1} marginTop={1} backgroundColor={TOKENS.container.surface}>
          {view === "episodes" ? (
            <EpisodeList
              s={s}
              rows={listRows}
              width={width}
              cursor={cursor}
              playing={playingOrder}
              onPick={(order) => (order === cursor ? activate(order) : setCursor(order))}
              onScroll={moveCursor}
            />
          ) : (
            <TrackList s={s} rows={listRows} width={width} offset={trackOffset} onScroll={moveCursor} />
          )}
        </box>
      )}

      {showDl && dl && (
        <text fg={dl.error ? TOKENS.danger : TOKENS.text.muted} wrapMode="none" content={fit(dl.text, width)} flexShrink={0} marginTop={1} selectable={false} />
      )}
      {showHint && (
        <text fg={TOKENS.text.muted} wrapMode="none" content={fit(hint, width)} flexShrink={0} marginTop={showDl ? 0 : 1} selectable={false} />
      )}
    </box>
  );
}

type ScrollEvent = { scroll?: { direction?: string }; stopPropagation?: () => void };
const wheel = (onScroll: (step: number) => void) => (e: ScrollEvent) => {
  e.stopPropagation?.();
  const d = e.scroll?.direction;
  if (d === "up") onScroll(-1);
  else if (d === "down") onScroll(1);
};

function EpisodeList(props: {
  s: Status;
  rows: number;
  width: number;
  cursor: number;
  playing: number | undefined;
  onPick: (order: number) => void;
  onScroll: (step: number) => void;
}) {
  const { s, rows, width, cursor, playing } = props;
  const [hover, setHover] = useState<number | null>(null);
  const list = s.episodes;
  const at = Math.max(0, list.findIndex((e) => e.order === cursor));
  const offset = Math.min(Math.max(0, at - Math.floor(rows / 2)), Math.max(0, list.length - rows));
  return (
    <box flexDirection="column" flexGrow={1} onMouseScroll={wheel(props.onScroll)}>
      {list.slice(offset, offset + rows).map((e) => {
        const selected = e.order === cursor;
        const mark = e.order === playing ? "▸ " : "  ";
        const dl = s.download;
        const state = dl?.current?.order === e.order ? "↓" : dl?.local.includes(e.order) ? "✓" : " ";
        const right = ` ${state} ${e.duration.replace(/^0:/, "").padStart(7, " ")} `;
        const left = fit(mark + e.title, width - right.length);
        const fg = selected ? TOKENS.onPrimary : e.order === playing ? TOKENS.primary : TOKENS.text.muted;
        return (
          <box
            key={e.order}
            flexDirection="row"
            justifyContent="space-between"
            flexShrink={0}
            backgroundColor={selected ? TOKENS.primary : hover === e.order ? TOKENS.container.body : undefined}
            onMouseDown={() => props.onPick(e.order)}
            onMouseOver={() => setHover(e.order)}
            onMouseOut={() => setHover((h) => (h === e.order ? null : h))}
          >
            <text fg={fg} wrapMode="none" content={left} selectable={false} />
            <text fg={selected ? TOKENS.onPrimary : TOKENS.text.disabled} wrapMode="none" content={right} selectable={false} />
          </box>
        );
      })}
    </box>
  );
}

function TrackList(props: { s: Status; rows: number; width: number; offset: number; onScroll: (step: number) => void }) {
  const { s, rows, width } = props;
  const ep = s.mode === "episode" ? s.episode : (s.episodes.find((e) => e.title === s.plan?.episode) ?? s.episode);
  const tracks = ep?.tracklist ?? [];
  const offset = Math.min(props.offset, Math.max(0, tracks.length - rows));
  return (
    <box flexDirection="column" flexGrow={1} paddingX={1} onMouseScroll={wheel(props.onScroll)}>
      <text fg={TOKENS.primary} attributes={TextAttributes.BOLD} wrapMode="none" content={fit(ep?.title ?? "", width - 2)} flexShrink={0} />
      {tracks.slice(offset, offset + rows - 1).map((t, i) => (
        <text
          key={offset + i}
          fg={TOKENS.text.muted}
          wrapMode="none"
          flexShrink={0}
          content={fit(`${String(offset + i + 1).padStart(2, " ")}  ${t}`, width - 2)}
        />
      ))}
    </box>
  );
}

// ----------------------------------------------------- settings dialog ----

function SettingsDialog({ settings, save, close }: WidgetSettingsProps<Settings>) {
  const [folder, setFolder] = useState(settings.folder);
  const [preset, setPreset] = useState(settings.preset);
  const [volume, setVolume] = useState(String(settings.volume));
  const [ffmpeg, setFfmpeg] = useState(settings.ffmpeg);
  const [ffplay, setFfplay] = useState(settings.ffplay);
  const [download, setDownload] = useState(settings.download ? "yes" : "no");
  const [errors, setErrors] = useState<{ preset?: string; volume?: string; download?: string }>({});

  const submit = () => {
    const p = preset.trim() || DEFAULTS.preset;
    const v = Number(volume.trim());
    const next: typeof errors = {};
    if (!PRESETS.includes(p)) next.preset = `One of: ${PRESETS.join(", ")}`;
    if (!Number.isInteger(v) || v < 0 || v > 100) next.volume = "A whole number from 0 to 100";
    const d = download.trim().toLowerCase();
    if (!["yes", "no", "sim", "não", "nao"].includes(d)) next.download = "yes or no";
    setErrors(next);
    if (next.preset || next.volume || next.download) return;
    save({
      ...settings,
      folder: folder.trim(),
      preset: p,
      volume: v,
      ffmpeg: ffmpeg.trim() || DEFAULTS.ffmpeg,
      ffplay: ffplay.trim() || DEFAULTS.ffplay,
      download: d === "yes" || d === "sim",
    });
  };
  const form = useFormFocus(6, submit);

  return (
    <Modal title="mfp player settings">
      <TextField label="mfp-eternal folder (read only)" value={folder} placeholder="Full path to the mfp-eternal folder" focused={form.index === 0} onFocus={() => form.focus(0)} onChange={setFolder} onSubmit={form.next} />
      <TextField label="Eternal preset" value={preset} placeholder="recommended" maxLength={20} focused={form.index === 1} onFocus={() => form.focus(1)} onChange={setPreset} onSubmit={form.next} error={errors.preset} />
      <TextField label="Volume (0–100)" value={volume} maxLength={3} focused={form.index === 2} onFocus={() => form.focus(2)} onChange={setVolume} onSubmit={form.next} error={errors.volume} />
      <TextField label="ffmpeg command" value={ffmpeg} placeholder="ffmpeg" focused={form.index === 3} onFocus={() => form.focus(3)} onChange={setFfmpeg} onSubmit={form.next} />
      <TextField label="ffplay command" value={ffplay} placeholder="ffplay" focused={form.index === 4} onFocus={() => form.focus(4)} onChange={setFfplay} onSubmit={form.next} />
      <TextField label="Download all episodes (10.8 GB, yes/no)" value={download} maxLength={3} focused={form.index === 5} onFocus={() => form.focus(5)} onChange={setDownload} onSubmit={form.next} error={errors.download} />
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}

// ---------------------------------------------------------- definition ----

export default {
  apiVersion: 1,
  type: "mfp-player",
  title: "mfp player",
  description: "music for programming episodes and the mfp.eternal remix (needs ffmpeg/ffplay)",
  defaultSettings: DEFAULTS,
  minW: 30,
  minH: 7,
  defaultW: 4,
  defaultH: 16,
  allowMultiple: false,
  parseSettings,
  Component: MfpPlayer,
  Settings: SettingsDialog,
} satisfies WidgetDefinition<Settings>;
