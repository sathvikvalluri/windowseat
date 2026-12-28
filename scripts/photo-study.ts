/**
 * Two checks of the engine against what people really saw.
 *
 *   npx tsx scripts/photo-study.ts commons            photos others took, from pipeline/fetch_window_photos.py
 *   npx tsx scripts/photo-study.ts log studies/x.csv  sightings noted on real flights, see studies/README.md
 */
import { readFileSync } from "node:fs";
import { type Landmark, type Side, distanceKm, initialBearing, lookAt, recommend, terrainBlocks } from "@/engine";
import { mergeSightings } from "@/components/Itinerary";
import { type TrackFile, decodeTrack, planTrajectory } from "@/lib/tracks";
import { zonedToUtc } from "@/lib/time";
import { airportInputs, loadAirports, loadLandmarks, loadTerrain, readData } from "./data-node";

const landmarks = loadLandmarks();
const terrain = loadTerrain();
const plain = (s: string) => ` ${s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
const pct = (a: number, b: number) => `${a} of ${b} (${b ? Math.round((100 * a) / b) : 0}%)`;
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

interface Shot { title: string; lat: number; lon: number; altM: number; text: string }

function commons() {
  const shots: Shot[] = JSON.parse(readFileSync("pipeline/cache/window_photos.json", "utf8"));
  // One photo per series: many are taken seconds apart and would count the same view repeatedly.
  const kept: Shot[] = [];
  for (const s of shots) if (!kept.some((k) => distanceKm(k, s) < 15)) kept.push(s);

  let pairs = 0;
  let visible = 0;
  const ours: number[] = [];
  const closest: number[] = [];
  const pool: number[] = [];
  const missed: string[] = [];
  let photosWithName = 0;
  for (const shot of kept) {
    const text = plain(shot.text);
    const near = landmarks.flatMap((landmark) => {
      if (landmark.category === "coast") return [];
      const point = landmark.points.reduce((a, b) => (distanceKm(shot, a) <= distanceKm(shot, b) ? a : b));
      const km = distanceKm(shot, point);
      return km < 330 ? [{ landmark, point, km }] : [];
    });
    // The photo does not say which way the aircraft was heading, so allow the landmark to sit straight out of a window.
    const scored = near.map(({ landmark, point, km }) => {
      const from = { ...shot, headingDeg: initialBearing(shot, point) + 90 };
      const look = lookAt(from, point, landmark.extentKm);
      const seen = look && !terrainBlocks(from, point, look, terrain) ? look.quality : 0;
      return { landmark, km, seen: seen >= 0.01, value: landmark.importance * Math.sqrt(seen) };
    });
    const named = scored.filter((s) => {
      const name = plain(s.landmark.name);
      return name.trim().length >= 4 && text.includes(name);
    });
    if (!named.length) continue;
    photosWithName++;
    for (const s of named) {
      pairs++;
      if (s.seen) visible++;
      else missed.push(`${s.landmark.name}, ${Math.round(s.km)} km, from ${shot.altM} m: ${shot.title}`);
    }
    // Rank the best-placed named landmark, so a photo counts once.
    const rank = (order: typeof scored) => Math.min(...named.map((s) => order.indexOf(s) + 1));
    ours.push(rank([...scored].sort((a, b) => b.value - a.value)));
    closest.push(rank([...scored].sort((a, b) => a.km - b.km)));
    pool.push(scored.filter((s) => s.seen).length);
  }
  console.log(`${shots.length} geotagged photos above 3,000 m, ${kept.length} after dropping near-duplicates, ${photosWithName} name a landmark we know`);
  console.log(`Named landmark is one the engine calls visible: ${pct(visible, pairs)}`);
  console.log(`Median number of visible landmarks around the aircraft: ${median(pool)}`);
  for (const [name, r] of [["engine's order", ours], ["closest first", closest]] as const) {
    console.log(`Photographed landmark in the top 3 by ${name}: ${pct(r.filter((x) => x <= 3).length, r.length)}; top 10: ${pct(r.filter((x) => x <= 10).length, r.length)}; median place ${median(r)}`);
  }
  if (process.argv.includes("--verbose")) missed.forEach((m) => console.log("  not visible:", m));
}

function log(file: string) {
  const [head, ...rows] = readFileSync(file, "utf8").trim().split(/\r?\n/).map((l) => l.split(",").map((c) => c.trim()));
  const by = new Map(loadAirports().map((a) => [a.iata, a]));
  const tracked = new Set((readData("tracks/index.json") as { from: string[] }).from);
  let sideRight = 0;
  let listed = 0;
  let total = 0;
  const minutesOff: number[] = [];
  for (const row of rows) {
    const r = Object.fromEntries(head.map((h, i) => [h, row[i] ?? ""]));
    const from = by.get(r.from);
    const to = by.get(r.to);
    const departureMs = from && zonedToUtc(r.date, r.time, from.timeZone);
    const seen: Landmark | undefined = landmarks.find((l) => plain(l.name) === plain(r.landmark));
    if (!from || !to || !departureMs || !seen || !["left", "right"].includes(r.side)) {
      console.log(`skipped, check the spelling: ${row.join(",")}`);
      continue;
    }
    const track = tracked.has(r.from) ? (readData(`tracks/${r.from}.json`) as TrackFile)[r.to] : undefined;
    const rec = recommend({
      trajectory: planTrajectory(from, to, track ? decodeTrack(track) : null), departureMs, landmarks, terrain, ...airportInputs(r.from, r.to),
    });
    total++;
    const hit = rec[r.side as Side].sightings.find((s) => s.landmark.id === seen.id);
    if (hit) {
      listed++;
      if (r.minutes) minutesOff.push(Math.abs(hit.window.bestS / 60 - Number(r.minutes)));
    }
    const shown = mergeSightings(rec, 80).find((s) => s.landmark.id === seen.id);
    if (shown && (shown.both || shown.side === r.side)) sideRight++;
    console.log(`${r.from}-${r.to} ${r.landmark}: seen on the ${r.side}, app says ${shown ? (shown.both ? "both" : shown.side) : "not listed"}`);
  }
  console.log(`\nListed on the side where it was seen: ${pct(listed, total)}. Shown side agrees: ${pct(sideRight, total)}.`);
  if (minutesOff.length) console.log(`Median timing difference: ${median(minutesOff).toFixed(0)} minutes`);
}

const [mode, file] = process.argv.slice(2);
if (mode === "log" && file) log(file);
else commons();
