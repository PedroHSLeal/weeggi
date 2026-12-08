import { initWasm, Resvg } from "@resvg/resvg-wasm";
// Embedded by `bun build --compile`, like the sounds in audio.ts.
import wasmPath from "@resvg/resvg-wasm/index_bg.wasm" with { type: "file" };

/**
 * SVG → pixels with resvg (WebAssembly). The module loads once, on first
 * use; until it is ready (or if it fails) `rasteriseSvg` returns null and
 * callers draw their fallback.
 */

let state: "idle" | "loading" | "ready" | "failed" = "idle";
let loading: Promise<boolean> | null = null;

/** Starts loading resvg; resolves to whether it is usable. */
export function loadResvg(): Promise<boolean> {
  if (state === "ready") return Promise.resolve(true);
  if (state === "failed") return Promise.resolve(false);
  loading ??= (async () => {
    state = "loading";
    try {
      await initWasm(await Bun.file(wasmPath).arrayBuffer());
      state = "ready";
    } catch {
      state = "failed";
    }
    return state === "ready";
  })();
  return loading;
}

export function resvgReady(): boolean {
  return state === "ready";
}

function hex(rgb: readonly number[]): string {
  return "#" + rgb.map((c) => c.toString(16).padStart(2, "0")).join("");
}

/**
 * Renders `svg` `size` pixels wide on an opaque `bg`, with `currentColor`
 * as `fg`. Colours are 0–255 RGB. Returns RGBA rows, or null if resvg isn't
 * ready or the SVG doesn't parse.
 */
export function rasteriseSvg(
  svg: string,
  size: number,
  fg: readonly number[],
  bg: readonly number[],
): { pixels: Uint8Array; width: number; height: number } | null {
  if (state !== "ready") return null;
  try {
    const resvg = new Resvg(svg.replaceAll("currentColor", hex(fg)), {
      fitTo: { mode: "width", value: size },
      background: hex(bg),
      font: { loadSystemFonts: false },
    });
    const image = resvg.render();
    const result = {
      pixels: image.pixels.slice(),
      width: image.width,
      height: image.height,
    };
    image.free();
    resvg.free();
    return result;
  } catch {
    return null;
  }
}
