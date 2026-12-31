import { describe, expect, it } from "vitest";
import { CloudNormals, type Side, depressionDeg, destination } from "@/engine";
import { Atmosphere } from "@/lib/view/atmosphere";
import { heightAt, layerDistance, patterns } from "@/lib/view/cloud-field";
import { type Ground, ASPECT, renderView } from "@/lib/view/render";
import { FINE_ZOOM, SATELLITE_ZOOM, Satellite, satelliteFiles } from "@/lib/view/satellite";
import { DetailTerrain, withoutSpikes } from "@/lib/view/terrain-tiles";
import { mapX, mapY, tilesNear } from "@/lib/view/tiles";
import { loadTerrain } from "../scripts/data-node";

const NOON = Date.UTC(2027, 5, 20, 12);
const field: Ground = { elevation: () => 0, isWater: () => false, color: (_a, _b, _c, out) => { out[0] = 110; out[1] = 120; out[2] = 70; return true; } };
const W = 90;
const look = (over: { side?: Side; epochMs?: number; altM?: number; clouds?: CloudNormals | null; ground?: Ground } = {}) => {
  const { ground = field, ...scene } = over;
  const v = renderView({ side: "left", lat: 40, lon: 0, altM: 10_000, headingDeg: 90, epochMs: NOON, clouds: null, cities: [], shapesLat: 40, ...scene }, ground, W);
  const at = (x: number, y: number) => [...v.data.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  const mean = (y0: number, y1: number) => {
    let sum = 0;
    for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) sum += (at(x, y)[0] + at(x, y)[1] + at(x, y)[2]) / 3;
    return sum / ((y1 - y0) * W);
  };
  return { ...v, at, mean };
};
const cloud = (clear: number) => new CloudNormals(new Uint8Array(3 * 360 * 720).fill(Math.round(255 * clear)));

describe("the drawn window view", () => {
  it("has blue sky above, ground below, and haze that builds with distance", () => {
    const v = look();
    expect(v.height).toBe(Math.round(W / ASPECT));
    const [r, , b] = v.at(45, 2);
    expect(b).toBeGreaterThan(r + 40);
    const near = v.at(45, v.height - 2);
    const far = v.at(45, Math.round(v.height * 0.46));
    expect(near[1]).toBeGreaterThan(near[2]); // green field close by
    expect(far[2] - far[1]).toBeGreaterThan(near[2] - near[1]); // turning blue far away
  });
  it("gives the same picture for the same input", () => {
    expect(look({ clouds: cloud(0.5) }).data).toEqual(look({ clouds: cloud(0.5) }).data);
  });
  it("stands a mountain up where it is, on the side where it is", () => {
    // 40 km north of an eastbound flight: ahead of the left window and out of sight from the right.
    const peak = destination({ lat: 40, lon: 0 }, 0, 40);
    const ground: Ground = {
      ...field, elevation: (lat, lon) => Math.max(0, 9000 - 900 * Math.hypot((lat - peak.lat) * 111, (lon - peak.lon) * 85)),
      color: (lat, lon, _k, out) => { const hill = Math.hypot((lat - peak.lat) * 111, (lon - peak.lon) * 85) < 10; out[0] = hill ? 250 : 40; out[1] = out[2] = hill ? 0 : 40; return true; },
    };
    const reds = (side: Side) => {
      const v = look({ side, ground });
      const rows: number[] = [];
      for (let y = 0; y < v.height; y++) if (v.at(45, y)[0] > v.at(45, y)[1] * 1.3) rows.push(y);
      return rows;
    };
    const rows = reds("left");
    const summitRow = (depressionDeg(10_000, 9000, 40) + 25) / (54 / W);
    expect(Math.abs(rows[0] - summitRow)).toBeLessThan(3);
    expect(reds("right")).toHaveLength(0);
  });
  it("darkens at night and lets more cloud hide more ground", () => {
    const h = Math.round(W / ASPECT);
    expect(look({ epochMs: Date.UTC(2027, 5, 21, 0) }).mean(0, h)).toBeLessThan(0.4 * look().mean(0, h));
    const below = [1, 0.6, 0.15].map((c) => look({ clouds: cloud(c) }).mean(Math.round(h * 0.6), h));
    expect(below[1]).toBeGreaterThan(below[0]);
    expect(below[2]).toBeGreaterThan(below[1]);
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
  const solid = (r: number) => { const d = new Uint8ClampedArray(512 * 512 * 4); for (let i = 0; i < d.length; i += 4) { d[i] = r; d[i + 3] = 255; } return d; };
  const here = { lat: 47, lon: 8 };
  const key = (zoom: number) => `${Math.floor(mapX(here.lon) * 2 ** zoom)}/${Math.floor(mapY(here.lat) * 2 ** zoom)}`;

  it("uses sharp images near, coarse ones far, and says when it has none", async () => {
    const index = { tiles: [key(SATELLITE_ZOOM)], near: [], fine: [key(FINE_ZOOM)] };
    const s = new Satellite(index, async (url) => solid(url.includes("/9/") ? 200 : 100), () => {});
    const out: [number, number, number] = [0, 0, 0];
    expect(s.color(here.lat, here.lon, 0.05, out)).toBe(false);
    await s.request(here);
    expect(s.color(here.lat, here.lon, 0.05, out)).toBe(true);
    expect(out[0]).toBeCloseTo(200);
    s.color(here.lat, here.lon, 2, out);
    expect(out[0]).toBeCloseTo(100);
    expect(s.color(-47, 8, 0.05, out)).toBe(false);
    expect(satelliteFiles(index, [here], [])).toEqual([`satellite/7/${key(7)}.webp`, `satellite/9/${key(9)}.webp`]);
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
    await t.request(here, true);
    expect(t.elevation(here.lat, here.lon)).toBe(loadTerrain().elevation(here.lat, here.lon));
    fail = false;
    await t.request(here, true);
    expect(t.elevation(here.lat, here.lon)).toBe(1280);
  });
});
