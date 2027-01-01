import { type Airport, type LatLon, type Trajectory, distanceKm, norm180, estimateTrajectory, trajectoryFromFixes, withRunways } from "@/engine";

/** [flights seen, spread in km or null, date of the path shown, flat fixes, longest time out of reach of receivers in minutes] */
export type TrackRow = [number, number | null, string, number[], number?];
export type TrackFile = Record<string, TrackRow>;

export interface RecordedRoute {
  /** How many flights between these airports were recorded. */
  flights: number;
  spreadKm: number | null;
  /** Day the representative flight was flown, YYYY-MM-DD. */
  date: string;
  /** Longest time in minutes for which nobody heard the aircraft. The path is straight there. */
  gapMin: number;
  /** Set when the path was borrowed from a flight between airports near these, or from the way back. */
  borrowed?: { from: string; to: string };
  fixes: { t: number; lat: number; lon: number; altM: number }[];
}

export function decodeTrack([flights, spreadKm, date, flat, gapMin = 0]: TrackRow): RecordedRoute {
  const fixes = [];
  for (let i = 0; i < flat.length; i += 4) {
    fixes.push({ t: flat[i] * 6, lat: flat[i + 1] / 100, lon: flat[i + 2] / 100, altM: flat[i + 3] * 10 });
  }
  return { flights, spreadKm, date, gapMin, fixes };
}

/**
 * Where no flight between two airports was recorded, one between airports close to them, or the one coming back, is a
 * better guess than the shortest path. Its ends are moved to the right airports, and its middle hardly changes.
 */
export function borrowRoute(route: RecordedRoute, pair: { from: string; to: string }, back: boolean, from: LatLon, to: LatLon): RecordedRoute {
  let fixes = route.fixes;
  if (back) {
    const end = fixes[fixes.length - 1].t;
    fixes = fixes.map((f) => ({ ...f, t: end - f.t })).reverse();
  }
  const [a, b] = [fixes[0], fixes[fixes.length - 1]];
  const off = (x: LatLon, y: LatLon) => [x.lat - y.lat, norm180(x.lon - y.lon)];
  const [da, db] = [off(from, a), off(to, b)];
  // The move fades out over the first and last 200 km.
  const moved = fixes.map((f) => {
    const wa = Math.max(0, 1 - distanceKm(a, f) / 200);
    const wb = Math.max(0, 1 - distanceKm(b, f) / 200);
    return { ...f, lat: f.lat + da[0] * wa + db[0] * wb, lon: norm180(f.lon + da[1] * wa + db[1] * wb) };
  });
  return { ...route, fixes: moved, borrowed: pair };
}

/** Runway headings the traveler has told us, in true degrees. */
export interface KnownRunways {
  departureDeg?: number;
  arrivalDeg?: number;
}

/** Prefer a path that was really flown. Fall back to the great-circle estimate. */
export function planTrajectory(from: Airport, to: Airport, recorded: RecordedRoute | null, known: KnownRunways = {}): Trajectory {
  const route = recorded
    // Three flights are the fewest that say anything about spread.
    ? trajectoryFromFixes(recorded.fixes, recorded.flights >= 3 && !recorded.borrowed ? (recorded.spreadKm ?? undefined) : undefined)
    : estimateTrajectory(from, to);
  return withRunways(route, known.departureDeg ?? null, known.arrivalDeg ?? null);
}
