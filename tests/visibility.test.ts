import { describe, expect, it } from "vitest";
import {
  TerrainGrid, depressionDeg, destination, horizonDipDeg, horizonKm, lookAt, terrainBlocks, windowFactor,
} from "@/engine";

const plane = { lat: 40, lon: -100, altM: 11_000, headingDeg: 0 };
const target = (bearing: number, km: number, elevM = 500) => ({
  ...destination(plane, bearing, km), elevM, reliefM: 500,
});

describe("horizon", () => {
  it("is about 400 km away and 3 degrees down from cruise", () => {
    expect(horizonKm(11_000)).toBeGreaterThan(390);
    expect(horizonKm(11_000)).toBeLessThan(415);
    expect(horizonDipDeg(11_000)).toBeCloseTo(3.1, 1);
  });
  it("a sea-level target at the horizon appears exactly at the dip", () => {
    expect(depressionDeg(11_000, 0, horizonKm(11_000))).toBeCloseTo(horizonDipDeg(11_000), 1);
  });
});

describe("window geometry", () => {
  it("puts east on the right when flying north, and on the left when flying south", () => {
    expect(lookAt(plane, target(90, 60), 10)?.side).toBe("right");
    expect(lookAt({ ...plane, headingDeg: 180 }, target(90, 60), 10)?.side).toBe("left");
  });
  it("sees nothing straight ahead, behind or directly below", () => {
    expect(lookAt(plane, target(0, 60), 10)).toBeNull();
    expect(lookAt(plane, target(180, 60), 10)).toBeNull();
    expect(lookAt(plane, target(90, 2), 1)).toBeNull();
  });
  it("sees nothing beyond the horizon at low altitude", () => {
    expect(lookAt({ ...plane, altM: 300 }, target(90, 200, 0), 40)).toBeNull();
  });
  it("prefers nearer landmarks", () => {
    const near = lookAt(plane, target(90, 40), 10)!;
    const far = lookAt(plane, target(90, 180), 10)!;
    expect(near.quality).toBeGreaterThan(far.quality * 2);
  });
  it("is symmetric between sides", () => {
    for (const b of [30, 60, 90, 140]) expect(windowFactor(b)).toBeCloseTo(windowFactor(360 - b), 10);
  });
});

describe("terrain obstruction", () => {
  const grid = (wall: boolean) => {
    const elev = new Uint8Array(3600 * 1800);
    // A north-south wall about 4,600 m high at longitude 99.0 to 98.8 W.
    if (wall) for (let r = 400; r < 600; r++) for (let c = 810; c < 812; c++) elev[r * 3600 + c] = 188;
    return new TerrainGrid(elev, new Uint8Array((3600 * 1800) / 8));
  };
  const low = { ...plane, altM: 3000 };
  const t = target(90, 170, 300);
  it("blocks a low aircraft behind a ridge and not a clear path", () => {
    const look = lookAt(low, t, 20)!;
    expect(terrainBlocks(low, t, look, grid(true))).toBe(true);
    expect(terrainBlocks(low, t, look, grid(false))).toBe(false);
  });
  it("does not block the view from cruise", () => {
    const look = lookAt(plane, t, 20)!;
    expect(terrainBlocks(plane, t, look, grid(true))).toBe(false);
  });
});
