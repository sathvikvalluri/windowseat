import { type LatLon, type Side, EARTH_RADIUS_KM, distanceKm, initialBearing, norm180, toDeg, toRad } from "@/engine";

/** Light bends with the air, as if the Earth were a little larger. The same value as in the engine. */
export const BEND_KM = (2 * EARTH_RADIUS_KM * 7) / 6;

/** What one picture shows. Angles in degrees. */
export interface Camera {
  /** Direction of view from true north. */
  yaw: number;
  /** Negative looks down. */
  pitch: number;
  /** From top to bottom. */
  fov: number;
}

/** Looking straight out of the window, a little down, turned by a number of degrees toward the nose or tail. */
export function windowCamera(side: Side, headingDeg: number, wide = false): Camera {
  return { yaw: headingDeg + (side === "right" ? 90 : -90), pitch: wide ? -9 : -11, fov: wide ? 50 : 58 };
}

export type Vec3 = [number, number, number];
/** Directions to the right, up and into the picture, as east, north and up. */
export function axes(c: Camera): { right: Vec3; up: Vec3; into: Vec3 } {
  const [sy, cy, sp, cp] = [Math.sin(toRad(c.yaw)), Math.cos(toRad(c.yaw)), Math.sin(toRad(c.pitch)), Math.cos(toRad(c.pitch))];
  return { right: [cy, -sy, 0], up: [-sy * sp, -cy * sp, cp], into: [sy * cp, cy * cp, sp] };
}

/** Where a place appears, as shares of the width and height, or null when it is outside the picture. */
export function project(c: Camera, aspect: number, from: LatLon & { altM: number }, to: LatLon, elevM: number): { x: number; y: number; km: number } | null {
  const km = distanceKm(from, to);
  const turn = norm180(initialBearing(from, to) - c.yaw);
  if (Math.abs(turn) > 89) return null;
  const az = toRad(c.yaw + turn);
  const p: Vec3 = [km * Math.sin(az), km * Math.cos(az), (elevM - from.altM) / 1000 - (km * km) / BEND_KM];
  const dot = (a: Vec3) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
  const { right, up, into } = axes(c);
  const z = dot(into);
  if (z <= 0) return null;
  const t = Math.tan(toRad(c.fov / 2));
  const x = 0.5 + dot(right) / z / t / aspect / 2;
  const y = 0.5 - dot(up) / z / t / 2;
  return x < 0 || x > 1 || y < 0 || y > 1 ? null : { x, y, km };
}

/** Half the width of the picture, in degrees of turn. */
export const halfWidthDeg = (c: Camera, aspect: number) => toDeg(Math.atan(Math.tan(toRad(c.fov / 2)) * aspect));
