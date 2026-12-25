"use client";
import { useState } from "react";
import type { Airport } from "@/engine";
import { flightRoutes } from "@/lib/client-data";
import type { FlightRoute } from "@/lib/flights";
import type { FlightQuery } from "@/lib/query";
import { AirportField } from "./AirportField";

interface Props {
  airports: Airport[];
  initial: FlightQuery | null;
  onSubmit: (q: Omit<FlightQuery, "prefs">) => void;
}

const localIsoDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function SearchForm({ airports, initial, onSubmit }: Props) {
  const find = (code?: string) => airports.find((a) => a.iata === code) ?? null;
  const [mode, setMode] = useState<"airports" | "flight">(initial?.flight ? "flight" : "airports");
  const [from, setFrom] = useState(() => find(initial?.from));
  const [to, setTo] = useState(() => find(initial?.to));
  const [date, setDate] = useState(initial?.date ?? localIsoDate);
  const [time, setTime] = useState(initial?.time ?? "");
  const [flight, setFlight] = useState(initial?.flight ?? "");
  const [matches, setMatches] = useState<FlightRoute[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const go = (a: string, b: string, flightNumber?: string) =>
    onSubmit({ from: a, to: b, date, time, flight: flightNumber });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMatches(null);
    if (!date || !time) return setError("Add the departure date and the local departure time. They decide where the sun will be.");
    if (mode === "airports") {
      if (!from || !to) return setError("Choose both airports from the list.");
      if (from.iata === to.iata) return setError("The two airports are the same.");
      return go(from.iata, to.iata);
    }
    setBusy(true);
    try {
      const found = await flightRoutes.find(flight);
      if (!found.length) {
        setError(`${flight || "That flight"} isn't in the route list. Search by airports instead.`);
      } else if (found.length === 1 && found[0].stops.length === 2) {
        go(found[0].stops[0], found[0].stops[1], found[0].flightNumber);
      } else setMatches(found);
    } catch {
      setError("The route list didn't load. Check your connection, or search by airports.");
    } finally {
      setBusy(false);
    }
  }

  const tab = (id: typeof mode, label: string) => (
    <button type="button" className="chip" aria-pressed={mode === id} onClick={() => { setMode(id); setError(null); setMatches(null); }}>
      {label}
    </button>
  );

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <div className="flex gap-2" role="group" aria-label="Search by">
        {tab("airports", "Airports")}
        {tab("flight", "Flight number")}
      </div>
      {mode === "airports" ? (
        <div className="grid grid-cols-2 gap-3">
          <AirportField label="From" airports={airports} value={from} onChange={setFrom} />
          <AirportField label="To" airports={airports} value={to} onChange={setTo} />
        </div>
      ) : (
        <div>
          <label className="label" htmlFor="flight">Flight number</label>
          <input id="flight" className="field" value={flight} placeholder="UA 1" autoComplete="off" spellCheck={false}
            onChange={(e) => { setFlight(e.target.value); setMatches(null); }} />
          <p className="mt-1.5 text-[13px] text-muted">
            Finds the usual route from a community list. It has no live times, so enter the time from your booking.
          </p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="date">Date</label>
          <input id="date" type="date" className="field" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="time">Departs, local time</label>
          <input id="time" type="time" className="field" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
      </div>
      {error && <p role="alert" className="rounded-md border border-line bg-field px-3 py-2">{error}</p>}
      {matches && (
        <div className="grid gap-2">
          <p>Which leg are you on?</p>
          {matches.flatMap((m) => m.stops.slice(1).map((stop, i) => (
            <button key={`${m.airline}${i}`} type="button" className="field text-left" onClick={() => go(m.stops[i], stop, m.flightNumber)}>
              <span className="code">{m.stops[i]} to {stop}</span>
              <span className="ml-2 text-muted">{m.airline}</span>
            </button>
          )))}
        </div>
      )}
      <button type="submit" disabled={busy} className="min-h-12 rounded-md bg-ink px-4 text-[16px] font-semibold text-panel hover:opacity-90 disabled:opacity-60">
        {busy ? "Looking up flight" : "Find my side"}
      </button>
    </form>
  );
}
