import { describe, expect, it } from "vitest";
import { type Landmark, type Sighting, type TrajectorySample, depressionDeg, destination, estimateTrajectory, sampleAt } from "@/engine";
import { Player, paceAt, smoothAt } from "@/lib/player";
import { Atmosphere } from "@/lib/view/atmosphere";
import { CELL_DEG, cellOf, cellsNear, decodeBoxes } from "@/lib/view/buildings";
import { project, windowCamera } from "@/lib/view/camera";
import { heightAt, layerDistance, patterns } from "@/lib/view/cloud-field";
import { CELLS, Heights, LEVELS, STORED } from "@/lib/view/heights";
import { labelsIn } from "@/lib/view/painter";
import { FINE_ZOOM, SATELLITE_ZOOM, satelliteFiles } from "@/lib/view/satellite";
import { DetailTerrain, withoutSpikes } from "@/lib/view/terrain-tiles";
import { mapX, mapY, tilesNear } from "@/lib/view/tiles";
import { loadAirports, loadTerrain, readBytes, readData } from "../scripts/data-node";

const at = (over: Partial<TrajectorySample> = {}): TrajectorySample =>
  ({ t: 600, lat: 40, lon: 0, altM: 10_000, headingDeg: 90, distanceKm: 100, groundSpeedKmh: 800, ...over });

describe("where things appear in a window", () => {
  // 40 km north of an eastbound flight: straight out of the left window and out of sight from the right.
  const peak = destination({ lat: 40, lon: 0 }, 0, 40);
  it("puts a peak on the side where it is, at the height the engine gives it", () => {
    const camera = windowCamera("left", 90);
    const p = project(camera, 0.73, at(), peak, 9000)!;
    expect(p.x).toBeCloseTo(0.5, 1);
    // Angle below the horizontal, from the row: the picture is flat, so it goes with the tangent.
    const t = Math.tan((camera.fov / 2) * Math.PI / 180);
    const down = -camera.pitch + (Math.atan((p.y - 0.5) * 2 * t) * 180) / Math.PI;
    expect(Math.abs(down - depressionDeg(10_000, 9000, 40))).toBeLessThan(0.15);
    expect(project(windowCamera("right", 90), 0.73, at(), peak, 9000)).toBeNull();
  });
  it("moves what lies ahead toward the nose", () => {
    const ahead = destination({ lat: 40, lon: 0 }, 15, 40);
    expect(project(windowCamera("left", 90), 1, at(), ahead, 0)!.x).toBeGreaterThan(0.6); // the nose is to the right, seen from the left side
    expect(project(windowCamera("right", 270), 1, at({ headingDeg: 270 }), ahead, 0)!.x).toBeGreaterThan(0.6);
  });
  it("names a landmark only while it is in view", () => {
    const landmark = { id: 7, name: "Peak", points: [{ ...peak, elevM: 4000, reliefM: 3000 }] } as Landmark;
    const sighting = { landmark, side: "left", value: 0.5, window: { startS: 500, endS: 700, point: peak } } as Sighting;
    const names = (t: number, side: "left" | "right") => labelsIn([sighting], at({ t }), windowCamera(side, 90), 0.73).map((l) => l.name);
    expect(names(600, "left")).toEqual(["Peak"]);
    expect(names(600, "right")).toEqual([]);
    expect(names(900, "left")).toEqual([]);
  });
});

describe("playback", () => {
  const airports = loadAirports();
  const tr = estimateTrajectory(airports.find((a) => a.iata === "SEA")!, airports.find((a) => a.iata === "PDX")!);
  it("turns without jumps and stays on the path", () => {
    for (let t = 0; t < tr.durationS - 5; t += 5) {
      const [a, b] = [smoothAt(tr, t), smoothAt(tr, t + 5)];
      expect(Math.abs(((b.headingDeg - a.headingDeg + 540) % 360) - 180)).toBeLessThan(12);
      expect(a.lat).toBe(sampleAt(tr, t).lat);
    }
  });
  it("runs slower near the ground", () => {
    expect(paceAt(300)).toBeLessThan(0.5);
    expect(paceAt(9000)).toBe(1);
  });
  it("tells the page where a jump ends at once, and cuts when it is far", () => {
    const told: number[] = [];
    const p = new Player((t) => told.push(t));
    p.load(tr);
    p.seek(1500, true);
    expect([p.t, p.moving, told.at(-1)]).toEqual([1500, false, 1500]);
    p.seek(200);
    expect([p.t, told.at(-1)]).toEqual([200, 200]);
  });
});

describe("ground heights around the aircraft", () => {
  const flat = loadTerrain();
  const terrain = new DetailTerrain(flat, async () => { throw new Error("offline"); }, () => {});
  it("keep their points fixed to the ground as the aircraft moves", { timeout: 20_000 }, () => {
    const h = new Heights(terrain);
    expect(new Set(h.update(46, 8).map((c) => c.k)).size).toBe(LEVELS);
    const value = (k: number, x: number, y: number) => h.data[k][((y & (STORED - 1)) * STORED + (x & (STORED - 1))) * 2];
    const [x, y] = [h.first[0][0] + 150, h.first[0][1] + 120];
    const before = value(0, x, y);
    expect(before).toBeGreaterThan(0.2); // the Alps
    h.update(46.05, 8.06);
    expect(h.first[0][0]).not.toBe(x - 150);
    expect(value(0, x, y)).toBe(before);
    // A fresh grid at the new place agrees everywhere.
    const fresh = new Heights(terrain);
    fresh.update(46.05, 8.06);
    expect(h.data).toEqual(fresh.data);
    const p = h.place(0, 46.05, 8.06);
    expect(Math.abs(p.east + (CELLS / 2) * p.step)).toBeLessThan(2 * p.step);
  });
});

