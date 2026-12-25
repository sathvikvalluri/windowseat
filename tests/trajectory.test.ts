import { describe, expect, it } from "vitest";
import {
  distanceKm, estimateTrajectory, norm180, offsetTrajectory, sampleAt, trajectoryFromFixes,
} from "@/engine";

const at = (lat: number, lon: number, elevationM = 0) => ({ lat, lon, elevationM });
const ROUTES = {
  transcon: [at(40.69, -74.17), at(37.62, -122.37)],
  polar: [at(40.64, -73.78), at(22.31, 113.91)],
  dateline: [at(-33.95, 151.18), at(33.94, -118.41)],
  hop: [at(47.45, -122.31), at(45.59, -122.6)],
  highland: [at(-13.54, -71.94, 3310), at(-16.51, -68.19, 4061)],
} as const;

describe.each(Object.entries(ROUTES))("estimated trajectory: %s", (_, [a, b]) => {
  const tr = estimateTrajectory(a, b);
  it("starts and ends at the airports, at airport elevation", () => {
    expect(distanceKm(tr.samples[0], a)).toBeLessThan(0.01);
    expect(distanceKm(tr.samples.at(-1)!, b)).toBeLessThan(0.01);
    expect(tr.samples[0].altM).toBeCloseTo(a.elevationM, 3);
    expect(tr.samples.at(-1)!.altM).toBeCloseTo(b.elevationM, 3);
  });
  it("moves forward continuously and never exceeds cruise altitude", () => {
    for (let i = 1; i < tr.samples.length; i++) {
      const [p, q] = [tr.samples[i - 1], tr.samples[i]];
      expect(q.t).toBeGreaterThan(p.t);
      expect(distanceKm(p, q)).toBeLessThan(16);
      expect(q.altM).toBeLessThanOrEqual(tr.cruiseAltM + 1);
    }
  });
  it("points along the direction of travel", () => {
    for (let i = 5; i < tr.samples.length - 5; i += 7) {
      const s = tr.samples[i];
      if (Math.abs(s.lat) > 88) continue;
      const next = sampleAt(tr, s.t + 30);
      const dLon = norm180(next.lon - s.lon) * Math.cos((s.lat * Math.PI) / 180);
      const course = (Math.atan2(dLon, next.lat - s.lat) * 180) / Math.PI;
      expect(Math.abs(norm180(course - s.headingDeg))).toBeLessThan(3);
    }
  });
});

describe("trajectory behavior", () => {
  it("has a plausible transcontinental duration", () => {
    const tr = estimateTrajectory(...ROUTES.transcon);
    expect(tr.durationS / 3600).toBeGreaterThan(4.5);
    expect(tr.durationS / 3600).toBeLessThan(5.8);
  });
  it("reverses heading over the pole", () => {
    const tr = estimateTrajectory(at(75, 0), at(75, 180));
    expect(Math.abs(norm180(tr.samples[5].headingDeg))).toBeLessThan(1);
    expect(Math.abs(norm180(tr.samples.at(-5)!.headingDeg))).toBeGreaterThan(179);
  });
  it("offsets to the right of travel for positive k", () => {
    const tr = estimateTrajectory(at(0, 0), at(0, 20)); // due east, so right is south
    const mid = offsetTrajectory(tr, 1)[Math.floor(tr.samples.length / 2)];
    expect(mid.lat).toBeLessThan(-0.2);
  });
  it("rejects airports that are too close together", () => {
    expect(() => estimateTrajectory(at(0, 0), at(0, 0.05))).toThrow(RangeError);
  });
  it("accepts recorded fixes that are unsorted, duplicated and turning", () => {
    const tr = trajectoryFromFixes([
      { t: 1600, lat: 1, lon: 1, altM: 9000 },
      { t: 1000, lat: 0, lon: 0, altM: 9000 },
      { t: 1000, lat: 0, lon: 0, altM: 9000 },
      { t: 1300, lat: 0, lon: 1, altM: 9000 },
    ]);
    expect(tr.source).toBe("recorded");
    expect(tr.durationS).toBe(600);
    expect(tr.samples[2].headingDeg).toBeCloseTo(90, 0);
    expect(tr.samples.at(-2)!.headingDeg % 360).toBeCloseTo(0, 0);
  });
});
