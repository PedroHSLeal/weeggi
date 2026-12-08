import { useEffect, useState, useSyncExternalStore } from "react";
import {
  NativeImage,
  resolveImageRenderProtocol,
  RGBA,
  TextAttributes,
  type CliRenderer,
} from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { loadResvg, rasteriseSvg, resvgReady } from "./svgRaster";

/**
 * One-cell icons drawn as real pixels (Kitty graphics or Sixel) at the
 * terminal's cell size, so they look sharper than font glyphs. Falls back to
 * the text glyph when the terminal can't show images, when its cell size is
 * unknown, for glyphs without a drawing, or with WEEGGI_ICONS=glyph.
 */

type Vec = readonly [number, number];

/** A shape in a unit box ([-1, 1] on both axes, y down). */
type Shape =
  | { kind: "stroke"; segments: readonly (readonly [Vec, Vec])[] }
  | { kind: "fill"; points: readonly Vec[] }
  | { kind: "ring"; radius: number };

const SHAPES: Record<string, readonly Shape[]> = {
  "×": [
    {
      kind: "stroke",
      segments: [
        [
          [-0.7, -0.7],
          [0.7, 0.7],
        ],
        [
          [-0.7, 0.7],
          [0.7, -0.7],
        ],
      ],
    },
  ],
  "▸": [
    {
      kind: "fill",
      points: [
        [-0.45, -0.8],
        [0.65, 0],
        [-0.45, 0.8],
      ],
    },
  ],
  "▾": [
    {
      kind: "fill",
      points: [
        [-0.8, -0.4],
        [0.8, -0.4],
        [0, 0.6],
      ],
    },
  ],
  "▷": [
    {
      kind: "stroke",
      segments: [
        [
          [-0.5, -0.8],
          [0.7, 0],
        ],
        [
          [0.7, 0],
          [-0.5, 0.8],
        ],
        [
          [-0.5, 0.8],
          [-0.5, -0.8],
        ],
      ],
    },
  ],
  "○": [{ kind: "ring", radius: 0.72 }],
  "≡": [
    {
      kind: "stroke",
      segments: [-0.6, 0, 0.6].map(
        (y) =>
          [
            [-0.8, y],
            [0.8, y],
          ] as const,
      ),
    },
  ],
  "◫": [
    {
      kind: "stroke",
      segments: [
        [
          [-0.8, -0.8],
          [0.8, -0.8],
        ],
        [
          [0.8, -0.8],
          [0.8, 0.8],
        ],
        [
          [0.8, 0.8],
          [-0.8, 0.8],
        ],
        [
          [-0.8, 0.8],
          [-0.8, -0.8],
        ],
        [
          [0, -0.8],
          [0, 0.8],
        ],
      ],
    },
  ],
};

function segmentDistance(p: Vec, a: Vec, b: Vec): number {
  const [px, py] = [p[0] - a[0], p[1] - a[1]];
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - dx * t, py - dy * t);
}

function insidePolygon(p: Vec, points: readonly Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i]!;
    const [xj, yj] = points[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Whether point `p` (unit coords) is on the shape; `half` is half the stroke width in units. */
function covers(shape: Shape, p: Vec, half: number): boolean {
  switch (shape.kind) {
    case "stroke":
      return shape.segments.some(([a, b]) => segmentDistance(p, a, b) <= half);
    case "fill":
      return insidePolygon(p, shape.points);
    case "ring":
      return Math.abs(Math.hypot(p[0], p[1]) - shape.radius) <= half;
  }
}

const SAMPLES = 4;
const cache = new Map<string, NativeImage>();

function channel(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 255);
}

function mix(a: RGBA, b: RGBA, t: number): RGBA {
  return RGBA.fromValues(
    a.r + (b.r - a.r) * t,
    a.g + (b.g - a.g) * t,
    a.b + (b.b - a.b) * t,
  );
}

