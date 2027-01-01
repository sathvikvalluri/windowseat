import { type Airport, type Side, type TrajectorySample, clamp } from "@/engine";
import { loadBuildingIndex, loadClouds, loadLandmarks, loadSatelliteIndex, loadTerrain } from "../client-data";
import { loadBoxes } from "./buildings";
import { type Camera, windowCamera } from "./camera";
import { ViewRenderer } from "./gl";
import { loadImage, readPixels } from "./images";
import { DetailTerrain } from "./terrain-tiles";

/** Draws the window views away from the page, so a slow picture never holds up the interface. */
export interface SceneRequest {
  kind: "scene";
  /** Month of the typical cloud to draw, or null for clear skies. */
  cloudMonth: number | null;
  airports: [Airport, Airport];
}
export type ViewId = Side | "large";
export interface ViewWanted {
  id: ViewId;
  side: Side;
  /** Degrees turned from straight out, positive to the right. */
  turn: number;
  /** In screen pixels. */
  width: number;
  height: number;
}
export interface FrameRequest {
  kind: "frame";
  frame: number;
  state: TrajectorySample;
  epochMs: number;
  /** More frames follow, so speed matters more than detail. */
  moving: boolean;
  views: ViewWanted[];
}
export interface Picture { id: ViewId; bitmap: ImageBitmap; camera: Camera; aspect: number }
export type ViewResponse =
  | { kind: "pictures"; frame: number; state: TrajectorySample; pictures: Picture[] }
  /** Scripts this worker runs on, sent once, for saving a flight offline. */
  | { kind: "files"; files: string[] }
  | { kind: "failed"; lost: boolean };

const post = (m: ViewResponse, transfer: Transferable[] = []) => self.postMessage(m, { transfer });
post({ kind: "files", files: [self.location.href, ...performance.getEntriesByType("resource").map((e) => e.name)] });

/** Time to draw one frame in while the flight moves. Pictures get smaller until they fit. */
const BUDGET_MS = 12;
const canvas = new OffscreenCanvas(1, 1);
let renderer: ViewRenderer | null = null;
try {
  renderer = new ViewRenderer(canvas, () => later(60));
  canvas.addEventListener("webglcontextlost", () => post({ kind: "failed", lost: true }));
} catch {
  post({ kind: "failed", lost: false });
}

let scene: SceneRequest | null = null;
let clouds: Awaited<ReturnType<typeof loadClouds>> | null = null;
let latest: FrameRequest | null = null;
let fresh = false;
let ready = false;
let scale = 0.7;
let timer: ReturnType<typeof setTimeout> | undefined;
let due = Infinity;

/** Draw again after a while, unless that is already to happen sooner. */
function later(ms: number) {
  const at = performance.now() + ms;
  if (at >= due) return;
  clearTimeout(timer);
  due = at;
  timer = setTimeout(() => { due = Infinity; draw(); }, ms);
}

function draw() {
  if (!renderer || !ready || !latest || !scene) return;
  const r = latest;
  const first = fresh;
  fresh = false;
  const [from, to] = scene.airports;
  const started = performance.now();
  // A picture that stays gets every pixel, right after a quick one that shows it has been asked for.
  const size = r.moving || first ? scale : 1;
  renderer.prepare(r.state, [from, to]);
  let fading = false;
  const pictures = r.views.map((v): Picture => {
    const width = Math.max(16, Math.round(v.width * size));
    const height = Math.max(16, Math.round(v.height * size));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const camera = windowCamera(v.side, r.state.headingDeg, v.id === "large");
    camera.yaw += v.turn;
    fading = renderer!.draw({
      state: r.state, camera, epochMs: r.epochMs, clouds, shapesLat: (from.lat + to.lat) / 2, width, height, playing: r.moving,
    }) || fading;
    renderer!.finish();
    return { id: v.id, bitmap: canvas.transferToImageBitmap(), camera, aspect: width / height };
  });
  const ms = performance.now() - started;
  if (size < 1 || ms < BUDGET_MS) scale = clamp(Math.round(scale * clamp(Math.sqrt(BUDGET_MS / ms), 0.6, 1.1) * 20) / 20, 0.3, 1);
  post({ kind: "pictures", frame: r.frame, state: r.state, pictures }, pictures.map((p) => p.bitmap));
  if (r.moving) return; // the next request is on its way
  if (size < 1) later(80);
  else if (fading) later(ms > 150 ? 400 : 16);
}

async function setScene(s: SceneRequest) {
  scene = s;
  const month = s.cloudMonth;
  const loaded = month === null ? null : await loadClouds(month).catch(() => null);
  if (scene !== s) return;
  clouds = loaded;
  later(0);
}

if (renderer) {
  const view = renderer;
  const colors = loadSatelliteIndex().then((index) => view.setSatellite(index, loadImage), () => {});
  loadLandmarks().then((all) => { view.setCities(all.filter((l) => l.category === "city")); later(60); }, () => {});
  loadBuildingIndex().then((cells) => { view.setBuildings(cells, loadBoxes); later(0); }, () => {});
  loadTerrain().then(async (grid) => {
    view.setTerrain(new DetailTerrain(grid, readPixels, (z, x, y) => { view.heightLoaded(z, x, y); later(120); }));
    await colors;
    ready = true;
    later(0);
  }, () => {});
}

self.onmessage = (e: MessageEvent<SceneRequest | FrameRequest>) => {
  if (e.data.kind === "scene") { void setScene(e.data); return; }
  latest = e.data;
  fresh = true;
  clearTimeout(timer);
  due = Infinity;
  later(0);
};
