"use client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  type Recommendation, type Sighting, type Trajectory, type TrajectorySample, horizonDipDeg, sunPosition,
} from "@/engine";
import { type Units, altitude, distance, elapsed } from "@/lib/format";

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
}

const LANE = 46;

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
  const { trajectory: tr, rec, state, departureMs, playing, units, place, onSeek, onPlay } = props;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // Measure before the first paint, so the lanes never draw at a guessed width.
  useLayoutEffect(() => {
    if (!box.current) return;
    setWidth(box.current.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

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
    const labeled = fitLabels(items, tr.durationS, width);
    return items.map((s) => {
      const x = (s.window.bestS / tr.durationS) * width;
      const h = 5 + Math.min(1, s.value / 0.6) * 17;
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

  const x = (state.t / tr.durationS) * width;
  const readings = [
    ["Elapsed", elapsed(state.t)],
    ["Altitude", altitude(state.altM, units)],
    ["Heading", `${String(Math.round(state.headingDeg) % 360).padStart(3, "0")}°`],
    ["Flown", distance(state.distanceKm, units)],
    ["Over", place],
  ];

  return (
    <section id="timeline" tabIndex={-1} aria-label="Flight timeline" className="border-t border-line bg-panel px-4 pb-3 pt-3">
      <div className="mb-2 flex items-center gap-4 overflow-x-auto">
        <button className="map-button w-[72px] shrink-0" onClick={onPlay}>{playing ? "Pause" : "Play"}</button>
        <dl className="flex gap-5 whitespace-nowrap">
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
            <line x1={x} x2={x} y1={0} y2={LANE * 2} stroke="var(--ink)" />
            <path d="M13 0C13-2 9-3 5-3H1L-6-14H-9L-5-3H-9L-12-7H-14L-12 0L-14 7H-12L-9 3H-5L-9 14H-6L1 3H5C9 3 13 2 13 0Z"
              transform={`translate(${x} ${LANE})`} fill="var(--ink)" stroke="var(--panel)" strokeWidth={1.5} />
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
