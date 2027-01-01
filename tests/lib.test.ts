import { describe, expect, it } from "vitest";
import { bundledRoutes, parseFlightNumber, searchAirports } from "@/lib/flights";
import { type TrackFile, decodeTrack, planTrajectory } from "@/lib/tracks";
import { distanceKm } from "@/engine";
import { zonedToUtc } from "@/lib/time";
import { loadAirports, readData } from "../scripts/data-node";

const airports = loadAirports();
const iso = (d: string, t: string, z: string) => {
  const ms = zonedToUtc(d, t, z);
  return ms === null ? null : new Date(ms).toISOString().slice(0, 16);
};

describe("local time", () => {
  it("applies the zone's offset on that date", () => {
    expect(iso("2026-07-01", "10:00", "America/New_York")).toBe("2026-07-01T14:00");
    expect(iso("2026-01-15", "10:00", "America/New_York")).toBe("2026-01-15T15:00");
    expect(iso("2026-03-10", "06:30", "Asia/Kolkata")).toBe("2026-03-10T01:00");
    expect(iso("2026-03-10", "06:30", "Pacific/Kiritimati")).toBe("2026-03-09T16:30");
  });
  it("handles daylight-saving changes", () => {
    expect(iso("2026-03-08", "02:30", "America/New_York")).toBe("2026-03-08T07:30");
    expect(iso("2026-03-08", "03:30", "America/New_York")).toBe("2026-03-08T07:30");
    expect(iso("2026-11-01", "12:00", "America/New_York")).toBe("2026-11-01T17:00");
  });
  it("rejects impossible input", () => {
    expect(zonedToUtc("2026-02-30", "10:00", "UTC")).toBeNull();
    expect(zonedToUtc("2026-02-20", "25:00", "UTC")).toBeNull();
    expect(zonedToUtc("", "", "UTC")).toBeNull();
  });
});

describe("airport search", () => {
  const first = (q: string) => searchAirports(airports, q)[0]?.iata;
  it("puts an exact code first", () => {
    expect(first("sfo")).toBe("SFO");
    expect(first("KEWR")).toBe("EWR");
  });
  it("finds cities, partial names and accented names", () => {
    expect(searchAirports(airports, "london").map((a) => a.iata)).toContain("LHR");
    expect(first("heathrow")).toBe("LHR");
    expect(searchAirports(airports, "sao paulo").map((a) => a.iata)).toContain("GRU");
  });
  it("returns nothing for blank or unknown text", () => {
    expect(searchAirports(airports, "  ")).toEqual([]);
    expect(searchAirports(airports, "zzzzqq")).toEqual([]);
  });
});

describe("flight numbers", () => {
  const provider = bundledRoutes(async () => readData("airlines.json"), async (i) => readData(`routes/${i}.json`));
  it("parses common spellings", () => {
    expect(parseFlightNumber("ua 0123")).toEqual({ code: "UA", number: "123" });
    expect(parseFlightNumber("UAL123")).toEqual({ code: "UAL", number: "123" });
    expect(parseFlightNumber("B6 24")).toEqual({ code: "B6", number: "24" });
    expect(parseFlightNumber("hello")).toBeNull();
    expect(parseFlightNumber("123")).toBeNull();
  });
  it("finds a route in the bundled list", async () => {
    const [r] = await provider.find("UA1");
    expect(r.airline).toBe("United Airlines");
    expect(r.stops).toEqual(["SFO", "SIN"]);
  });
  it("returns nothing for an unknown flight", async () => {
    expect(await provider.find("UA9999Z")).toEqual([]);
    expect(await provider.find("??")).toEqual([]);
  });
  it("only lists airports the app knows", () => {
    const known = new Set(airports.map((a) => a.iata));
    const routes: Record<string, string> = readData("routes/DAL.json");
    for (const chain of Object.values(routes)) for (const c of chain.split("-")) expect(known.has(c)).toBe(true);
  });
});

describe("recorded routes", () => {
  const by = new Map(airports.map((a) => [a.iata, a]));
  it("start and end near the right airports, for every pair", { timeout: 60_000 }, () => {
    const { from } = readData("tracks/index.json") as { from: string[] };
    let pairs = 0;
    for (const a of from) {
      for (const [b, row] of Object.entries(readData(`tracks/${a}.json`) as TrackFile)) {
        const tr = planTrajectory(by.get(a)!, by.get(b)!, decodeTrack(row));
        expect(tr.source).toBe("recorded");
        expect(distanceKm(tr.samples[0], by.get(a)!)).toBeLessThan(12);
        expect(distanceKm(tr.samples.at(-1)!, by.get(b)!)).toBeLessThan(12);
        expect(tr.samples.every((s) => Number.isFinite(s.headingDeg) && s.altM < 15_000)).toBe(true);
        pairs++;
      }
    }
    expect(pairs).toBeGreaterThan(4000);
  });
  it("falls back to an estimate", () => {
    expect(planTrajectory(by.get("LHR")!, by.get("FCO")!, null).source).toBe("estimated");
  });
});
