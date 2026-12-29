"use client";
import { useEffect, useRef, useState } from "react";
import {
  type CloudNormals, type Landmark, type Side, type TrajectorySample, EARTH_RADIUS_KM, clamp, depressionDeg, destination,
  distanceKm, horizonDipDeg, horizonKm, initialBearing, norm180, smoothstep, sunPosition, toDeg, toRad,
} from "@/engine";
import { drawClouds } from "@/lib/cloud-view";
import type { DetailTerrain } from "@/lib/detail-terrain";
import type { Satellite } from "@/lib/satellite";

const W = 216;
const H = 300;
const FOV_X = 64;
const TOP_DEG = 16;
const DEG_PER_PX = FOV_X / W;

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];

/** Sky color at the zenith and at the horizon, by sun elevation. */
const SKY: [number, RGB, RGB][] = [
  [-14, [7, 12, 24], [12, 22, 38]],
  [-7, [18, 32, 66], [92, 78, 98]],
  [-1, [48, 82, 134], [236, 158, 98]],
  [6, [58, 118, 178], [232, 216, 190]],
  [20, [40, 104, 172], [196, 220, 234]],
];
const LAND: [number, RGB][] = [
  [0, [88, 116, 78]], [400, [128, 138, 92]], [1200, [158, 146, 106]], [2200, [138, 120, 98]],
  [3200, [168, 158, 146]], [4200, [244, 246, 248]],
];

function sky(el: number): [RGB, RGB] {
  if (el <= SKY[0][0]) return [SKY[0][1], SKY[0][2]];
  for (let i = 1; i < SKY.length; i++) {
    if (el <= SKY[i][0]) {
      const t = (el - SKY[i - 1][0]) / (SKY[i][0] - SKY[i - 1][0]);
      return [mix(SKY[i - 1][1], SKY[i][1], t), mix(SKY[i - 1][2], SKY[i][2], t)];
    }
  }
  const last = SKY[SKY.length - 1];
  return [last[1], last[2]];
}

function land(elev: number, lat: number): RGB {
  // The snow line drops toward the poles.
  const e = elev + Math.max(0, Math.abs(lat) - 45) * 70;
  for (let i = 1; i < LAND.length; i++) {
    if (e <= LAND[i][0]) return mix(LAND[i - 1][1], LAND[i][1], (e - LAND[i - 1][0]) / (LAND[i][0] - LAND[i - 1][0]));
  }
  return LAND[LAND.length - 1][1];
}

interface Props {
  side: Side;
  state: TrajectorySample;
  epochMs: number;
  terrain: DetailTerrain | null;
  /** Ground colors. Without them, colors follow elevation. */
  satellite: Satellite | null;
  /** Typical cloud to draw, or null for clear skies. */
  clouds: CloudNormals | null;
  /** City lights to draw after dark. */
  cities: Landmark[];
}

/**
 * The view from one window: satellite colors laid over the elevation grid. For each column a ray
 * marches outward and fills upward to the highest terrain angle seen so far.
 */
