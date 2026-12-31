import { describe, expect, it } from "vitest";
import { CloudNormals, type Landmark, clearShare, destination, estimateTrajectory, recommend } from "@/engine";
import { conditions } from "@/components/Itinerary";
import { layerDistance } from "@/lib/view/cloud-field";
import { explain } from "@/lib/explain";
import { loadClouds } from "../scripts/data-node";

const CELLS = 360 * 720;
/** The same sky everywhere, except west of a meridian. */
function sky(shares: number[], west = shares, meridian = -180): CloudNormals {
  const b = new Uint8Array(3 * CELLS);
  for (let layer = 0; layer < 3; layer++) {
    for (let i = 0; i < CELLS; i++) b[layer * CELLS + i] = 255 * ((i % 720) / 2 - 180 < meridian ? west : shares)[layer];
  }
  return new CloudNormals(b);
}
const valley = { lat: 45, lon: 10, elevM: 100, reliefM: 0 };
const summit = { lat: 45, lon: 10, elevM: 4100, reliefM: 4000 };

describe("typical cloud", () => {
  it("counts only the layers between the aircraft and the landmark", () => {
    const low = sky([0.4, 0.4, 0.4]);
    expect(clearShare(low.shares(45, 10), 11_100, valley, 60)).toBeCloseTo(0.4, 2);
    expect(clearShare(low.shares(45, 10), 11_100, summit, 60)).toBeCloseTo(1, 2); // the peak stands above low cloud
    expect(clearShare(low.shares(45, 10), 400, valley, 2)).toBeGreaterThan(0.8); // close by, with most of the cloud overhead
    expect(clearShare(low.shares(45, 10), 400, valley, 60)).toBeCloseTo(0.4, 2); // far off, through the same layer
    expect(clearShare(sky([1, 1, 0.5]).shares(45, 10), 13_200, summit, 60)).toBeCloseTo(0.5, 2);
  });
  it("stays between 0 and 1, and rises as the aircraft descends", () => {
    const s = sky([0.6, 0.3, 0.2]);
    let last = 0;
    for (let alt = 12_000; alt >= 100; alt -= 300) {
      const c = clearShare(s.shares(45, 10), alt, valley, 5);
      expect(c).toBeGreaterThanOrEqual(last);
      expect(c).toBeLessThanOrEqual(1);
      last = c;
    }
  });
  it("moves the pick away from a landmark that is usually hidden", () => {
    const mark = (id: number, lon: number): Landmark => ({
      id, name: `Hill ${id}`, category: "park", importance: 0.8, extentKm: 15, description: "", points: [{ lat: 41.5, lon, elevM: 200, reliefM: 100 }],
    });
    const base = estimateTrajectory({ lat: 35, lon: -100 }, { lat: 48, lon: -100 });
    const input = {
      trajectory: { ...base, crossTrackSigmaKm: () => 20 }, departureMs: Date.UTC(2026, 5, 20, 18), landmarks: [mark(1, -101.2), mark(2, -98.8)],
    };
    expect(recommend(input).verdict).toBe("even");
    const cloudyWest = recommend({ ...input, clouds: sky([1, 1, 1], [0.2, 0.2, 0.2], -100) });
    expect(cloudyWest).toMatchObject({ side: "right", verdict: "clear" });
    const hidden = cloudyWest.left.sightings[0];
    expect(hidden.clearShare).toBeLessThan(0.25);
    expect(conditions(hidden)).toContain("Often behind cloud");
    expect(explain(cloudyWest, "km", false, 6).join(" ")).toMatch(/in June, going by past years/);
    expect(explain(recommend(input), "km", false, 6).join(" ")).not.toMatch(/past years/);
  });
  it("matches well-known climates in the real data", () => {
    const at = (month: number, lat: number, lon: number) => loadClouds(month).shares(lat, lon)[2];
    expect(at(7, 30, 31)).toBeGreaterThan(0.85); // Cairo in summer
    expect(at(7, 19.1, 73.1)).toBeLessThan(0.35); // Mumbai in the monsoon
    expect(at(1, 19.1, 73.1)).toBeGreaterThan(0.75); // and in the dry season
    expect(at(7, 47.6, -122.3)).toBeGreaterThan(at(12, 47.6, -122.3) + 0.15); // Seattle
  });
});

describe("cloud layers in the window view", () => {
  it("puts a layer where the sight line meets it", () => {
    // Straight geometry close in: 9 km above the layer, 45 degrees down.
    expect(layerDistance(45, 10, 1)).toBeCloseTo(9, 1);
    expect(layerDistance(0, 10, 1)).toBe(Infinity); // passes over it
    expect(layerDistance(-45, 1, 5)).toBeCloseTo(4, 1); // looking up from below
    const edge = destination({ lat: 0, lon: 0 }, 90, layerDistance(3.5, 10, 1));
    expect(edge.lon).toBeGreaterThan(1);
  });
});
