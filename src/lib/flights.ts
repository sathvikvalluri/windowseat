import type { Airport } from "@/engine";

export type Airlines = Record<string, [icao: string, name: string][]>;

export interface FlightRoute {
  airline: string;
  flightNumber: string;
  /** IATA codes in order. More than two means the number covers several legs. */
  stops: string[];
}

/**
 * Where flight-number routes come from. The bundled source is a community list
 * without times. A live provider can implement the same interface later.
 */
export interface FlightRouteProvider {
  readonly name: string;
  find(flightNumber: string): Promise<FlightRoute[]>;
}

/** Accepts "UA 123", "ua0123" and "UAL123". */
export function parseFlightNumber(input: string): { code: string; number: string } | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "");
  const m = /^([A-Z]{3}|[A-Z]\d|\d[A-Z]|[A-Z]{2})0*(\d{1,4}[A-Z]?)$/.exec(s);
  return m ? { code: m[1], number: m[2] } : null;
}

export function bundledRoutes(
  airlines: () => Promise<Airlines>,
  routes: (icao: string) => Promise<Record<string, string>>,
): FlightRouteProvider {
  return {
    name: "Virtual Radar Server standing data",
    async find(input) {
      const parsed = parseFlightNumber(input);
      if (!parsed) return [];
      const index = await airlines();
      const operators =
        parsed.code.length === 3
          ? Object.values(index).flat().filter(([icao]) => icao === parsed.code).slice(0, 1)
          : (index[parsed.code] ?? []);
      const found: FlightRoute[] = [];
      for (const [icao, name] of operators) {
        const chain = (await routes(icao))[parsed.number];
        if (chain) found.push({ airline: name, flightNumber: `${parsed.code} ${parsed.number}`, stops: chain.split("-") });
      }
      return found;
    },
  };
}

const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Exact code first, then city, name and country matches, larger airports ahead. */
export function searchAirports(airports: Airport[], query: string, limit = 7): Airport[] {
  const q = fold(query.trim());
  if (!q) return [];
  const scored: { a: Airport; s: number }[] = [];
  for (const a of airports) {
    const city = fold(a.city);
    const name = fold(a.name);
    let s = 0;
    if (a.iata.toLowerCase() === q) s = 100;
    else if (a.icao.toLowerCase() === q) s = 95;
    else if (city.startsWith(q)) s = 60;
    else if (name.startsWith(q)) s = 50;
    else if (name.split(/[\s/-]+/).some((w) => w.startsWith(q)) || city.split(/[\s/-]+/).some((w) => w.startsWith(q))) s = 40;
    else if (a.iata.toLowerCase().startsWith(q)) s = 30;
    else if (fold(a.country).startsWith(q)) s = 10;
    if (s) scored.push({ a, s: s + a.size * 6 });
  }
  return scored.sort((x, y) => y.s - x.s || x.a.iata.localeCompare(y.a.iata)).slice(0, limit).map((x) => x.a);
}
