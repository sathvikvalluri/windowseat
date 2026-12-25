import { clamp, norm360, toDeg, toRad } from "./geo";

export interface SunPosition {
  /** Degrees clockwise from true north. */
  azimuthDeg: number;
  /** Geometric elevation of the sun's center, without refraction. */
  elevationDeg: number;
}

/** Declination and Greenwich hour angle, from the NOAA solar equations (after Meeus). */
function solarCoordinates(epochMs: number) {
  const jd = epochMs / 86_400_000 + 2_440_587.5;
  const T = (jd - 2_451_545) / 36_525;
  const L0 = norm360(280.46646 + T * (36_000.76983 + T * 0.0003032));
  const M = toRad(357.52911 + T * (35_999.05029 - 0.0001537 * T));
  const C =
    Math.sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * M) * 0.000289;
  const omega = toRad(125.04 - 1934.136 * T);
  const lambda = toRad(L0 + C - 0.00569 - 0.00478 * Math.sin(omega));
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = toRad(eps0 + 0.00256 * Math.cos(omega));
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = toDeg(Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)));
  const gmst = norm360(
    280.46061837 + 360.98564736629 * (jd - 2_451_545) + T * T * (0.000387933 - T / 38_710_000),
  );
  return { decl, ghaDeg: norm360(gmst - ra) };
}

/**
 * Sun position for a place and instant. Input is a UTC instant and a longitude,
 * so time zones and the date line never enter the calculation.
 */
export function sunPosition(epochMs: number, lat: number, lon: number): SunPosition {
  const { decl, ghaDeg } = solarCoordinates(epochMs);
  const H = toRad(ghaDeg + lon);
  const phi = toRad(lat);
  const sinEl = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(H);
  const az = Math.atan2(
    -Math.cos(decl) * Math.sin(H),
    Math.sin(decl) * Math.cos(phi) - Math.cos(decl) * Math.cos(H) * Math.sin(phi),
  );
  return { azimuthDeg: norm360(toDeg(az)), elevationDeg: toDeg(Math.asin(clamp(sinEl, -1, 1))) };
}