/** Rasterises `glyph` into a cellW×cellH image, anti-aliased by supersampling. */
export function drawIcon(
  glyph: string,
  cellW: number,
  cellH: number,
  fg: RGBA,
  bg: RGBA,
  bold: boolean,
): NativeImage | null {
  const shapes = SHAPES[glyph];
  if (!shapes) return null;
  const key = [glyph, cellW, cellH, fg.toInts(), bg.toInts(), bold].join("|");
  const cached = cache.get(key);
  if (cached) return cached;

  // The icon is an odd-sized square centred in the (usually tall) cell, so
  // it has a centre pixel. Points snap to pixel centres: 1px lines stay
  // crisp instead of smearing across two pixels.
  const n = iconSize(cellW, cellH);
  const x0 = Math.floor((cellW - n) / 2);
  const y0 = Math.floor((cellH - n) / 2);
  const scale = (n - 1) / 2;
  const snap = ([u, v]: Vec): Vec => [
    Math.round(x0 + (u + 1) * scale) + 0.5,
    Math.round(y0 + (v + 1) * scale) + 0.5,
  ];
  const centre: Vec = [x0 + scale + 0.5, y0 + scale + 0.5];
  const inPixels = shapes.map((s): Shape => {
    switch (s.kind) {
      case "stroke":
        return {
          kind: "stroke",
          segments: s.segments.map(([a, b]) => [snap(a), snap(b)] as const),
        };
      case "fill":
        return { kind: "fill", points: s.points.map(snap) };
      case "ring":
        return { kind: "ring", radius: Math.round(s.radius * scale) };
    }
  });
  // Thicker strokes fill in `≡` and `◫` at this size, so bold (hover) tints
  // the background instead.
  const half = 0.5;
  if (bold) bg = mix(bg, fg, 0.18);
  const pixels = new Uint8Array(cellW * cellH * 4);
  for (let y = 0; y < cellH; y++) {
    for (let x = 0; x < cellW; x++) {
      let hits = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const p: Vec = [x + (sx + 0.5) / SAMPLES, y + (sy + 0.5) / SAMPLES];
          const r: Vec = [p[0] - centre[0], p[1] - centre[1]];
          if (
            inPixels.some((s) => covers(s, s.kind === "ring" ? r : p, half))
          ) {
            hits++;
          }
        }
      }
      const a = hits / (SAMPLES * SAMPLES);
      const i = (y * cellW + x) * 4;
      // Opaque, blended onto the cell's background: not every image
      // protocol keeps transparency.
      pixels[i] = channel(bg.r + (fg.r - bg.r) * a);
      pixels[i + 1] = channel(bg.g + (fg.g - bg.g) * a);
      pixels[i + 2] = channel(bg.b + (fg.b - bg.b) * a);
      pixels[i + 3] = 255;
    }
  }
  const image = NativeImage.fromRgba(pixels, cellW, cellH);
  cache.set(key, image);
  return image;
}

/** The side of the square icon area inside a cell: odd, so it has a centre pixel. */
function iconSize(cellW: number, cellH: number): number {
  const n = Math.min(cellW - 1, cellH - 1);
  return n % 2 === 0 ? n - 1 : n;
}

/**
 * Renders SVG markup into a cellW×cellH image: fitted to the icon square,
 * centred, `currentColor` as `fg`. Null until resvg has loaded, or if the
 * SVG doesn't parse.
 */
export function drawSvgIcon(
  svg: string,
  cellW: number,
  cellH: number,
  fg: RGBA,
  bg: RGBA,
  bold: boolean,
): NativeImage | null {
  const key = ["svg", svg, cellW, cellH, fg.toInts(), bg.toInts(), bold].join(
    "|",
  );
  const cached = cache.get(key);
  if (cached) return cached;

  if (bold) bg = mix(bg, fg, 0.18);
  const [fr, fgG, fb] = fg.toInts();
  const [br, bgG, bb] = bg.toInts();
  const n = iconSize(cellW, cellH);
  const icon = rasteriseSvg(svg, n, [fr, fgG, fb], [br, bgG, bb]);
  if (!icon) return null;

  const pixels = new Uint8Array(cellW * cellH * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = br;
    pixels[i + 1] = bgG;
    pixels[i + 2] = bb;
    pixels[i + 3] = 255;
  }
  const x0 = Math.floor((cellW - icon.width) / 2);
  const y0 = Math.floor((cellH - icon.height) / 2);
  for (let y = 0; y < icon.height; y++) {
    const ty = y0 + y;
    if (ty < 0 || ty >= cellH) continue;
    for (let x = 0; x < icon.width; x++) {
      const tx = x0 + x;
      if (tx < 0 || tx >= cellW) continue;
      const s = (y * icon.width + x) * 4;
      const d = (ty * cellW + tx) * 4;
      pixels[d] = icon.pixels[s]!;
      pixels[d + 1] = icon.pixels[s + 1]!;
      pixels[d + 2] = icon.pixels[s + 2]!;
    }
  }
  const image = NativeImage.fromRgba(pixels, cellW, cellH);
  cache.set(key, image);
  return image;
}

