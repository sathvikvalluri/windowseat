import { TILE_HOST } from "../tiles";
import type { LatLon, TerrainGrid } from "@/engine";
import { type ReadPixels, TileStore, mapX, mapY, tilesNear } from "./tiles";

const SIZE = 256;

/**
 * The public tiles hold stray readings, mostly over water: a single point can stand 2,000 m above a river. Replace a
 * point that is far from the middle of its neighbors by much more than they differ among themselves. Real summits
 * pass, because the ground around them is steep too.
 */
export function withoutSpikes(h: Float32Array, size: number): Float32Array {
  const out = h.slice();
  const near = new Float32Array(25);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      // Most points are close to their neighbors; skip those cheaply.
      const l = x > 1 ? h[i - 2] : h[i + 2];
      const r = x < size - 2 ? h[i + 2] : h[i - 2];
      const u = y > 1 ? h[i - 2 * size] : h[i + 2 * size];
      const d = y < size - 2 ? h[i + 2 * size] : h[i - 2 * size];
      if (Math.abs(h[i] - (l + r + u + d) / 4) < 90) continue;
      let n = 0;
      for (let a = Math.max(0, y - 2); a <= Math.min(size - 1, y + 2); a++) {
        for (let b = Math.max(0, x - 2); b <= Math.min(size - 1, x + 2); b++) near[n++] = h[a * size + b];
      }
      const around = near.subarray(0, n).sort();
      const middle = around[n >> 1];
      const off = Math.abs(h[i] - middle);
      if (off < 100) continue;
      for (let k = 0; k < n; k++) around[k] = Math.abs(around[k] - middle);
      if (off > 6 * around.sort()[n >> 1]) out[i] = middle;
    }
  }
  return out;
}

/**
 * Finer elevation for drawing the window views, fetched as needed from the same public tiles the map uses:
 * about 200 m near the aircraft and 400 m farther out. Falls back to the bundled grid while loading or offline.
 * The recommendation never depends on it.
 */
export class DetailTerrain {
  private readonly levels: TileStore<Float32Array>[];

  constructor(private readonly base: TerrainGrid, read: ReadPixels, changed: () => void) {
    const level = (zoom: number, max: number) => new TileStore(zoom, max, async (x, y) => {
      const data = await read(`${TILE_HOST}/${zoom}/${x}/${y}.png`);
      const out = new Float32Array(SIZE * SIZE);
      for (let i = 0; i < out.length; i++) out[i] = Math.max(0, data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768);
      return withoutSpikes(out, SIZE);
    }, changed);
    this.levels = [level(9, 60), level(8, 90)];
  }

  isWater(lat: number, lon: number) {
    return this.base.isWater(lat, lon);
  }

  /** Longitude must already be within [-180, 180]. This runs hundreds of thousands of times per drawn view. */
  elevation(lat: number, lon: number): number {
    const mx = mapX(lon);
    const my = mapY(lat);
    for (const level of this.levels) {
      const n = 2 ** level.zoom;
      const tx = Math.min(n - 1, Math.floor(mx * n));
      const ty = Math.min(n - 1, Math.floor(my * n));
      const tile = level.get(tx, ty);
      if (!tile) continue;
      const px = Math.min(SIZE - 1.001, Math.max(0, (mx * n - tx) * SIZE - 0.5));
      const py = Math.min(SIZE - 1.001, Math.max(0, (my * n - ty) * SIZE - 0.5));
      const c = Math.floor(px);
      const r = Math.floor(py);
      const fx = px - c;
      const fy = py - r;
      const i = r * SIZE + c;
      return (tile[i] * (1 - fx) + tile[i + 1] * fx) * (1 - fy) + (tile[i + SIZE] * (1 - fx) + tile[i + SIZE + 1] * fx) * fy;
    }
    return this.base.elevation(lat, lon);
  }

  /** Load what is in reach of a place. While the flight plays, the finest level is skipped to save data. */
  async request(at: LatLon, still: boolean): Promise<void> {
    if (Math.abs(at.lat) > 82) return;
    const jobs = tilesNear(at, 170, 8).map(([x, y]) => this.levels[1].want(x, y));
    if (still) jobs.push(...tilesNear(at, 55, 9).map(([x, y]) => this.levels[0].want(x, y)));
    await Promise.all(jobs);
  }
}
