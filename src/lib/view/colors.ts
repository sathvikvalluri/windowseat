import { type LatLon, norm180 } from "@/engine";
import { dataUrl } from "../assets";
import { FINE_ZOOM, NEAR_WORLD, SATELLITE_ZOOM, SHARP_SIDE, SHARP_WORLD, type SatelliteIndex, sharpNear } from "./satellite";
import { TileStore, mapX, mapY } from "./tiles";

export type LoadImage = (url: string) => Promise<ImageBitmap>;
const TILE = 512;
/** Tiles along each side of a mosaic: two in every direction from the one below the aircraft. */
const SIDE = 5;
const FADE_MS = 500;
/** Sharp squares held at a time. The shaders expect this number. */
export const SHARP_COUNT = 3;

/** Satellite tiles of one zoom level, kept in one large repeating texture that the aircraft moves across. */
class Mosaic {
  readonly texture: WebGLTexture;
  /** How far each tile has faded in. */
  readonly share: WebGLTexture;
  private readonly held = new Array<string>(SIDE * SIDE).fill("");
  private readonly since = new Float64Array(SIDE * SIDE);
  private readonly shares = new Uint8Array(SIDE * SIDE);
  private readonly have: Set<string>;
  private readonly store: TileStore<ImageBitmap>;
  private blurred = false;

  constructor(private readonly gl: WebGL2RenderingContext, readonly zoom: number, tiles: string[], load: LoadImage, changed: () => void, sharpness: () => void) {
    this.have = new Set(tiles);
    this.store = new TileStore(zoom, 44, (x, y) => load(dataUrl(`satellite/${zoom}/${x}/${y}.webp`)), changed);
    const levels = Math.floor(Math.log2(SIDE * TILE)) + 1;
    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, SIDE * TILE, SIDE * TILE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 7); // coarser ones would mix tiles from opposite edges
    sharpness();
    this.share = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.share);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, SIDE, SIDE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  /** Move to a place: fetch what is missing and copy in what has arrived. True while tiles are fading in. */
  update(at: LatLon, now: number): boolean {
    const { gl } = this;
    const n = 2 ** this.zoom;
    const cx = Math.floor(mapX(norm180(at.lon)) * n);
    const cy = Math.floor(mapY(at.lat) * n);
    const r = SIDE >> 1;
    let moving = false;
    const wanted: [number, number, number][] = [];
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        const slot = (((y % SIDE) + SIDE) % SIDE) * SIDE + (((x % SIDE) + SIDE) % SIDE);
        const tx = ((x % n) + n) % n;
        const key = `${tx}/${y}`;
        if (this.held[slot] !== key) {
          const exists = this.have.has(key);
          const image = exists ? this.store.get(tx, y) : null;
          if (exists && !image) wanted.push([tx, y, Math.max(Math.abs(x - cx), Math.abs(y - cy))]);
          if (image) {
            gl.bindTexture(gl.TEXTURE_2D, this.texture);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, (slot % SIDE) * TILE, Math.floor(slot / SIDE) * TILE, TILE, TILE, gl.RGBA, gl.UNSIGNED_BYTE, image);
            this.blurred = true;
            this.held[slot] = key;
            this.since[slot] = now;
          } else this.since[slot] = Infinity;
        }
        const share = Math.max(0, Math.min(1, (now - this.since[slot]) / FADE_MS));
        if (share > 0 && share < 1 || this.since[slot] === now) moving = true;
        this.shares[slot] = Math.round(255 * share);
      }
    }
    for (const [x, y] of wanted.sort((a, b) => a[2] - b[2])) void this.store.want(x, y);
    if (this.blurred) { gl.bindTexture(gl.TEXTURE_2D, this.texture); gl.generateMipmap(gl.TEXTURE_2D); this.blurred = false; }
    gl.bindTexture(gl.TEXTURE_2D, this.share);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SIDE, SIDE, gl.RED, gl.UNSIGNED_BYTE, this.shares);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    return moving;
  }

  /** Position in the mosaic, and its scale for radians on the web map. */
  place(at: LatLon): [number, number, number] {
    const n = 2 ** this.zoom / SIDE;
    return [(mapX(norm180(at.lon)) * n) % 1, (mapY(at.lat) * n) % 1, n / (2 * Math.PI)];
  }
}

