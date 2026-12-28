import * as Astronomy from "astronomy-engine";
import { describe, expect, it } from "vitest";
import {
  NearTerrain, type RunwayDirection, distanceKm, elevationFrom, estimateTrajectory, hasFavorite, initialBearing,
  likelyDirections, moon, moonFactor, norm180, sampleAt, toRad, trajectoryFromFixes, withRunways,
} from "@/engine";
import { decodeRunways } from "@/lib/decode";
import { readData } from "../scripts/data-node";

const SEA = { lat: 47.449, lon: -122.309, elevationM: 132 };
const PDX = { lat: 45.589, lon: -122.597, elevationM: 9 };
const SFO = { lat: 37.619, lon: -122.375, elevationM: 4 };
const way = (headingDeg: number, departureShare: number | null = null, arrivalShare = departureShare): RunwayDirection =>
  ({ headingDeg, names: "", departureShare, arrivalShare });

describe("runway directions", () => {
  for (const to of [PDX, SFO]) {
    for (const dep of [0, 90, 180, 270]) {
      it(`leaves toward ${dep} and lands from it, ${to === PDX ? "short" : "longer"} sector`, () => {
        const base = estimateTrajectory(SEA, to);
        const tr = withRunways(base, dep, dep);
        const { samples } = tr;
        const last = samples[samples.length - 1];
        const off = (a: number, b: number) => Math.abs(norm180(a - b));
        expect(off(initialBearing(samples[0], sampleAt(tr, 60)), dep)).toBeLessThan(26);
        expect(off(initialBearing(sampleAt(tr, tr.durationS - 60), last), dep)).toBeLessThan(26);
        expect(distanceKm(samples[0], SEA)).toBeLessThan(0.1);
        expect(distanceKm(last, to)).toBeLessThan(0.1);
        for (let i = 1; i < samples.length; i++) {
          expect(samples[i].t).toBeGreaterThan(samples[i - 1].t);
          expect(samples[i].groundSpeedKmh).toBeLessThan(1000);
        }
        // Only the ends move, so the middle stays where it was.
        const mid = base.samples[base.samples.length >> 1];
        expect(Math.min(...samples.map((s) => distanceKm(s, mid)))).toBeLessThan(12);
        expect(tr.durationS - base.durationS).toBeLessThan(1500);
      });
    }
  }
  it("leaves a flight alone when it already uses the runway", () => {
    const fixes = Array.from({ length: 40 }, (_, i) => ({ t: i * 60, lat: 45 + i * 0.1, lon: 10, altM: 5000 }));
    const tr = trajectoryFromFixes(fixes);
    expect(withRunways(tr, 5, 355)).toBe(tr);
    expect(withRunways(tr, null, null)).toBe(tr);
  });
  it("keeps the directions that are really used, most used first", () => {
    const list = [way(90, 0.05), way(270, 0.55), way(180, 0.4)];
    expect(likelyDirections(list, "departure").map((r) => r.headingDeg)).toEqual([270, 180]);
    expect(hasFavorite([way(270, 0.8), way(90, 0.2)], "arrival")).toBe(true);
    expect(hasFavorite([way(270), way(90)], "arrival")).toBe(false);
    expect(hasFavorite([], "arrival")).toBe(false);
  });
  it("has plausible data for a well-known airport", () => {
    const lax = decodeRunways(readData("runways.json"), "LAX");
    expect(lax[0].headingDeg).toBeGreaterThan(255);
    expect(lax[0].headingDeg).toBeLessThan(270);
    expect(lax[0].departureShare).toBeGreaterThan(0.9);
  });
});

describe("moon", () => {
  it("agrees with astronomy-engine to a degree in height and 3% in phase", () => {
    let height = 0;
    let phase = 0;
    for (let k = 0; k < 60; k++) {
      const date = new Date(Date.UTC(2025, 0, 3) + k * 86_400_000 * 13.37);
      const lat = -70 + (k * 37) % 140;
      const lon = -180 + (k * 71) % 360;
      const got = moon(date.getTime());
      const eq = Astronomy.Equator(Astronomy.Body.Moon, date, new Astronomy.Observer(lat, lon, 0), true, true);
      const ref = Astronomy.Horizon(date, new Astronomy.Observer(lat, lon, 0), eq.ra, eq.dec);
      const [p, l] = [toRad(lat), toRad(lon)];
      const el = elevationFrom(got.vector, Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p));
      // The reference is seen from the surface, which lowers the moon by up to 0.95 degrees.
      height = Math.max(height, Math.abs(el - 0.95 * Math.cos(toRad(ref.altitude)) - ref.altitude));
      phase = Math.max(phase, Math.abs(got.litFraction - Astronomy.Illumination(Astronomy.Body.Moon, date).phase_fraction));
    }
    expect(height).toBeLessThan(1);
    expect(phase).toBeLessThan(0.03);
  });
  it("only lights the ground when high and nearly full", () => {
    expect(moonFactor(1, 50)).toBeCloseTo(0.22);
    expect(moonFactor(0.5, 50)).toBeLessThan(0.05);
    expect(moonFactor(1, 2)).toBe(0);
  });
});

describe("terrain near airports", () => {
  it("reads cells inside the patch only, and across the date line", () => {
    const bytes = new Uint8Array(8 + 6);
    const head = new DataView(bytes.buffer);
    head.setInt16(0, 2250, true); // north edge at 45 N
    head.setInt16(2, 17_998, true); // west edge at 179.96 E
    head.setUint8(4, 2);
    head.setUint8(5, 3);
    bytes.set([0, 0, 255, 0, 0, 0], 8);
    const near = new NearTerrain(bytes);
    expect(near.elevation(44.99, -179.99)).toBe(8500);
    expect(near.elevation(44.97, 179.97)).toBe(0);
    expect(near.elevation(45.01, 179.97)).toBeNull();
    expect(near.elevation(44.99, -179.97)).toBeNull();
    expect(() => new NearTerrain(bytes.slice(0, 12))).toThrow();
  });
});
