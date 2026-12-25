import { clamp, destination, distanceKm, greatCircle, initialBearing, norm180 } from "./geo";
import type { LatLon, Trajectory, TrajectorySample } from "./types";

/**
 * Typical airliner performance along the route. Speeds are tuned so that modeled flight
 * times match the medians of 35,361 recorded US flights to within 2% for sectors of 290
 * to 3,200 km. The low terminal speed absorbs the turns flown near airports.
 */
export const PROFILE = {
  climbKmAtFullCruise: 230,
  descentKmAtFullCruise: 280,
  fullCruiseAltM: 11_300,
  cruiseKmh: 830,
  terminalKmh: 180,
  sampleS: 60,
} as const;

interface Endpoint extends LatLon {
  elevationM?: number;
}

/** Short sectors never reach full cruise altitude. */
export function cruiseAltitudeM(distance: number): number {
  return clamp(3000 + distance * 12, 3000, PROFILE.fullCruiseAltM);
}

/**
 * Great-circle path with a trapezoidal altitude profile.
 *
 * Altitude eases out near the top of climb (rate falls with height). Ground speed
 * ramps from terminal to cruise speed with altitude, and time is the integral of
 * distance over that speed.
 */
export function estimateTrajectory(from: Endpoint, to: Endpoint): Trajectory {
  const total = distanceKm(from, to);
  if (total < 20) throw new RangeError("Airports are too close together to model a flight");

  const cruiseAltM = cruiseAltitudeM(total);
  const scale = cruiseAltM / PROFILE.fullCruiseAltM;
  const climb = Math.min(PROFILE.climbKmAtFullCruise * scale, total * 0.45);
  const descent = Math.min(PROFILE.descentKmAtFullCruise * scale, total * 0.5);
  const startAlt = from.elevationM ?? 0;
  const endAlt = to.elevationM ?? 0;

  const stateAt = (km: number) => {
    const up = clamp(km / climb, 0, 1);
    const down = clamp((total - km) / descent, 0, 1);
    const climbed = 1 - (1 - up) ** 1.5;
    const altM = Math.min(
      startAlt + (cruiseAltM - startAlt) * climbed,
      endAlt + (cruiseAltM - endAlt) * down,
    );
    const phase = Math.min(Math.sqrt(up), Math.sqrt(down));
    const top = PROFILE.terminalKmh + (PROFILE.cruiseKmh - PROFILE.terminalKmh) * (0.4 + 0.6 * scale);
    return { altM, kmh: PROFILE.terminalKmh + (top - PROFILE.terminalKmh) * phase };
  };

  const path = greatCircle(from, to);
  const at = (t: number, km: number): TrajectorySample => {
    const f = clamp(km / total, 0, 1);
    const p = path(f);
    // Local direction of travel: look a little ahead, or behind at the very end.
    const eps = Math.min(0.001, 1 / total);
    const headingDeg =
      f < 1 - eps ? initialBearing(p, path(f + eps)) : initialBearing(path(1 - eps), path(1));
    const { altM, kmh } = stateAt(km);
    return { ...p, t, altM, headingDeg, distanceKm: km, groundSpeedKmh: kmh };
  };

  const samples: TrajectorySample[] = [];
  const dt = 5;
  let km = 0;
  let t = 0;
  while (km < total) {
    if (t % PROFILE.sampleS === 0) samples.push(at(t, km));
    // Midpoint step keeps the integral accurate where speed changes quickly.
    const mid = km + (stateAt(km).kmh * dt) / 7200;
    const step = (stateAt(mid).kmh * dt) / 3600;
    if (km + step >= total) {
      t += (dt * (total - km)) / step;
      break;
    }
    km += step;
    t += dt;
  }
  samples.push(at(t, total));

  return {
    source: "estimated",
    samples,
    distanceKm: total,
    durationS: t,
    cruiseAltM,
    crossTrackSigmaKm: (time) => estimatedSigmaKm(total, clamp(time / t, 0, 1)),
  };
}

/**
 * Spread of real routes around the great circle, fitted to 35,361 airline flights
 * recorded over the contiguous US on three days in 2026 (pipeline/analyze_flights.py):
 * 68% of flights stay within this distance. Beyond 4,500 km, and outside the US, it is an
 * extrapolation.
 */
