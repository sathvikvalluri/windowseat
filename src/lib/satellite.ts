import { type LatLon, clamp, norm180, toRad } from "@/engine";
import { dataUrl } from "./assets";

export const SATELLITE_ZOOM = 7;
const TILES = 2 ** SATELLITE_ZOOM;
const SIZE = 512;
/** Whole-map width in pixels of the airport squares: zoom 10. */
const NEAR_WORLD = 2 ** 10 * 256;
const MAX_TILES = 40;

export interface SatelliteIndex { tiles: string[]; near: string[] }

interface Square { x0: number; y0: number; data: Uint8ClampedArray }

/** Position on the web map, as shares of its width and height. */
const mapX = (lon: number) => (lon + 180) / 360;
function mapY(lat: number): number {
  const s = Math.sin(toRad(clamp(lat, -85, 85)));
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}

/** Tiles within reach of a position, as "x/y". */
export function satelliteTiles(at: LatLon, radiusKm: number): string[] {
  const x = mapX(norm180(at.lon)) * TILES;
  const y = mapY(at.lat) * TILES;
  const r = Math.min(2, radiusKm / ((40_075 * Math.max(0.1, Math.cos(toRad(at.lat)))) / TILES));
  const out: string[] = [];
  for (let ty = Math.max(0, Math.floor(y - r)); ty <= Math.min(TILES - 1, Math.floor(y + r)); ty++) {
    for (let tx = Math.floor(x - r); tx <= Math.floor(x + r); tx++) out.push(`${(tx + TILES) % TILES}/${ty}`);
  }
  return out;
}

async function pixels(url: string): Promise<Uint8ClampedArray> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(String(res.status));
  const bitmap = await createImageBitmap(await res.blob());
  const g = new OffscreenCanvas(SIZE, SIZE).getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return g.getImageData(0, 0, SIZE, SIZE).data;
}

/**
 * Real ground colors for the window views, from satellite images taken in the summer of 2019.
 * Coarse everywhere, finer around larger airports. See pipeline/build_satellite.py.
 */
export class Satellite {
  private readonly available: Set<string>;
  private readonly nearAvailable: Set<string>;
  private readonly tiles = new Map<string, Uint8ClampedArray | null>();
  private near: Square[] = [];
  private nearKey = "";
  private readonly listeners = new Set<() => void>();
  /** The last tile read. Neighboring pixels almost always share it. */
  private lastKey = -1;
  private last: Uint8ClampedArray | null | undefined;

  constructor(index: SatelliteIndex) {
    this.available = new Set(index.tiles);
    this.nearAvailable = new Set(index.near);
  }

  onLoad(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Load the finer squares around these airports, dropping any others. */
  async airports(list: (LatLon & { iata: string })[]): Promise<void> {
    const key = list.map((a) => a.iata).join();
    if (key === this.nearKey) return;
    this.nearKey = key;
    this.near = [];
    await Promise.all(list.filter((a) => this.nearAvailable.has(a.iata)).map(async (a) => {
      const data = await pixels(dataUrl(`satellite/near/${a.iata}.webp`)).catch(() => null);
      if (!data || this.nearKey !== key) return;
      this.near.push({
        x0: Math.round(mapX(a.lon) * NEAR_WORLD) - SIZE / 2, y0: Math.round(mapY(a.lat) * NEAR_WORLD) - SIZE / 2, data,
      });
      this.changed();
    }));
  }

  request(at: LatLon, radiusKm: number) {
    for (const key of satelliteTiles(at, radiusKm)) if (this.available.has(key)) void this.load(key);
  }

  /** Write the color at a place into out. False when there is none: open sea, or not loaded. */
  color(lat: number, lon: number, out: [number, number, number]): boolean {
    const x = mapX(lon);
    const y = mapY(lat);
    for (const n of this.near) {
      const px = x * NEAR_WORLD - n.x0;
      const py = y * NEAR_WORLD - n.y0;
      if (px >= 0.5 && py >= 0.5 && px < SIZE - 0.5 && py < SIZE - 0.5) { blend(n.data, px, py, out); return true; }
    }
    const tx = Math.min(TILES - 1, Math.floor(x * TILES));
    const ty = Math.min(TILES - 1, Math.floor(y * TILES));
    const key = ty * TILES + tx;
    if (key !== this.lastKey) { this.lastKey = key; this.last = this.tiles.get(`${tx}/${ty}`); }
    if (!this.last) return false;
    blend(this.last, (x * TILES - tx) * SIZE, (y * TILES - ty) * SIZE, out);
    return true;
  }

  private changed() {
    this.lastKey = -1;
    this.listeners.forEach((fn) => fn());
  }

  private async load(key: string) {
    if (this.tiles.has(key)) return;
    this.tiles.set(key, null);
    for (const old of this.tiles.keys()) {
      if (this.tiles.size <= MAX_TILES) break;
      this.tiles.delete(old);
    }
    try {
      const data = await pixels(dataUrl(`satellite/${SATELLITE_ZOOM}/${key}.webp`));
      if (this.tiles.has(key)) this.tiles.set(key, data);
      this.changed();
    } catch {
      this.tiles.delete(key); // retry on a later request
    }
  }
}

/** Bilinear color at a position given in pixels. */
function blend(data: Uint8ClampedArray, px: number, py: number, out: [number, number, number]) {
  const x = clamp(px - 0.5, 0, SIZE - 1.001);
  const y = clamp(py - 0.5, 0, SIZE - 1.001);
  const c = Math.floor(x);
  const r = Math.floor(y);
  const fx = x - c;
  const fy = y - r;
  const i = (r * SIZE + c) * 4;
  const down = SIZE * 4;
  for (let k = 0; k < 3; k++) {
    out[k] = (data[i + k] * (1 - fx) + data[i + 4 + k] * fx) * (1 - fy)
      + (data[i + down + k] * (1 - fx) + data[i + down + 4 + k] * fx) * fy;
  }
}
