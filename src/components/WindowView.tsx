"use client";
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { Side, Sighting } from "@/engine";
import { type Units, distance } from "@/lib/format";
import { type Label, type ViewPainter, labelsIn } from "@/lib/view/painter";

/** Names over a picture, moved directly so that they keep up with it. */
function useLabels(most: number, units: Units) {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(new Map<number, HTMLDivElement>());
  const place = (labels: Label[], width: number, height: number) => {
    const el = box.current;
    if (!el) return;
    // Names already there come first, so they don't swap places.
    const order = [...labels].sort((a, b) => Number(shown.current.has(b.id)) - Number(shown.current.has(a.id)));
    const taken: [number, number, number][] = [];
    const keep = new Set<number>();
    for (const l of order) {
      if (keep.size >= most) break;
      const half = (l.name.length * 7.4) / 2 + 12;
      const x = Math.min(Math.max(l.x * width, half + 6), width - half - 6);
      const foot = l.y * height;
      // The name floats above the place, higher when another name is in the way.
      let y = foot - 34;
      for (let i = 0; i < 4 && taken.some(([tx, ty, th]) => Math.abs(tx - x) < th + half && Math.abs(ty - y) < 38); i++) y -= 40;
      if (y < 34 || half * 2 > width) continue;
      taken.push([x, y, half]);
      keep.add(l.id);
      let d = shown.current.get(l.id);
      if (!d) {
        d = document.createElement("div");
        d.className = "view-label";
        d.append(document.createElement("b"), document.createElement("span"), document.createElement("i"));
        d.children[0].textContent = l.name;
        el.append(d);
        shown.current.set(l.id, d);
      }
      d.children[1].textContent = distance(l.km, units);
      d.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      const line = d.children[2] as HTMLElement;
      line.style.height = `${Math.max(4, foot - y - 2).toFixed(1)}px`;
      line.style.left = `${(l.x * width - x).toFixed(1)}px`;
    }
    for (const [id, d] of shown.current) if (!keep.has(id)) { d.remove(); shown.current.delete(id); }
  };
  return { box, place };
}

interface ViewProps {
  painter: ViewPainter | null;
  id: Side | "large";
  side: Side;
  sightings: Sighting[];
  units: Units;
  clouds: boolean;
  labels: number;
  /** Degrees to look ahead or back, kept outside React because it changes with every move of a finger. */
  turn?: { current: number };
}

/** One moving picture with its names. */
function View({ painter, id, side, sightings, units, clouds, labels, turn }: ViewProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const { box, place } = useLabels(labels, units);
  const latest = useRef({ sightings, place });
  useEffect(() => { latest.current = { sightings, place }; });

  useEffect(() => {
    const canvas = ref.current;
    if (!painter || !canvas) return;
    const ctx = canvas.getContext("bitmaprenderer");
    let visible = true;
    const seen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) painter.request(); });
    seen.observe(canvas);
    const resized = new ResizeObserver(() => painter.request());
    resized.observe(canvas);
    const remove = painter.add(id, {
      side,
      size: () => {
        if (!visible || !canvas.clientWidth) return null;
        const scale = Math.min(2, devicePixelRatio) * Math.min(1, 1500 / (canvas.clientWidth * Math.min(2, devicePixelRatio)));
        return [Math.round(canvas.clientWidth * scale), Math.round(canvas.clientHeight * scale)];
      },
      turn: () => turn?.current ?? 0,
      show: ({ bitmap, camera, aspect }, state) => {
        ctx?.transferFromImageBitmap(bitmap);
        latest.current.place(labelsIn(latest.current.sightings, state, camera, aspect), canvas.clientWidth, canvas.clientHeight);
        setDrawn(true);
      },
    });
    return () => { remove(); seen.disconnect(); resized.disconnect(); };
  }, [painter, id, side, turn]);

  return (
    <>
      <canvas ref={ref} role="img" data-drawn={drawn || undefined}
        aria-label={`Simulated view from the ${side} side${clouds ? ", with typical clouds" : ""}`} />
      <div ref={box} className="view-labels" aria-hidden />
    </>
  );
}

interface WindowProps extends Omit<ViewProps, "id" | "labels" | "turn"> { onOpen: () => void; open: boolean }

/** The view from one window, set in a cabin wall. Opens large. */
export function WindowView({ onOpen, open, ...view }: WindowProps) {
  return (
    <div className="cabin-window">
      <div className="cabin-window-trim">
        <div className="cabin-window-pane"><View {...view} id={view.side} labels={1} /></div>
      </div>
      <button type="button" className="cabin-window-open" aria-pressed={open} onClick={onOpen}
        aria-label={open ? `Close the large ${view.side} window` : `Open the ${view.side} window large`}>
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
          <path d={open ? "M5.5 1v4.5H1M8.5 13V8.5H13" : "M8.5 1H13v4.5M5.5 13H1V8.5M13 1 8.5 5.5M1 13l4.5-4.5"} />
        </svg>
      </button>
    </div>
  );
}

const MOST_TURN = 40;

/** One window filling the stage. Drag to look ahead or back. */
export function LargeWindow({ children, ...view }: Omit<ViewProps, "id" | "labels" | "turn"> & { children?: ReactNode }) {
  const turn = useRef(0);
  const from = useRef<{ x: number; turn: number } | null>(null);
  const { painter, side } = view;
  useEffect(() => { turn.current = 0; painter?.request(); }, [painter, side]);
  const look = (degrees: number) => { turn.current = Math.min(MOST_TURN, Math.max(-MOST_TURN, degrees)); painter?.request(); };
  const gliding = useRef(0);
  const glide = (by: number) => {
    const [start, began] = [turn.current, performance.now()];
    cancelAnimationFrame(gliding.current);
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - began) / 350);
      look(start + by * t * (2 - t));
      if (t < 1) gliding.current = requestAnimationFrame(step);
    };
    gliding.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(gliding.current), []);
  const move = (e: PointerEvent) => { if (from.current) look(from.current.turn - (e.clientX - from.current.x) * 0.11); };
  const end = () => { from.current = null; };
  return (
    <section className="large-window" aria-label={`Large view from the ${side} side`}>
      <div className="large-window-pane"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, turn: turn.current }; }}
        onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        <View {...view} id="large" labels={6} turn={turn} />
      </div>
      <div className="large-window-look">
        {/* The nose is to the right of someone at a left window. */}
        <button type="button" onClick={() => glide(-20)}>{side === "left" ? "Look back" : "Look ahead"}</button>
        <button type="button" onClick={() => glide(20)}>{side === "left" ? "Look ahead" : "Look back"}</button>
      </div>
      {children}
    </section>
  );
}
