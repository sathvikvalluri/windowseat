/**
 * Draw window views to PNG files, to see what a change does to them:
 *   npx tsx scripts/render-views.ts out-folder [width] [numbers of the views to draw, such as 0,3]
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { sampleAt } from "@/engine";
import { decodeTrack, planTrajectory } from "@/lib/tracks";
import { DetailTerrain } from "@/lib/view/terrain-tiles";
import { type Ground, renderView } from "@/lib/view/render";
import { Satellite, type SatelliteIndex } from "@/lib/view/satellite";
import { zonedToUtc } from "@/lib/time";
import { loadAirports, loadClouds, loadLandmarks, loadTerrain, readData } from "./data-node";

const VIEWS: [from: string, to: string, date: string, time: string, share: number, side: "left" | "right"][] = [
  ["DEN", "LAX", "2027-01-15", "11:00", 0.435, "right"],
  ["SEA", "PDX", "2027-07-15", "11:00", 0.4, "left"],
  ["ZRH", "MXP", "2027-07-15", "10:00", 0.45, "left"],
  ["EWR", "SFO", "2027-07-15", "08:00", 0.985, "right"],
  ["LHR", "FCO", "2027-01-15", "11:00", 0.5, "right"],
  ["DEN", "LAX", "2027-07-15", "18:30", 0.6, "right"],
  ["ORD", "LGA", "2027-01-15", "18:30", 0.93, "left"],
  ["SEA", "PDX", "2027-07-15", "11:00", 0.03, "left"],
];
const [out = "views", width = "432", only] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const airports = new Map(loadAirports().map((a) => [a.iata, a]));
const cities = loadLandmarks().filter((l) => l.category === "city");
const grid = loadTerrain();
const read = async (url: string) => {
  const bytes = url.startsWith("/data/") ? readFileSync(path.join("public", url.split("?")[0])) : Buffer.from(await (await fetch(url)).arrayBuffer());
  return new Uint8ClampedArray(await sharp(bytes).ensureAlpha().raw().toBuffer());
};
const terrain = new DetailTerrain(grid, read, () => {});
const satellite = new Satellite({ fine: [], ...(readData("satellite/index.json") as object) } as unknown as SatelliteIndex, read, () => {});
const ground: Ground = {
  elevation: (a, b) => terrain.elevation(a, b), isWater: (a, b) => terrain.isWater(a, b), color: (a, b, km, c) => satellite.color(a, b, km, c),
};
for (const [n, [f, t, date, time, share, side]] of VIEWS.entries()) {
  if (only && !only.split(",").includes(String(n))) continue;
  const [from, to] = [airports.get(f)!, airports.get(t)!];
  let track = null;
  try { track = readData(`tracks/${f}.json`)[t]; } catch { /* none recorded from here */ }
  const trajectory = planTrajectory(from, to, track ? decodeTrack(track) : null, {});
  const s = share * trajectory.durationS;
  const at = sampleAt(trajectory, s);
  await Promise.all([terrain.request(at, true), satellite.request(at), satellite.airports([from, to])]);
  const epochMs = zonedToUtc(date, time, from.timeZone)! + s * 1000;
  for (const cloudy of [true, false]) {
    const started = performance.now();
    const view = renderView({ side, ...at, epochMs, clouds: cloudy ? loadClouds(Number(date.slice(5, 7))) : null, cities, shapesLat: (from.lat + to.lat) / 2 }, ground, Number(width));
    const ms = performance.now() - started;
    const name = `${n}-${f}-${t}-${side}${cloudy ? "" : "-clear"}.png`;
    await sharp(view.data, { raw: { width: view.width, height: view.height, channels: 4 } }).png().toFile(path.join(out, name));
    console.log(name, `${Math.round(at.altM)} m, ${ms.toFixed(0)} ms`);
  }
}
