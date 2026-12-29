import { type CloudNormals, EARTH_RADIUS_KM, clamp, smoothstep, toRad } from "@/engine";

/**
 * Clouds for the window views. The amount is the typical amount for the month at each place. The shapes
 * are invented: a repeating noise pattern, cut at the level that covers the right share of the sky.
 */
const N = 256;
const STEP = 27;
const R_EFF_KM = (EARTH_RADIUS_KM * 7) / 6;

/** Height above the ground in km, size of the pattern in km, stretch, and how solid the cloud looks. */
const LAYERS = [
  { heightKm: 1.4, tileKm: 70, stretch: 1, solid: 0.95 },
  { heightKm: 4.2, tileKm: 150, stretch: 1.6, solid: 0.8 },
  { heightKm: 8.8, tileKm: 420, stretch: 3, solid: 0.4 },
] as const;

/** Noise whose values are spread evenly from 0 to 1, so "value < c" covers exactly the share c. */
function pattern(): Float32Array {
  const hash = (x: number, y: number, o: number) => {
    const s = Math.sin(x * 127.1 + y * 311.7 + o * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const v = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let sum = 0;
      for (let o = 0, cells = 5, amp = 1; o < 5; o++, cells *= 2, amp *= 0.55) {
        const u = (x / N) * cells;
        const w = (y / N) * cells;
        const [i, j] = [Math.floor(u), Math.floor(w)];
        const [fx, fy] = [smoothstep(0, 1, u - i), smoothstep(0, 1, w - j)];
        const at = (a: number, b: number) => hash((i + a) % cells, (j + b) % cells, o);
        sum += amp * ((at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy);
      }
      v[y * N + x] = sum;
    }
  }
  const order = Uint32Array.from(v.keys()).sort((a, b) => v[a] - v[b]);
  order.forEach((cell, rank) => { v[cell] = rank / (N * N); });
  return v;
}
let noise: Float32Array | null = null;

/** Distance in km at which a sight line meets a layer, or Infinity. A positive depression looks down. */
export function layerDistance(depressionDeg: number, altKm: number, heightKm: number): number {
  const t = Math.tan(toRad(depressionDeg));
  const drop = altKm - heightKm;
  const root = R_EFF_KM * R_EFF_KM * t * t - 2 * R_EFF_KM * drop;
  if (root < 0) return Infinity;
  const d = drop > 0 ? R_EFF_KM * t - Math.sqrt(root) : R_EFF_KM * t + Math.sqrt(root);
  return d > 0 ? d : Infinity;
}

export interface CloudScene {
  width: number;
  height: number;
  /** Image to draw on, four bytes a pixel. */
  px: Uint8ClampedArray;
  /** Distance in km to the ground at each pixel, Infinity for sky. */
  depthKm: Float32Array;
  depressionOf(row: number): number;
  /** Position reached after going a distance in the direction of a column. */
  place(col: number, km: number): { lat: number; lon: number };
  altM: number;
  groundM: number;
  color: [number, number, number];
  horizon: [number, number, number];
}

export function drawClouds(s: CloudScene, clouds: CloudNormals) {
  noise ??= pattern();
  const { width: w, height: h, px, depthKm } = s;
  const layers = LAYERS.map((l, i) => ({ ...l, i, topKm: s.groundM / 1000 + l.heightKm }))
    // A layer right at the aircraft would be fog across the whole window.
    .filter((l) => Math.abs(l.topKm - s.altM / 1000) > 0.35);
  // Farther layers first: from below the high one, from above the low one.
  const below = layers.filter((l) => l.topKm < s.altM / 1000);
  const above = layers.filter((l) => l.topKm > s.altM / 1000).reverse();
  for (const { i, topKm, tileKm, stretch, solid } of [...above, ...below]) {
    for (let y = 0; y < h; y++) {
      const d = layerDistance(s.depressionOf(y), s.altM / 1000, topKm);
      if (d > 480) continue;
      const haze = 1 - Math.exp(-d / 190);
      const fade = 1 - smoothstep(380, 480, d);
      const coverAt = (x: number) => {
        const at = s.place(Math.min(w - 1, x), d);
        const c = clouds.shares(at.lat, at.lon);
        // High cloud is stored half opaque; undo that to get the area it covers.
        return i === 0 ? 1 - c[0] : i === 1 ? 1 - c[1] / c[0] : clamp(2 * (1 - c[2] / c[1]), 0, 1);
      };
      // Cover changes slowly, so look it up at a few columns and fill in between.
      let from = coverAt(0);
      let to = from;
      for (let x = 0; x < w; x++) {
        if (x % STEP === 0) { from = x ? to : from; to = coverAt(x + STEP); }
        const o = y * w + x;
        if (depthKm[o] < d) continue;
        const at = s.place(x, d);
        const cover = from + ((to - from) * (x % STEP)) / STEP;
        if (cover < 0.02) continue;
        const u = ((at.lon * 85) / tileKm / stretch) * N;
        const v = ((at.lat * 111) / tileKm) * N;
        const n = sample(noise, u, v);
        const a = (1 - smoothstep(cover - 0.1, cover + 0.04, n)) * solid * fade;
        if (a <= 0.01) continue;
        // Thicker toward the middle of a cloud, so slightly brighter there.
        const tone = 0.86 + 0.14 * clamp((cover - n) / 0.35, 0, 1);
        const k = o * 4;
        for (let ch = 0; ch < 3; ch++) {
          const c = s.color[ch] * tone * (1 - haze) + s.horizon[ch] * haze;
          px[k + ch] += (c - px[k + ch]) * a;
        }
      }
    }
  }
}

function sample(v: Float32Array, x: number, y: number): number {
  const c = Math.floor(x);
  const r = Math.floor(y);
  const fx = x - c;
  const fy = y - r;
  const M = N - 1;
  const r0 = (r & M) * N;
  const r1 = ((r + 1) & M) * N;
  return (v[r0 + (c & M)] * (1 - fx) + v[r0 + ((c + 1) & M)] * fx) * (1 - fy) + (v[r1 + (c & M)] * (1 - fx) + v[r1 + ((c + 1) & M)] * fx) * fy;
}
