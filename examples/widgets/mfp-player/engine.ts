/**
 * Audio side of the mfp player widget. No React, no weeggi: plain classes.
 *
 * Everything it knows about music for programming comes from an mfp-eternal
 * folder, which it only ever READS:
 *   readable/episodes.json     the 80-episode catalog (MP3 URLs, durations, tracklists)
 *   readable/params.json       engine parameters and the 6 presets
 *   readable/remix-seed.js     seed codec and scene planner (planScene, randomSeed, ...)
 *   readable/remix-worklet.js  the AudioWorklet engine, run here in a vm context
 *
 * Sound goes out through one `ffplay` process reading raw float PCM on stdin.
 * Audio comes in through `ffmpeg` (a slice of an episode for eternal mode, the
 * whole episode streamed for episode mode). Both run as child processes and
 * are killed when the player pauses or is disposed.
 */
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";

export const SR = 48000;
const BLOCK = 128;
/** Seconds of audio written ahead of what the speaker is playing. */
const LEAD = 0.35;
/** Seconds of decoded episode audio kept in memory ahead of playback. */
const STREAM_AHEAD = 6;
const TICK_MS = 20;
const EMIT_MS = 125;

// ------------------------------------------------------------- library ----

export type Episode = {
  order: number;
  slug: string;
  title: string;
  file: string;
  filesize: number;
  duration: string;
  released: string;
  tracklist: string[];
};

export type Params = Record<string, number | boolean>;

export type Plan = {
  seed: string;
  episode: string;
  slug: string;
  file: string;
  size: number;
  duration: number;
  start: number;
  section: number;
  root: number;
  octaves: { up: number; down: number };
  reverse: boolean;
  fx: number;
};

type SeedModule = {
  planScene: (seed: number, episodes: Episode[], params: Params) => Plan;
  parseSeed: (hex: string) => number;
  formatSeed: (n: number) => string;
  unpackSeed: (seed: number) => { number: number; second: number; fx: number };
  randomSeed: (episodes: Episode[], params: Params, previous?: string | null) => string;
  seedForPosition: (episode: Episode, seconds: number, params: Params) => string;
};

export type Library = {
  dir: string;
  episodes: Episode[];
  presets: Record<string, Params>;
  seeds: SeedModule;
  processors: Record<string, new (options: unknown) => Processor>;
};

type Processor = {
  port: { onmessage: (e: { data: unknown }) => void; postMessage: (m: unknown) => void };
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
};

const libraries = new Map<string, Promise<Library>>();

/** Loads (once per folder) the catalog, presets, seed module and worklet. Read-only. */
export function loadLibrary(dir: string): Promise<Library> {
  const key = path.resolve(dir);
  let lib = libraries.get(key);
  if (!lib) {
    lib = readLibrary(key);
    libraries.set(key, lib);
    lib.catch(() => libraries.delete(key)); // let a fixed folder be retried
  }
  return lib;
}

async function readLibrary(dir: string): Promise<Library> {
  const file = (name: string) => path.join(dir, "readable", name);
  const read = async (name: string) => {
    try {
      return await fs.readFile(file(name), "utf8");
    } catch {
      throw new Error(`missing ${path.join("readable", name)} in ${dir}`);
    }
  };
  const [episodesText, paramsText, workletText] = await Promise.all([
    read("episodes.json"),
    read("params.json"),
    read("remix-worklet.js"),
  ]);
  const episodes = (JSON.parse(episodesText) as Episode[]).sort((a, b) => a.order - b.order);
  const presets = (JSON.parse(paramsText) as { presets: Record<string, Params> }).presets;
  await fs.access(file("remix-seed.js")).catch(() => {
    throw new Error(`missing readable/remix-seed.js in ${dir}`);
  });
  const seeds = (await import(pathToFileURL(file("remix-seed.js")).href)) as SeedModule;

  // A stand-in for AudioWorkletGlobalScope, like tools/verify-worklet.mjs.
  const processors: Library["processors"] = {};
  const scope: Record<string, unknown> = {
    sampleRate: SR,
    Math,
    Date,
    Float32Array,
    Float64Array,
    Int32Array,
    Uint8Array,
    Int16Array,
    Array,
    Object,
    isFinite,
    registerProcessor: (name: string, cls: Library["processors"][string]) => (processors[name] = cls),
    AudioWorkletProcessor: class {
      port = { onmessage: (_e: { data: unknown }) => {}, postMessage: (_m: unknown) => {} };
    },
  };
  scope.globalThis = scope;
  vm.runInNewContext(workletText, scope, { filename: file("remix-worklet.js") });
  if (!processors["remix-grains"] || !processors["remix-master"]) {
    throw new Error("remix-worklet.js did not register remix-grains and remix-master");
  }
  if (!episodes.length || !presets.recommended) throw new Error("episodes.json or params.json is empty");
  return { dir, episodes, presets, seeds, processors };
}

