import { type Airport, type Preference, type Recommendation, recommend } from "@/engine";
import { loadClouds, loadLandmarks, loadNearTerrain, loadRunways, loadTerrain } from "./client-data";
import { decodeRunways } from "./decode";
import { type KnownRunways, type RecordedRoute, planTrajectory } from "./tracks";

export interface EngineRequest {
  id: number;
  from: Airport;
  to: Airport;
  recorded: RecordedRoute | null;
  known: KnownRunways;
  departureMs: number;
  /** Month of departure, 1 to 12, for typical cloud. */
  month: number;
  preferences: Preference[];
}
export type EngineResponse =
  | { id: number; ok: true; result: Recommendation; ms: number; files: string[] }
  | { id: number; ok: false; error: string };

// Start loading before the first request. A failure is retried, and reported, by the request itself.
loadLandmarks().catch(() => {});
loadTerrain().catch(() => {});
loadRunways().catch(() => {});

self.onmessage = async (e: MessageEvent<EngineRequest>) => {
  const { id, from, to, recorded, known, departureMs, month, preferences } = e.data;
  try {
    // Runways, nearby terrain and typical cloud refine the answer. Without them there is still one.
    const [landmarks, terrain, nearTerrain, runways, clouds] = await Promise.all([
      loadLandmarks(), loadTerrain(), loadNearTerrain([from.iata, to.iata]).catch(() => []), loadRunways().catch(() => ({})),
      loadClouds(month).catch(() => undefined),
    ]);
    const t = performance.now();
    const result = recommend({
      trajectory: planTrajectory(from, to, recorded, known), departureMs, landmarks, terrain, nearTerrain, preferences, clouds,
      runways: {
        departure: known.departureDeg === undefined ? decodeRunways(runways, from.iata) : undefined,
        arrival: known.arrivalDeg === undefined ? decodeRunways(runways, to.iata) : undefined,
      },
    });
    // Scripts loaded here do not show up in the page's own list, and offline saving needs them.
    const files = [self.location.href, ...performance.getEntriesByType("resource").map((r) => r.name)];
    self.postMessage({ id, ok: true, result, ms: performance.now() - t, files } satisfies EngineResponse);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies EngineResponse);
  }
};
