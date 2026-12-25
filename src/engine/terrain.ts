import { norm180 } from "./geo";

const W = 3600;
const H = 1800;
const MAX_ELEV_M = 8500;

/** Global 0.1 degree elevation and water grid (cell means, see pipeline/build_terrain.py). */
export class TerrainGrid {
  private readonly lut = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2 * MAX_ELEV_M);

  constructor(
    private readonly elev: Uint8Array,
    private readonly water: Uint8Array,
  ) {
    if (elev.length !== W * H || water.length !== (W * H) / 8) {
      throw new RangeError("Unexpected terrain grid size");
    }
  }

  private cell(row: number, col: number): number {
    const r = row < 0 ? 0 : row >= H ? H - 1 : row;
    return this.lut[this.elev[r * W + ((col % W) + W) % W]];
  }

  /** Bilinear elevation in meters. */
  elevation(lat: number, lon: number): number {
    const y = (90 - lat) * 10 - 0.5;
    const x = (norm180(lon) + 180) * 10 - 0.5;
    const r = Math.floor(y);
    const c = Math.floor(x);
    const fy = y - r;
    const fx = x - c;
    return (
      (this.cell(r, c) * (1 - fx) + this.cell(r, c + 1) * fx) * (1 - fy) +
      (this.cell(r + 1, c) * (1 - fx) + this.cell(r + 1, c + 1) * fx) * fy
    );
  }

  isWater(lat: number, lon: number): boolean {
    const r = Math.min(H - 1, Math.max(0, Math.floor((90 - lat) * 10)));
    const c = Math.floor((norm180(lon) + 180) * 10) % W;
    const i = r * W + c;
    return (this.water[i >> 3] & (128 >> (i & 7))) !== 0;
  }
}