export function estimatedSigmaKm(total: number, fraction: number): number {
  return 4 + Math.min(220, 18 + total * 0.046) * Math.sin(Math.PI * clamp(fraction, 0, 1)) ** 0.65;
}

/**
 * Spread around a recorded typical path when too few flights were seen to measure
 * it for the pair itself. Interpolates the medians measured on busier pairs.
 */
export function recordedSigmaKm(total: number): number {
  const table = [[250, 4], [600, 5], [1150, 13], [2000, 34], [3400, 122]];
  if (total <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [d0, s0] = table[i - 1];
    const [d1, s1] = table[i];
    if (total <= d1) return s0 + ((s1 - s0) * (total - d0)) / (d1 - d0);
  }
  return 122;
}

/**
 * Build a trajectory from recorded positions (for example ADS-B). Positions are
 * resampled along great circles between fixes, so gaps are bridged, not guessed.
 */
export function trajectoryFromFixes(
  fixes: { t: number; lat: number; lon: number; altM: number }[],
  spreadKm?: number,
): Trajectory {
  const clean = fixes
    .filter((f) => [f.t, f.lat, f.lon, f.altM].every(Number.isFinite))
    .sort((a, b) => a.t - b.t)
    .filter((f, i, all) => i === 0 || f.t > all[i - 1].t);
  if (clean.length < 2) throw new RangeError("At least two distinct fixes are required");

  const t0 = clean[0].t;
  const cum = [0];
  for (let i = 1; i < clean.length; i++) cum.push(cum[i - 1] + distanceKm(clean[i - 1], clean[i]));
  const total = cum[cum.length - 1];
  const durationS = clean[clean.length - 1].t - t0;
  const samples: TrajectorySample[] = [];
  let i = 0;
  const times: number[] = [];
  for (let t = 0; t < durationS; t += PROFILE.sampleS) times.push(t);
  times.push(durationS);
  for (const t of times) {
    while (i < clean.length - 2 && clean[i + 1].t - t0 <= t) i++;
    const a = clean[i];
    const b = clean[i + 1];
    const f = (t + t0 - a.t) / (b.t - a.t);
    const leg = cum[i + 1] - cum[i];
    const p = greatCircle(a, b)(f);
    const headingDeg =
      leg < 0.05 ? (samples.at(-1)?.headingDeg ?? 0) : f < 0.99 ? initialBearing(p, b) : initialBearing(a, b);
    samples.push({
      ...p,
      t,
      altM: a.altM + (b.altM - a.altM) * f,
      headingDeg,
      distanceKm: cum[i] + leg * f,
      groundSpeedKmh: (leg / (b.t - a.t)) * 3600,
    });
  }
  return {
    source: "recorded",
    samples,
    distanceKm: total,
    durationS,
    cruiseAltM: Math.max(...samples.map((s) => s.altM)),
    // A past flight is still only a guide to a future one.
    crossTrackSigmaKm: (time) =>
      3 + (spreadKm ?? recordedSigmaKm(total)) * Math.sin(Math.PI * clamp(time / durationS, 0, 1)) ** 0.65,
  };
}

/** The same flight displaced sideways by k standard deviations. */
export function offsetTrajectory(tr: Trajectory, k: number): TrajectorySample[] {
  if (k === 0) return tr.samples;
  return tr.samples.map((s) => ({
    ...s,
    ...destination(s, s.headingDeg + 90, k * tr.crossTrackSigmaKm(s.t)),
  }));
}

/** Interpolated aircraft state at any time, for animation. */
export function sampleAt(tr: Trajectory, t: number): TrajectorySample {
  const { samples } = tr;
  const time = clamp(t, 0, tr.durationS);
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t <= time) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const f = b.t === a.t ? 0 : (time - a.t) / (b.t - a.t);
  const mix = (x: number, y: number) => x + (y - x) * f;
  return {
    ...greatCircle(a, b)(f),
    t: time,
    altM: mix(a.altM, b.altM),
    headingDeg: a.headingDeg + norm180(b.headingDeg - a.headingDeg) * f,
    distanceKm: mix(a.distanceKm, b.distanceKm),
    groundSpeedKmh: mix(a.groundSpeedKmh, b.groundSpeedKmh),
  };
}
