import { type Airport, type Trajectory, estimateTrajectory, trajectoryFromFixes } from "@/engine";

/** [flights seen, spread in km or null, date of the path shown, flat fixes] */
export type TrackRow = [number, number | null, string, number[]];
export type TrackFile = Record<string, TrackRow>;

export interface RecordedRoute {
  /** How many flights between these airports were recorded. */
  flights: number;
  spreadKm: number | null;
  /** Day the representative flight was flown, YYYY-MM-DD. */
  date: string;
  fixes: { t: number; lat: number; lon: number; altM: number }[];
}

export function decodeTrack([flights, spreadKm, date, flat]: TrackRow): RecordedRoute {
  const fixes = [];
  for (let i = 0; i < flat.length; i += 4) {
    fixes.push({ t: flat[i] * 6, lat: flat[i + 1] / 100, lon: flat[i + 2] / 100, altM: flat[i + 3] * 10 });
  }
  return { flights, spreadKm, date, fixes };
}

/** Prefer a path that was really flown. Fall back to the great-circle estimate. */
export function planTrajectory(from: Airport, to: Airport, recorded: RecordedRoute | null): Trajectory {
  if (!recorded) return estimateTrajectory(from, to);
  // Three flights are the fewest that say anything about spread.
  return trajectoryFromFixes(recorded.fixes, recorded.flights >= 3 ? (recorded.spreadKm ?? undefined) : undefined);
}
