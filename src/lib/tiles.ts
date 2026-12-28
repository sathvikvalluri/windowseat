import { dataUrl } from "./assets";

/**
 * Terrain tiles for the map. They come from a public host with no uptime promise, so the app
 * also carries its own coarse copy (zoom 0 to 4). When the host cannot be reached, the best tile on the
 * device is enlarged instead.
 */
export const TILE_HOST = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const SIZE = 256;
const LOCAL_MAX_ZOOM = 4;
const TIMEOUT_MS = 10_000;
const FAILURES_BEFORE_PAUSE = 3;
const PAUSE_MS = 60_000;

let failures = 0;
let pausedUntil = 0;

/** Enlarge one part of a tile: decode heights, interpolate, encode again. Channels cannot be blended directly. */
export function enlarge(rgba: Uint8ClampedArray, zoomSteps: number, partX: number, partY: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(SIZE * SIZE * 4);
  const scale = 2 ** zoomSteps;
  const height = (x: number, y: number) => {
    const i = (Math.min(SIZE - 1, Math.max(0, y)) * SIZE + Math.min(SIZE - 1, Math.max(0, x))) * 4;
    return rgba[i] * 256 + rgba[i + 1] + rgba[i + 2] / 256;
  };
  for (let row = 0; row < SIZE; row++) {
    const y = (partY * SIZE + row + 0.5) / scale - 0.5;
    const y0 = Math.floor(y);
    const fy = y - y0;
    for (let col = 0; col < SIZE; col++) {
      const x = (partX * SIZE + col + 0.5) / scale - 0.5;
      const x0 = Math.floor(x);
      const fx = x - x0;
      const v = (height(x0, y0) * (1 - fx) + height(x0 + 1, y0) * fx) * (1 - fy)
        + (height(x0, y0 + 1) * (1 - fx) + height(x0 + 1, y0 + 1) * fx) * fy;
      const i = (row * SIZE + col) * 4;
      out[i] = v / 256 | 0;
      out[i + 1] = v % 256 | 0;
      out[i + 2] = (v % 1) * 256 | 0;
      out[i + 3] = 255;
    }
  }
  return out;
}

/**
 * Web map tiles stop at 85 degrees and the globe stretches their last row to the pole, which draws a
 * star. Ease the heights near the edge to one typical value so the cap is plain instead.
 */
export function flattenPole(rgba: Uint8ClampedArray, z: number, y: number): void {
  const POLE = { north: { m: -3500, edge: 0 }, south: { m: 2800, edge: 1 } };
  const reach = 0.02; // share of the map height, about one degree of latitude here
  for (const { m, edge } of [POLE.north, POLE.south]) {
    for (let row = 0; row < SIZE; row++) {
      const fromEdge = Math.abs((y + (row + 0.5) / SIZE) / 2 ** z - edge);
      if (fromEdge > reach) continue;
      const w = Math.min(1, 2 * (1 - fromEdge / reach));
      for (let i = row * SIZE * 4; i < (row + 1) * SIZE * 4; i += 4) {
        const v = (rgba[i] * 256 + rgba[i + 1]) * (1 - w) + (m + 32768) * w;
        rgba[i] = v / 256 | 0;
        rgba[i + 1] = v % 256 | 0;
        rgba[i + 2] = 0;
      }
    }
  }
}

const EXACT: ImageBitmapOptions = { colorSpaceConversion: "none", premultiplyAlpha: "none" };

async function pixels(source: ArrayBuffer): Promise<ImageData> {
  const bitmap = await createImageBitmap(new Blob([source]), EXACT);
  const g = new OffscreenCanvas(SIZE, SIZE).getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bitmap, 0, 0);
  return g.getImageData(0, 0, SIZE, SIZE);
}

/** The sharpest tile that covers this one and is on the device: saved with a flight, or part of the app. */
async function coarser(z: number, x: number, y: number, signal: AbortSignal): Promise<{ png: ArrayBuffer; steps: number }> {
  if (typeof caches !== "undefined") {
    for (let steps = 0; z - steps > LOCAL_MAX_ZOOM; steps++) {
      const saved = await caches.match(`${TILE_HOST}/${z - steps}/${x >> steps}/${y >> steps}.png`);
      if (saved) return { png: await saved.arrayBuffer(), steps };
    }
  }
  const steps = Math.max(0, z - LOCAL_MAX_ZOOM);
  const path = `${z - steps}/${x >> steps}/${y >> steps}.png`;
  const res = await fetch(dataUrl(`terrain-tiles/${path}`), { signal }).catch(() => undefined);
  const found = res?.ok ? res : typeof caches !== "undefined" ? await caches.match(`${TILE_HOST}/${path}`) : undefined;
  if (!found) throw new Error("No terrain tile");
  return { png: await found.arrayBuffer(), steps };
}

async function fallback(z: number, x: number, y: number, signal: AbortSignal): Promise<ImageBitmap | ArrayBuffer> {
  const { png, steps } = await coarser(z, x, y, signal);
  if (!steps) return png;
  const part = 2 ** steps;
  const data = enlarge((await pixels(png)).data, steps, x % part, y % part);
  return createImageBitmap(new ImageData(data, SIZE, SIZE), EXACT);
}

/** Loader for MapLibre's "terrain://z/x/y" addresses. */
export async function loadTerrainTile(url: string, abort: AbortController): Promise<{ data: ImageBitmap | ArrayBuffer }> {
  const [z, x, y] = url.replace("terrain://", "").split("/").map(Number);
  if (Date.now() >= pausedUntil) {
    try {
      const res = await fetch(`${TILE_HOST}/${z}/${x}/${y}.png`, { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(TIMEOUT_MS)]) });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.arrayBuffer();
      failures = 0;
      if (y !== 0 && y !== 2 ** z - 1) return { data };
      const edge = await pixels(data);
      flattenPole(edge.data, z, y);
      return { data: await createImageBitmap(edge, EXACT) };
    } catch (e) {
      if (abort.signal.aborted) throw e;
      // After a few failures in a row, stop waiting for the host and try it again in a minute.
      if (++failures >= FAILURES_BEFORE_PAUSE) { failures = 0; pausedUntil = Date.now() + PAUSE_MS; }
    }
  }
  return { data: await fallback(z, x, y, abort.signal) };
}