/** Ground colors for the window views. See `satellite.ts` for where they come from. */
export class Colors {
  readonly coarse: Mosaic;
  readonly fine: Mosaic;
  readonly near: WebGLTexture;
  readonly sharp: WebGLTexture;
  private readonly sharpSquares: ({ n: number; x: number; y: number; since: number } | null)[] = Array(SHARP_COUNT).fill(null);
  private readonly nearAvailable: Set<string>;
  private squares: ({ iata: string; x: number; y: number; ready: boolean } | null)[] = [null, null];

  constructor(private readonly gl: WebGL2RenderingContext, private readonly index: SatelliteIndex, private readonly load: LoadImage, private readonly changed: () => void) {
    const ext = gl.getExtension("EXT_texture_filter_anisotropic");
    const most = ext ? Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1;
    const sharpness = (target: number = gl.TEXTURE_2D) => { if (ext) gl.texParameterf(target, ext.TEXTURE_MAX_ANISOTROPY_EXT, most); };
    this.coarse = new Mosaic(gl, SATELLITE_ZOOM, index.tiles, load, changed, sharpness);
    this.fine = new Mosaic(gl, FINE_ZOOM, index.fine ?? [], load, changed, sharpness);
    this.nearAvailable = new Set(index.near);
    const squares = (side: number, count: number) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(side) + 1, gl.RGBA8, side, side, count);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      sharpness(gl.TEXTURE_2D_ARRAY);
      return t;
    };
    this.near = squares(TILE, 2);
    this.sharp = squares(SHARP_SIDE, SHARP_COUNT);
  }

  /** Load the sharp squares closest to the aircraft. */
  places(at: LatLon) {
    const wanted = sharpNear(this.index, at, 90).slice(0, SHARP_COUNT);
    for (const w of wanted) {
      if (this.sharpSquares.some((s) => s?.n === w.n)) continue;
      const slot = this.sharpSquares.findIndex((s) => !s || !wanted.some((v) => v.n === s.n));
      const square = { n: w.n, x: mapX(w.lon) * SHARP_WORLD - SHARP_SIDE / 2, y: mapY(w.lat) * SHARP_WORLD - SHARP_SIDE / 2, since: Infinity };
      this.sharpSquares[slot] = square;
      this.load(dataUrl(`satellite/sharp/${w.n}.webp`)).then((image) => {
        if (this.sharpSquares[slot] !== square) return;
        const { gl } = this;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.sharp);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot, SHARP_SIDE, SHARP_SIDE, 1, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        square.since = performance.now();
        this.changed();
      }, () => { if (this.sharpSquares[slot] === square) this.sharpSquares[slot] = null; });
    }
  }
  /** Position in each sharp square, its scale, and how far it has faded in. */
  sharpPlaces(at: LatLon, now: number): number[] {
    return this.sharpSquares.flatMap((s) => (s && now >= s.since ? [
      // The square may lie across the date line.
      norm180(at.lon + 180 - ((s.x + SHARP_SIDE / 2) / SHARP_WORLD) * 360) / 360 * (SHARP_WORLD / SHARP_SIDE) + 0.5, (mapY(at.lat) * SHARP_WORLD - s.y) / SHARP_SIDE,
      SHARP_WORLD / SHARP_SIDE / (2 * Math.PI), Math.min(1, (now - s.since) / FADE_MS),
    ] : [0, 0, 0, 0]));
  }
  sharpFading(now: number): boolean { return this.sharpSquares.some((s) => s && now >= s.since && now - s.since < FADE_MS); }

  /** Load the finer squares around these airports, in place of any others. */
  airports(list: (LatLon & { iata: string })[]) {
    list.slice(0, 2).forEach((a, i) => {
      if (this.squares[i]?.iata === a.iata) return;
      const square = { iata: a.iata, x: Math.round(mapX(a.lon) * NEAR_WORLD) - TILE / 2, y: Math.round(mapY(a.lat) * NEAR_WORLD) - TILE / 2, ready: false };
      this.squares[i] = square;
      if (!this.nearAvailable.has(a.iata)) return;
      this.load(dataUrl(`satellite/near/${a.iata}.webp`)).then((image) => {
        if (this.squares[i] !== square) return;
        const { gl } = this;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.near);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TILE, TILE, 1, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        square.ready = true;
        this.changed();
      }, () => { if (this.squares[i] === square) this.squares[i] = null; });
    });
  }

  nearPlaces(at: LatLon): number[] {
    return this.squares.flatMap((s) => (s?.ready
      ? [(mapX(norm180(at.lon)) * NEAR_WORLD - s.x) / TILE, (mapY(at.lat) * NEAR_WORLD - s.y) / TILE, NEAR_WORLD / TILE / (2 * Math.PI)] : [0, 0, 0]));
  }
}
