import { describe, expect, it } from "vitest";
import {
  type Landmark, type Preference, type Trajectory, destination, estimateTrajectory, lightFactor, recommend,
} from "@/engine";
import { explain } from "@/lib/explain";
import { zonedToUtc } from "@/lib/time";
import { loadAirports, loadLandmarks, loadTerrain } from "../scripts/data-node";

const mark = (name: string, lat: number, lon: number, over: Partial<Landmark> = {}): Landmark => ({
  id: 1, name, category: "mountain", importance: 0.9, extentKm: 15, description: "",
  points: [{ lat, lon, elevM: 3000, reliefM: 2000 }], ...over,
});
// Synthetic scenes use a well-known route, so they test geometry and not route uncertainty.
const known = (tr: Trajectory): Trajectory => ({ ...tr, crossTrackSigmaKm: () => 20 });
const unsure = estimateTrajectory({ lat: 35, lon: -100 }, { lat: 48, lon: -100 });
const north = known(unsure);
const south = known(estimateTrajectory({ lat: 48, lon: -100 }, { lat: 35, lon: -100 }));
const noon = Date.UTC(2026, 5, 20, 18);
const run = (tr: typeof north, landmarks: Landmark[], departureMs = noon, preferences: Preference[] = []) =>
  recommend({ trajectory: tr, departureMs, landmarks, preferences });

describe("recommendation on synthetic scenes", () => {
  const east = mark("East Peak", 41.5, -98.7);
  it("picks the side the landmark is on, and flips with direction", () => {
    expect(run(north, [east])).toMatchObject({ side: "right", verdict: "clear", pathsAgreeing: 5 });
    expect(run(south, [east])).toMatchObject({ side: "left", verdict: "clear" });
  });
  it("is less sure when the route itself is uncertain", () => {
    expect(run(unsure, [east]).pathsAgreeing).toBeLessThan(run(north, [east]).pathsAgreeing);
  });
  it("declines to choose when the sides are balanced", () => {
    const west = mark("West Peak", 41.5, -101.3, { id: 2 });
    const r = run(north, [east, west]);
    expect(r.verdict).toBe("even");
    expect(r.side).toBeNull();
  });
  it("is not certain about a landmark almost under the path", () => {
    const r = run(north, [mark("Close Peak", 41.5, -99.95)]);
    expect(r.verdict).not.toBe("clear");
  });
  it("finds nothing to recommend with no landmarks", () => {
    const r = run(north, []);
    expect(r.side).toBeNull();
    expect(r.sparse).toBe(true);
    expect(explain(r)[0]).toMatch(/Little is likely to be visible/);
  });
  it("hides mountains at night but keeps cities", () => {
    const night = Date.UTC(2026, 5, 20, 5);
    expect(run(north, [east], night).right.sightings).toHaveLength(0);
    expect(run(north, [{ ...east, category: "city" }], night).right.sightings).toHaveLength(1);
  });
  it("follows preferences", () => {
    const city = mark("West City", 41.5, -101.2, { id: 2, category: "city" });
    expect(run(north, [east, city], noon, ["nature"]).side).toBe("right");
    expect(run(north, [east, city], noon, ["cities"]).side).toBe("left");
  });
  it("explains itself using only computed sightings", () => {
    const r = run(north, [east]);
    const text = explain(r, "mi").join(" ");
    expect(text).toContain("East Peak");
    expect(text).toContain(`${Math.round(r.right.sightings[0].window.distanceKm * 0.621371)} mi`);
    expect(text).not.toMatch(/%/);
  });
  it("is deterministic", () => {
    expect(run(north, [east])).toEqual(run(north, [east]));
  });
});

describe("sun", () => {
  it("puts sunset on the right flying south and on the left flying north", () => {
    const dusk = Date.UTC(2026, 2, 21, 0, 10); // equinox, about sunset at 100 W
    const n = run(north, [], dusk, ["sunsets"]);
    const s = run(south, [], dusk, ["sunsets"]);
    expect(n.sun.events[0]).toMatchObject({ kind: "sunset", side: "left" });
    expect(s.sun.events[0]).toMatchObject({ kind: "sunset", side: "right" });
    expect([n.side, s.side]).toEqual(["left", "right"]);
  });
  it("avoiding the sun picks the shaded side", () => {
    const morning = Date.UTC(2026, 5, 20, 14);
    const r = run(north, [], morning, ["avoid-sun"]);
    expect(r.sun.directSunMin.right).toBeGreaterThan(r.sun.directSunMin.left);
    expect(r.left.sun).toBeGreaterThan(r.right.sun);
  });
  it("lights cities, not mountains, in the dark", () => {
    expect(lightFactor("mountain", -20)).toBe(0);
    expect(lightFactor("city", -20)).toBeCloseTo(0.9);
    expect(lightFactor("mountain", 30)).toBe(1);
  });
});

describe("real routes", () => {
  const airports = new Map(loadAirports().map((a) => [a.iata, a]));
  const landmarks = loadLandmarks();
  const terrain = loadTerrain();
  const fly = (from: string, to: string, date = "2026-06-20", time = "10:00") => {
    const [a, b] = [airports.get(from)!, airports.get(to)!];
    return recommend({
      trajectory: estimateTrajectory(a, b), departureMs: zonedToUtc(date, time, a.timeZone)!, landmarks, terrain,
    });
  };
  const top = (r: ReturnType<typeof fly>, side: "left" | "right") => r[side].sightings.map((s) => s.landmark.name);

  it("Seattle to Portland: the volcanoes are on the left", () => {
    const r = fly("SEA", "PDX");
    expect(r.side).toBe("left");
    expect(top(r, "left").slice(0, 3)).toContain("Mount Rainier");
    expect(top(r, "right")).not.toContain("Mount Rainier");
  });
  it("Portland to Seattle: they are on the right", () => {
    expect(fly("PDX", "SEA").side).toBe("right");
  });
  it("Zurich to Milan: the Matterhorn is on the right", () => {
    const r = fly("ZRH", "MXP");
    expect(r.side).toBe("right");
    expect(top(r, "right")).toContain("Matterhorn");
  });
  it.each([["JFK", "HKG"], ["SYD", "LAX"], ["NAN", "HNL"], ["AKL", "SCL"], ["ANC", "KEF"], ["LHR", "FCO"]])(
    "%s to %s gives finite, ordered, internally consistent results", (a, b) => {
      const r = fly(a, b);
      for (const side of ["left", "right"] as const) {
        expect(r[side].score).toBeGreaterThanOrEqual(0);
        expect(r[side].score).toBeLessThanOrEqual(100);
        for (const s of r[side].sightings) {
          expect(Number.isFinite(s.value)).toBe(true);
          expect(s.window.startS).toBeLessThanOrEqual(s.window.bestS);
          expect(s.window.endS).toBeGreaterThanOrEqual(s.window.bestS);
          expect(s.window.relativeBearingDeg < 180 ? "right" : "left").toBe(side);
          expect(destination(s.window.point, 0, 0).lat).toBeCloseTo(s.window.point.lat, 6);
        }
      }
    });
});
