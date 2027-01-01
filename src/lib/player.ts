import { type Trajectory, type TrajectorySample, norm180, sampleAt, toDeg, toRad } from "@/engine";

/** Flight seconds per second. */
export const SPEEDS = [
  { id: "slow", label: "Slow", rate: 15 }, { id: "normal", label: "Normal", rate: 40 },
  { id: "fast", label: "Fast", rate: 120 }, { id: "fastest", label: "Fastest", rate: 400 },
] as const;
export type Speed = (typeof SPEEDS)[number]["id"];

/** A jump longer than this cuts instead of flying there. */
const GLIDE_S = 900;

/** The flight at a moment, with turns rounded off: recorded paths are straight lines between points. */
export function smoothAt(tr: Trajectory, t: number): TrajectorySample {
  const now = sampleAt(tr, t);
  let [e, n] = [0, 0];
  for (let i = -3; i <= 3; i++) {
    const h = toRad(sampleAt(tr, t + i * 8).headingDeg);
    const w = 4 - Math.abs(i);
    e += w * Math.sin(h);
    n += w * Math.cos(h);
  }
  return { ...now, headingDeg: now.headingDeg + norm180(toDeg(Math.atan2(e, n)) - now.headingDeg) };
}

/** Speed of playback against height: near the ground everything passes closer, so time runs slower. */
export const paceAt = (altM: number) => 0.35 + 0.65 * Math.min(1, Math.max(0, altM - 600) / 3500);

/**
 * Keeps the time of the flight, apart from React, so that the windows and the plane on the map can move on every frame
 * of the screen while the rest of the page follows a few times a second.
 */
export class Player {
  /** Seconds after take-off. */
  t = 0;
  playing = false;
  speed: Speed = "normal";
  private trajectory: Trajectory | null = null;
  private goal: number | null = null;
  private last = 0;
  private frame = 0;
  private told = 0;
  private readonly listeners = new Set<() => void>();

  /** `tell` hears about the time at most ten times a second, and about every start and stop. */
  constructor(private readonly tell: (t: number, playing: boolean) => void) {}

  get moving() { return this.playing || this.goal !== null; }
  get state(): TrajectorySample | null { return this.trajectory && smoothAt(this.trajectory, this.t); }

  load(trajectory: Trajectory | null) { this.trajectory = trajectory; this.ping(); }
  /** Called on every frame that changes something. */
  listen(f: () => void) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }

  /** Move there at once. */
  set(t: number) { this.t = t; this.goal = null; this.ping(); }
  /** Glide there if it is near, so that the view keeps its thread. */
  seek(t: number, still = false) {
    this.playing = false;
    if (still || Math.abs(t - this.t) > GLIDE_S || Math.abs(t - this.t) < 1) this.set(t);
    else { this.goal = t; this.wake(); }
    this.tell(t, false);
  }
  setSpeed(speed: Speed) { this.speed = speed; }
  play() {
    if (!this.trajectory) return;
    if (this.t >= this.trajectory.durationS - 1) this.t = 0;
    this.goal = null;
    this.playing = true;
    this.tell(this.t, true);
    this.wake();
  }
  pause() { this.playing = false; this.tell(this.t, false); this.ping(); }
  stop() { cancelAnimationFrame(this.frame); this.frame = 0; }

  private ping() { for (const f of this.listeners) f(); }
  private wake() {
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }
  private readonly tick = (now: number) => {
    this.frame = 0;
    // Keep to time on slow devices, without a jump after the page was in the background.
    const dt = Math.min(500, Math.max(0, now - this.last)) / 1000;
    this.last = now;
    const end = this.trajectory?.durationS ?? 0;
    if (this.goal !== null) {
      this.t += (this.goal - this.t) * (1 - Math.exp(-dt * 7));
      if (Math.abs(this.goal - this.t) < 0.5) { this.t = this.goal; this.goal = null; }
    } else if (this.playing && this.trajectory) {
      const rate = SPEEDS.find((s) => s.id === this.speed)!.rate * paceAt(sampleAt(this.trajectory, this.t).altM);
      this.t = Math.min(end, this.t + dt * rate);
      if (this.t >= end) this.playing = false;
      if (now - this.told > 100 || !this.playing) { this.told = now; this.tell(this.t, this.playing); }
    }
    this.ping();
    if (this.moving) this.frame = requestAnimationFrame(this.tick);
  };
}
