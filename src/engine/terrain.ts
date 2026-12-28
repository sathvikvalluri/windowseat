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

/**
 * Finer elevations (0.02 degree cell means, about 2 km) around one airport, where an aircraft
 * is low enough for a nearby ridge to hide things. See pipeline/build_near_terrain.py.
 */
export class NearTerrain {
  private readonly row0: number;
  private readonly col0: number;
  private readonly rows: number;
  private readonly cols: number;

  constructor(private readonly bytes: Uint8Array) {
    const head = new DataView(bytes.buffer, bytes.byteOffset, 8);
    this.row0 = head.getInt16(0, true);
    this.col0 = head.getInt16(2, true);
    this.rows = head.getUint8(4);
    this.cols = head.getUint8(5);
    if (bytes.length !== 8 + this.rows * this.cols) throw new RangeError("Unexpected near-terrain size");
  }

  /** Mean elevation of the cell in meters, or null outside the patch. */
  elevation(lat: number, lon: number): number | null {
    const r = Math.floor((90 - lat) * 50) - this.row0;
    const c = (((Math.floor((lon + 180) * 50) - this.col0) % 18_000) + 18_000) % 18_000;
    if (r < 0 || r >= this.rows || c >= this.cols) return null;
    return (this.bytes[8 + r * this.cols + c] / 255) ** 2 * MAX_ELEV_M;
  }
}
