import { describe, expect, it } from "vitest";
import { destination, distanceKm, greatCircle, initialBearing, norm180 } from "@/engine";

const JFK = { lat: 40.6398, lon: -73.7789 };
const LHR = { lat: 51.4706, lon: -0.4619 };

describe("great-circle geometry", () => {
  it("matches the published JFK to LHR distance within 0.5%", () => {
    expect(distanceKm(JFK, LHR) / 5555).toBeCloseTo(1, 2);
  });
  it("bends north across the Atlantic", () => {
    expect(greatCircle(JFK, LHR)(0.5).lat).toBeGreaterThan(51.5);
    expect(initialBearing(JFK, LHR)).toBeCloseTo(51.4, 0);
  });
  it("crosses the date line without a jump", () => {
    const path = greatCircle({ lat: 35, lon: 170 }, { lat: 35, lon: -170 });
    for (let f = 0; f < 1; f += 0.05) {
      expect(Math.abs(norm180(path(f + 0.05).lon - path(f).lon))).toBeLessThan(1.2);
    }
    expect(Math.abs(path(0.5).lon)).toBeCloseTo(180, 5);
  });
  it("passes over the pole", () => {
    const p = greatCircle({ lat: 80, lon: 0 }, { lat: 80, lon: 180 })(0.5);
    expect(p.lat).toBeCloseTo(90, 5);
  });
  it("destination inverts distance and bearing", () => {
    for (const [b, d] of [[10, 50], [135, 900], [271, 4000]]) {
      const q = destination(JFK, b, d);
      expect(distanceKm(JFK, q)).toBeCloseTo(d, 5);
      expect(initialBearing(JFK, q)).toBeCloseTo(b, 5);
    }
  });
});
