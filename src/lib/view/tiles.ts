import { type LatLon, clamp, norm180, toRad } from "@/engine";

/** Reads an image as RGBA bytes. Passed in, so the views can also be drawn outside a browser. */
export type ReadPixels = (url: string) => Promise<Uint8ClampedArray>;

/** Position on the web map, as shares of its width and height. */
export const mapX = (lon: number) => (lon + 180) / 360;
export function mapY(lat: number): number {
  const s = Math.sin(toRad(clamp(lat, -85, 85)));
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}

/** Tiles of one zoom level within reach of a place, nearest first. */
export function tilesNear(at: LatLon, radiusKm: number, zoom: number): [x: number, y: number][] {
  const n = 2 ** zoom;
  const x = mapX(norm180(at.lon)) * n;
  const y = mapY(at.lat) * n;
  const r = Math.min(3, radiusKm / ((40_075 * Math.max(0.1, Math.cos(toRad(at.lat)))) / n));
  const out: [number, number, number][] = [];
  for (let ty = Math.max(0, Math.floor(y - r)); ty <= Math.min(n - 1, Math.floor(y + r)); ty++) {
    for (let tx = Math.floor(x - r); tx <= Math.floor(x + r); tx++) out.push([(tx + n) % n, ty, Math.hypot(tx + 0.5 - x, ty + 0.5 - y)]);
  }
  return out.sort((a, b) => a[2] - b[2]).map(([a, b]) => [a, b]);
}

/** A zoom level's loaded tiles. The least recently added are dropped first. */
export class TileStore<T> {
  private readonly tiles = new Map<number, T | null>();
  private lastKey = -1;
  private last: T | null | undefined;

  constructor(readonly zoom: number, private readonly max: number, private readonly load: (x: number, y: number) => Promise<T>, private readonly changed: (zoom: number, x: number, y: number) => void) {}

  /** Neighboring pixels almost always share a tile, so the last one is remembered. */
  get(tx: number, ty: number): T | null | undefined {
    const key = ty * 2 ** this.zoom + tx;
    if (key !== this.lastKey) { this.lastKey = key; this.last = this.tiles.get(key); }
    return this.last;
  }

  /** Start loading a tile unless it is here. Resolves when it is ready or has failed. */
  async want(tx: number, ty: number): Promise<void> {
    const key = ty * 2 ** this.zoom + tx;
    const had = this.tiles.get(key);
    if (had !== undefined) {
      // Move it to the end of the line, so tiles in use are kept.
      this.tiles.delete(key);
      this.tiles.set(key, had);
      return;
    }
    this.tiles.set(key, null);
    for (const old of this.tiles.keys()) {
      if (this.tiles.size <= this.max) break;
      this.tiles.delete(old);
    }
    try {
      const tile = await this.load(tx, ty);
      if (this.tiles.has(key)) this.tiles.set(key, tile);
      this.lastKey = -1;
      this.changed(this.zoom, tx, ty);
    } catch {
      this.tiles.delete(key); // retry on a later request
      this.lastKey = -1;
    }
  }
}
