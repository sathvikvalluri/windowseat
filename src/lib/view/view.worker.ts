import type { Airport, Landmark, Side, TrajectorySample } from "@/engine";
import { loadClouds, loadLandmarks, loadSatelliteIndex, loadTerrain } from "../client-data";
import { type Ground, renderView } from "./render";
import { Satellite } from "./satellite";
import { DetailTerrain } from "./terrain-tiles";

/** Draws the window views away from the page, so a slow picture never holds up the interface. */
export interface ViewRequest {
  side: Side;
  state: TrajectorySample;
  epochMs: number;
  /** Month of the typical cloud to draw, or null for clear skies. */
  cloudMonth: number | null;
  airports: [Airport, Airport];
  /** The flight is moving, so speed matters more than detail. */
  playing: boolean;
}
export interface ViewResponse {
  side: Side;
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}
/** Sent once at the start: scripts this worker runs on, for saving a flight offline. */
export interface ViewFiles { files: string[] }

const QUICK = 200;
const FULL = 432;

async function readPixels(url: string): Promise<Uint8ClampedArray> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  const bitmap = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
}

self.postMessage({ files: [self.location.href, ...performance.getEntriesByType("resource").map((e) => e.name)] } satisfies ViewFiles);

let terrain: DetailTerrain | null = null;
let satellite: Satellite | null = null;
let cities: Landmark[] = [];
const latest = new Map<Side, ViewRequest>();
/** What to draw next for each side, and how wide. */
const waiting = new Map<Side, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** How long to rest before the next picture. */
let rest = 0;
let settle: ReturnType<typeof setTimeout> | undefined;

/** New ground has loaded. Wait a moment for its neighbors, then draw again. */
function groundChanged() {
  clearTimeout(settle);
  settle = setTimeout(() => {
    for (const [side, r] of latest) if (!waiting.has(side)) waiting.set(side, r.playing ? QUICK : FULL);
    next();
  }, 200);
}

/** The first picture waits for real ground, but not for long. After that, pictures sharpen as more loads. */
let ready = false;
const start = () => { ready = true; next(); };
const loadedTerrain = loadTerrain().then((grid) => { terrain = new DetailTerrain(grid, readPixels, groundChanged); void fetchGround(); }, () => {});
const loadedColors = loadSatelliteIndex().then((index) => { satellite = new Satellite(index, readPixels, groundChanged); return fetchGround(); }, () => {});
void loadedTerrain.then(() => Promise.race([loadedColors, new Promise((done) => setTimeout(done, 2500))])).then(start);
loadLandmarks().then((all) => { cities = all.filter((l) => l.category === "city"); }, () => {});

const ground: Ground = {
  elevation: (lat, lon) => terrain?.elevation(lat, lon) ?? 0,
  isWater: (lat, lon) => terrain?.isWater(lat, lon) ?? true,
  color: (lat, lon, pixelKm, out) => satellite?.color(lat, lon, pixelKm, out) ?? false,
};

async function fetchGround(): Promise<void> {
  const r = latest.values().next().value; // both sides are drawn from the same place
  if (!r) return;
  void terrain?.request(r.state, !r.playing);
  await Promise.all([satellite?.request(r.state), satellite?.airports(r.airports)]);
}

/** One picture per turn, so newer requests are read in between and older ones are never drawn. */
function next() {
  if (!ready || timer !== undefined || !waiting.size) return;
  timer = setTimeout(async () => {
    timer = undefined;
    // Quick pictures first, so both windows show something before either gets its detail.
    const [side, width] = [...waiting].sort((a, b) => a[1] - b[1])[0];
    waiting.delete(side);
    const r = latest.get(side)!;
    const clouds = r.cloudMonth === null ? null : await loadClouds(r.cloudMonth).catch(() => null);
    const { state, epochMs, airports: [from, to] } = latest.get(side)!;
    const started = performance.now();
    const view = renderView({ side, ...state, epochMs, clouds, cities, shapesLat: (from.lat + to.lat) / 2 }, ground, width);
    self.postMessage({ side, ...view } satisfies ViewResponse, { transfer: [view.data.buffer] });
    // While the flight plays, leave time for the map on devices with few processors.
    rest = r.playing ? Math.min(400, performance.now() - started) : 0;
    if (width < FULL && !r.playing && latest.get(side) === r) waiting.set(side, FULL);
    next();
  }, rest);
}

self.onmessage = (e: MessageEvent<ViewRequest>) => {
  latest.set(e.data.side, e.data);
  waiting.set(e.data.side, QUICK);
  void fetchGround();
  next();
};