export const durationSeconds = (d: string) => d.split(":").reduce((acc, part) => 60 * acc + parseInt(part, 10), 0);

// --------------------------------------------------------------- output ----

/** One ffplay process fed raw stereo float32 PCM, paced by the wall clock. */
class Sink {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private t0 = 0;
  private written = 0;
  private stderr = "";

  constructor(
    private ffplay: string,
    private onDied: (message: string) => void,
  ) {}

  get running() {
    return this.proc !== null;
  }

  start() {
    this.stop();
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(
        [this.ffplay, "-hide_banner", "-nodisp", "-loglevel", "error", "-f", "f32le", "-ar", String(SR), "-ch_layout", "stereo", "-i", "-"],
        { stdin: "pipe", stdout: "ignore", stderr: "pipe", windowsHide: true },
      );
    } catch {
      throw new Error(`could not start ${this.ffplay} (is ffplay installed and on PATH?)`);
    }
    this.proc = proc;
    this.stderr = "";
    this.t0 = performance.now();
    this.written = 0;
    collect(proc.stderr as ReadableStream<Uint8Array>, (text) => (this.stderr += text));
    proc.exited.then((code) => {
      if (this.proc !== proc) return; // stopped on purpose
      this.proc = null;
      this.onDied(lastLine(this.stderr) || `ffplay exited (${code})`);
    });
  }

  /** Frames to write now to stay LEAD seconds ahead. Forgives underruns. */
  need(): number {
    const elapsed = ((performance.now() - this.t0) / 1000) * SR;
    if (elapsed > this.written) this.t0 = performance.now() - (this.written / SR) * 1000;
    const heard = ((performance.now() - this.t0) / 1000) * SR;
    return Math.max(0, Math.floor(heard + LEAD * SR - this.written));
  }

  /** Frames written but not heard yet. */
  queued(): number {
    if (!this.proc) return 0;
    const heard = ((performance.now() - this.t0) / 1000) * SR;
    return Math.max(0, this.written - heard);
  }

  write(interleaved: Float32Array) {
    const proc = this.proc;
    if (!proc) return;
    const stdin = proc.stdin as import("bun").FileSink;
    try {
      stdin.write(interleaved);
      stdin.flush();
    } catch {
      // the exit handler reports it
    }
    this.written += interleaved.length / 2;
  }

  stop() {
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      try {
        (proc.stdin as import("bun").FileSink).end();
      } catch {}
      proc.kill();
    }
  }
}

function collect(stream: ReadableStream<Uint8Array>, onText: (t: string) => void) {
  const decoder = new TextDecoder();
  (async () => {
    try {
      for await (const chunk of stream) onText(decoder.decode(chunk, { stream: true }));
    } catch {}
  })();
}

const lastLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim())
    .filter(Boolean)
    .pop() ?? "";

// --------------------------------------------------------------- inputs ----

/** Decodes `seconds` of `url` from `start` into Int16 left/right, like the site's fetch + decodeAudioData. */
async function decodeSlice(ffmpeg: string, url: string, start: number, seconds: number, signal: AbortSignal) {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(
      [ffmpeg, "-hide_banner", "-loglevel", "error", "-ss", String(start), "-t", String(seconds), "-i", url, "-f", "s16le", "-ar", String(SR), "-ac", "2", "-"],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
  } catch {
    throw new Error(`could not start ${ffmpeg} (is ffmpeg installed and on PATH?)`);
  }
  const kill = () => proc.kill();
  signal.addEventListener("abort", kill);
  let err = "";
  collect(proc.stderr as ReadableStream<Uint8Array>, (t) => (err += t));
  try {
    const bytes = await new Response(proc.stdout as ReadableStream<Uint8Array>).arrayBuffer();
    const code = await proc.exited;
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    const frames = Math.floor(bytes.byteLength / 4);
    if (code !== 0 || frames < SR) throw new Error(lastLine(err) || `ffmpeg failed (${code})`);
    const all = new Int16Array(bytes, 0, frames * 2);
    const left = new Int16Array(frames);
    const right = new Int16Array(frames);
    for (let i = 0; i < frames; i++) {
      left[i] = all[2 * i]!;
      right[i] = all[2 * i + 1]!;
    }
    return { left, right };
  } finally {
    signal.removeEventListener("abort", kill);
  }
}

/** A whole episode decoded on the fly into interleaved float32, read at playback pace. */
class EpisodeStream {
  private proc: ReturnType<typeof Bun.spawn>;
  private chunks: Float32Array[] = [];
  private head = 0; // samples already taken from chunks[0]
  private queuedFrames = 0;
  private stopped = false;
  private wake: (() => void) | null = null;
  private err = "";
  done = false;
  error: string | null = null;
  /** Frames handed to the sink so far. */
  consumed = 0;

