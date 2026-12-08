/**
 * Example third-party widget: lofi internet radio. Copy this file to
 * ~/.config/weeggi/widgets/ and add it with Ctrl+N.
 *
 * Audio is streamed, never downloaded: OpenTUI fetches the station, decodes
 * MP3 in a native worker and plays from a small bounded buffer (about 1.5 s
 * of audio plus a 256 KiB input queue). Played audio is dropped, nothing is
 * written to disk, and switching station disposes the old stream at once.
 * Needs weeggi built with @opentui/core 0.4.4 or newer (`playStreamUrl`).
 *
 * Network: connects only to the station URLs, and only while playing.
 *
 * Keys (while active): Space play/stop · ←/→ or ↑/↓ station · 1-9 jump
 * · +/- volume.
 *
 * Settings (layout.json):
 *   { "stations": [{ "name": "Lofi", "url": "https://..." }], "station": 0, "volume": 0.6 }
 */
import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Audio, TextAttributes, type AudioStream } from "@opentui/core";
import {
  Button,
  Modal,
  SPACING,
  Show,
  TextField,
  TOKENS,
  useFormFocus,
  useWidgetBreakpoints,
  useWidgetKeyboard,
  useWidgetSize,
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

type Station = { name: string; url: string };

type RadioSettings = {
  stations: Station[];
  /** Index of the selected station. */
  station: number;
  /** 0..1 */
  volume: number;
};

/** MP3 streams (the built-in decoder has no AAC/Ogg/HLS), all with ICY titles. */
const DEFAULT_STATIONS: Station[] = [
  { name: "Lofi Radio", url: "https://play.streamafrica.net/lofiradio" },
  { name: "Lofi Hip Hop", url: "https://stream.zeno.fm/0r0xa792kwzuv" },
  { name: "laut.fm Lofi", url: "https://stream.laut.fm/lofi" },
  {
    name: "ChillHop",
    url: "https://streams.fluxfm.de/Chillhop/mp3-128/streams.fluxfm.de/",
  },
  { name: "SomaFM Fluid", url: "https://ice1.somafm.com/fluid-128-mp3" },
  {
    name: "SomaFM Groove Salad",
    url: "https://ice2.somafm.com/groovesalad-128-mp3",
  },
  { name: "I♥Chillhop", url: "https://streams.ilovemusic.de/iloveradio17.mp3" },
  {
    name: "lalo-fi radio",
    url: "https://radio.lalo-fi.com/listen/lalo-fi/radio.mp3",
  },
  { name: "Nightride Chillsynth", url: "https://stream.nightride.fm/chillsynth.mp3" },
  { name: "SomaFM Beat Blender", url: "https://ice1.somafm.com/beatblender-128-mp3" },
  {
    name: "SomaFM Groove Salad Classic",
    url: "https://ice1.somafm.com/gsclassic-128-mp3",
  },
  { name: "SomaFM Vaporwaves", url: "https://ice1.somafm.com/vaporwaves-128-mp3" },
  { name: "SomaFM Drone Zone", url: "https://ice1.somafm.com/dronezone-128-mp3" },
  {
    name: "Radio Paradise Mellow",
    url: "https://stream.radioparadise.com/mellow-192",
  },
  {
    name: "CalmFlow Chillstep",
    url: "https://stream.24dubstep.pl/listen/chillstep/mp3_best",
  },
  { name: "I♥Music & Chill", url: "https://streams.ilovemusic.de/iloveradio10.mp3" },
];

const DEFAULTS: RadioSettings = {
  stations: DEFAULT_STATIONS,
  station: 0,
  volume: 0.6,
};

const MAX_STATIONS = 30;

function isStreamUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Never throws: a bad station is dropped and a bad number falls back to its
 * default, because none of them can stop the radio from working.
 */
function parseSettings(raw: RawSettings): RadioSettings {
  const stations = Array.isArray(raw.stations)
    ? raw.stations
        .filter(
          (s): s is Station =>
            typeof s === "object" &&
            s !== null &&
            typeof (s as Station).name === "string" &&
            (s as Station).name.trim() !== "" &&
            typeof (s as Station).url === "string" &&
            isStreamUrl((s as Station).url),
        )
        .map((s) => ({ name: s.name.trim(), url: s.url.trim() }))
        .slice(0, MAX_STATIONS)
    : [];
  const list = stations.length > 0 ? stations : DEFAULT_STATIONS;

  const volume =
    typeof raw.volume === "number" && Number.isFinite(raw.volume)
      ? clamp(raw.volume, 0, 1)
      : DEFAULTS.volume;

  const station =
    typeof raw.station === "number" && Number.isInteger(raw.station)
      ? clamp(raw.station, 0, list.length - 1)
      : 0;

  return { stations: list, station, volume };
}

// ---------------------------------------------------------- the engine ----

/**
 * One audio device for the radio. Third-party widgets can't reach weeggi's
 * own engine, and `allowMultiple: false` means there is a single owner.
 */
let engine: Audio | null = null;

function getEngine(): Audio | null {
  if (engine) return engine;
  try {
    const audio = Audio.create({ autoStart: false });
    // Without a listener an engine error would throw through EventEmitter.
    audio.on("error", () => {});
    if (!audio.start()) {
      audio.dispose();
      return null;
    }
    engine = audio;
    return audio;
  } catch {
    return null;
  }
}

function disposeEngine(): void {
  try {
    engine?.dispose();
  } catch {
    // Already gone.
  }
  engine = null;
}

// ------------------------------------------------------------ playback ----

type RadioState =
  "stopped" | "connecting" | "buffering" | "playing" | "reconnecting" | "error";

/** Station metadata is untrusted: drop terminal control characters. */
function clean(text: string | undefined): string {
  return (text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function fromStreamState(state: AudioStream["state"]): RadioState {
  switch (state) {
    case "initializing":
      return "connecting";
    case "buffering":
    case "playing":
    case "reconnecting":
      return state;
    case "errored":
      return "error";
    default:
      return "stopped";
  }
}

/**
 * Plays one URL at a time. `tune` cuts the current stream immediately (its
 * buffers are freed), then opens the next; a stream that finishes opening
 * after a newer `tune` or `stop` is disposed straight away.
 */
function useRadio(volume: number) {
  const current = useRef<{
    generation: number;
    stream: AudioStream | null;
    controller: AbortController | null;
  }>({ generation: 0, stream: null, controller: null });
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  const [state, setState] = useState<RadioState>("stopped");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);

  /** Stops whatever is playing or connecting. Returns the new generation. */
  const release = useCallback(() => {
    const r = current.current;
    r.generation++;
    r.controller?.abort();
    r.controller = null;
    const stream = r.stream;
    r.stream = null;
    try {
      stream?.dispose();
    } catch {
      // Native close failed; the engine disposes it on unmount.
    }
    return r.generation;
  }, []);

  const stop = useCallback(() => {
    release();
    setState("stopped");
    setTitle("");
    setError(null);
  }, [release]);

  const tune = useCallback(
    async (url: string) => {
      const generation = release();
      const r = current.current;
      const live = () => r.generation === generation;

      setState("connecting");
      setTitle("");
      setError(null);

      const audio = getEngine();
      if (!audio) {
        setState("error");
        setError("No audio device");
        return;
      }

      const controller = new AbortController();
      r.controller = controller;
      try {
        const stream = await audio.playStreamUrl(url, {
          signal: controller.signal,
          volume: volumeRef.current,
          // Small buffers: low memory, and a new station starts quickly.
          buffer: { capacityMs: 1500, startupMs: 300, resumeMs: 750 },
          reconnect: { maxRetries: 3 },
          // Some servers (SomaFM) refuse requests without a User-Agent.
          request: { headers: { "User-Agent": "weeggi-lofi-radio" } },
        });
        if (!live()) {
          stream.dispose();
          return;
        }
        r.stream = stream;

        stream.on("error", (err) => {
          if (!live()) return;
          setState("error");
          setError(clean(err.message) || "Playback failed");
        });
        stream.on("metadata", (metadata) => {
          if (live()) setTitle(clean(metadata?.fields.StreamTitle));
        });
        stream.on("reconnecting", () => {
          if (live()) setState("reconnecting");
        });
        stream.on("ended", () => {
          if (live()) setState("stopped");
        });

        setTitle(clean(stream.getMetadata()?.fields.StreamTitle));
        setState(fromStreamState(stream.state));
      } catch (err) {
        if (!live() || isAbort(err)) return;
        setState("error");
        setError(
          clean(err instanceof Error ? err.message : String(err)) ||
            "Could not open the station",
        );
      }
    },
    [release],
  );

  // There is no state event, and `stream.state` is a cached snapshot that
  // only `getStats()` refreshes: poll it while a stream exists.
  const active = state !== "stopped" && state !== "error";
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      const stream = current.current.stream;
      if (!stream) return;
      let next: RadioState;
      try {
        next = fromStreamState(stream.getStats().state);
      } catch {
        return;
      }
      // Errors arrive through the event, with their message.
      if (next !== "error") setState(next);
    }, 500);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    current.current.stream?.setVolume(volume);
  }, [volume]);

  // Removing the widget (or moving it to another tab) stops the audio.
  useEffect(
    () => () => {
      release();
      disposeEngine();
    },
    [release],
  );

  return { state, title, error, tune, stop };
}

