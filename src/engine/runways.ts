import { destination, distanceKm, initialBearing, norm180, norm360 } from "./geo";
import { sampleAt, trajectoryFromFixes } from "./trajectory";
import type { LatLon, RunwayDirection, Trajectory, TrajectorySample } from "./types";

/** Typical shape of the path close to an airport. Shrinks for short sectors. */
const TERMINAL = { joinKm: 45, joinShare: 0.3, climbOutKm: 8, finalKm: 16, turnRadiusKm: 5 } as const;
/** A path that already starts within this angle of the runway is left alone. */
const ALIGNED_DEG = 25;

type Fix = LatLon & { t: number; altM: number };

/** Straight along a runway, then a steady turn toward a point farther out. Null if it cannot get there. */
function leave(airport: LatLon, headingDeg: number, straightKm: number, radiusKm: number, join: LatLon): LatLon[] | null {
  const step = 0.5;
  const maxTurn = (step / radiusKm) * (180 / Math.PI);
  const out: LatLon[] = [{ lat: airport.lat, lon: airport.lon }];
  let p = out[0];
  let heading = headingDeg;
  const limit = 4 * distanceKm(airport, join) + 40;
  for (let km = 0; km < limit; km += step) {
    if (distanceKm(p, join) < step * 1.5) return [...out, { lat: join.lat, lon: join.lon }];
    if (km >= straightKm) {
      const off = norm180(initialBearing(p, join) - heading);
      heading = norm360(heading + Math.max(-maxTurn, Math.min(maxTurn, off)));
    }
    p = destination(p, heading, step);
    out.push(p);
  }
  return null;
}

/** State at a distance along the path. */
function atDistance(samples: TrajectorySample[], km: number): { t: number; altM: number } {
  let i = 1;
  while (i < samples.length - 1 && samples[i].distanceKm < km) i++;
  const a = samples[i - 1];
  const b = samples[i];
  const f = b.distanceKm > a.distanceKm ? Math.min(1, Math.max(0, (km - a.distanceKm) / (b.distanceKm - a.distanceKm))) : 0;
  return { t: a.t + (b.t - a.t) * f, altM: a.altM + (b.altM - a.altM) * f };
}

const along = (points: LatLon[]) => {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + distanceKm(points[i - 1], points[i]));
  return cum;
};

/**
 * The same flight taking off or landing in a given runway direction. Only the part near each
 * airport changes: a straight climb-out or final approach, one turn, and a join with the original
 * route. Altitude and speed keep their profile along the new path.
 */
export function withRunways(tr: Trajectory, departureDeg: number | null, arrivalDeg: number | null): Trajectory {
  const { samples } = tr;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const joinKm = Math.min(TERMINAL.joinKm, tr.distanceKm * TERMINAL.joinShare);
  const scale = joinKm / TERMINAL.joinKm;
  const radius = TERMINAL.turnRadiusKm * scale;
  const probe = 6 * scale;

  const place = (km: number) => sampleAt(tr, atDistance(samples, km).t);
  const outbound = initialBearing(first, place(probe));
  const inbound = initialBearing(place(tr.distanceKm - probe), last);

  let head: Fix[] = [];
  let tail: Fix[] = [];
  let from = 0;
  let to = tr.distanceKm;
  let shift = 0;

  if (departureDeg !== null && Math.abs(norm180(outbound - departureDeg)) > ALIGNED_DEG) {
    const path = leave(first, departureDeg, TERMINAL.climbOutKm * scale, radius, place(joinKm));
    if (path) {
      const cum = along(path);
      const stretch = cum[cum.length - 1] / joinKm;
      head = path.map((p, i) => {
        const was = atDistance(samples, cum[i] / stretch);
        return { lat: p.lat, lon: p.lon, t: was.t * stretch, altM: was.altM };
      });
      from = joinKm;
      shift = head[head.length - 1].t - atDistance(samples, joinKm).t;
    }
  }
  if (arrivalDeg !== null && Math.abs(norm180(inbound - arrivalDeg)) > ALIGNED_DEG) {
    const out = leave(last, arrivalDeg + 180, TERMINAL.finalKm * scale, radius, place(tr.distanceKm - joinKm));
    if (out) {
      const path = out.reverse();
      const cum = along(path);
      const stretch = cum[cum.length - 1] / joinKm;
      const start = atDistance(samples, tr.distanceKm - joinKm).t;
      tail = path.map((p, i) => {
        const was = atDistance(samples, tr.distanceKm - joinKm + cum[i] / stretch);
        return { lat: p.lat, lon: p.lon, t: start + shift + (was.t - start) * stretch, altM: was.altM };
      });
      to = tr.distanceKm - joinKm;
    }
  }
  if (!head.length && !tail.length) return tr;

  const middle = samples
    .filter((s) => (from === 0 || s.distanceKm > from) && (to === tr.distanceKm || s.distanceKm < to))
    .map((s) => ({ lat: s.lat, lon: s.lon, altM: s.altM, t: s.t + shift }));
  const made = trajectoryFromFixes([...head, ...middle, ...tail]);
  return {
    ...made,
    source: tr.source,
    cruiseAltM: tr.cruiseAltM,
    crossTrackSigmaKm: (t) => tr.crossTrackSigmaKm((t / made.durationS) * tr.durationS),
  };
}

const share = (r: RunwayDirection, kind: "departure" | "arrival") => (kind === "departure" ? r.departureShare : r.arrivalShare);

/** Up to two directions worth testing, most used first. Rarely used ones are dropped where use was measured. */
export function likelyDirections(all: RunwayDirection[], kind: "departure" | "arrival"): RunwayDirection[] {
  return [...all]
    .filter((r) => (share(r, kind) ?? 1) >= 0.1)
    .sort((a, b) => (share(b, kind) ?? 0) - (share(a, kind) ?? 0))
    .slice(0, 2);
}

/** True when the first direction is measured to be used at least 70% of the time. */
export function hasFavorite([a, b]: RunwayDirection[], kind: "departure" | "arrival"): boolean {
  const [x, y] = [a && share(a, kind), b && share(b, kind)];
  return typeof x === "number" && typeof y === "number" && x / (x + y) >= 0.7;
}
