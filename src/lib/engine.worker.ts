import { type Airport, type Preference, type Recommendation, recommend } from "@/engine";
import { loadLandmarks, loadTerrain } from "./client-data";
import { type RecordedRoute, planTrajectory } from "./tracks";

export interface EngineRequest {
  id: number;
  from: Airport;
  to: Airport;
  recorded: RecordedRoute | null;
  departureMs: number;
  preferences: Preference[];
}
export type EngineResponse =
  | { id: number; ok: true; result: Recommendation; ms: number }
  | { id: number; ok: false; error: string };

// Start loading before the first request. A failure is retried, and reported, by the request itself.
loadLandmarks().catch(() => {});
loadTerrain().catch(() => {});

self.onmessage = async (e: MessageEvent<EngineRequest>) => {
  const { id, from, to, recorded, departureMs, preferences } = e.data;
  try {
    const [landmarks, terrain] = await Promise.all([loadLandmarks(), loadTerrain()]);
    const t = performance.now();
    const result = recommend({
      trajectory: planTrajectory(from, to, recorded), departureMs, landmarks, terrain, preferences,
    });
    self.postMessage({ id, ok: true, result, ms: performance.now() - t } satisfies EngineResponse);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies EngineResponse);
  }
};
