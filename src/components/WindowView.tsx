"use client";
import { useEffect, useRef, useState } from "react";
import type { Side } from "@/engine";
import type { ViewFiles, ViewRequest, ViewResponse } from "@/lib/view/view.worker";

type Show = (view: ViewResponse) => void;

/** One worker draws both windows. */
export class ViewPainter {
  /** Scripts the worker runs on, for saving a flight offline. */
  files: string[] = [];
  private readonly worker = new Worker(new URL("../lib/view/view.worker.ts", import.meta.url), { type: "module" });
  private readonly show = new Map<Side, Show>();

  constructor() {
    this.worker.onmessage = (e: MessageEvent<ViewResponse | ViewFiles>) => {
      if ("files" in e.data) this.files = e.data.files;
      else this.show.get(e.data.side)?.(e.data);
    };
  }
  listen(side: Side, show: Show) {
    this.show.set(side, show);
    return () => { if (this.show.get(side) === show) this.show.delete(side); };
  }
  request(r: ViewRequest) { this.worker.postMessage(r); }
  stop() { this.worker.terminate(); }
}

interface Props extends ViewRequest { painter: ViewPainter | null }

/** The view from one window, set in a cabin wall. */
export function WindowView({ painter, side, state, epochMs, cloudMonth, airports, playing }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => painter?.listen(side, ({ width, height, data }) => {
    const canvas = ref.current;
    if (!canvas) return;
    if (canvas.width !== width) { canvas.width = width; canvas.height = height; }
    canvas.getContext("2d")?.putImageData(new ImageData(data, width, height), 0, 0);
    setDrawn(true);
  }), [painter, side]);

  useEffect(() => {
    painter?.request({ side, state, epochMs, cloudMonth, airports, playing });
  }, [painter, side, state, epochMs, cloudMonth, airports, playing]);

  return (
    <div className="cabin-window">
      <div className="cabin-window-trim">
        <div className="cabin-window-pane">
          <canvas ref={ref} width={200} height={278} role="img" data-drawn={drawn || undefined}
            aria-label={`Simulated view from the ${side} side${cloudMonth === null ? "" : ", with typical clouds"}`} />
        </div>
      </div>
    </div>
  );
}
