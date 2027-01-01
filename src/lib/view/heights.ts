import { clamp, norm180, toDeg } from "@/engine";
import type { DetailTerrain } from "./terrain-tiles";
import { mapX, mapY } from "./tiles";

/** Points along each side of a level, as stored, and squares drawn. */
export const STORED = 512;
export const CELLS = 504;
export const LEVELS = 8;
/** Points around the world at the finest level: those of zoom-11 tiles, about 50 m apart at middle latitudes. */
const WORLD = 2 ** 11 * 256;

const latOf = (y: number) => toDeg(Math.atan(Math.sinh(Math.PI * (1 - 2 * y))));

export interface Changed { k: number; x: number; y: number; w: number; h: number }

/**
 * The finest level worth having at a height above ground. From high up, the ground below the window's lower edge is
 * already farther away than the finest levels reach.
 */
export function finestLevel(aboveKm: number, lat: number): number {
  const reach = (k: number) => 0.33 * CELLS * (40_030 / WORLD) * 2 ** k * Math.cos((lat * Math.PI) / 180);
  let k = 0;
  while (k < LEVELS - 1 && reach(k) < aboveKm * 0.9) k++;
  return k;
}

/**
 * Ground heights around the aircraft as nested square grids, each twice as coarse as the one inside it. Points stay
 * fixed to the ground as the aircraft moves, so ridges hold their shape instead of rippling.
 */
export class Heights {
  /** Height in km and whether it is water, for each point of each level. Positions wrap around. */
  readonly data = Array.from({ length: LEVELS }, () => new Float32Array(STORED * STORED * 2));
  /** World index of each level's first point. */
  readonly first = Array.from({ length: LEVELS }, () => [NaN, NaN]);
  /** Parts of the map whose tiles have arrived since the last update: left, top, right, bottom, as shares of it. */
  private readonly news: [number, number, number, number][] = [];

  private readonly line = new Float32Array(STORED * 2);
  private readonly second = new Float32Array(STORED * 2);

  constructor(private readonly terrain: DetailTerrain) {}

  /** A better tile has arrived. */
  tileLoaded(zoom: number, x: number, y: number) {
    const n = 2 ** zoom;
    this.news.push([x / n, y / n, (x + 1) / n, (y + 1) / n]);
  }

  /**
   * Move with the aircraft, from a given level up; finer ones are left as they are. Returns what changed, as a level and
   * a rectangle of stored points.
   */
  update(lat: number, lon: number, finest = 0): Changed[] {
    const [mx, my] = [mapX(norm180(lon)), mapY(lat)];
    const changed: Changed[] = [];
    for (let k = 0; k < LEVELS; k++) {
      if (k < finest) { this.first[k] = [NaN, NaN]; continue; }
      const size = 2 ** k;
      // Even steps, so each level lines up with the next.
      const fx = 2 * Math.round((mx * WORLD) / size / 2) - CELLS / 2;
      const fy = 2 * Math.round((my * WORLD) / size / 2) - CELLS / 2;
      const [dx, dy] = [fx - this.first[k][0], fy - this.first[k][1]];
      if (!(Math.abs(dx) < STORED / 2 && Math.abs(dy) < STORED / 2)) this.area(k, fx, fy, fx + STORED, fy + STORED, changed);
      else {
        // Only the new columns and rows at the edges.
        if (dx) this.area(k, dx > 0 ? fx + STORED - dx : fx, fy, dx > 0 ? fx + STORED : fx - dx, fy + STORED, changed);
        if (dy) this.area(k, fx, dy > 0 ? fy + STORED - dy : fy, fx + STORED, dy > 0 ? fy + STORED : fy - dy, changed);
      }
      this.first[k] = [fx, fy];
      const across = WORLD / size;
      for (const [left, top, right, bottom] of this.news) {
        // The map repeats, so near the date line the tile may lie one world away.
        const shift = Math.round((fx + STORED / 2) / across - (left + right) / 2);
        const x0 = Math.max(fx, Math.floor((left + shift) * across) - 1);
        const x1 = Math.min(fx + STORED, Math.ceil((right + shift) * across) + 1);
        const y0 = Math.max(fy, Math.floor(top * across) - 1);
        const y1 = Math.min(fy + STORED, Math.ceil(bottom * across) + 1);
        if (x1 > x0 && y1 > y0) this.area(k, x0, y0, x1, y1, changed);
      }
    }
    this.news.length = 0;
    return changed;
  }

  /** Fill a rectangle of world points, and note which stored ones that were: up to four pieces, because they wrap. */
  private area(k: number, x0: number, y0: number, x1: number, y1: number, changed: Changed[]) {
    for (let y = y0; y < y1; y++) this.fill(k, x0, x1, y);
    for (let y = y0; y < y1;) {
      const sy = y & (STORED - 1);
      const h = Math.min(y1 - y, STORED - sy);
      for (let x = x0; x < x1;) {
        const sx = x & (STORED - 1);
        const w = Math.min(x1 - x, STORED - sx);
        changed.push({ k, x: sx, y: sy, w, h });
        x += w;
      }
      y += h;
    }
  }

  private fill(k: number, x0: number, x1: number, y: number) {
    const scale = 2 ** k / WORLD;
    const n = x1 - x0;
    const my = clamp((y + 0.5) * scale, 0.001, 0.999);
    // The tiles that match the distance between points: finer ones would only cost time.
    const coarse = Math.min(3, k);
    const { line, terrain } = this;
    // Coarse points stand for a wide area, so they take the middle of four places in it.
    const many = k > 3;
    if (!many) terrain.row(line, (x0 + 0.5) * scale, scale, n, my, coarse);
    else {
      terrain.row(line, (x0 + 0.25) * scale, scale / 2, n * 2, my - scale / 4, coarse);
      terrain.row(this.second, (x0 + 0.25) * scale, scale / 2, n * 2, my + scale / 4, coarse);
    }
    const lat = latOf(my);
    const d = this.data[k];
    const row = (y & (STORED - 1)) * STORED;
    for (let j = 0; j < n; j++) {
      const h = many ? (line[2 * j] + line[2 * j + 1] + this.second[2 * j] + this.second[2 * j + 1]) / 4 : line[j];
      const at = (row + ((x0 + j) & (STORED - 1))) * 2;
      d[at] = h / 1000;
      d[at + 1] = h < 4 && terrain.isWater(lat, norm180((x0 + j + 0.5) * scale * 360 - 180)) ? 1 : 0;
    }
  }

  /** First point of a level from the aircraft, and the distance between points, in radians on the web map. */
  place(k: number, lat: number, lon: number): { east: number; north: number; step: number } {
    const size = 2 ** k;
    const step = (2 * Math.PI * size) / WORLD;
    return {
      east: ((this.first[k][0] + 0.5) * size / WORLD - mapX(norm180(lon))) * 2 * Math.PI,
      north: (mapY(lat) - (this.first[k][1] + 0.5) * size / WORLD) * 2 * Math.PI, step,
    };
  }
}