  constructor(ffmpeg: string, url: string, readonly start: number) {
    try {
      this.proc = Bun.spawn(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-ss", String(start), "-i", url, "-f", "f32le", "-ar", String(SR), "-ac", "2", "-"],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
    } catch {
      throw new Error(`could not start ${ffmpeg} (is ffmpeg installed and on PATH?)`);
    }
    collect(this.proc.stderr as ReadableStream<Uint8Array>, (t) => (this.err += t));
    this.pump();
  }

  get buffered() {
    return this.queuedFrames;
  }

  private async pump() {
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    let rest = new Uint8Array(0);
    try {
      while (!this.stopped) {
        if (this.queuedFrames > STREAM_AHEAD * SR) {
          await new Promise<void>((resolve) => (this.wake = resolve));
          continue;
        }
        const { value, done } = await reader.read();
        if (done || this.stopped) break;
        let bytes = value;
        if (rest.length) {
          const joined = new Uint8Array(rest.length + value.length);
          joined.set(rest);
          joined.set(value, rest.length);
          bytes = joined;
        }
        const usable = bytes.length - (bytes.length % 8); // whole stereo frames
        rest = bytes.slice(usable);
        if (!usable) continue;
        const samples = new Float32Array(bytes.slice(0, usable).buffer);
        this.chunks.push(samples);
        this.queuedFrames += samples.length / 2;
      }
    } catch {}
    if (this.stopped) return;
    const code = await this.proc.exited;
    if (code !== 0 && !this.stopped) this.error = lastLine(this.err) || `ffmpeg exited (${code})`;
    this.done = true;
  }

  /** Up to `frames` frames, or fewer if decoding hasn't caught up. */
  read(frames: number): Float32Array {
    const take = Math.min(frames, this.queuedFrames);
    const out = new Float32Array(take * 2);
    let filled = 0;
    while (filled < out.length) {
      const chunk = this.chunks[0]!;
      const n = Math.min(chunk.length - this.head, out.length - filled);
      out.set(chunk.subarray(this.head, this.head + n), filled);
      filled += n;
      this.head += n;
      if (this.head >= chunk.length) {
        this.chunks.shift();
        this.head = 0;
      }
    }
    this.queuedFrames -= take;
    this.consumed += take;
    if (this.wake && this.queuedFrames < STREAM_AHEAD * SR * 0.5) {
      const wake = this.wake;
      this.wake = null;
      wake();
    }
    return out;
  }

  stop() {
    this.stopped = true;
    this.wake?.();
    this.proc.kill();
  }
}

// ------------------------------------------------------------- downloads ----

export type DownloadStatus = {
  enabled: boolean;
  folder: string | null;
  done: number;
  total: number;
  /** Orders of the episodes already on disk. */
  local: number[];
  current: { order: number; title: string; received: number; size: number } | null;
  error: string | null;
};

const episodeFile = (e: Episode) => `${String(e.order).padStart(2, "0")}-${e.slug}.mp3`;

/**
 * Downloads every episode, one at a time, into `folder`. A file only gets its
 * final name once it is complete; until then it is `<name>.part`, and an
 * interrupted download resumes from where it stopped (HTTP Range).
 * The episode being played goes first.
 */
class Downloader {
  private done = new Set<number>();
  private abort: AbortController | null = null;
  private switching = false;
  private running = false;
  private stopped = true;
  private preferred: number | null = null;
  private wake: (() => void) | null = null;
  current: DownloadStatus["current"] = null;
  error: string | null = null;
  ready: Promise<void>;

  constructor(
    readonly folder: string,
    private episodes: Episode[],
    private onChange: () => void,
  ) {
    this.ready = this.scan();
  }

  private async scan() {
    await fs.mkdir(this.folder, { recursive: true });
    const names = new Set(await fs.readdir(this.folder));
    for (const e of this.episodes) if (names.has(episodeFile(e))) this.done.add(e.order);
    this.onChange();
  }

  get enabled() {
    return !this.stopped;
  }

  /** Path of the complete local file, or null. */
  local(order: number): string | null {
    const e = this.episodes.find((x) => x.order === order);
    return e && this.done.has(order) ? path.join(this.folder, episodeFile(e)) : null;
  }

  status(): DownloadStatus {
    return {
      enabled: !this.stopped,
      folder: this.folder,
      done: this.done.size,
      total: this.episodes.length,
      local: [...this.done],
      current: this.current,
      error: this.error,
    };
  }

  start() {
    this.stopped = false;
    if (!this.running) this.loop();
  }

