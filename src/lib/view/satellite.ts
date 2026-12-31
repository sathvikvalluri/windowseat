import { type LatLon, clamp, smoothstep } from "@/engine";
import { dataUrl } from "../assets";
import { type ReadPixels, TileStore, mapX, mapY, tilesNear } from "./tiles";

/** Bundled zoom levels: all land, and a finer one where most flights go. */
export const SATELLITE_ZOOM = 7;
export const FINE_ZOOM = 9;
const SIZE = 512;
/** Whole-map width in pixels of the airport squares: zoom 10. */
const NEAR_WORLD = 2 ** 10 * 256;

export interface SatelliteIndex { tiles: string[]; near: string[]; fine: string[] }
type RGB = [number, number, number];
interface Square { x0: number; y0: number; data: Uint8ClampedArray }

/** Satellite files that cover the ground in view along a path, for saving a flight. */
export function satelliteFiles(index: SatelliteIndex, path: LatLon[], airports: string[]): string[] {
  const level = (have: string[], zoom: number, km: number) => {
    const want = new Set(path.flatMap((p) => tilesNear(p, km, zoom).map(([x, y]) => `${x}/${y}`)));
    return have.filter((t) => want.has(t)).map((t) => `satellite/${zoom}/${t}.webp`);
  };
  return [
    ...level(index.tiles, SATELLITE_ZOOM, 200), ...level(index.fine, FINE_ZOOM, 60),
    ...index.near.filter((c) => airports.includes(c)).map((c) => `satellite/near/${c}.webp`),
  ];
}

/**
 * Real ground colors for the window views, from satellite images taken in the summer of 2019: about 600 m
 * everywhere, 150 m along busy routes and around larger airports. See pipeline/build_satellite.py and
 * build_satellite_fine.py.
 */
export class Satellite {
  private readonly nearAvailable: Set<string>;
  private readonly have: Set<string>[];
  private readonly coarse: TileStore<Uint8ClampedArray>;
  private readonly fine: TileStore<Uint8ClampedArray>;
  private near: Square[] = [];
  private nearKey = "";
  private readonly second: RGB = [0, 0, 0];

  constructor(index: SatelliteIndex, private readonly read: ReadPixels, private readonly changed: () => void) {
    this.nearAvailable = new Set(index.near);
    this.have = [new Set(index.tiles), new Set(index.fine)];
    const level = (zoom: number, max: number) =>
      new TileStore(zoom, max, (x, y) => read(dataUrl(`satellite/${zoom}/${x}/${y}.webp`)), changed);
    this.coarse = level(SATELLITE_ZOOM, 32);
    this.fine = level(FINE_ZOOM, 48);
  }

  /** Load the finer squares around these airports, dropping any others. */
  async airports(list: (LatLon & { iata: string })[]): Promise<void> {
    const key = list.map((a) => a.iata).join();
    if (key === this.nearKey) return;
    this.nearKey = key;
    this.near = [];
    await Promise.all(list.filter((a) => this.nearAvailable.has(a.iata)).map(async (a) => {
      const data = await this.read(dataUrl(`satellite/near/${a.iata}.webp`)).catch(() => null);
      if (!data || this.nearKey !== key) return;
      this.near.push({ x0: Math.round(mapX(a.lon) * NEAR_WORLD) - SIZE / 2, y0: Math.round(mapY(a.lat) * NEAR_WORLD) - SIZE / 2, data });
      this.changed();
    }));
  }

  async request(at: LatLon): Promise<void> {
    const load = (store: TileStore<Uint8ClampedArray>, have: Set<string>, km: number) =>
      tilesNear(at, km, store.zoom).filter(([x, y]) => have.has(`${x}/${y}`)).map(([x, y]) => store.want(x, y));
    await Promise.all([...load(this.coarse, this.have[0], 240), ...load(this.fine, this.have[1], 80)]);
  }

  /**
   * Write the color at a place into out. False when there is none: open sea, or not loaded. A pixel that covers
   * a lot of ground takes the coarser image, which is already averaged, so the distance does not sparkle.
   */
  color(lat: number, lon: number, pixelKm: number, out: RGB): boolean {
    const x = mapX(lon);
    const y = mapY(lat);
    const far = smoothstep(0.2, 0.45, pixelKm);
    const known = this.pick(this.coarse, x, y, out);
    if (known && far === 1) return true;
    const sharp = this.second;
    if (!this.nearSquare(x, y, sharp) && !this.pick(this.fine, x, y, sharp)) return known;
    for (let k = 0; k < 3; k++) out[k] = known ? sharp[k] + (out[k] - sharp[k]) * far : sharp[k];
    return true;
  }

  private nearSquare(x: number, y: number, out: RGB): boolean {
    for (const n of this.near) {
      const px = x * NEAR_WORLD - n.x0;
      const py = y * NEAR_WORLD - n.y0;
      if (px >= 0.5 && py >= 0.5 && px < SIZE - 0.5 && py < SIZE - 0.5) { blend(n.data, px, py, out); return true; }
    }
    return false;
  }

  private pick(store: TileStore<Uint8ClampedArray>, x: number, y: number, out: RGB): boolean {
    const n = 2 ** store.zoom;
    const tx = Math.min(n - 1, Math.floor(x * n));
    const ty = Math.min(n - 1, Math.floor(y * n));
    const tile = store.get(tx, ty);
    if (!tile) return false;
    blend(tile, (x * n - tx) * SIZE, (y * n - ty) * SIZE, out);
    return true;
  }
}

/** Bilinear color at a position given in pixels. */
function blend(data: Uint8ClampedArray, px: number, py: number, out: RGB) {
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
