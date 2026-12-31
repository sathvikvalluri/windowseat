import {
  type CloudNormals, type Landmark, type Side, EARTH_RADIUS_KM, clamp, depressionDeg, destination, distanceKm,
  horizonDipDeg, horizonKm, initialBearing, norm180, smoothstep, sunPosition, toDeg, toRad,
} from "@/engine";
import { type RGB, Atmosphere, develop } from "./atmosphere";
import { BEND, layerDistance, patterns, sample } from "./cloud-field";

/** What the picture is drawn from. */
export interface Ground {
  /** Height in meters. Longitude must already be within [-180, 180]. */
  elevation(lat: number, lon: number): number;
  isWater(lat: number, lon: number): boolean;
  /** Write the display color of the ground at a place, for a pixel that covers this many km. False when unknown. */
  color(lat: number, lon: number, pixelKm: number, out: RGB): boolean;
}

export interface Scene {
  side: Side;
  lat: number;
  lon: number;
  altM: number;
  headingDeg: number;
  epochMs: number;
  /** Typical cloud, or null for clear skies. */
  clouds: CloudNormals | null;
  cities: Landmark[];
  /** Latitude at which invented shapes have their true size. Keep it for a whole flight, so they stay in place. */
  shapesLat: number;
}

/** Degrees shown across, above the level line, and in total from top to bottom. */
const FOV_X = 54;
const TOP_DEG = 25;
/** Width divided by height. */
export const ASPECT = 0.72;

const LAND: [number, RGB][] = [
  [0, [88, 116, 78]], [400, [128, 138, 92]], [1200, [158, 146, 106]], [2200, [138, 120, 98]],
  [3200, [168, 158, 146]], [4200, [244, 246, 248]],
];
/** Stand-in ground color where there is no satellite image. */
function landColor(elev: number, lat: number, out: RGB) {
  const e = elev + Math.max(0, Math.abs(lat) - 45) * 70; // the snow line drops toward the poles
  let i = 1;
  while (i < LAND.length - 1 && e > LAND[i][0]) i++;
  const [[e0, a], [e1, b]] = [LAND[i - 1], LAND[i]];
  const t = clamp((e - e0) / (e1 - e0), 0, 1);
  for (let k = 0; k < 3; k++) out[k] = a[k] + (b[k] - a[k]) * t;
}

/** Display value of a satellite pixel to the share of light it reflects. Undoes the curve in build_satellite.py. */
const ALBEDO = Float32Array.from({ length: 256 }, (_, v) => {
  const x = (v / 255) ** 1.7;
  return x / (1 - 0.25 * x) / 3;
});
const reflect = (v: number) => ALBEDO[v | 0] + (ALBEDO[Math.min(255, (v | 0) + 1)] - ALBEDO[v | 0]) * (v % 1);

/** Low cloud: height of the base above the ground, greatest thickness, and pattern width, in km. */
const LOW = { base: 1.3, thick: 1.3, tile: 56, dense: 9 } as const;
const MID = { base: 4.3, thick: 0.55, tile: 74, dense: 3.2 } as const;
const HIGH = { base: 9.2, tile: 260 } as const;
const FAR_CLOUD_KM = 330;

