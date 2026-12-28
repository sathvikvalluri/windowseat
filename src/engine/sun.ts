import { clamp, norm360, toDeg, toRad } from "./geo";

export interface SunPosition {
  /** Degrees clockwise from true north. */
  azimuthDeg: number;
  /** Geometric elevation of the sun's center, without refraction. */
  elevationDeg: number;
}

/** Direction of a body as seen from the center of the Earth, in Earth-fixed axes. */
export type SkyVector = readonly [number, number, number];

const siderealDeg = (jd: number, T: number) =>
  norm360(280.46061837 + 360.98564736629 * (jd - 2_451_545) + T * T * (0.000387933 - T / 38_710_000));

const earthFixed = (declRad: number, ghaDeg: number): SkyVector => [
  Math.cos(declRad) * Math.cos(toRad(-ghaDeg)), Math.cos(declRad) * Math.sin(toRad(-ghaDeg)), Math.sin(declRad),
];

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
  return { decl, ghaDeg: norm360(siderealDeg(jd, T) - ra), lambda };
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

export function sunVector(epochMs: number): SkyVector {
  const { decl, ghaDeg } = solarCoordinates(epochMs);
  return earthFixed(decl, ghaDeg);
}

/** Height of a distant body above the horizontal plane at a place given as a unit vector. */
export const elevationFrom = (body: SkyVector, x: number, y: number, z: number) =>
  toDeg(Math.asin(clamp(body[0] * x + body[1] * y + body[2] * z, -1, 1)));

/**
 * Moon direction and lit fraction, from the largest terms of the lunar theory in Meeus.
 * Good to about half a degree, which is plenty for deciding whether it lights the ground.
 */
export function moon(epochMs: number): { vector: SkyVector; litFraction: number } {
  const jd = epochMs / 86_400_000 + 2_440_587.5;
  const T = (jd - 2_451_545) / 36_525;
  const L = 218.3164 + 481_267.8812 * T;
  const D = toRad(297.8502 + 445_267.1114 * T);
  const M = toRad(357.5291 + 35_999.0503 * T);
  const Mm = toRad(134.9634 + 477_198.8675 * T);
  const F = toRad(93.2721 + 483_202.0175 * T);
  const lon = toRad(
    L + 6.289 * Math.sin(Mm) + 1.274 * Math.sin(2 * D - Mm) + 0.658 * Math.sin(2 * D) + 0.214 * Math.sin(2 * Mm)
      - 0.185 * Math.sin(M) - 0.114 * Math.sin(2 * F) + 0.059 * Math.sin(2 * D - 2 * Mm)
      + 0.057 * Math.sin(2 * D - M - Mm) + 0.053 * Math.sin(2 * D + Mm) + 0.046 * Math.sin(2 * D - M),
  );
  const lat = toRad(
    5.128 * Math.sin(F) + 0.281 * Math.sin(Mm + F) + 0.278 * Math.sin(Mm - F) + 0.173 * Math.sin(2 * D - F)
      + 0.055 * Math.sin(2 * D - Mm + F) + 0.046 * Math.sin(2 * D - Mm - F),
  );
  const eps = toRad(23.4393 - 0.013 * T);
  const decl = Math.asin(Math.sin(lat) * Math.cos(eps) + Math.cos(lat) * Math.sin(eps) * Math.sin(lon));
  const ra = toDeg(Math.atan2(Math.sin(lon) * Math.cos(eps) - Math.tan(lat) * Math.sin(eps), Math.cos(lon)));
  // The lit fraction follows from the angle between the moon and the sun.
  const cosElongation = Math.cos(lat) * Math.cos(lon - solarCoordinates(epochMs).lambda);
  return { vector: earthFixed(decl, norm360(siderealDeg(jd, T) - ra)), litFraction: (1 - cosElongation) / 2 };
}
