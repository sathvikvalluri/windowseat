import type { Sighting, TrajectorySample } from "@/engine";
import type { Player } from "../player";
import { type Camera, project } from "./camera";
import type { FrameRequest, Picture, SceneRequest, ViewId, ViewResponse, ViewWanted } from "./view.worker";

/** A landmark named in a picture: where its foot is, as shares of the width and height. */
export interface Label { id: number; name: string; x: number; y: number; km: number }

/** Landmarks that the engine says are in view at this moment and that fall inside the picture, most worthwhile first. */
export function labelsIn(sightings: Sighting[], state: TrajectorySample, camera: Camera, aspect: number): Label[] {
  const out: Label[] = [];
  for (const { landmark, window: w } of sightings) {
    if (state.t < w.startS - 20 || state.t > w.endS + 20) continue;
    const single = landmark.points.length === 1;
    const at = single ? landmark.points[0] : w.point;
    const near = single ? landmark.points[0] : landmark.points.reduce((a, b) =>
      (Math.hypot(a.lat - at.lat, a.lon - at.lon) <= Math.hypot(b.lat - at.lat, b.lon - at.lon) ? a : b));
    const p = project(camera, aspect, state, at, near.elevM);
    if (p) out.push({ id: landmark.id, name: landmark.name, ...p });
  }
  return out;
}

export interface Surface {
  side: "left" | "right";
  /** Size in screen pixels, or null while it is out of sight. */
  size(): [number, number] | null;
  turn(): number;
  show(picture: Picture, state: TrajectorySample): void;
}
export type PainterStatus = "ok" | "unsupported";

/**
 * Asks the worker for pictures as the flight moves and hands them to the windows on the page. At most one request is
 * on its way at a time, so a slow device shows fewer pictures instead of falling behind.
 */
export class ViewPainter {
  /** Scripts the worker runs on, for saving a flight offline. */
  files: string[] = [];
  private worker!: Worker;
  private readonly surfaces = new Map<ViewId, Surface>();
  private scene: SceneRequest | null = null;
  private departureMs = 0;
  private frame = 0;
  private busy = false;
  private again = false;
  private raf = 0;
  private restarts = 0;
  private smallDrawnAt = 0;
  private readonly unlisten: () => void;

  constructor(private readonly player: Player, private readonly status: (s: PainterStatus) => void) {
    this.start();
    this.unlisten = player.listen(() => this.request());
  }

  private start() {
    this.worker = new Worker(new URL("./view.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }: MessageEvent<ViewResponse>) => {
      if (data.kind === "files") this.files = data.files;
      else if (data.kind === "failed") this.failed(data.lost);
      else {
        for (const p of data.pictures) {
          const s = this.surfaces.get(p.id);
          if (s) s.show(p, data.state);
          else p.bitmap.close();
        }
        if (data.frame === this.frame) this.busy = false;
        if (this.again) this.request();
      }
    };
    if (this.scene) this.worker.postMessage(this.scene);
  }

  /** The graphics card can be taken away, for instance when a laptop sleeps. Start again a few times. */
  private failed(lost: boolean) {
    this.worker.terminate();
    if (!lost || this.restarts++ >= 3) { this.status("unsupported"); return; }
    setTimeout(() => { this.busy = false; this.start(); this.request(); }, 500);
  }

  setScene(scene: Omit<SceneRequest, "kind">, departureMs: number) {
    this.scene = { kind: "scene", ...scene };
    this.departureMs = departureMs;
    this.worker.postMessage(this.scene);
    this.request();
  }
  add(id: ViewId, surface: Surface) {
    this.surfaces.set(id, surface);
    this.request();
    return () => { if (this.surfaces.get(id) === surface) this.surfaces.delete(id); this.request(); };
  }

  /** Ask for new pictures on the next frame of the screen. */
  request() {
    if (this.busy) { this.again = true; return; }
    if (this.raf) return;
    this.again = false;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const state = this.player.state;
      if (!state || !this.scene) return;
      const views: ViewWanted[] = [];
      const now = performance.now();
      // With one window open large, the small ones follow at a slower pace.
      const small = !this.surfaces.has("large") || !this.player.moving || now - this.smallDrawnAt > 700;
      for (const [id, s] of this.surfaces) {
        const size = id === "large" || small ? s.size() : null;
        if (size) views.push({ id, side: s.side, turn: s.turn(), width: size[0], height: size[1] });
      }
      if (!views.length) return;
      if (small) this.smallDrawnAt = now;
      this.busy = true;
      this.worker.postMessage({
        kind: "frame", frame: ++this.frame, state, epochMs: this.departureMs + state.t * 1000, moving: this.player.moving, views,
      } satisfies FrameRequest);
    });
  }
  stop() { this.unlisten(); cancelAnimationFrame(this.raf); this.worker.terminate(); }
}
