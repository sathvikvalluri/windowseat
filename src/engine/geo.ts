import type { LatLon } from "./types";

export const EARTH_RADIUS_KM = 6371.0088;
const RAD = Math.PI / 180;

export const toRad = (deg: number) => deg * RAD;
export const toDeg = (rad: number) => rad / RAD;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const norm360 = (deg: number) => ((deg % 360) + 360) % 360;
/** Wrap to [-180, 180). */
export const norm180 = (deg: number) => norm360(deg + 180) - 180;

export function smoothstep(lo: number, hi: number, v: number): number {
  const x = clamp((v - lo) / (hi - lo), 0, 1);
  return x * x * (3 - 2 * x);
}

/** Haversine distance: stable for the short distances the engine mostly deals in. */
export function distanceKm(a: LatLon, b: LatLon): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function initialBearing(a: LatLon, b: LatLon): number {
  const p1 = toRad(a.lat);
  const p2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  return norm360(
    toDeg(
      Math.atan2(
        Math.sin(dLon) * Math.cos(p2),
        Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dLon),
      ),
    ),
  );
}

export function destination(from: LatLon, bearingDeg: number, km: number): LatLon {
  const d = km / EARTH_RADIUS_KM;
  const b = toRad(bearingDeg);
  const p1 = toRad(from.lat);
  const sinLat = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b);
  const lat = Math.asin(clamp(sinLat, -1, 1));
  const lon =
    toRad(from.lon) +
    Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * sinLat);
  return { lat: toDeg(lat), lon: norm180(toDeg(lon)) };
}

type Vec3 = [number, number, number];

const toVec = (p: LatLon): Vec3 => {
  const lat = toRad(p.lat);
  const lon = toRad(p.lon);
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
};

/**
 * Great-circle interpolation between unit vectors. Working in 3D means the poles
 * and the date line need no special handling.
 */
export function greatCircle(a: LatLon, b: LatLon): (fraction: number) => LatLon {
  const va = toVec(a);
  const vb = toVec(b);
  const omega = distanceKm(a, b) / EARTH_RADIUS_KM;
  const s = Math.sin(omega);
  if (s < 1e-9) return () => ({ ...a });
  return (f) => {
    const ka = Math.sin((1 - f) * omega) / s;
    const kb = Math.sin(f * omega) / s;
    const x = ka * va[0] + kb * vb[0];
    const y = ka * va[1] + kb * vb[1];
    const z = ka * va[2] + kb * vb[2];
    return { lat: toDeg(Math.atan2(z, Math.hypot(x, y))), lon: toDeg(Math.atan2(y, x)) };
  };
}
