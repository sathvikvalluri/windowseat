"use client";
import { useMemo, useState } from "react";
import type { Recommendation, Sighting } from "@/engine";
import { dataUrl } from "@/lib/assets";
import type { Photo } from "@/lib/client-data";
import { type Units, distance, elapsed } from "@/lib/format";

/** Both sides merged, in order of time. A landmark seen from both sides appears once. */
export function mergeSightings(rec: Recommendation, limit: number): Sighting[] {
  const best = new Map<number, Sighting>();
  for (const s of [...rec.left.sightings, ...rec.right.sightings]) {
    const seen = best.get(s.landmark.id);
    if (!seen || s.value > seen.value) best.set(s.landmark.id, s);
  }
  return [...best.values()]
    .sort((a, b) => b.value - a.value)
    .slice(0, limit)
    .sort((a, b) => a.window.bestS - b.window.bestS);
}

export const sideLabel = (s: Sighting) => (s.both ? "Both" : s.side === "left" ? "Left" : "Right");

/** Where the direction of the light changes what you see. */
const RELIEF = new Set(["mountain", "volcano", "range"]);

export function conditions(s: Sighting): string {
  const { distanceKm, depressionDeg, light } = s.window;
  const notes: string[] = [];
  if (distanceKm > 130) notes.push("Far off, so it needs very clear air");
  else if (depressionDeg > 42) notes.push("Steeply below, so lean toward the window");
  if (light === "dark") notes.push("Dark, look for lights");
  else if (light === "moon") notes.push("Night, faintly lit by the moon");
  else if (light === "low") notes.push("Low light");
  else if (light === "back") notes.push("Against the sun, so expect a silhouette or glare");
  else if (light === "front" && RELIEF.has(s.landmark.category)) notes.push("Sunlit on the side you see");
  if (s.clearShare !== null && s.clearShare < 0.4) notes.push("Often behind cloud at this time of year");
  if (s.runwayDependent) notes.push("The side depends on the runway in use");
  else if (s.pathAgreement < 0.7 && !s.both) notes.push("Could be on the other side if the route shifts");
  return notes.join(". ");
}

interface Props {
  rec: Recommendation;
  units: Units;
  currentS: number;
  photos: Record<string, Photo>;
  onSeek: (t: number) => void;
}

export function Itinerary({ rec, units, currentS, photos, onSeek }: Props) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const items = useMemo(() => mergeSightings(rec, all ? 80 : 14), [rec, all]);
  if (!items.length) return null;
  return (
    <section aria-labelledby="itinerary">
      <h2 id="itinerary" className="mb-1 text-[17px] font-semibold">What you will pass</h2>
      <p className="mb-2 text-[13px] text-muted">Times are after take-off. Select one to go there and read more.</p>
      <ol>
        {items.map((s) => {
          const live = currentS >= s.window.startS && currentS <= s.window.endS;
          const note = conditions(s);
          const photo = photos[s.landmark.id];
          const shown = open === s.landmark.id;
          return (
            <li key={s.landmark.id} className="border-t border-line">
              <button className={`sight ${live ? "bg-bg" : ""}`} aria-current={live ? "true" : undefined} aria-expanded={shown}
                onClick={() => { setOpen(shown ? null : s.landmark.id); if (!shown) onSeek(s.window.bestS); }}>
                <span className="font-mono text-[12.5px] text-muted">{elapsed(s.window.bestS).replace(/(h \d+) min/, "$1")}</span>
                <span>
                  <span className="font-semibold">{s.landmark.name}</span>
                  <span className="block text-[13px] text-muted">{distance(s.window.distanceKm, units)} away</span>
                </span>
                <span className={`font-semibold ${s.both ? "" : s.side === "left" ? "text-port" : "text-stbd"}`}>{sideLabel(s)}</span>
                <svg className="sight-arrow" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="M2 4l4 4 4-4" /></svg>
              </button>
              {shown && (
                <div className="sight-more">
                  <p>
                    {s.landmark.description} In view for about {elapsed(Math.max(60, s.window.endS - s.window.startS))}.{note && ` ${note}.`}
                  </p>
                  {photo && <PhotoFigure photo={photo} name={s.landmark.name} />}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <button className="chip mt-3" onClick={() => setAll(!all)}>{all ? "Show the highlights" : "Show everything in view"}</button>
    </section>
  );
}

/** Creator, license and source stay visible with every photo, as the licenses require. */
function PhotoFigure({ photo, name }: { photo: Photo; name: string }) {
  const [file, creator, license, licenseUrl, source] = photo;
  return (
    <figure className="mt-2">
      {/* Already sized and compressed by the pipeline, so no image service is needed. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={dataUrl(`photos/${file}`)} alt={name} loading="lazy" className="aspect-[3/2] w-full rounded-md bg-bg object-cover" />
      <figcaption className="mt-1 text-[12px] text-muted">
        <a className="underline" href={source}>{creator}</a>,{" "}
        {licenseUrl ? <a className="underline" href={licenseUrl}>{license}</a> : license}, resized
      </figcaption>
    </figure>
  );
}
