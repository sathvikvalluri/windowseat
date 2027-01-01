"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type Recommendation, type Sighting, type Trajectory, type TrajectorySample, horizonDipDeg, sunPosition,
} from "@/engine";
import { type Units, altitude, distance, elapsed } from "@/lib/format";
import { type Player, SPEEDS, type Speed } from "@/lib/player";
import { Icon } from "./Icons";

interface Props {
  trajectory: Trajectory;
  rec: Recommendation | null;
  state: TrajectorySample;
  departureMs: number;
  playing: boolean;
  units: Units;
  place: string;
  onSeek: (t: number) => void;
  onPlay: () => void;
  /** Everything worth seeing, in order of time. */
  sights: Sighting[];
  player: Player;
}


/** Labels that fit in one lane without touching, most valuable first. */
function fitLabels(items: Sighting[], duration: number, width: number): Set<number> {
  const taken: [number, number][] = [];
  const out = new Set<number>();
  for (const s of items) {
    const w = s.landmark.name.length * 6.9 + 14;
    const mid = (s.window.bestS / duration) * width;
    const a = Math.min(Math.max(0, mid - w / 2), Math.max(0, width - w));
    if (w > width || taken.some(([x, y]) => a < y && a + w > x)) continue;
    taken.push([a, a + w]);
    out.add(s.landmark.id);
  }
  return out;
}

/**
 * The flight drawn nose to the right, so the left side of the aircraft is above the
 * center line and the right side is below it, as seen from overhead.
 */
export function FlightStrip(props: Props) {
  const { trajectory: tr, rec, state, departureMs, playing, units, place, onSeek, onPlay, sights, player } = props;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [speed, setSpeed] = useState<Speed>(player.speed);
  const LANE = width < 480 ? 26 : 46;
  const marker = useRef<SVGGElement>(null);
  // Measure before the first paint, so the lanes never draw at a guessed width.
  useLayoutEffect(() => {
    if (!box.current) return;
    setWidth(box.current.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  // The marker moves with every frame, the rest of the strip a few times a second.
  useEffect(() => {
    const move = () => marker.current?.setAttribute("transform", `translate(${(player.t / tr.durationS) * width} 0)`);
    move();
    return player.listen(move);
  }, [player, tr, width]);

  const light = useMemo(() => {
    const stops = Array.from({ length: 41 }, (_, i) => {
      const s = tr.samples[Math.round((i / 40) * (tr.samples.length - 1))];
      const el = sunPosition(departureMs + s.t * 1000, s.lat, s.lon).elevationDeg + horizonDipDeg(s.altM);
      const color = el > 6 ? "var(--day)" : el > -4 ? "var(--dusk)" : "var(--night)";
      return `${color} ${((s.t / tr.durationS) * 100).toFixed(1)}%`;
    });
    return `linear-gradient(90deg, ${stops.join(",")})`;
  }, [tr, departureMs]);

  const lane = (side: "left" | "right") => {
    const items = (rec?.[side].sightings ?? []).slice(0, 26);
    const labeled = LANE > 30 ? fitLabels(items, tr.durationS, width) : new Set<number>();
    return items.map((s) => {
      const x = (s.window.bestS / tr.durationS) * width;
      const h = 5 + Math.min(1, s.value / 0.6) * (LANE > 30 ? 17 : 14);
      const color = side === "left" ? "var(--port)" : "var(--stbd)";
      const y = side === "left" ? LANE - h : LANE;
      const w = s.landmark.name.length * 6.9 + 14;
      const tx = Math.min(Math.max(w / 2, x), width - w / 2);
      return (
        <g key={s.landmark.id}>
          <rect x={x - 1.5} y={y} width={3} height={h} fill={color} />
          {labeled.has(s.landmark.id) && (
            <text x={tx} y={side === "left" ? 17 : LANE * 2 - 9} textAnchor="middle" fontSize={12.5} fill="var(--ink)">
              {s.landmark.name}
            </text>
          )}
        </g>
      );
    });
  };

  const before = [...sights].reverse().find((s) => s.window.bestS < state.t - 20);
  const after = sights.find((s) => s.window.bestS > state.t + 20);
  const jump = (to: Sighting | undefined, label: string, icon: "back" | "next") => (
    <button className="round-button" disabled={!to} onClick={() => to && onSeek(to.window.bestS)}
      aria-label={to ? `${label}: ${to.landmark.name}` : label} title={to ? `${label}: ${to.landmark.name}` : label}>
      <Icon name={icon} size={16} />
    </button>
  );
  const readings = [
    ["Elapsed", elapsed(state.t)],
    ["Altitude", altitude(state.altM, units)],
    ["Heading", `${String(Math.round(state.headingDeg) % 360).padStart(3, "0")}°`],
    ["Flown", distance(state.distanceKm, units)],
    ["Over", place],
  ];

  return (
    <section id="timeline" tabIndex={-1} aria-label="Flight timeline" className="player">
      <div className="player-controls">
        {jump(before, "Previous sight", "back")}
        <button className="play-button" onClick={onPlay} aria-label={playing ? "Pause" : "Play"}><Icon name={playing ? "pause" : "play"} size={26} /></button>
        {jump(after, "Next sight", "next")}
        <label className="player-speed">
          <span className="sr-only">Playback speed</span>
          <select value={speed} onChange={(e) => { const v = e.target.value as Speed; player.setSpeed(v); setSpeed(v); }}>
            {SPEEDS.map((v) => <option key={v.id} value={v.id}>{v.label} ({v.rate}×)</option>)}
          </select>
        </label>
        <dl className="player-readings" tabIndex={0} aria-label="Flight details">
          {readings.map(([k, v]) => (
            <div key={k} className="flex items-baseline gap-1.5">
              <dt className="text-[13px] text-muted">{k}</dt>
              <dd className="font-mono text-[13px]">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex gap-3">
        <div className="flex w-9 shrink-0 flex-col justify-around text-[13px] font-semibold" aria-hidden>
          <span className="text-port">Left</span>
          <span className="text-stbd">Right</span>
        </div>
        <div ref={box} className="relative min-w-0 flex-1 rounded" style={{ height: LANE * 2, background: light }}>
          <svg width={width} height={LANE * 2} className="absolute inset-0" aria-hidden>
            <line x1={0} x2={width} y1={LANE} y2={LANE} stroke="var(--muted)" />
            {lane("left")}
            {lane("right")}
            <g ref={marker}>
            <line y1={0} y2={LANE * 2} stroke="var(--ink)" />
            <path d="M13 0C13-2 9-3 5-3H1L-6-14H-9L-5-3H-9L-12-7H-14L-12 0L-14 7H-12L-9 3H-5L-9 14H-6L1 3H5C9 3 13 2 13 0Z"
              transform={`translate(0 ${LANE})`} fill="var(--ink)" stroke="var(--panel)" strokeWidth={1.5} />
            </g>
          </svg>
          <input
            type="range" className="scrub" min={0} max={Math.floor(tr.durationS)} step={30} value={Math.round(state.t)}
            aria-label="Position in flight" aria-valuetext={`${elapsed(state.t)} after take-off, ${place}`}
            onChange={(e) => onSeek(Number(e.target.value))}
          />
          <span className="scrub-focus pointer-events-none absolute inset-0 rounded" />
        </div>
      </div>
    </section>
  );
}
