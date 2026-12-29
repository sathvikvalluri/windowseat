/**
 * How often does the app pick the side that was really better? For flights held out of the
 * track data, the "truth" is the engine's own answer on the path actually flown. This
 * measures errors from not knowing the route. It says nothing about whether the scoring matches
 * what passengers saw. Needs pipeline/cache/holdout.json from build_tracks.py.
 */
import { readFileSync } from "node:fs";
import { type Recommendation, type Trajectory, estimateTrajectory, recommend, trajectoryFromFixes } from "@/engine";
import { zonedToUtc } from "@/lib/time";
import { airportInputs, loadAirports, loadClouds, loadLandmarks, loadTerrain } from "./data-node";

type Fix = [number, number, number, number];
interface Case { from: string; to: string; n: number; spread: number | null; typical: Fix[]; actual: Fix[] }
const cases: Case[] = JSON.parse(readFileSync("pipeline/cache/holdout.json", "utf8"));
const by = new Map(loadAirports().map((a) => [a.iata, a]));
const landmarks = loadLandmarks();
const terrain = loadTerrain();
// --clear-skies leaves typical cloud out, to see what it changes.
const clouds = process.argv.includes("--clear-skies") ? undefined : loadClouds(6);
const fixes = (f: Fix[]) => f.map(([t, lat, lon, altM]) => ({ t, lat, lon, altM }));

const tally = { estimate: newTally(), recorded: newTally(), "estimate, one path near airports": newTally(), "recorded, one path near airports": newTally() };
function newTally() {
  return { decided: 0, right: 0, clear: 0, clearRight: 0, truthSided: 0, sideRight: 0, sideWrong: 0 };
}
function add(t: ReturnType<typeof newTally>, guess: Recommendation, truth: Recommendation) {
  if (guess.side) {
    t.decided++;
    if (guess.side === truth.leader) t.right++;
  }
  if (guess.verdict === "clear") {
    t.clear++;
    if (guess.side === truth.leader) t.clearRight++;
  }
  if (truth.verdict !== "even") {
    t.truthSided++;
    if (guess.side === truth.side) t.sideRight++;
    else if (guess.side) t.sideWrong++;
  }
}

for (const c of cases) {
  const from = by.get(c.from)!;
  const departureMs = zonedToUtc("2026-06-20", "11:00", from.timeZone)!;
  const { runways, nearTerrain } = airportInputs(c.from, c.to);
  const run = (trajectory: Trajectory, withRunways = true) =>
    recommend({ trajectory, departureMs, landmarks, terrain, nearTerrain, clouds, runways: withRunways ? runways : undefined });
  // The flown path is known, so its own uncertainty is close to zero.
  const flown = { ...trajectoryFromFixes(fixes(c.actual)), crossTrackSigmaKm: () => 0.5 };
  const truth = run(flown, false);
  const estimate = estimateTrajectory(from, by.get(c.to)!);
  const typical = trajectoryFromFixes(fixes(c.typical), c.n >= 3 ? (c.spread ?? undefined) : undefined);
  add(tally.estimate, run(estimate), truth);
  add(tally.recorded, run(typical), truth);
  add(tally["estimate, one path near airports"], run(estimate, false), truth);
  add(tally["recorded, one path near airports"], run(typical, false), truth);
}
const pct = (a: number, b: number) => `${a}/${b} (${((100 * a) / b).toFixed(0)}%)`;
console.log(`${cases.length} held-out flights`);
for (const [name, t] of Object.entries(tally)) {
  console.log(`${name.padEnd(9)} any side given, and right: ${pct(t.right, t.decided)}; "clear" and right: ${pct(t.clearRight, t.clear)}`);
  console.log(`          when the flown path had a better side: picked it ${pct(t.sideRight, t.truthSided)}, picked the other ${pct(t.sideWrong, t.truthSided)}`);
}
