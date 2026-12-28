import {
  EARTH_RADIUS_KM, clamp, destination, distanceKm, initialBearing, norm360, smoothstep, toDeg, toRad,
} from "./geo";
import type { NearTerrain, TerrainGrid } from "./terrain";
import type { LandmarkPoint, LatLon, Side } from "./types";

/**
 * Light bends slightly around the Earth. Standard refraction is modeled by
 * enlarging the Earth's radius by 7/6, the usual value for visible light.
 */
const R_EFF_KM = (EARTH_RADIUS_KM * 7) / 6;

/** Clear-day distance over which contrast falls by 1/e, seen from cruise and from low level. */
const HAZE_KM_HIGH = 130;
const HAZE_KM_LOW = 45;

/** Below this angle the fuselage and the window sill hide the ground. */
export const MAX_DEPRESSION_DEG = 58;

export const horizonKm = (altM: number) => Math.sqrt(2 * R_EFF_KM * (Math.max(0, altM) / 1000));

/** How far the visible horizon lies below horizontal. */
export const horizonDipDeg = (altM: number) => toDeg(Math.sqrt((2 * Math.max(0, altM)) / 1000 / R_EFF_KM));

/** Angle below horizontal at which a target appears, allowing for Earth's curvature. */
export function depressionDeg(altM: number, targetElevM: number, km: number): number {
  const drop = (altM - targetElevM) / 1000 + (km * km) / (2 * R_EFF_KM);
  return toDeg(Math.atan2(drop, km));
}

export const sideOf = (relativeBearingDeg: number): Side =>
  norm360(relativeBearingDeg) < 180 ? "right" : "left";

/**
 * How comfortably a passenger can look in a direction: 1 straight out of the
 * window, fading to 0 within about 25 degrees of the nose or tail.
 */
export function windowFactor(relativeBearingDeg: number): number {
  const offAxis = Math.abs(toDeg(Math.asin(clamp(Math.abs(Math.sin(toRad(relativeBearingDeg))), 0, 1))));
  return smoothstep(22, 62, offAxis);
}

export interface Look {
  distanceKm: number;
  bearingDeg: number;
  relativeBearingDeg: number;
  depressionDeg: number;
  side: Side;
  /** 0 to 1: geometry, apparent size and haze, before daylight is considered. */
  quality: number;
}

/** Farthest distance at which the engine considers a target. */
export const maxRangeKm = (altM: number, targetElevM: number) =>
  Math.min(330, horizonKm(altM) + horizonKm(targetElevM));

/** Geometric view from aircraft to point, or null when it cannot be seen. */
export function lookAt(
  from: LatLon & { altM: number; headingDeg: number },
  target: LandmarkPoint,
  extentKm: number,
): Look | null {
  const km = distanceKm(from, target);
  if (km > maxRangeKm(from.altM, target.elevM)) return null;
  const heightAbove = from.altM - target.elevM;
  // Large features remain visible past the sill because their near edge is farther out.
  const sightKm = Math.max(km, 0.05);
  const dep = depressionDeg(from.altM, target.elevM, sightKm);
  const nearDep = depressionDeg(from.altM, target.elevM, sightKm + extentKm / 2);
  if (nearDep > MAX_DEPRESSION_DEG) return null;

  const bearing = initialBearing(from, target);
  const rel = norm360(bearing - from.headingDeg);
  const wf = windowFactor(rel);
  if (wf === 0) return null;

  // Apparent size: the larger of flat extent, foreshortened by the grazing angle, and relief.
  const slantKm = Math.hypot(km, heightAbove / 1000);
  const grazing = Math.max(0.05, Math.abs(Math.sin(toRad(dep))));
  const flatDeg = toDeg(Math.sqrt(extentKm * extentKm * grazing) / slantKm);
  const reliefDeg = toDeg((2.5 * target.reliefM) / 1000 / slantKm);
  const size = Math.max(flatDeg, reliefDeg);
  const sizeFactor = size / (size + 4);

  const haze = HAZE_KM_LOW + (HAZE_KM_HIGH - HAZE_KM_LOW) * clamp(from.altM / 9000, 0, 1);
  const hazeFactor = Math.exp(-slantKm / haze);
  const sill = 1 - 0.7 * smoothstep(40, MAX_DEPRESSION_DEG, dep);

  return {
    distanceKm: km,
    bearingDeg: bearing,
    relativeBearingDeg: rel,
    depressionDeg: dep,
    side: sideOf(rel),
    quality: wf * sizeFactor * hazeFactor * sill,
  };
}

/**
 * True when terrain clearly blocks the line of sight. Both grids store cell means, so narrow
 * ridges are understated and a "blocked" result is conservative. Near an airport the finer
 * patches are checked every 2 km; elsewhere the coarse grid is checked every 10 km. The end of
 * the line is skipped because the target sits on its own terrain.
 */
export function terrainBlocks(
  from: LatLon & { altM: number },
  target: LandmarkPoint,
  look: Look,
  terrain: TerrainGrid,
  near: NearTerrain[] = [],
): boolean {
  const km = look.distanceKm;
  // From well above all nearby terrain a steep line of sight cannot be blocked.
  if (look.depressionDeg > 12) return false;
  const slope = Math.tan(toRad(look.depressionDeg));
  const rayM = (d: number) => from.altM - slope * d * 1000 + ((d * d) / (2 * R_EFF_KM)) * 1000;
  const patch = near.find((n) => n.elevation(from.lat, from.lon) !== null);
  let start = 10;
  if (patch) {
    for (let d = 3; d < km - 6; d += 2) {
      if (rayM(d) > 8000) continue;
      const p = destination(from, look.bearingDeg, d);
      const ground = patch.elevation(p.lat, p.lon);
      if (ground === null) { start = Math.max(10, d); break; }
      if (ground > rayM(d) + 30) return true; // 30 m covers rounding in the stored heights
      start = d + 10;
    }
  }
  if (km < 25) return false;
  for (let d = start; d < km - 15; d += 10) {
    if (rayM(d) > 8000) continue;
    const p = destination(from, look.bearingDeg, d);
    if (terrain.elevation(p.lat, p.lon) > rayM(d)) return true;
  }
  return false;
}