export function WindowView({ side, state, epochMs, terrain, satellite, clouds, cities }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const lastDraw = useRef(0);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    let timer = 0;
    const redraw = () => { clearTimeout(timer); timer = window.setTimeout(() => setLoads((n) => n + 1), 120); };
    const offs = [terrain?.onLoad(redraw), satellite?.onLoad(redraw)];
    return () => { offs.forEach((off) => off?.()); clearTimeout(timer); };
  }, [terrain, satellite]);

  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    terrain?.request(state.lat, state.lon, 170);
    satellite?.request(state, 240);
    // About ten frames a second is enough here and leaves time for the map.
    const wait = Math.max(0, 90 - (performance.now() - lastDraw.current));
    const timer = setTimeout(() => { lastDraw.current = performance.now(); draw(ctx); }, wait);
    return () => clearTimeout(timer);

    function draw(ctx: CanvasRenderingContext2D) {
    const img = ctx.createImageData(W, H);
    const px = img.data;
    const depthKm = new Float32Array(W * H).fill(Infinity);
    const photo: RGB = [0, 0, 0];
    const altM = Math.max(120, state.altM);
    const axis = state.headingDeg + (side === "right" ? 90 : -90);
    const sun = sunPosition(epochMs, state.lat, state.lon);
    const [zenith, horizon] = sky(sun.elevationDeg);
    const light = 0.1 + 0.9 * smoothstep(-8, 8, sun.elevationDeg);
    const lightFrom = sun.elevationDeg > 0 ? sun.azimuthDeg : 315;
    const dip = horizonDipDeg(altM);
    const yOf = (depDeg: number) => (TOP_DEG + depDeg) / DEG_PER_PX;
    const put = (x: number, y: number, c: RGB) => {
      const i = (y * W + x) * 4;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    };

    const yHorizon = yOf(dip);
    for (let y = 0; y < H; y++) {
      const c = mix(horizon, zenith, Math.pow(clamp((yHorizon - y) / yHorizon, 0, 1), 0.75));
      for (let x = 0; x < W; x++) put(x, y, c);
    }

    // March along great circles as unit vectors: cos(d) * here + sin(d) * direction.
    const far = Math.min(420, horizonKm(altM) + 130);
    const [sinLat, cosLat] = [Math.sin(toRad(state.lat)), Math.cos(toRad(state.lat))];
    const [sinLon, cosLon] = [Math.sin(toRad(state.lon)), Math.cos(toRad(state.lon))];
    const heading = (deg: number): [number, number, number] => {
      const n = Math.cos(toRad(deg));
      const e = Math.sin(toRad(deg));
      return [-n * sinLat * cosLon - e * sinLon, -n * sinLat * sinLon + e * cosLon, n * cosLat];
    };
    const toward = heading(lightFrom);
    const steps: { d: number; cos: number; sin: number; haze: number; reach: number }[] = [];
    for (let d = altM / 3700; d < far; d *= 1.022) {
      const a = d / EARTH_RADIUS_KM;
      steps.push({ d, cos: Math.cos(a), sin: Math.sin(a), haze: 1 - Math.exp(-d / 170), reach: Math.max(0.6, d * 0.012) });
    }
    const latOf = (z: number) => toDeg(Math.asin(clamp(z, -1, 1)));
    const lonOf = (x: number, y: number) => toDeg(Math.atan2(y, x));

    for (let col = 0; col < W; col++) {
      const dir = heading(axis + (col - W / 2) * DEG_PER_PX);
      let filled = H;
      for (const { d, cos, sin, haze, reach } of steps) {
        if (filled <= 0) break;
        const x = cos * cosLat * cosLon + sin * dir[0];
        const y = cos * cosLat * sinLon + sin * dir[1];
        const z = cos * sinLat + sin * dir[2];
        const lat = latOf(z);
        const lon = lonOf(x, y);
        const elev = terrain ? terrain.elevation(lat, lon) : 0;
        const row = Math.floor(yOf(depressionDeg(altM, elev, d)));
        if (row >= filled) continue;
        const water = terrain ? elev < 4 && terrain.isWater(lat, lon) : true;
        let shade = light;
        if (!water && terrain) {
          // Compare with the ground toward the light: rising ground there means shadow.
          const r = reach / EARTH_RADIUS_KM;
          const lit = terrain.elevation(latOf(z + r * toward[2]), lonOf(x + r * toward[0], y + r * toward[1]));
          shade *= clamp(1 - (lit - elev) / (reach * 420), 0.45, 1.28);
        }
        let c: RGB = water ? [30, 72, 100] : land(elev, lat);
        if (satellite?.color(lat, lon, photo)) {
          c = photo;
          // The images already hold some shadow, so add only half as much.
          if (!water) shade = light + (shade - light) * 0.5;
        }
        c = [Math.min(255, c[0] * shade), Math.min(255, c[1] * shade), Math.min(255, c[2] * shade)];
        c = mix(c, horizon, haze);
        const top = Math.max(0, row);
        for (let yy = top; yy < filled; yy++) { put(col, yy, c); depthKm[yy * W + col] = d; }
        filled = top;
      }
    }
    if (clouds) {
      const dirs = Array.from({ length: W }, (_, col) => heading(axis + (col - W / 2) * DEG_PER_PX));
      const lit = 0.12 + 0.88 * smoothstep(-6, 10, sun.elevationDeg);
      drawClouds({
        width: W, height: H, px, depthKm, altM,
        groundM: terrain ? terrain.elevation(state.lat, norm180(state.lon)) : 0,
        depressionOf: (row) => row * DEG_PER_PX - TOP_DEG,
        place: (col, km) => {
          const cos = Math.cos(km / EARTH_RADIUS_KM);
          const sin = Math.sin(km / EARTH_RADIUS_KM);
          const [dx, dy, dz] = dirs[col];
          return { lat: latOf(cos * sinLat + sin * dz), lon: lonOf(cos * cosLat * cosLon + sin * dx, cos * cosLat * sinLon + sin * dy) };
        },
        color: mix([250 * lit, 251 * lit, 253 * lit], horizon, 0.12), horizon,
      }, clouds);
    }
    ctx.putImageData(img, 0, 0);

    const project = (bearing: number, dep: number): [number, number] => [
      W / 2 + norm180(bearing - axis) / DEG_PER_PX, yOf(dep),
    ];
    if (sun.elevationDeg > -dip - 0.8 && sun.elevationDeg < TOP_DEG + 4) {
      const [x, y] = project(sun.azimuthDeg, -sun.elevationDeg);
      if (x > -40 && x < W + 40) {
        const g = ctx.createRadialGradient(x, y, 0, x, y, 40);
        g.addColorStop(0, "rgba(255,248,225,1)");
        g.addColorStop(0.09, "rgba(255,240,200,.95)");
        g.addColorStop(0.2, "rgba(255,214,150,.4)");
        g.addColorStop(1, "rgba(255,200,130,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }
    }
    if (sun.elevationDeg < -4) {
      const range = horizonKm(altM);
      for (const city of cities) {
        const p = city.points[0];
        if (Math.abs(p.lat - state.lat) > 4) continue;
        const km = distanceKm(state, p);
        if (km > range) continue;
        const [cx] = project(initialBearing(state, p), 0);
        if (cx < -W || cx > 2 * W) continue;
        // Scatter lights over the city's footprint, denser toward the center. The
        // pattern is illustrative; the position and size of the city are real.
        const n = Math.round(clamp(city.extentKm * 9, 40, 320));
        for (let k = 0; k < n; k++) {
          const u = (Math.sin((k + 1) * 12.9898 + city.id * 78.233) * 43758.5453) % 1;
          const q = destination(p, k * 137.508, (city.extentKm / 1.6) * Math.abs(u) ** 1.2);
          const d = distanceKm(state, q);
          const [x, y] = project(initialBearing(state, q), depressionDeg(altM, p.elevM, d));
          if (x < 0 || x > W || y < 0 || y > H) continue;
          const size = clamp(70 / d, 0.8, 2.4);
          ctx.fillStyle = `rgba(255,${200 + (k % 5) * 9},${130 + (k % 7) * 12},${0.3 + 0.65 * Math.exp(-d / 110)})`;
          ctx.fillRect(x, y, size, size);
        }
      }
    }
    }
  }, [side, state, epochMs, terrain, satellite, clouds, cities, loads]);

  return (
    <div className="porthole">
      <canvas ref={ref} width={W} height={H} role="img" aria-label={`Simulated view from the ${side} side${clouds ? ", with typical clouds" : ""}`} />
    </div>
  );
}