describe("buildings", () => {
  /** Boxes near a place, as east and north in meters from it. */
  const near = (lat: number, lon: number, reachM: number) => {
    const g = decodeBoxes(cellOf(lat, lon), readBytes(`buildings/${cellOf(lat, lon)}.bin`));
    const k = Math.cos((lat * Math.PI) / 180) * 6_371_000;
    const merc = (v: number) => Math.asinh(Math.tan((v * Math.PI) / 180));
    return Array.from({ length: g.count }, (_, i) => g.boxes.slice(i * 9, i * 9 + 9)).map((b) => ({
      east: (g.lon * Math.PI / 180 + b[0] - lon * Math.PI / 180) * k, north: (merc(g.lat) + b[1] - merc(lat)) * k, topM: b[7] * 1000, kind: b[5],
    })).filter((b) => Math.hypot(b.east, b.north) < reachM);
  };
  it("stand where they are and as tall as they are", () => {
    for (const [lat, lon, m] of [[48.8584, 2.2945, 330], [25.1972, 55.2743, 828], [40.7484, -73.9857, 443], [37.8254, -122.4793, 227], [37.8142, -122.4778, 227]]) {
      expect(Math.abs(Math.max(...near(lat, lon, 90).map((b) => b.topM)) - m) / m).toBeLessThan(0.12);
    }
  });
  it("are listed for the squares around a place, across the date line too", () => {
    expect(new Set(readData("buildings/index.json") as string[]).has(cellOf(48.86, 2.29))).toBe(true);
    const cells = cellsNear({ lat: 0, lon: 179.9 }, 60);
    expect(cells).toContain(cellOf(0.1, 179.9));
    expect(cells).toContain(cellOf(0.1, -179.9));
    expect(CELL_DEG).toBe(0.5);
  });
});

describe("light and cloud shapes", () => {
  it("reddens a low sun and lets less through a longer path", () => {
    const low = new Atmosphere(10, 2).sun;
    const high = new Atmosphere(10, 60).sun;
    expect(low[0] / low[2]).toBeGreaterThan(1.5 * (high[0] / high[2]));
    const near = [...new Atmosphere(10, 45).through(20, 0, [0, 0, 0])];
    const far = [...new Atmosphere(10, 45).through(200, 0, [0, 0, 0])];
    far.forEach((v, i) => expect(v).toBeLessThan(near[i]));
    expect(far[2]).toBeLessThan(far[0]); // blue is scattered out first
  });
  it("covers the share of sky it is asked to", () => {
    for (const v of Object.values(patterns())) for (const c of [0.1, 0.5, 0.8]) {
      expect(v.reduce((n, x) => n + (x < c ? 1 : 0), 0) / v.length).toBeCloseTo(c, 2);
    }
  });
  it("finds the height of a sight line at the distance where it meets a layer", () => {
    for (const dep of [4, 12, 40]) expect(heightAt(dep, 10, layerDistance(dep, 10, 1.3))).toBeCloseTo(1.3, 6);
  });
});

describe("ground tiles", () => {
  const here = { lat: 47, lon: 8 };
  const key = (zoom: number) => `${Math.floor(mapX(here.lon) * 2 ** zoom)}/${Math.floor(mapY(here.lat) * 2 ** zoom)}`;

  it("lists the satellite files along a path, for saving a flight", () => {
    const index = { tiles: [key(SATELLITE_ZOOM)], near: [], fine: [key(FINE_ZOOM)], sharp: [[4, 47.1, 8.1], [5, 20, 8]] as [number, number, number][] };
    expect(satelliteFiles(index, [here], [])).toEqual([`satellite/7/${key(7)}.webp`, `satellite/9/${key(9)}.webp`, "satellite/sharp/4.webp"]);
  });
  it("lists tiles nearest first and wraps around the date line", () => {
    const list = tilesNear({ lat: 0, lon: 179.9 }, 200, 7).map(([x]) => x);
    expect(list).toContain(127);
    expect(list).toContain(0);
  });
  it("drops stray heights and keeps real summits", () => {
    const river = new Float32Array(400).fill(10);
    river[210] = 2386;
    river[211] = 1200;
    expect(Math.max(...withoutSpikes(river, 20))).toBe(10);
    // A cone with 45 degree sides, at 200 m between points.
    const cone = Float32Array.from({ length: 400 }, (_, i) => Math.max(0, 3000 - 200 * Math.hypot((i % 20) - 10, Math.floor(i / 20) - 10)));
    expect(withoutSpikes(cone, 20)[210]).toBe(3000);
  });
  it("falls back to the bundled elevation when a tile will not load, and tries again later", async () => {
    let fail = true;
    const t = new DetailTerrain(loadTerrain(), async () => {
      if (fail) throw new Error("offline");
      const d = new Uint8ClampedArray(256 * 256 * 4);
      for (let i = 0; i < d.length; i += 4) d[i] = 128 + 5; // 1,280 m
      return d;
    }, () => {});
    await t.request({ ...here, altM: 9000 });
    expect(t.elevation(here.lat, here.lon)).toBeCloseTo(loadTerrain().elevation(here.lat, here.lon), 6);
    fail = false;
    await t.request({ ...here, altM: 9000 });
    expect(t.elevation(here.lat, here.lon)).toBe(1280);
  });
});
