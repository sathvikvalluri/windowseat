"use client";
import type { Airport, RunwayDirection } from "@/engine";
import { compass } from "@/lib/format";
import type { FlightQuery } from "@/lib/query";

interface Props {
  from: Airport;
  to: Airport;
  departures: RunwayDirection[];
  arrivals: RunwayDirection[];
  query: FlightQuery;
  onChange: (change: Partial<FlightQuery>) => void;
}

/** Lets a traveler who knows the runway settle the first and last minutes of the view. */
export function RunwayChoice({ from, to, departures, arrivals, query, onChange }: Props) {
  if (!departures.length && !arrivals.length) return null;
  const field = (label: string, list: RunwayDirection[], value: number | undefined, key: "departureRunway" | "arrivalRunway") =>
    list.length > 0 && (
      <label>
        <span className="label">{label}</span>
        <select className="field" value={value ?? ""}
          onChange={(e) => onChange({ [key]: e.target.value === "" ? undefined : Number(e.target.value) })}>
          <option value="">Not known</option>
          {list.map((r) => <option key={r.headingDeg} value={r.headingDeg}>Toward the {compass(r.headingDeg)} ({r.names})</option>)}
        </select>
      </label>
    );
  return (
    <fieldset>
      <legend className="mb-1 text-[17px] font-semibold">Runway</legend>
      <p className="mb-2 text-[13px] text-muted">
        The wind decides this on the day, and it changes what you see in the first and last minutes. If you don&apos;t know, both main directions are tested.
      </p>
      <div className="grid grid-cols-2 gap-3">
        {field(`Leaving ${from.iata}`, departures, query.departureRunway, "departureRunway")}
        {field(`Landing at ${to.iata}`, arrivals, query.arrivalRunway, "arrivalRunway")}
      </div>
    </fieldset>
  );
}
