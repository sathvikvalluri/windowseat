import type { Preference } from "@/engine";

/** Everything needed to reproduce a result. It lives in the URL, so results can be shared. */
export interface FlightQuery {
  from: string;
  to: string;
  date: string;
  time: string;
  flight?: string;
  /** Runway headings in true degrees, when the traveler knows them. */
  departureRunway?: number;
  arrivalRunway?: number;
  prefs: Preference[];
}

export const PREFERENCES: { id: Preference; label: string }[] = [
  { id: "nature", label: "Mountains and nature" },
  { id: "cities", label: "Cities" },
  { id: "coasts", label: "Coasts and islands" },
  { id: "sunsets", label: "Sunrise and sunset" },
  { id: "photography", label: "Photography" },
  { id: "avoid-sun", label: "Avoid direct sun" },
];

export function parseQuery(search: string): FlightQuery | null {
  const p = new URLSearchParams(search);
  const from = p.get("from")?.toUpperCase() ?? "";
  const to = p.get("to")?.toUpperCase() ?? "";
  const date = p.get("date") ?? "";
  const time = p.get("time") ?? "";
  if (!/^[A-Z0-9]{3}$/.test(from) || !/^[A-Z0-9]{3}$/.test(to)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const known = new Set(PREFERENCES.map((x) => x.id));
  const prefs = (p.get("prefs") ?? "").split(",").filter((x): x is Preference => known.has(x as Preference));
  const flight = p.get("flight")?.slice(0, 10) || undefined;
  const heading = (key: string) => {
    const v = p.get(key);
    return v && /^\d{1,3}$/.test(v) && Number(v) < 360 ? Number(v) : undefined;
  };
  return { from, to, date, time, flight, departureRunway: heading("dep"), arrivalRunway: heading("arr"), prefs };
}

export function toSearch(q: FlightQuery): string {
  const p = new URLSearchParams({ from: q.from, to: q.to, date: q.date, time: q.time });
  if (q.flight) p.set("flight", q.flight);
  if (q.departureRunway !== undefined) p.set("dep", String(q.departureRunway));
  if (q.arrivalRunway !== undefined) p.set("arr", String(q.arrivalRunway));
  if (q.prefs.length) p.set("prefs", q.prefs.join(","));
  return `?${p}`;
}