/** The view from one window, as RGBA bytes. Everything it needs is passed in, so the same input gives the same picture. */
export function renderView(scene: Scene, ground: Ground, width: number): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } {
  const W = width;
  const H = Math.round(width / ASPECT);
  const deg = FOV_X / W;
  const altM = Math.max(60, scene.altM, ground.elevation(scene.lat, norm180(scene.lon)) + 25);
  const altKm = altM / 1000;
  const sun = sunPosition(scene.epochMs, scene.lat, scene.lon);
  const axis = scene.headingDeg + (scene.side === "right" ? 90 : -90);
  const dip = horizonDipDeg(altM);
  const air = new Atmosphere(altKm, sun.elevationDeg);
  const light = new Float32Array(W * H * 3);
  const depth = new Float32Array(W * H).fill(Infinity);
  const depOf = (row: number) => (row + 0.5) * deg - TOP_DEG;
  const rowOf = (dep: number) => (dep + TOP_DEG) / deg - 0.5;

  // Unit vectors: cos(d) * here + sin(d) * direction walks along a great circle.
  const [sinLat, cosLat] = [Math.sin(toRad(scene.lat)), Math.cos(toRad(scene.lat))];
  const [sinLon, cosLon] = [Math.sin(toRad(scene.lon)), Math.cos(toRad(scene.lon))];
  const dirs = new Float64Array(W * 3);
  const sunMu = new Float32Array(W); // cosine of the compass angle between a column and the sun
  for (let x = 0; x < W; x++) {
    const az = toRad(axis + (x + 0.5 - W / 2) * deg);
    const n = Math.cos(az);
    const e = Math.sin(az);
    dirs[x * 3] = -n * sinLat * cosLon - e * sinLon;
    dirs[x * 3 + 1] = -n * sinLat * sinLon + e * cosLon;
    dirs[x * 3 + 2] = n * cosLat;
    sunMu[x] = Math.cos(az - toRad(sun.azimuthDeg));
  }
  let lat = 0;
  let lon = 0;
  /** Set lat and lon to the place a distance away in the direction of a column. */
  const go = (x: number, km: number) => {
    const c = Math.cos(km / EARTH_RADIUS_KM);
    const s = Math.sin(km / EARTH_RADIUS_KM);
    lon = toDeg(Math.atan2(c * cosLat * sinLon + s * dirs[x * 3 + 1], c * cosLat * cosLon + s * dirs[x * 3]));
    lat = toDeg(Math.asin(clamp(c * sinLat + s * dirs[x * 3 + 2], -1, 1)));
  };
  // Positions for the invented shapes, in km on a flat map. They bend very little along a sight line, so points
  // are worked out every 5 km and blended between, which is much faster than going through latitude each time.
  const NODE = 5;
  const NODES = 102;
  const mapKm = EARTH_RADIUS_KM * Math.max(0.2, Math.cos(toRad(scene.shapesLat)));
  const nodes = new Float64Array(W * NODES * 2);
  for (let x = 0; x < W; x++) {
    for (let i = 0; i < NODES; i++) {
      go(x, i * NODE);
      nodes[(x * NODES + i) * 2] = toRad(scene.lon + norm180(lon - scene.lon)) * mapKm;
      nodes[(x * NODES + i) * 2 + 1] = Math.asinh(Math.tan(toRad(clamp(lat, -88, 88)))) * mapKm;
    }
  }
  let mapE = 0;
  let mapN = 0;
  /** Set mapE and mapN to the place a distance away in the direction of a column. */
  const goFlat = (x: number, km: number) => {
    const at = Math.min(NODES - 1.001, km / NODE);
    const i = (x * NODES + (at | 0)) * 2;
    const t = at % 1;
    mapE = nodes[i] + (nodes[i + 2] - nodes[i]) * t;
    mapN = nodes[i + 1] + (nodes[i + 3] - nodes[i + 1]) * t;
  };
  const [sunUp, sunFlat] = [Math.sin(toRad(sun.elevationDeg)), Math.cos(toRad(sun.elevationDeg))];
  const muOf = (x: number, dep: number) => -Math.sin(toRad(dep)) * sunUp + Math.cos(toRad(dep)) * sunFlat * sunMu[x];

  // 1. Find the ground. Each column marches outward and fills upward to the highest angle seen so far.
  const far = Math.min(430, horizonKm(altM) + 150);
  const steps: number[] = [];
  const grow = 1 + 3.6 / W;
  for (let d = Math.max(0.05, altKm / Math.tan(toRad(depOf(H))) / 1.6 - 1.5); d < far; d *= grow) steps.push(d);
  steps.push(far);
  for (let x = 0; x < W; x++) {
    let filled = H; // rows from here down are done
    let before = H + 1;
    let beforeKm = steps[0];
    for (const d of steps) {
      go(x, d);
      const row = rowOf(depressionDeg(altM, ground.elevation(lat, lon), d));
      if (row < filled) {
        const top = Math.max(0, Math.ceil(row));
        // Each row gets its own distance, so near ground is not drawn in bands.
        const from = Math.max(before, filled);
        for (let y = top; y < filled; y++) depth[y * W + x] = beforeKm + (d - beforeKm) * clamp((from - y) / Math.max(1e-6, from - row), 0, 1);
        filled = Math.min(filled, top);
        if (filled <= 0) break;
      }
      before = row;
      beforeKm = d;
    }
  }

  // 2. Color sky and ground.
  const through: RGB = [0, 0, 0];
  const glow: RGB = [0, 0, 0];
  const color: RGB = [0, 0, 0];
  const { heaped, streaks } = patterns();
  const groundKm = ground.elevation(scene.lat, norm180(scene.lon)) / 1000;
  const shadowReach = sunUp > 0.05 ? (LOW.base + 0.4) / Math.max(0.12, sunUp) : 0;
  const [sunE, sunN] = [sunFlat * Math.sin(toRad(sun.azimuthDeg)), sunFlat * Math.cos(toRad(sun.azimuthDeg))];
  const cover = scene.clouds ? coverGrid(scene.clouds, (x, km) => { go(x, km); return { lat, lon }; }, W) : null;

  for (let y = 0; y < H; y++) {
    const dep = depOf(y);
    const skyRow = -dep;
    for (let x = 0; x < W; x++) {
      const o = y * W + x;
      const d = depth[o];
      const mu = muOf(x, dep);
      air.air(mu, glow);
      if (d === Infinity) {
        air.throughSky(Math.max(skyRow, -dip), through);
        for (let k = 0; k < 3; k++) light[o * 3 + k] = glow[k] * (1 - through[k]);
        // The sun itself, with a soft edge.
        const off = toDeg(Math.acos(clamp(mu, -1, 1)));
        if (off < 7) {
          const disc = 14 * (1 - smoothstep(0.25, 0.5, off)) + 0.9 * Math.exp(-off * 1.1);
          for (let k = 0; k < 3; k++) light[o * 3 + k] += disc * through[k] * (sun.elevationDeg > -dip - 1 ? 1 : 0) * [1, 0.92, 0.78][k];
        }
        continue;
      }
      go(x, d);
      const [pLat, pLon] = [lat, lon];
      const elev = ground.elevation(pLat, pLon);
      const across = d * toRad(deg);
      const pixelKm = Math.sqrt(across * (across / Math.max(0.04, Math.sin(toRad(Math.max(1, dep))))));
      const known = ground.color(pLat, pLon, pixelKm, color);
      let water: number;
      if (known) water = smoothstep(1.45, 2.1, color[2] / Math.max(1, color[0])) * smoothstep(0.95, 1.12, color[2] / Math.max(1, color[1]));
      else {
        water = elev < 4 && ground.isWater(pLat, pLon) ? 1 : 0;
        landColor(elev, pLat, color);
      }

      // Slope of the ground, from the heights just north and east of the point.
      const reach = Math.max(0.12, pixelKm * 1.2);
      const dLat = reach / 111.2;
      const dLon = reach / (111.2 * Math.max(0.1, Math.cos(toRad(pLat))));
      const north = (ground.elevation(pLat + dLat, pLon) - elev) / (reach * 1000);
      const eastLon = pLon + dLon > 180 ? pLon + dLon - 360 : pLon + dLon;
      const east = (ground.elevation(pLat, eastLon) - elev) / (reach * 1000);
      // The satellite images already hold some shading, so slopes count for a little less than they are.
      const s = known ? 0.8 : 1;
      const facing = clamp((sunUp - s * east * sunE - s * north * sunN) / Math.sqrt(1 + s * s * (east * east + north * north)), 0, 1);

      // Detail finer than the images, so near ground is not a smear. Invented, and faint.
      goFlat(x, d);
      const [kmE, kmN] = [mapE, mapN];
      const fine = known ? 1 - smoothstep(0.02, 0.16, pixelKm) : 0;
      const veryFine = 1 - smoothstep(0.004, 0.03, pixelKm);
      const grain = 1 + 0.5 * fine * (sample(heaped, kmE / 4.1, kmN / 4.1) - 0.5) + 0.34 * veryFine * (sample(heaped, kmE / 1.1, kmN / 1.1) - 0.5)
        + 0.5 * (1 - smoothstep(0.002, 0.012, pixelKm)) * (sample(heaped, kmN / 0.31, kmE / 0.31) - 0.5);

      let shade = 1;
      if (cover && shadowReach) {
        const n = sample(heaped, (kmE + shadowReach * sunE) / LOW.tile, (kmN + shadowReach * sunN) / LOW.tile);
        const c = cover(0, x, d);
        shade = 1 - 0.62 * (1 - smoothstep(c - 0.05, c + 0.03, n));
      }
      air.through(d, elev / 1000, through);
      const gray = (reflect(color[0]) + reflect(color[1]) + reflect(color[2])) / 3;
      for (let k = 0; k < 3; k++) {
        const base = Math.max(0, gray + (reflect(color[k]) - gray) * 1.02) * grain * 1.25;
        let v = (base * (air.sun[k] * facing * shade + air.sky[k])) / 0.62;
        if (water > 0) {
          // Water mirrors the sky at low angles and the sun where the angle is right.
          const graze = (1 - Math.sin(toRad(clamp(dep, 0.5, 90)))) ** 5;
          const ripple = 0.86 + 0.28 * sample(heaped, kmE / 5, kmN / 2.2);
          const glint = Math.exp(-((dep - sun.elevationDeg) ** 2) / 260 - (1 - sunMu[x]) * 16) * smoothstep(0, 5, sun.elevationDeg);
          const deep = base * 0.55 * (air.sun[k] * Math.max(0, sunUp) * shade + air.sky[k]) / 0.62;
          const sea = deep + (0.03 + 0.6 * graze) * air.sky[k] * 2.2 * ripple + glint * air.sun[k] * 0.35 * ripple * shade;
          v += (sea - v) * water;
        }
        light[o * 3 + k] = v * through[k] + glow[k] * (1 - through[k]);
      }
    }
  }

  if (sun.elevationDeg < -3) cityLights();
  if (cover) {
    const above = altKm > groundKm + MID.base;
    // Farther layers first.
    if (altKm > groundKm + HIGH.base) { if (above) { heap(LOW, 0); heap(MID, 1); } veil(); }
    else if (above) { veil(); heap(LOW, 0); heap(MID, 1); }
    else { veil(); heap(MID, 1); heap(LOW, 0); }
  }

  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    data[i] = develop(light[j] * air.exposure);
    data[i + 1] = develop(light[j + 1] * air.exposure);
    data[i + 2] = develop(light[j + 2] * air.exposure);
    data[i + 3] = 255;
  }
  return { width: W, height: H, data };

  /** Thin high cloud, drawn as one sheet. */
  function veil() {
    const height = groundKm + HIGH.base;
    if (Math.abs(height - altKm) < 0.3) return;
    for (let y = 0; y < H; y++) {
      const dep = depOf(y);
      const d = layerDistance(dep, altKm, height);
      if (d > FAR_CLOUD_KM * 1.5) continue;
      const fade = 1 - smoothstep(FAR_CLOUD_KM * 0.8, FAR_CLOUD_KM * 1.5, d);
      for (let x = 0; x < W; x++) {
        const o = y * W + x;
        if (depth[o] < d) continue;
        const c = cover!(2, x, d);
        if (c < 0.02) continue;
        goFlat(x, d);
        const n = sample(streaks, mapE / HIGH.tile, mapN / HIGH.tile);
        const wisps = sample(streaks, mapE / 47, mapN / 47);
        // The sheet is thin, so it hides more the longer the way through it.
        const a = (1 - Math.exp(-(0.3 - 0.26 * wisps) / Math.max(0.12, Math.sin(toRad(Math.abs(dep)))))) * 0.8 * fade * smoothstep(0, 0.5, (c + 0.08 - n) / Math.max(0.15, c));
        if (a < 0.004) continue;
        air.through(d, height, through);
        air.air(muOf(x, dep), glow);
        for (let k = 0; k < 3; k++) {
          const lit = 0.3 * air.sun[k] * (0.6 + 0.4 * Math.max(0, sunMu[x])) + 1.05 * air.sky[k];
          light[o * 3 + k] += (lit * through[k] + glow[k] * (1 - through[k]) - light[o * 3 + k]) * a;
        }
      }
    }
  }

  /** Rounded shapes that vary in all three directions: slices of the pattern taken at unrelated places, blended by height. */
  function lump(e: number, n: number, h: number, tile: number, slice: number): number {
    const at = h / slice;
    const i = Math.floor(at);
    const t = at - i;
    const under = sample(heaped, e / tile + i * 0.3819, n / tile + i * 0.7236);
    return under + (sample(heaped, e / tile + (i + 1) * 0.3819, n / tile + (i + 1) * 0.7236) - under) * t;
  }

  /** Height of the cloud top above its base at a place. The finest shapes also change with height, for ragged sides. */
  function cloudTop(layer: { thick: number; tile: number }, c: number, e: number, n: number, h: number): number {
    const s = sample(heaped, e / layer.tile, n / layer.tile);
    if (s > c + 0.06) return 0;
    const lumps = lump(e, n, h, layer.tile * 0.23, 0.22) - 0.5 + 0.5 * (lump(e, n, h, layer.tile * 0.067, 0.09) - 0.5);
    const room = c - s - lumps * 0.12 * Math.min(1, 3 * (1 - c) + 0.15);
    if (room <= 0) return 0;
    // Wide clouds grow tall, small ones stay flat.
    return layer.thick * Math.min(1, 0.1 + 1.5 * room ** 0.75) * (1 - 0.35 * lumps);
  }

  /** How far below the cloud top a point on a sight line is. Zero or less is clear air. Sets mapE and mapN to it. */
  function inside(layer: { thick: number; tile: number }, base: number, c: number, x: number, slope: number, km: number): number {
    const h = altKm - km * slope + (km * km) / BEND;
    if (h < base) return 0;
    goFlat(x, km);
    return base + cloudTop(layer, c, mapE, mapN, h) - h;
  }

  /** Clouds with depth: a sight line collects cloud step by step between the base and the tops. */
  function heap(layer: { base: number; thick: number; tile: number; dense: number }, which: 0 | 1) {
    const base = groundKm + layer.base;
    const top = base + layer.thick;
    const count = Math.max(8, Math.round(W / (which ? 18 : 9)));
    // Nearer cloud needs finer steps.
    const paces = Float64Array.from({ length: count + 1 }, (_, i) => (i / count) ** 1.6);
    for (let y = 0; y < H; y++) {
      const dep = depOf(y);
      const slope = Math.tan(toRad(dep));
      const toTop = layerDistance(dep, altKm, top);
      const toBase = layerDistance(dep, altKm, base);
      let from: number;
      let to: number;
      if (altKm > top) [from, to] = [toTop, toBase === Infinity ? toTop + 80 : toBase];
      else if (altKm < base) [from, to] = [toBase, toTop];
      else [from, to] = [0, Math.min(toTop, toBase)];
      // Leave some clear air in front of the window, or a flight through cloud would show nothing at all.
      from = Math.max(from, 2.5);
      to = Math.min(to, from + 70, FAR_CLOUD_KM);
      if (!(to > from)) continue;
      for (let x = 0; x < W; x++) {
        const o = y * W + x;
        const end = Math.min(to, depth[o]);
        if (end <= from) continue;
        const c = cover!(which, x, from);
        if (c < 0.03) continue;
        let clear = 1;
        let bright = 0;
        let ambient = 0;
        let where = 0;
        // Find where the sight line first enters cloud, exactly, then collect cloud in short steps from there.
        let out = from;
        let d = -1;
        for (let i = 0; i <= count; i++) {
          const t = from + (end - from) * paces[i];
          if (inside(layer, base, c, x, slope, t) > 0) { d = t; break; }
          out = t;
        }
        if (d < 0) continue;
        if (d > from) {
          for (let i = 0; i < 5; i++) {
            const half = (out + d) / 2;
            if (inside(layer, base, c, x, slope, half) > 0) d = half; else out = half;
          }
        }
        const small = Math.max(0.03, Math.min(0.3, d * 0.004));
        for (let stride = small; clear > 0.03 && d < end; d += stride, stride *= 1.25) {
          const in_ = inside(layer, base, c, x, slope, d);
          if (in_ <= 0) continue;
          const h = altKm - d * slope + (d * d) / BEND;
          const a = 1 - Math.exp(-Math.min(1, in_ / 0.16) * Math.min(1, (h - base) / 0.12 + 0.08) * layer.dense * stride);
          // How much cloud lies toward the sun decides how bright this bit is.
          const e = mapE;
          const n = mapN;
          let over = 0;
          for (let reach = 0.18; reach < 0.6; reach += 0.37) {
            const higher = h + reach * Math.max(0.12, sunUp);
            over += Math.max(0, base + cloudTop(layer, c, e + reach * sunE, n + reach * sunN, higher) - higher);
          }
          const shadow = Math.exp(-2.4 * over);
          bright += clear * a * (0.1 + 0.9 * shadow);
          ambient += clear * a * (0.3 + 0.7 * clamp((h - base) / layer.thick * 1.5, 0, 1));
          where += clear * a * d;
          clear *= 1 - a;
        }
        const a = 1 - clear;
        if (a < 0.004) continue;
        const km = where / a;
        const fade = 1 - smoothstep(FAR_CLOUD_KM * 0.7, FAR_CLOUD_KM, km);
        air.through(km, (base + top) / 2, through);
        air.air(muOf(x, dep), glow);
        for (let k = 0; k < 3; k++) {
          const lit = 0.31 * air.sun[k] * (0.35 + 0.65 * smoothstep(-0.05, 0.4, sunUp)) * (bright / a) + 1.0 * air.sky[k] * (ambient / a);
          const seen = lit * through[k] + glow[k] * (1 - through[k]);
          light[o * 3 + k] += (seen - light[o * 3 + k]) * a * fade;
        }
      }
    }
  }

  /**
   * Lights scattered over each city's footprint, denser toward the center. The pattern is illustrative;
   * the position and size of the city are real.
   */
  function cityLights() {
    const dark = 1 - smoothstep(-9, -3, sun.elevationDeg);
    const range = horizonKm(altM);
    for (const city of scene.cities) {
      const p = city.points[0];
      if (Math.abs(p.lat - scene.lat) > 4) continue;
      const km = distanceKm(scene, p);
      if (km > range) continue;
      const off = norm180(initialBearing(scene, p) - axis);
      if (Math.abs(off) > FOV_X && km > 40) continue;
      const n = Math.round(clamp(city.extentKm * 40, 150, 1600));
      for (let i = 0; i < n; i++) {
        const u = Math.abs((Math.sin((i + 1) * 12.9898 + city.id * 78.233) * 43758.5453) % 1);
        const q = destination(p, i * 137.508, (city.extentKm / 1.6) * u ** 1.2);
        const d = distanceKm(scene, q);
        const x = Math.floor(W / 2 + norm180(initialBearing(scene, q) - axis) / deg);
        const y = Math.floor(rowOf(depressionDeg(altM, p.elevM, d)));
        if (x < 0 || x >= W || y < 0 || y >= H || depth[y * W + x] < d * 0.96 - 1) continue;
        const power = dark * clamp(14 / d, 0.06, 0.7) * (0.4 + u) * (W / 432);
        air.through(d, p.elevM / 1000, through);
        const o = (y * W + x) * 3;
        light[o] += power * through[0];
        light[o + 1] += power * through[1] * (0.62 + (i % 5) * 0.05);
        light[o + 2] += power * through[2] * (0.28 + (i % 7) * 0.06);
      }
    }
  }
}