  stop() {
    this.stopped = true;
    this.abort?.abort();
    this.wake?.();
  }

  /** Download this one next (interrupting another one, which resumes later). */
  prefer(order: number) {
    if (this.preferred === order) return;
    this.preferred = order;
    if (this.current && this.current.order !== order && !this.done.has(order)) {
      this.switching = true;
      this.abort?.abort();
    }
    this.wake?.(); // skip a retry wait
  }

  private pick(): Episode | undefined {
    const left = this.episodes.filter((e) => !this.done.has(e.order));
    return left.find((e) => e.order === this.preferred) ?? left[0];
  }

  private async loop() {
    this.running = true;
    await this.ready.catch((e) => (this.error = (e as Error).message));
    while (!this.stopped) {
      const next = this.pick();
      if (!next) break;
      try {
        await this.download(next);
        this.error = null;
      } catch (e) {
        this.current = null;
        if (this.stopped) break;
        if (this.switching) {
          this.switching = false;
          continue;
        }
        this.error = `${next.title}: ${(e as Error).message}`;
        this.onChange();
        // Wait before retrying (network down, server error, disk full...).
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 30_000);
          this.wake = () => {
            clearTimeout(t);
            resolve();
          };
        });
        this.wake = null;
      }
    }
    this.current = null;
    this.running = false;
    this.onChange();
  }

  private async download(e: Episode) {
    const final = path.join(this.folder, episodeFile(e));
    const part = final + ".part";
    let have = (await fs.stat(part).catch(() => null))?.size ?? 0;
    const abort = new AbortController();
    this.abort = abort;
    this.current = { order: e.order, title: e.title, received: have, size: e.filesize };
    this.onChange();
    const res = await fetch(e.file, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: abort.signal });
    if (res.status === 416 && have > 0) {
      // Nothing left to fetch: the part file is already whole.
      await fs.rename(part, final);
      this.done.add(e.order);
      this.current = null;
      return;
    }
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    if (res.status === 200) have = 0; // server ignored the range: start over
    const length = Number(res.headers.get("content-length") ?? 0);
    const expected = length ? have + length : e.filesize;
    this.current.size = expected;
    this.current.received = have;
    const fh = await fs.open(part, have ? "a" : "w");
    try {
      let last = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        await fh.write(chunk);
        this.current.received += chunk.length;
        const now = performance.now();
        if (now - last > 250) {
          last = now;
          this.onChange();
        }
      }
    } finally {
      await fh.close();
    }
    const size = (await fs.stat(part)).size;
    if (size !== expected) throw new Error(`incomplete (${size} of ${expected} bytes)`);
    await fs.rename(part, final);
    this.done.add(e.order);
    this.current = null;
    this.onChange();
  }
}

// --------------------------------------------------------------- eternal ----

export type SceneState = {
  elapsed: number;
  mode: string | null;
  pitch: number | null;
  reverse: boolean;
  scan: number;
  sample: number;
  fading: number;
  grains: number;
};

/** The two worklet processors, run block by block on this thread. */
class EternalEngine {
  private grains: Processor;
  private master: Processor;
  private gOut: [Float32Array, Float32Array][] = [[new Float32Array(BLOCK), new Float32Array(BLOCK)]];
  private mOut: [Float32Array, Float32Array][] = [[new Float32Array(BLOCK), new Float32Array(BLOCK)]];
  /** Grain centres (seconds into the slice) from the last ~30 Hz snapshot. */
  grainMids: number[] = [];
  state: SceneState | null = null;
  /** Seed (int) of the scene the engine is currently playing, if any. */
  hasScene = false;

  constructor(
    lib: Library,
    params: Params,
    private on: (msg: { type: string; seed?: number; others?: number; left?: number }) => void,
  ) {
    const options = { processorOptions: { params } };
    this.grains = new lib.processors["remix-grains"]!(options);
    this.master = new lib.processors["remix-master"]!(options);
    this.grains.port.postMessage = (m) => this.fromGrains(m as Record<string, unknown>);
    this.master.port.postMessage = () => {};
    this.send(this.grains, { type: "watch", on: true });
  }

  private send(p: Processor, data: unknown) {
    p.port.onmessage({ data });
  }

  private fromGrains(m: Record<string, unknown>) {
    if (m.type === "grains") {
      const pairs = m.pairs as Float32Array;
      const mids: number[] = [];
      for (let i = 0; i < pairs.length; i += 2) mids.push(pairs[i]!);
      this.grainMids = mids;
      return;
    }
    if (m.type === "state") {
      this.state = {
        elapsed: m.elapsed as number,
        mode: m.mode as string | null,
        pitch: m.pitch as number | null,
        reverse: !!m.reverse,
        scan: m.scan as number,
        sample: m.sample as number,
        fading: m.fading as number,
        grains: m.grains as number,
      };
      return;
    }
    this.on(m as { type: string });
  }