/** Whether resvg has loaded; starts loading it when `wanted`. */
function useResvg(wanted: boolean): boolean {
  const [ready, setReady] = useState(resvgReady);
  useEffect(() => {
    if (!wanted || ready) return;
    let live = true;
    void loadResvg().then((ok) => {
      if (live && ok) setReady(true);
    });
    return () => {
      live = false;
    };
  }, [wanted, ready]);
  return ready;
}

type CellSize = { width: number; height: number };

function imageCellSize(renderer: CliRenderer): CellSize | null {
  if (process.env.WEEGGI_ICONS === "glyph") return null;
  const resolution = renderer.resolution;
  const protocol = resolveImageRenderProtocol(
    "auto",
    renderer.capabilities,
    !!resolution,
  );
  if (protocol === "blocks" || !resolution) return null;
  const width = Math.floor(resolution.width / renderer.terminalWidth);
  const height = Math.floor(resolution.height / renderer.terminalHeight);
  return width >= 4 && height >= 4 ? { width, height } : null;
}

type CellStore = {
  get: () => CellSize | null;
  subscribe: (onChange: () => void) => () => void;
};

const cellStores = new WeakMap<CliRenderer, CellStore>();

/**
 * One renderer subscription shared by every icon. Each icon listening on its
 * own passes EventEmitter's 10-listener limit as soon as a few widgets are
 * open, and Node prints a "possible memory leak" warning.
 */
function cellStore(renderer: CliRenderer): CellStore {
  const existing = cellStores.get(renderer);
  if (existing) return existing;
  let current = imageCellSize(renderer);
  const subscribers = new Set<() => void>();
  const update = () => {
    const next = imageCellSize(renderer);
    if (current?.width === next?.width && current?.height === next?.height) return;
    current = next;
    for (const notify of subscribers) notify();
  };
  const store: CellStore = {
    get: () => current,
    subscribe(onChange) {
      if (subscribers.size === 0) {
        update();
        renderer.on("capabilities", update);
        renderer.on("resize", update);
      }
      subscribers.add(onChange);
      return () => {
        subscribers.delete(onChange);
        if (subscribers.size > 0) return;
        renderer.off("capabilities", update);
        renderer.off("resize", update);
      };
    },
  };
  cellStores.set(renderer, store);
  return store;
}

/** The terminal's cell size in pixels when it can show image icons, else null. */
function useImageCellSize(): CellSize | null {
  const store = cellStore(useRenderer());
  return useSyncExternalStore(store.subscribe, store.get);
}

/**
 * A one-cell icon. Where the terminal can show images: `svg` if given, else
 * the built-in drawing of `glyph`. Otherwise (or while the SVG renderer
 * loads) `glyph` as text. `bg` must match what is behind it, since the image
 * is opaque.
 */
export function PixelIcon({
  glyph,
  svg,
  fg,
  bg,
  bold = false,
}: {
  glyph: string;
  /** SVG markup; `currentColor` becomes `fg`. */
  svg?: string;
  fg: RGBA;
  bg: RGBA;
  bold?: boolean;
}) {
  const cell = useImageCellSize();
  const svgReady = useResvg(!!cell && !!svg);
  const image = cell
    ? ((svg && svgReady
        ? drawSvgIcon(svg, cell.width, cell.height, fg, bg, bold)
        : null) ?? drawIcon(glyph, cell.width, cell.height, fg, bg, bold))
    : null;

  if (image) {
    return (
      <image
        source={image}
        width={1}
        height={1}
        flexShrink={0}
        fit="fill"
      />
    );
  }
  return (
    <text
      content={glyph}
      fg={fg}
      attributes={bold ? TextAttributes.BOLD : TextAttributes.NONE}
      selectable={false}
    />
  );
}
