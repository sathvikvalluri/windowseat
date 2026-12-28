import { type Airport, type Preference, type Recommendation, recommend } from "@/engine";
import { loadLandmarks, loadNearTerrain, loadRunways, loadTerrain } from "./client-data";
import { decodeRunways } from "./decode";
import { type KnownRunways, type RecordedRoute, planTrajectory } from "./tracks";

export interface EngineRequest {
  id: number;
  from: Airport;
  to: Airport;
  recorded: RecordedRoute | null;
  known: KnownRunways;
  departureMs: number;
  preferences: Preference[];
}
export type EngineResponse =
  | { id: number; ok: true; result: Recommendation; ms: number }
  | { id: number; ok: false; error: string };

// Start loading before the first request. A failure is retried, and reported, by the request itself.
loadLandmarks().catch(() => {});
loadTerrain().catch(() => {});
loadRunways().catch(() => {});

self.onmessage = async (e: MessageEvent<EngineRequest>) => {
  const { id, from, to, recorded, known, departureMs, preferences } = e.data;
  try {
    // Runways and nearby terrain refine the answer. Without them there is still one.
    const [landmarks, terrain, nearTerrain, runways] = await Promise.all([
      loadLandmarks(), loadTerrain(), loadNearTerrain([from.iata, to.iata]).catch(() => []), loadRunways().catch(() => ({})),
    ]);
    const t = performance.now();
    const result = recommend({
      trajectory: planTrajectory(from, to, recorded, known), departureMs, landmarks, terrain, nearTerrain, preferences,
      runways: {
        departure: known.departureDeg === undefined ? decodeRunways(runways, from.iata) : undefined,
        arrival: known.arrivalDeg === undefined ? decodeRunways(runways, to.iata) : undefined,
      },
    });
    self.postMessage({ id, ok: true, result, ms: performance.now() - t } satisfies EngineResponse);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies EngineResponse);
  }
};
