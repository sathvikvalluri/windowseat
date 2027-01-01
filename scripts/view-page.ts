/** The browser half of render-views.ts. */
import type { CloudNormals, TrajectorySample } from "@/engine";
import { loadClouds, loadLandmarks, loadSatelliteIndex, loadTerrain } from "@/lib/client-data";
import { loadBoxes } from "@/lib/view/buildings";
import { windowCamera } from "@/lib/view/camera";
import { ViewRenderer } from "@/lib/view/gl";
import { loadImage, readPixels } from "@/lib/view/images";
import { DetailTerrain } from "@/lib/view/terrain-tiles";

const canvas = document.createElement("canvas");
let last = 0;
const renderer = new ViewRenderer(canvas, () => { last = performance.now(); });
const ready = (async () => {
  renderer.setTerrain(new DetailTerrain(await loadTerrain(), readPixels, (z, x, y) => { renderer.heightLoaded(z, x, y); last = performance.now(); }));
  renderer.setSatellite(await loadSatelliteIndex(), loadImage);
  renderer.setCities((await loadLandmarks()).filter((l) => l.category === "city"));
  const cells = await fetch("/data/buildings/index.json").then((r) => (r.ok ? r.json() : []), () => []);
  renderer.setBuildings(cells, loadBoxes);
})();

export interface Shot {
  state: TrajectorySample; side: "left" | "right"; epochMs: number; month: number | null; shapesLat: number; width: number; height: number;
  airports: { iata: string; lat: number; lon: number }[]; wide?: boolean; turn?: number; frames?: number;
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
Object.assign(window, {
  async shoot(s: Shot) {
    await ready;
    const clouds: CloudNormals | null = s.month === null ? null : await loadClouds(s.month);
    const camera = windowCamera(s.side, s.state.headingDeg, s.wide);
    camera.yaw += s.turn ?? 0;
    const picture = { state: s.state, camera, epochMs: s.epochMs, clouds, shapesLat: s.shapesLat, width: s.width, height: s.height, playing: false };
    canvas.width = s.width;
    canvas.height = s.height;
    last = performance.now();
    renderer.prepare(s.state, s.airports);
    const gl = canvas.getContext("webgl2")!;
    const draw = () => { const more = renderer.draw(picture); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); return more; };
    draw();
    last = performance.now();
    // Let tiles arrive, then draw until they have faded in.
    for (const limit = last + 15_000; performance.now() < limit && performance.now() - last < 900;) await pause(100);
    while (draw()) await pause(300);
    const t = performance.now();
    const n = s.frames ?? 1;
    for (let i = 0; i < n; i++) draw();
    return { url: canvas.toDataURL("image/png"), ms: (performance.now() - t) / n, error: gl.getError() };
  },
});
