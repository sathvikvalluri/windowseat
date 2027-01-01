import { TILE_HOST } from "../tiles";
import { type LatLon, type TerrainGrid, clamp, toDeg } from "@/engine";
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
 * about 50 m below a low aircraft, 100 and 200 m around it and 400 m farther out. Falls back to the bundled grid while loading or offline.
 * The recommendation never depends on it.
 */
export class DetailTerrain {
  private readonly levels: TileStore<Float32Array>[];

  constructor(private readonly base: TerrainGrid, read: ReadPixels, changed: (zoom: number, x: number, y: number) => void) {
    const level = (zoom: number, max: number) => new TileStore(zoom, max, async (x, y) => {
      const data = await read(`${TILE_HOST}/${zoom}/${x}/${y}.png`);
      const out = new Float32Array(SIZE * SIZE);
      for (let i = 0; i < out.length; i++) out[i] = Math.max(0, data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768);
      return withoutSpikes(out, SIZE);
    }, changed);
    this.levels = [level(11, 40), level(10, 60), level(9, 60), level(8, 90)];
  }

  isWater(lat: number, lon: number) {
    return this.base.isWater(lat, lon);
  }

  elevation(lat: number, lon: number): number {
    this.row(this.one, mapX(lon), 0, 1, mapY(lat));
    return this.one[0];
  }
  private readonly one = new Float64Array(1);

  /**
   * Heights in meters for a row of places on the web map, given as shares of its width and height: `n` of them from `x`,
   * `step` apart. `coarse` skips tiles that are finer than needed. This runs for millions of points, so it works along a
   * tile for as long as it lasts.
   */
  row(out: Float32Array | Float64Array, x: number, step: number, n: number, y: number, coarse = 0) {
    const my = clamp(y, 0, 1);
    const lat = toDeg(Math.atan(Math.sinh(Math.PI * (1 - 2 * my))));
    const known = this.levels.slice(Math.min(coarse, this.levels.length - 1)).map(({ zoom }, i, { length }) => {
      const level = this.levels[this.levels.length - length + i];
      const count = 2 ** zoom;
      const ty = Math.min(count - 1, Math.floor(my * count));
      const py = Math.min(SIZE - 1.001, Math.max(0, (my * count - ty) * SIZE - 0.5));
      return { level, count, ty, r: Math.floor(py) * SIZE, fy: py - Math.floor(py), tx: -1, tile: null as Float32Array | null };
    });
    for (let j = 0; j < n; j++) {
      let mx = x + j * step;
      mx -= Math.floor(mx);
      let h = NaN;
      for (const q of known) {
        const at = mx * q.count;
        const tx = Math.floor(at);
        if (tx !== q.tx) { q.tx = tx; q.tile = q.level.get(tx, q.ty) ?? null; }
        const { tile } = q;
        if (!tile) continue;
        let px = (at - tx) * SIZE - 0.5;
        px = px < 0 ? 0 : px > SIZE - 1.001 ? SIZE - 1.001 : px;
        const c = Math.floor(px);
        const fx = px - c;
        const i = q.r + c;
        const top = tile[i] + (tile[i + 1] - tile[i]) * fx;
        h = top + (tile[i + SIZE] + (tile[i + SIZE + 1] - tile[i + SIZE]) * fx - top) * q.fy;
        break;
      }
      out[j] = Number.isNaN(h) ? this.base.elevation(lat, mx * 360 - 180) : h;
    }
  }

  /** Load what is in reach of a place. The finest tiles only matter when flying low. */
  async request(at: LatLon & { altM: number }): Promise<void> {
    if (Math.abs(at.lat) > 82) return;
    const low = at.altM - this.elevation(at.lat, at.lon) < 7000;
    const reach = [low ? 11 : 0, 30, 58, 170];
    // The widest view first.
    await Promise.all(this.levels.flatMap((level, i) => (reach[i] ? [{ level, km: reach[i] }] : [])).reverse()
      .flatMap(({ level, km }) => tilesNear(at, km, level.zoom).map(([x, y]) => level.want(x, y))));
  }
}
