import { EARTH_RADIUS_KM, smoothstep, toRad } from "@/engine";

/**
 * Shapes for the clouds in the window views. The amount of cloud is real (the usual amount for the month);
 * the shapes are invented. Each pattern repeats, and its values are ranked so that "value below c"
 * covers exactly the share c.
 */
const N = 512;
const M = N - 1;
const R_EFF_KM = (EARTH_RADIUS_KM * 7) / 6;
/** A sight line rises over the curved ground by its length squared over this, in km. */
export const BEND = 2 * R_EFF_KM;

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth random values, repeating every N pixels. */
function smooth(x: number, y: number, cellsX: number, cellsY: number, seed: number): number {
  const u = (x / N) * cellsX;
  const v = (y / N) * cellsY;
  const [i, j] = [Math.floor(u), Math.floor(v)];
  const [fx, fy] = [smoothstep(0, 1, u - i), smoothstep(0, 1, v - j)];
  const at = (a: number, b: number) => hash((i + a) % cellsX, (j + b) % cellsY, seed);
  return (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy;
}

/** Rounded bumps: closeness to the nearest of a set of scattered points. */
function bumps(x: number, y: number, cells: number, seed: number): number {
  const u = (x / N) * cells;
  const v = (y / N) * cells;
  const [i, j] = [Math.floor(u), Math.floor(v)];
  let best = 9;
  for (let a = -1; a <= 1; a++) {
    for (let b = -1; b <= 1; b++) {
      const [ci, cj] = [(i + a + cells) % cells, (j + b + cells) % cells];
      const dx = i + a + hash(ci, cj, seed) - u;
      const dy = j + b + hash(ci, cj, seed + 50) - v;
      best = Math.min(best, dx * dx + dy * dy);
    }
  }
  return 1 - Math.min(1, Math.sqrt(best));
}

function ranked(value: (x: number, y: number) => number): Float32Array {
  const v = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) v[y * N + x] = value(x, y);
  // Sorting positions is slow, so rank through a fine histogram instead.
  let [lo, hi] = [Infinity, -Infinity];
  for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; }
  const BINS = 8192;
  const count = new Float64Array(BINS + 1);
  const bin = (x: number) => Math.min(BINS - 1, ((x - lo) / (hi - lo)) * BINS | 0);
  for (const x of v) count[bin(x) + 1]++;
  for (let i = 1; i <= BINS; i++) count[i] += count[i - 1];
  // The highest values come first: they are where cloud forms first.
  return v.map((x) => 1 - (count[bin(x)] + count[bin(x) + 1]) / 2 / (N * N));
}

/** Heaped clouds: clusters of rounded towers with ragged edges. */
const heaped = () => ranked((x, y) =>
  0.9 * smooth(x, y, 4, 4, 1) + 0.55 * smooth(x, y, 9, 9, 2)
  + 0.5 * bumps(x, y, 22, 3) + 0.28 * bumps(x, y, 48, 4) + 0.15 * bumps(x, y, 100, 5) + 0.1 * smooth(x, y, 200, 200, 6));
/** Thin high cloud: long streaks. */
const streaks = () => ranked((x, y) => {
  // Bend the grid the values come from, or its squares would show.
  const u = x + 90 * smooth(x, y, 5, 5, 10) + 26 * smooth(x, y, 14, 14, 17);
  const v = y + 70 * smooth(x, y, 4, 4, 11) + 16 * smooth(x, y, 12, 12, 16);
  return smooth(u, v, 4, 6, 12) + 0.55 * smooth(u, v, 5, 24, 13) + 0.35 * smooth(u, v, 9, 64, 14) + 0.14 * smooth(u, v, 40, 160, 15);
});

let made: { heaped: Float32Array; streaks: Float32Array } | null = null;
export const patterns = () => (made ??= { heaped: heaped(), streaks: streaks() });

/** Value at a position in pattern widths, blended between pixels. */
export function sample(v: Float32Array, u: number, w: number): number {
  const x = u * N;
  const y = w * N;
  const c = Math.floor(x);
  const r = Math.floor(y);
  const fx = x - c;
  const fy = y - r;
  const r0 = (r & M) * N;
  const r1 = ((r + 1) & M) * N;
  const c0 = c & M;
  const c1 = (c + 1) & M;
  return (v[r0 + c0] * (1 - fx) + v[r0 + c1] * fx) * (1 - fy) + (v[r1 + c0] * (1 - fx) + v[r1 + c1] * fx) * fy;
}

/** Distance in km at which a sight line meets a height, or Infinity. A positive depression looks down. */
export function layerDistance(depressionDeg: number, altKm: number, heightKm: number): number {
  const t = Math.tan(toRad(depressionDeg));
  const drop = altKm - heightKm;
  const root = R_EFF_KM * R_EFF_KM * t * t - 2 * R_EFF_KM * drop;
  if (root < 0) return Infinity;
  const d = drop > 0 ? R_EFF_KM * t - Math.sqrt(root) : R_EFF_KM * t + Math.sqrt(root);
  return d > 0 ? d : Infinity;
}

/** Height in km of a sight line after a distance. */
export const heightAt = (depressionDeg: number, altKm: number, km: number) =>
  altKm - km * Math.tan(toRad(depressionDeg)) + (km * km) / BEND;
