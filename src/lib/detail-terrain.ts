import { type TerrainGrid, clamp, norm180, toRad } from "@/engine";

const Z = 8;
const TILES = 2 ** Z;
const SIZE = 256;
const MAX_TILES = 90;

/**
 * Finer elevation (about 400 m) for drawing the window views, fetched as needed
 * from the same public tiles the map uses. Falls back to the bundled grid while
 * loading or offline. The recommendation never depends on it.
 */
export class DetailTerrain {
  private tiles = new Map<number, Float32Array | null>();
  private listeners = new Set<() => void>();

  constructor(private readonly base: TerrainGrid) {}

  onLoad(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  isWater(lat: number, lon: number) {
    return this.base.isWater(lat, lon);
  }

  /** Longitude must already be within [-180, 180]. This runs about 50,000 times per drawn view. */
  elevation(lat: number, lon: number): number {
    const x = ((lon + 180) / 360) * TILES;
    const s = Math.sin(toRad(clamp(lat, -85, 85)));
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILES;
    const tx = Math.floor(x) % TILES;
    const ty = clamp(Math.floor(y), 0, TILES - 1);
    const tile = this.tiles.get(ty * TILES + tx);
    if (!tile) return this.base.elevation(lat, lon);
    const px = clamp((x - Math.floor(x)) * SIZE - 0.5, 0, SIZE - 1.001);
    const py = clamp((y - ty) * SIZE - 0.5, 0, SIZE - 1.001);
    const c = Math.floor(px);
    const r = Math.floor(py);
    const fx = px - c;
    const fy = py - r;
    const i = r * SIZE + c;
    return (
      (tile[i] * (1 - fx) + tile[i + 1] * fx) * (1 - fy) +
      (tile[i + SIZE] * (1 - fx) + tile[i + SIZE + 1] * fx) * fy
    );
  }

  /** Start loading the tiles within reach of a position. */
  request(lat: number, lon: number, radiusKm: number) {
    if (Math.abs(lat) > 82) return;
    const x = ((norm180(lon) + 180) / 360) * TILES;
    const y = ((1 - Math.asinh(Math.tan(toRad(lat))) / Math.PI) / 2) * TILES;
    const r = Math.min(2.5, radiusKm / ((40075 * Math.cos(toRad(lat))) / TILES));
    for (let ty = Math.floor(y - r); ty <= Math.floor(y + r); ty++) {
      for (let tx = Math.floor(x - r); tx <= Math.floor(x + r); tx++) {
        if (ty >= 0 && ty < TILES) void this.load((tx + TILES) % TILES, ty);
      }
    }
  }

  private async load(tx: number, ty: number) {
    const key = ty * TILES + tx;
    if (this.tiles.has(key)) return;
    this.tiles.set(key, null);
    for (const old of this.tiles.keys()) {
      if (this.tiles.size <= MAX_TILES) break;
      this.tiles.delete(old);
    }
    try {
      const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${tx}/${ty}.png`);
      if (!res.ok) throw new Error(String(res.status));
      const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
      const canvas = new OffscreenCanvas(SIZE, SIZE);
      const g = canvas.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(bmp, 0, 0);
      const { data } = g.getImageData(0, 0, SIZE, SIZE);
      const out = new Float32Array(SIZE * SIZE);
      for (let i = 0; i < out.length; i++) {
        out[i] = Math.max(0, data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768);
      }
      if (this.tiles.has(key)) this.tiles.set(key, out);
      this.listeners.forEach((fn) => fn());
    } catch {
      this.tiles.delete(key); // retry on a later request
    }
  }
}
