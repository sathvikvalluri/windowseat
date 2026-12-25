import { type Airport, type Preference, type Recommendation, estimateTrajectory, recommend } from "@/engine";
import { loadLandmarks, loadTerrain } from "./client-data";

export interface EngineRequest {
  id: number;
  from: Airport;
  to: Airport;
  departureMs: number;
  preferences: Preference[];
}
export type EngineResponse =
  | { id: number; ok: true; result: Recommendation; ms: number }
  | { id: number; ok: false; error: string };

self.onmessage = async (e: MessageEvent<EngineRequest>) => {
  const { id, from, to, departureMs, preferences } = e.data;
  try {
    const [landmarks, terrain] = await Promise.all([loadLandmarks(), loadTerrain()]);
    const t = performance.now();
    const result = recommend({
      trajectory: estimateTrajectory(from, to), departureMs, landmarks, terrain, preferences,
    });
    self.postMessage({ id, ok: true, result, ms: performance.now() - t } satisfies EngineResponse);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies EngineResponse);
  }
};
