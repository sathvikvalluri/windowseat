/**
 * Draw window views to PNG files with an installed Chromium, to see what a change does to them:
 *   npx tsx scripts/render-views.ts out-folder [numbers of the views to draw, such as 0,3] [width]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { sampleAt } from "@/engine";
import { decodeTrack, planTrajectory } from "@/lib/tracks";
import { zonedToUtc } from "@/lib/time";
import { loadAirports, readData } from "./data-node";
import type { Shot } from "./view-page";

const VIEWS: { route: [string, string]; at: string; share: number; side: "left" | "right"; clear?: boolean; wide?: boolean; turn?: number; /** Latitude, longitude, height in m and heading, instead of a moment of the flight. */ place?: [number, number, number, number] }[] = [
  { route: ["DEN", "LAX"], at: "2027-01-15 11:00", share: 0.435, side: "right" },
  { route: ["SEA", "PDX"], at: "2027-07-15 11:00", share: 0.4, side: "left" },
  { route: ["ZRH", "MXP"], at: "2027-07-15 10:00", share: 0.45, side: "left" },
  { route: ["EWR", "SFO"], at: "2027-07-15 08:00", share: 0.985, side: "right" },
  { route: ["LHR", "FCO"], at: "2027-01-15 11:00", share: 0.5, side: "right" },
  { route: ["ORD", "LGA"], at: "2027-01-15 18:30", share: 0.96, side: "left" },
  { route: ["SEA", "PDX"], at: "2027-07-15 11:00", share: 0.03, side: "left" },
  { route: ["SEA", "PDX"], at: "2027-07-15 11:00", share: 0.4, side: "left", clear: true, wide: true },
  { route: ["ZRH", "MXP"], at: "2027-07-15 10:00", share: 0.45, side: "left", clear: true },
  { route: ["LHR", "JFK"], at: "2027-07-15 11:00", share: 0.5, side: "right", clear: true, place: [48.852, 2.276, 500, -35] },
  { route: ["LHR", "JFK"], at: "2027-07-15 11:00", share: 0.5, side: "left", clear: true, place: [37.79, -122.52, 1200, 130] },
  { route: ["LHR", "JFK"], at: "2027-07-15 11:00", share: 0.5, side: "left", clear: true, place: [40.70, -74.06, 1000, 165] },
  { route: ["LHR", "JFK"], at: "2027-07-15 01:30", share: 0.5, side: "left", clear: true, place: [40.70, -74.06, 1000, 165] },
];
const [out = "views", only, width = "432"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const airports = new Map(loadAirports().map((a) => [a.iata, a]));

const script = (await build({
  entryPoints: ["scripts/view-page.ts"], bundle: true, write: false, format: "iife", tsconfig: "tsconfig.json", define: { "process.env.NEXT_PUBLIC_DATA_VERSION": '"dev"' },
})).outputFiles[0].text;
const proxy = process.env.HTTPS_PROXY;
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  proxy: proxy ? { server: proxy, bypass: "localhost" } : undefined,
});
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) console.log(m.text()); });
page.on("pageerror", (e) => console.log(e.message));
await page.route("http://localhost/**", (r) => {
  const { pathname } = new URL(r.request().url());
  if (pathname === "/") return r.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" });
  try { return r.fulfill({ body: readFileSync(path.join("public", pathname)) }); } catch { return r.fulfill({ status: 404 }); }
});
await page.goto("http://localhost/");
await page.addScriptTag({ content: script });

for (const [n, v] of VIEWS.entries()) {
  if (only && !only.split(",").includes(String(n))) continue;
  const [from, to] = v.route.map((c) => airports.get(c)!);
  let track = null;
  try { track = readData(`tracks/${from.iata}.json`)[to.iata]; } catch { /* none recorded from here */ }
  const trajectory = planTrajectory(from, to, track ? decodeTrack(track) : null, {});
  const s = v.share * trajectory.durationS;
  const [date, time] = v.at.split(" ");
  const shot: Shot = {
    state: sampleAt(trajectory, s), side: v.side, epochMs: zonedToUtc(date, time, from.timeZone)! + s * 1000, month: v.clear ? null : Number(date.slice(5, 7)),
    shapesLat: (from.lat + to.lat) / 2, width: Number(width) * (v.wide ? 2 : 1), height: Math.round(Number(width) * (v.wide ? 1.1 : 1 / 0.72)),
    airports: [from, to].map(({ iata, lat, lon }) => ({ iata, lat, lon })), wide: v.wide, turn: v.turn,
  };
  if (v.place) {
    const [lat, lon, altM, headingDeg] = v.place;
    Object.assign(shot, { state: { ...shot.state, lat, lon, altM, headingDeg }, epochMs: zonedToUtc(date, time, "UTC")! + (lon < -20 ? 8 : 0) * 3600_000, shapesLat: lat });
  }
  const r = await page.evaluate((x) => (window as unknown as { shoot(s: unknown): Promise<{ url: string; ms: number; error: number }> }).shoot(x), shot);
  writeFileSync(path.join(out, `${n}-${v.route.join("-")}-${v.side}.png`), Buffer.from(r.url.split(",")[1], "base64"));
  console.log(n, v.route.join("-"), Math.round(shot.state.altM), "m,", r.ms.toFixed(0), "ms", r.error || "");
}
await browser.close();