  scene(seed: number, plan: Plan, left: Int16Array, right: Int16Array, fadeIn: number) {
    this.send(this.grains, {
      type: "scene",
      seed,
      left,
      right,
      root: plan.root,
      up: plan.octaves.up,
      down: plan.octaves.down,
      reverse: plan.reverse,
      fx: plan.fx,
      fadeIn,
    });
  }

  startMaster(seed: number, fx: number, cold: boolean) {
    this.send(this.master, { type: "seed", seed, fx, cold });
  }

  params(params: Params) {
    this.send(this.grains, { type: "params", params });
    this.send(this.master, { type: "params", params });
  }

  /** Renders at least `frames` frames (whole blocks) as interleaved stereo. */
  render(frames: number): Float32Array {
    const blocks = Math.ceil(frames / BLOCK);
    const out = new Float32Array(blocks * BLOCK * 2);
    const [gl, gr] = this.gOut[0]!;
    const [ml, mr] = this.mOut[0]!;
    for (let b = 0; b < blocks; b++) {
      gl.fill(0);
      gr.fill(0);
      ml.fill(0);
      mr.fill(0);
      this.grains.process([], this.gOut);
      this.master.process([this.gOut[0]!], this.mOut);
      const base = b * BLOCK * 2;
      for (let i = 0; i < BLOCK; i++) {
        out[base + 2 * i] = ml[i]!;
        out[base + 2 * i + 1] = mr[i]!;
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------- player ----

export type Mode = "eternal" | "episode";

export type Config = {
  dir: string;
  preset: string;
  ffmpeg: string;
  ffplay: string;
  /** The widget's own folder; episodes are downloaded to <storage>/episodes. */
  storage: string | null;
  /** Download every episode in the background. */
  download: boolean;
};

export type Status = {
  ready: boolean;
  error: string | null;
  mode: Mode;
  playing: boolean;
  loading: boolean;
  volume: number;
  episodes: Episode[];
  presets: string[];
  /** Eternal: the scene that is playing (or about to). */
  plan: Plan | null;
  scene: SceneState | null;
  sceneLength: number;
  grainMids: number[];
  canPrev: boolean;
  /** Episode mode: the episode and position in seconds. */
  episode: Episode | null;
  position: number;
  download: DownloadStatus | null;
};

/** What the widget saves in its settings so a restart picks up where it was. */
export type Snapshot = { mode: Mode; episode: number; position: number; seed: string | null };

export class Player {
  private lib: Library | null = null;
  private config: Config | null = null;
  private params: Params | null = null;
  private sink: Sink | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(s: Status) => void>();
  private lastEmit = 0;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private downloader: Downloader | null = null;
  private disposed = false;
  private loadToken = 0;

  private mode: Mode = "eternal";
  private playing = false;
  private error: string | null = null;
  private volume = 80;
  private gain = 0; // smoothed output gain, starts at 0 so every start fades in

  // eternal
  private engine: EternalEngine | null = null;
  private history: string[] = [];
  private index = -1;
  private plans = new Map<number, Plan>();
  private shown: Plan | null = null;
  private loading: AbortController | null = null;
  private failures = 0;
  private started = false; // a scene has started in this engine

  // episode
  private episodeOrder = 1;
  private stream: EpisodeStream | null = null;
  private resumeAt = 0;

  onSnapshot: (s: Snapshot) => void = () => {};

  // ---- setup

  async configure(config: Config) {
    const previous = this.config;
    const same = previous && previous.dir === config.dir;
    this.config = config;
    if (same && this.lib) {
      this.applyPreset();
      if (previous.ffplay !== config.ffplay) this.restartSinkIfNeeded();
      this.updateDownloads();
      this.emit(true);
      return;
    }
    this.stopAll();
    this.downloader?.stop();
    this.downloader = null;
    this.lib = null;
    this.error = null;
    this.emit(true);
    try {
      const lib = await loadLibrary(config.dir);
      if (this.disposed || this.config !== config) return;
      this.lib = lib;
      this.applyPreset();
      this.updateDownloads();
    } catch (e) {
      if (this.disposed) return;
      this.error = (e as Error).message;
    }
    this.emit(true);
  }

  /** True once `restore` ran: a remounted widget must not reset a playing player. */
  restored = false;

  restore(s: Partial<Snapshot>, volume: number) {
    this.restored = true;
    this.volume = volume;
    if (s.mode) this.mode = s.mode;
    if (s.episode) this.episodeOrder = s.episode;
    if (s.position) this.resumeAt = s.position;
    if (s.seed && /^[0-9a-f]{8}$/.test(s.seed) && !this.history.length) {
      this.history = [s.seed];
      this.index = 0;
    }
    this.emit(true);
  }

  private updateDownloads() {
    const config = this.config;
    if (!config || !this.lib) return;
    const folder = config.storage ? path.join(config.storage, "episodes") : null;
    if (this.downloader && this.downloader.folder !== folder) {
      this.downloader.stop();
      this.downloader = null;
    }
    if (!this.downloader && folder) this.downloader = new Downloader(folder, this.lib.episodes, () => this.emit(false));
    if (this.downloader) {
      if (config.download) this.downloader.start();
      else this.downloader.stop();
    }
  }

  /** Local file of an episode when downloaded, otherwise its URL. Moves it to the front of the download queue. */
  private source(episode: Episode): string {
    const local = this.downloader?.local(episode.order);
    if (!local) this.downloader?.prefer(episode.order);
    return local ?? episode.file;
  }

  private applyPreset() {
    if (!this.lib || !this.config) return;
    this.params = this.lib.presets[this.config.preset] ?? this.lib.presets.recommended!;
    this.engine?.params(this.params);
  }

  private restartSinkIfNeeded() {
    // ffplay path may have changed: restart output while playing.
    if (this.playing && this.sink) {
      this.sink.stop();
      this.sink = null;
      this.startOutput();
    }
  }

  subscribe(fn: (s: Status) => void) {
    this.listeners.add(fn);
    fn(this.status());
    return () => this.listeners.delete(fn);
  }

  // ---- public controls

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  play() {
    if (!this.lib || this.playing) return;
    this.error = null;
    this.playing = true;
    if (!this.startOutput()) return;
    if (this.mode === "eternal") {
      if (!this.engine) this.newEngine();
      if (!this.started && !this.loading) {
        if (this.index < 0) this.pushSeed(this.lib.seeds.randomSeed(this.lib.episodes, this.params!, null));
        this.loadScene(this.history[this.index]!);
      }
    } else if (!this.stream) {
      this.openStream(this.resumeAt);
    }
    this.emit(true);
  }

  pause() {
    if (!this.playing) return;
    if (this.mode === "episode") {
      this.resumeAt = this.episodePosition();
      this.stream?.stop();
      this.stream = null;
    }
    this.playing = false;
    this.sink?.stop();
    this.sink = null;
    this.stopTimer();
    this.snapshot();
    this.emit(true);
  }

  next() {
    if (!this.lib) return;
    if (this.mode === "episode") return this.playEpisode(this.nextOrder(1), 0);
    if (this.index < this.history.length - 1) this.index++;
    else this.pushSeed(this.lib.seeds.randomSeed(this.lib.episodes, this.params!, this.history[this.index] ?? null));
    this.goToScene();
  }

  prev() {
    if (!this.lib) return;
    if (this.mode === "episode") {
      if (this.episodePosition() > 5) return this.seekTo(0);
      return this.playEpisode(this.nextOrder(-1), 0);
    }
    if (this.index <= 0) return;
    this.index--;
    this.goToScene();
  }

  seek(delta: number) {
    if (this.mode !== "episode") return;
    this.seekTo(this.episodePosition() + delta);
  }

  /** Plays an episode from `at` seconds, switching to episode mode. */
  playEpisode(order: number, at = 0) {
    if (!this.lib) return;
    if (this.mode === "eternal") this.leaveEternal();
    this.mode = "episode";
    this.episodeOrder = order;
    this.resumeAt = at;
    this.stream?.stop();
    this.stream = null;
    if (!this.playing) this.play();
    else this.openStream(at);
    this.snapshot();
    this.emit(true);
  }

  /** Starts eternal mode on a fresh seed taken from an episode position (the site's [mfp.eternal] button). */
  eternalFrom(order: number, at: number) {
    if (!this.lib) return;
    const episode = this.lib.episodes.find((e) => e.order === order);
    if (!episode) return;
    this.enterEternal();
    this.pushSeed(this.lib.seeds.seedForPosition(episode, at, this.params!));
    this.goToScene();
  }

  /** Switches mode, carrying the position across like the site does. */
  switchMode() {
    if (!this.lib) return;
    if (this.mode === "episode") {
      this.eternalFrom(this.episodeOrder, this.episodePosition());
      return;
    }
    const plan = this.shown;
    if (plan) {
      const { number } = this.lib.seeds.unpackSeed(this.lib.seeds.parseSeed(plan.seed));
      const scan = this.engine?.state?.scan ?? 0;
      this.playEpisode(number, Math.max(0, Math.floor(plan.start + (plan.reverse ? plan.section - scan : scan))));
    } else {
      this.playEpisode(this.episodeOrder, this.resumeAt);
    }
  }

  setVolume(v: number) {
    this.volume = Math.min(100, Math.max(0, Math.round(v)));
    this.emit(true);
  }

  dispose() {
    this.disposed = true;
    this.stopAll();
    this.downloader?.stop();
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.listeners.clear();
  }

  // ---- eternal internals

  private newEngine() {
    this.engine = new EternalEngine(this.lib!, this.params!, (m) => this.onEngine(m));
    this.started = false;
    this.plans.clear();
  }

  private enterEternal() {
    if (this.mode === "episode") {
      this.resumeAt = this.episodePosition();
      this.stream?.stop();
      this.stream = null;
    }
    this.mode = "eternal";
  }

  private leaveEternal() {
    this.loading?.abort();
    this.loading = null;
    this.engine = null;
    this.started = false;
    this.shown = null;
  }

  private pushSeed(seed: string) {
    this.history = this.history.slice(0, this.index + 1);
    this.history.push(seed);
    if (this.history.length > 200) this.history.shift();
    this.index = this.history.length - 1;
  }

  private goToScene() {
    if (!this.engine) this.newEngine();
    this.loadScene(this.history[this.index]!);
    if (!this.playing) this.play();
    this.emit(true);
  }

  private onEngine(m: { type: string; seed?: number; left?: number }) {
    if (m.type === "started" && m.seed != null) {
      const plan = this.plans.get(m.seed);
      if (!plan) return;
      this.engine?.startMaster(m.seed, plan.fx, !this.started);
      this.started = true;
      this.shown = plan;
      this.failures = 0;
      for (const key of this.plans.keys()) if (key !== m.seed) this.plans.delete(key);
      this.snapshot();
      this.emit(true);
    } else if (m.type === "finished") {
      // Scene ran its length: on to the next one (from the history if the user went back).
      queueMicrotask(() => this.playing && this.mode === "eternal" && this.next());
    }
  }

  private loadScene(hex: string) {
    const lib = this.lib!;
    const config = this.config!;
    this.loading?.abort();
    const controller = new AbortController();
    this.loading = controller;
    const token = ++this.loadToken;
    const seed = lib.seeds.parseSeed(hex);
    const plan = lib.seeds.planScene(seed, lib.episodes, this.params!);
    if (!this.shown) this.shown = plan;
    this.emit(true);
    const episode = lib.episodes.find((e) => e.slug === plan.slug);
    const input = episode ? this.source(episode) : plan.file;
    decodeSlice(config.ffmpeg, input, plan.start, plan.section, controller.signal).then(
      ({ left, right }) => {
        if (token !== this.loadToken || this.disposed || !this.engine) return;
        this.loading = null;
        this.plans.set(seed, plan);
        const crossfade = this.started;
        this.engine.scene(seed, plan, left, right, crossfade ? 0 : 2);
        this.emit(true);
      },
      (e: Error) => {
        if (token !== this.loadToken || this.disposed || e.name === "AbortError") return;
        this.loading = null;
        // Like the site: try another scene, give up after 4 failures in a row.
        if (++this.failures < 4) {
          this.next();
        } else {
          this.failures = 0;
          this.error = `could not load ${plan.episode}: ${e.message}`;
          this.pause();
        }
        this.emit(true);
      },
    );
  }

  // ---- episode internals

  private nextOrder(step: number) {
    const list = this.lib!.episodes;
    const i = list.findIndex((e) => e.order === this.episodeOrder);
    return list[(Math.max(i, 0) + step + list.length) % list.length]!.order;
  }

  private currentEpisode() {
    return this.lib?.episodes.find((e) => e.order === this.episodeOrder) ?? this.lib?.episodes[0] ?? null;
  }

  private openStream(at: number) {
    const episode = this.currentEpisode();
    if (!episode) return;
    this.stream?.stop();
    this.gain = 0; // fade in from the new position
    try {
      this.stream = new EpisodeStream(this.config!.ffmpeg, this.source(episode), Math.max(0, at));
    } catch (e) {
      this.error = (e as Error).message;
      this.pause();
    }
  }

  private seekTo(seconds: number) {
    const episode = this.currentEpisode();
    if (!episode) return;
    const at = Math.min(Math.max(0, seconds), Math.max(durationSeconds(episode.duration) - 1, 0));
    this.resumeAt = at;
    if (this.playing) {
      this.gain = 0;
      this.openStream(at);
    }
    this.emit(true);
  }

  private episodePosition() {
    const s = this.stream;
    if (!s) return this.resumeAt;
    const unheard = this.sink?.queued() ?? 0;
    return s.start + Math.max(0, s.consumed - unheard) / SR;
  }

  // ---- output loop

  private startOutput(): boolean {
    if (!this.sink) {
      this.sink = new Sink(this.config!.ffplay, (message) => {
        this.error = `audio output stopped: ${message}`;
        this.sink = null;
        this.pause();
      });
      try {
        this.sink.start();
      } catch (e) {
        this.sink = null;
        this.playing = false;
        this.error = (e as Error).message;
        this.emit(true);
        return false;
      }
      this.gain = 0;
    }
    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
    return true;
  }

  private tick() {
    const sink = this.sink;
    if (!this.playing || !sink) return;
    const want = sink.need();
    if (want <= 0) return this.emit(false);
    let out: Float32Array | null = null;
    if (this.mode === "eternal") {
      if (this.engine) out = this.engine.render(want);
    } else if (this.stream) {
      const stream = this.stream;
      out = stream.read(want);
      if (stream.done && stream.buffered === 0 && out.length === 0) {
        if (stream.error) {
          this.error = stream.error;
          this.pause();
        } else {
          this.playEpisode(this.nextOrder(1), 0); // episode over: the next one
        }
        return;
      }
    }
    if (out && out.length) {
      this.applyGain(out);
      sink.write(out);
    }
    this.emit(false);
  }

  private applyGain(buf: Float32Array) {
    const target = Math.pow(this.volume / 100, 2);
    const frames = buf.length / 2;
    const start = this.gain;
    // Ramp over at most ~60 ms so volume changes and starts don't click.
    const step = (target - start) / Math.max(1, Math.min(frames, 0.06 * SR));
    let g = start;
    for (let i = 0; i < frames; i++) {
      if ((step > 0 && g < target) || (step < 0 && g > target)) g += step;
      else g = target;
      buf[2 * i]! *= g;
      buf[2 * i + 1]! *= g;
    }
    this.gain = g;
  }

  private stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private stopAll() {
    this.playing = false;
    this.stopTimer();
    this.sink?.stop();
    this.sink = null;
    this.stream?.stop();
    this.stream = null;
    this.leaveEternal();
  }

  // ---- reporting

  private snapshot() {
    this.onSnapshot({
      mode: this.mode,
      episode: this.episodeOrder,
      position: Math.floor(this.mode === "episode" ? this.episodePosition() : this.resumeAt),
      seed: this.history[this.index] ?? null,
    });
  }

  status(): Status {
    const lib = this.lib;
    return {
      ready: !!lib,
      error: this.error,
      mode: this.mode,
      playing: this.playing,
      loading:
        (this.mode === "eternal" && (!!this.loading || (this.playing && !this.started))) ||
        (this.mode === "episode" && this.playing && !!this.stream && this.stream.consumed === 0),
      volume: this.volume,
      episodes: lib?.episodes ?? [],
      presets: lib ? Object.keys(lib.presets) : [],
      plan: this.shown,
      scene: this.mode === "eternal" ? (this.engine?.state ?? null) : null,
      sceneLength: Number(this.params?.sceneLength ?? 300),
      grainMids: this.mode === "eternal" ? (this.engine?.grainMids ?? []) : [],
      canPrev: this.mode === "episode" || this.index > 0,
      episode: this.currentEpisode(),
      position: this.episodePosition(),
      download: this.downloader?.status() ?? null,
    };
  }

  /** Throttled: `force` sends now (discrete events), otherwise at most every EMIT_MS. */
  private emit(force: boolean) {
    if (this.disposed) return;
    const now = performance.now();
    if (!force && now - this.lastEmit < EMIT_MS) {
      // Trailing update, so the last change shows even when nothing else follows.
      if (!this.emitTimer) {
        this.emitTimer = setTimeout(() => {
          this.emitTimer = null;
          this.emit(true);
        }, EMIT_MS);
      }
      return;
    }
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
    this.lastEmit = now;
    const s = this.status();
    for (const fn of this.listeners) fn(s);
  }
}

// ------------------------------------------------- one player per widget ----

/**
 * Players outlive a remount (moving the widget to another tab unmounts and
 * mounts it again), so music doesn't stop. Released players are disposed
 * after a short grace period.
 */
const players = new Map<string, { player: Player; users: number; timer: ReturnType<typeof setTimeout> | null }>();

export function acquirePlayer(id: string): Player {
  let entry = players.get(id);
  if (!entry) {
    entry = { player: new Player(), users: 0, timer: null };
    players.set(id, entry);
  }
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  entry.users++;
  return entry.player;
}

export function releasePlayer(id: string) {
  const entry = players.get(id);
  if (!entry) return;
  entry.users--;
  if (entry.users > 0) return;
  entry.timer = setTimeout(() => {
    entry.player.dispose();
    players.delete(id);
  }, 1500);
}

// Never leave ffplay/ffmpeg running after weeggi quits.
process.once("exit", () => {
  for (const { player } of players.values()) player.dispose();
});