/** Share of sky covered by a layer, looked up on a coarse grid of columns and distances and blended between. */
function coverGrid(clouds: CloudNormals, place: (x: number, km: number) => { lat: number; lon: number }, W: number) {
  const COLS = 6;
  const ROWS = 14;
  const reach = (r: number) => 440 * (r / (ROWS - 1)) ** 2;
  const grid = new Float32Array(3 * ROWS * COLS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const p = place(Math.min(W - 1, Math.round((c / (COLS - 1)) * (W - 1))), reach(r));
      const s = clouds.shares(p.lat, p.lon);
      const i = r * COLS + c;
      grid[i] = 1 - s[0];
      grid[ROWS * COLS + i] = 1 - s[1] / s[0];
      // High cloud is stored half opaque; undo that to get the area it covers.
      grid[2 * ROWS * COLS + i] = clamp(2 * (1 - s[2] / s[1]), 0, 1);
    }
  }
  return (layer: 0 | 1 | 2, x: number, km: number): number => {
    const r = clamp(Math.sqrt(km / 440) * (ROWS - 1), 0, ROWS - 1.001);
    const c = clamp((x / (W - 1)) * (COLS - 1), 0, COLS - 1.001);
    const [r0, c0] = [r | 0, c | 0];
    const [fr, fc] = [r - r0, c - c0];
    const i = layer * ROWS * COLS + r0 * COLS + c0;
    return (grid[i] * (1 - fc) + grid[i + 1] * fc) * (1 - fr) + (grid[i + COLS] * (1 - fc) + grid[i + COLS + 1] * fc) * fr;
  };
}