// ------------------------------------------------------------- widget ----

/** Each part is dropped while the content area is smaller than this. */
const BREAKPOINTS = {
  noButtons: { h: 5 },
  noList: { h: 7 },
  narrow: { w: 30 },
};

const STATUS: Record<RadioState, string> = {
  stopped: "Stopped",
  connecting: "Connecting…",
  buffering: "Buffering…",
  playing: "Playing",
  reconnecting: "Reconnecting…",
  error: "Error",
};

function LofiRadio({ settings, updateSettings }: WidgetProps<RadioSettings>) {
  const { stations, volume } = settings;
  const index = clamp(settings.station, 0, stations.length - 1);
  const station = stations[index]!;

  const [on, setOn] = useState(false);
  const radio = useRadio(volume);
  const { width, height } = useWidgetSize();
  const { noButtons, noList, narrow } = useWidgetBreakpoints(BREAKPOINTS);

  // The selected station plays while the radio is on; changing it re-tunes.
  const { tune, stop } = radio;
  useEffect(() => {
    if (on) tune(station.url);
    else stop();
  }, [on, station.url, tune, stop]);

  const select = (next: number) => {
    const wrapped = (next + stations.length) % stations.length;
    if (wrapped !== index) updateSettings({ ...settings, station: wrapped });
  };
  const setVolume = (next: number) =>
    updateSettings({
      ...settings,
      volume: Math.round(clamp(next, 0, 1) * 10) / 10,
    });
  const toggle = () => setOn((value) => !value);

  const actions = useMemo<WidgetAction[]>(
    () => [
      {
        icon: "◂",
        label: "previous station",
        onPress: () => select(index - 1),
      },
      on
        ? { icon: "◼", label: "stop", onPress: toggle }
        : { icon: "▷", label: "play", onPress: toggle },
      { icon: "▸", label: "next station", onPress: () => select(index + 1) },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [on, settings],
  );
  useWidgetTopbar(`Radio · ${station.name}`, actions);

  useWidgetKeyboard((key) => {
    const ch = key.sequence;
    if (key.name === "space") toggle();
    else if (key.name === "left" || key.name === "up") select(index - 1);
    else if (key.name === "right" || key.name === "down") select(index + 1);
    else if (ch === "+" || ch === "=") setVolume(volume + 0.1);
    else if (ch === "-" || ch === "_") setVolume(volume - 0.1);
    else if (ch && /^[1-9]$/.test(ch)) {
      const target = Number(ch) - 1;
      if (target < stations.length) select(target);
    }
  });

  const shownState: RadioState = on ? radio.state : "stopped";
  const statusColor =
    shownState === "error"
      ? TOKENS.danger
      : shownState === "playing"
        ? TOKENS.success
        : TOKENS.text.muted;
  const statusText =
    shownState === "error"
      ? (radio.error ?? STATUS.error)
      : !on && !narrow
        ? "Stopped · Space to play"
        : STATUS[shownState];
  const volumeText = `vol ${Math.round(volume * 100)}%`;

  // Rows for the list: header (3) + gap + list + gap + buttons.
  const listRows = Math.max(0, height - 3 - 1 - (noButtons ? 0 : 2));
  const first = clamp(
    index - Math.floor(listRows / 2),
    0,
    Math.max(0, stations.length - listRows),
  );
  const shown = stations.slice(first, first + listRows);

  return (
    <box flexDirection="column" flexGrow={1} gap={SPACING.gap}>
      <box flexDirection="column" flexShrink={0}>
        <text
          fg={TOKENS.primary}
          attributes={TextAttributes.BOLD}
          wrapMode="none"
          content={fit(station.name, width)}
        />
        <text
          fg={TOKENS.text.muted}
          wrapMode="none"
          content={fit(on && radio.title ? radio.title : "—", width)}
        />
        <box flexDirection="row" justifyContent="space-between">
          <text
            fg={statusColor}
            wrapMode="none"
            content={fit(statusText, width - volumeText.length - 1)}
          />
          <text fg={TOKENS.text.muted} wrapMode="none" content={volumeText} />
        </box>
      </box>

      <Show when={!noList && listRows > 0}>
        <box flexDirection="column" flexGrow={1}>
          {shown.map((s, i) => {
            const at = first + i;
            const selected = at === index;
            return (
              <box
                key={`${at}-${s.url}`}
                height={1}
                flexShrink={0}
                backgroundColor={
                  selected ? TOKENS.container.surface : undefined
                }
                onMouseDown={() => select(at)}
              >
                <text
                  fg={selected ? TOKENS.primary : TOKENS.text.muted}
                  wrapMode="none"
                  content={fit(`${at < 9 ? at + 1 : " "} ${s.name}`, width)}
                />
              </box>
            );
          })}
        </box>
      </Show>

      {/* Without the list, keep the buttons at the bottom. */}
      <Show when={noList || listRows === 0}>
        <box flexGrow={1} />
      </Show>

      <Show when={!noButtons}>
        <box flexDirection="row" gap={SPACING.gap} flexShrink={0}>
          <Button
            label={narrow ? "◂" : "◂ Prev"}
            grow
            onPress={() => select(index - 1)}
          />
          <Button
            label={on ? "Stop" : "Play"}
            variant="primary"
            grow
            onPress={toggle}
          />
          <Button
            label={narrow ? "▸" : "Next ▸"}
            grow
            onPress={() => select(index + 1)}
          />
        </box>
      </Show>
    </box>
  );
}

/** Cuts `text` to `width` cells with a trailing "…" (rows must not wrap). */
function fit(text: string, width: number): string {
  if (width <= 0) return "";
  return text.length <= width
    ? text
    : text.slice(0, Math.max(0, width - 1)) + "…";
}

// ----------------------------------------------------- settings dialog ----

function RadioSettingsDialog({
  settings,
  save,
  close,
}: WidgetSettingsProps<RadioSettings>) {
  const [stations, setStations] = useState<Station[]>(settings.stations);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [volume, setVolume] = useState(
    String(Math.round(settings.volume * 100)),
  );
  const [urlError, setUrlError] = useState<string | undefined>();
  const [volumeError, setVolumeError] = useState<string | undefined>();

  const add = () => {
    const trimmed = url.trim();
    if (!isStreamUrl(trimmed)) {
      setUrlError("Must be an http(s) stream URL (MP3)");
      return false;
    }
    if (stations.length >= MAX_STATIONS) {
      setUrlError(`At most ${MAX_STATIONS} stations`);
      return false;
    }
    const label = name.trim() || new URL(trimmed).hostname;
    setStations([...stations, { name: label, url: trimmed }]);
    setName("");
    setUrl("");
    setUrlError(undefined);
    return true;
  };

  const remove = (at: number) =>
    setStations(stations.filter((_, i) => i !== at));

  const submit = () => {
    const percent = Number(volume.trim());
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
      setVolumeError("A whole number from 0 to 100");
      return;
    }
    const list = stations.length > 0 ? stations : DEFAULT_STATIONS;
    // Keep the same station selected if it still exists.
    const selected = settings.stations[settings.station];
    const found = selected ? list.findIndex((s) => s.url === selected.url) : -1;
    save({
      stations: list,
      station: found >= 0 ? found : clamp(settings.station, 0, list.length - 1),
      volume: percent / 100,
    });
  };

  // Fields: 0 Name, 1 URL (Enter adds the station), 2 Volume (Enter saves).
  const form = useFormFocus(3, submit);

  return (
    <Modal title="Lofi Radio settings">
      <box flexDirection="column" flexShrink={0}>
        <text fg={TOKENS.text.muted} content="Stations" />
        <scrollbox height={Math.max(1, Math.min(stations.length, 8))}>
          {stations.length === 0 ? (
            <text
              fg={TOKENS.text.muted}
              content="None: the default stations are used"
            />
          ) : (
            stations.map((s, i) => (
              <box
                key={`${i}-${s.url}`}
                flexDirection="row"
                height={1}
                gap={SPACING.gap}
              >
                <box flexGrow={1} flexShrink={1} overflow="hidden">
                  <text
                    fg={TOKENS.primary}
                    wrapMode="none"
                    content={`${i + 1}. ${s.name}`}
                  />
                </box>
                <Button
                  label="Remove"
                  variant="danger"
                  onPress={() => remove(i)}
                />
              </box>
            ))
          )}
        </scrollbox>
      </box>
      <TextField
        label="New station name"
        value={name}
        placeholder="optional"
        maxLength={40}
        focused={form.index === 0}
        onFocus={() => form.focus(0)}
        onChange={setName}
        onSubmit={form.next}
      />
      <TextField
        label="New station URL (Enter adds it)"
        value={url}
        placeholder="https://…/stream.mp3"
        maxLength={300}
        focused={form.index === 1}
        onFocus={() => form.focus(1)}
        onChange={(value) => {
          setUrl(value);
          setUrlError(undefined);
        }}
        onSubmit={() => {
          if (url.trim() === "") form.next();
          else if (add()) form.focus(0);
        }}
        error={urlError}
      />
      <box flexDirection="row" justifyContent="flex-end">
        <Button label="Add station" onPress={add} />
      </box>
      <TextField
        label="Volume (%)"
        value={volume}
        maxLength={3}
        focused={form.index === 2}
        onFocus={() => form.focus(2)}
        onChange={(value) => {
          setVolume(value);
          setVolumeError(undefined);
        }}
        onSubmit={form.next}
        error={volumeError}
      />
      <box flexDirection="row" gap={SPACING.gap} justifyContent="flex-end">
        <Button
          label="Defaults"
          onPress={() => setStations(DEFAULT_STATIONS)}
        />
        <Button label="Cancel" onPress={close} />
        <Button label="Save" variant="primary" onPress={submit} />
      </box>
    </Modal>
  );
}

// ---------------------------------------------------------- definition ----

const lofiRadio: WidgetDefinition<RadioSettings> = {
  apiVersion: 1,
  // Stored in every layout.json that uses this widget: never rename it.
  type: "lofi-radio",
  title: "Lofi Radio",
  description: "Stream lofi internet radio, switch stations instantly",
  defaultSettings: DEFAULTS,
  allowMultiple: false,
  minW: 24,
  minH: 6, // topbar + 2 padding + station, title, status
  defaultW: 4,
  defaultH: 14,
  parseSettings,
  Component: LofiRadio,
  Settings: RadioSettingsDialog,
};

export default lofiRadio;
