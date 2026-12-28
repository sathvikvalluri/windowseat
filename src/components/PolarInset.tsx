"use client";
import type { FeatureCollection, MultiPolygon, Polygon } from "geojson";
import { useEffect, useRef, useState } from "react";
import { type LatLon, type Sighting, type Trajectory, type TrajectorySample, destination, toRad } from "@/engine";
import { dataUrl } from "@/lib/assets";
import { type Theme, mapPalette } from "@/lib/map-style";

const SIZE = 230;
/** Degrees of latitude from the pole to the edge of the circle. */
const REACH = 32;

/** The main map distorts badly past this latitude. */
export const nearPole = (s: LatLon) => Math.abs(s.lat) > 74;

/** The flight seen from above the pole, where the main map cannot show it properly. */
export function PolarInset({ theme, trajectory, state, sightings }: {
  theme: Theme;
  trajectory: Trajectory;
  state: TrajectorySample;
  sightings: Sighting[];
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [land, setLand] = useState<FeatureCollection<Polygon | MultiPolygon> | null>(null);
  useEffect(() => {
    let current = true;
    fetch(dataUrl("map/land.json")).then((r) => r.json()).then((d) => { if (current) setLand(d); }, () => {});
    return () => { current = false; };
  }, []);

  const north = state.lat > 0;
  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g) return;
    const c = mapPalette(theme);
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = canvas.height = SIZE * ratio;
    g.scale(ratio, ratio);
    const mid = SIZE / 2;
    const at = (p: LatLon): [number, number] => {
      const r = ((90 - (north ? p.lat : -p.lat)) / REACH) * mid;
      const a = toRad(p.lon);
      return [mid + r * Math.sin(a), mid + r * Math.cos(a) * (north ? 1 : -1)];
    };
    g.beginPath();
    g.arc(mid, mid, mid, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = c.ocean;
    g.fillRect(0, 0, SIZE, SIZE);

    g.beginPath();
    for (const f of land?.features ?? []) {
      const polygons = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
      for (const ring of polygons.flat()) {
        // Far-side rings would wrap around the pole, so only draw those that come near.
        if (!ring.some(([, lat]) => (north ? lat : -lat) > 90 - REACH)) continue;
        ring.forEach(([lon, lat], i) => {
          const [x, y] = at({ lat: north ? Math.max(lat, -20) : Math.min(lat, 20), lon });
          if (i) g.lineTo(x, y);
          else g.moveTo(x, y);
        });
        g.closePath();
      }
    }
    g.fillStyle = c.land;
    g.fill("evenodd");
    g.strokeStyle = c.coast;
    g.lineWidth = 0.6;
    g.stroke();

    g.strokeStyle = c.border;
    g.globalAlpha = 0.5;
    for (const deg of [10, 20, 30]) {
      g.beginPath();
      g.arc(mid, mid, (deg / REACH) * mid, 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;

    const line = (points: LatLon[], alpha: number) => {
      g.beginPath();
      points.forEach((p, i) => {
        const [x, y] = at(p);
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      });
      g.globalAlpha = alpha;
      g.strokeStyle = c.route;
      g.lineWidth = 2;
      g.stroke();
      g.globalAlpha = 1;
    };
    line([...trajectory.samples.filter((s) => s.t < state.t), state], 1);
    line([state, ...trajectory.samples.filter((s) => s.t > state.t)], 0.45);
    for (const s of sightings) {
      const [x, y] = at(s.window.point);
      g.beginPath();
      g.arc(x, y, 3, 0, Math.PI * 2);
      g.fillStyle = s.both ? c.both : s.side === "left" ? c.port : c.stbd;
      g.fill();
    }

    const [x, y] = at(state);
    const [ax, ay] = at(destination(state, state.headingDeg, 60));
    g.translate(x, y);
    g.rotate(Math.atan2(ax - x, y - ay));
    g.fillStyle = c.plane;
    g.fill(new Path2D("M0-11C1-11 1.5-9 1.5-7V-2.5L11 4V6L1.5 3V7.5L4.5 10V11.5L0 10.5L-4.5 11.5V10L-1.5 7.5V3L-11 6V4L-1.5-2.5V-7C-1.5-9-1-11 0-11Z"));
    for (const [wing, color] of [[-11, c.port], [11, c.stbd]] as const) {
      g.beginPath();
      g.arc(wing, 5, 2, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
    }
  }, [land, north, theme, trajectory, state, sightings]);

  return (
    <figure className="absolute left-3 top-3 z-10 rounded-lg border border-line bg-panel p-2">
      <canvas ref={ref} style={{ width: SIZE, height: SIZE }} className="max-[900px]:!h-[130px] max-[900px]:!w-[130px]"
        role="img" aria-label={`The flight seen from above the ${north ? "North" : "South"} Pole`} />
      <figcaption className="mt-1 text-center text-[12px] text-muted">From above the {north ? "North" : "South"} Pole</figcaption>
    </figure>
  );
}
