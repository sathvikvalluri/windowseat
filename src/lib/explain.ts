import type { Recommendation, Side, Sighting } from "@/engine";
import { monthName } from "./time";
import { type Units, distance, elapsed } from "./format";

const other = (side: Side): Side => (side === "left" ? "right" : "left");

/** Typical clear shares along the route, through all layers, above which a route counts as clear, and as mixed. */
const CLEAR = 0.65;
const MIXED = 0.4;

/** Sentences built only from computed results. */
export function explain(rec: Recommendation, units: Units = "km", avoidSun = false, month = 0): string[] {
  const out: string[] = [];
  const lead = rec.leader;
  const only = (side: Side, n: number) => {
    const mine = rec[side].sightings.filter((s) => !s.both);
    const near = mine.filter((s) => s.window.distanceKm <= 130);
    return (near.length ? near : mine).slice(0, n);
  };
  const list = (items: Sighting[]) => {
    const parts = items.map(
      (s) => `${s.landmark.name} (${elapsed(s.window.bestS)} in, ${distance(s.window.distanceKm, units)} away)`,
    );
    return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  };

  if (rec.sparse) {
    out.push("Little is likely to be visible from either side. The route is mostly over open water, in darkness, or far from known landmarks.");
  } else if (rec.verdict === "even") {
    const l = only("left", 2);
    const r = only("right", 2);
    if (l.length) out.push(`Only the left has ${list(l)}.`);
    if (r.length) out.push(`Only the right has ${list(r)}.`);
    out.push("The two sides add up to about the same, so pick the list you like more.");
  } else {
    const best = only(lead, 3);
    if (best.length) out.push(`Only the ${lead} side faces ${list(best)}.`);
    const missed = only(other(lead), 2);
    if (missed.length) out.push(`You would miss ${list(missed)}, on the ${other(lead)}.`);
  }

  for (const e of rec.sun.events) {
    if (e.side === "ahead-or-behind") continue;
    const what = e.kind === "golden" ? "Low sun" : e.kind === "sunrise" ? "Sunrise" : "Sunset";
    out.push(`${what} is on the ${e.side}, about ${elapsed((e.startS + e.endS) / 2)} in.`);
  }
  const { left, right } = rec.sun.directSunMin;
  if (left + right > 0 && (avoidSun || Math.abs(left - right) > 45)) {
    out.push(`Direct sun falls mostly on the ${left > right ? "left" : "right"}, for about ${elapsed(Math.max(left, right) * 60)}.`);
  }
  if (rec.clearShare !== null && month) {
    const name = monthName(month);
    out.push(rec.clearShare >= CLEAR ? `Skies here are usually clear in ${name}, going by past years.`
      : rec.clearShare >= MIXED ? `Some cloud is normal here in ${name}, going by past years, and the scores allow for it.`
        : `This route is usually cloudy in ${name}, going by past years, so expect to miss some of these.`);
  }
  if (rec.side) {
    out.push(
      rec.pathsAgreeing === rec.pathsTested
        ? `The ${lead} came out ahead on all ${rec.pathsTested} route variations tested.`
        : `The ${lead} came out ahead on ${rec.pathsAgreeing} of ${rec.pathsTested} route variations, so the path actually flown matters.`,
    );
  }
  return out;
}
