/** Engine latency on real data. Prints results; never writes them to docs by itself. */
import { estimateTrajectory, recommend } from "@/engine";
import { explain } from "@/lib/explain";
import { zonedToUtc } from "@/lib/time";
import { airportInputs, loadAirports, loadClouds, loadLandmarks, loadTerrain } from "./data-node";

const time = <T>(f: () => T): [T, number] => {
  const t = performance.now();
  const v = f();
  return [v, performance.now() - t];
};
const stats = (ms: number[]) => {
  const s = [...ms].sort((a, b) => a - b);
  return `median ${s[s.length >> 1].toFixed(1)} ms, slowest ${s[s.length - 1].toFixed(1)} ms`;
};

const [airports, a] = time(loadAirports);
const [landmarks, l] = time(loadLandmarks);
const [terrain, t] = time(loadTerrain);
console.log(`node ${process.version}, load: airports ${a.toFixed(0)} ms, landmarks ${l.toFixed(0)} ms, terrain ${t.toFixed(0)} ms`);
const clouds = loadClouds(6);
const by = new Map(airports.map((x) => [x.iata, x]));
const verbose = process.argv.includes("--verbose");

for (const [from, to] of [["EWR", "SFO"], ["SEA", "PDX"], ["LHR", "FCO"], ["JFK", "HKG"], ["SYD", "LAX"], ["ZRH", "MXP"]]) {
  const A = by.get(from)!;
  const B = by.get(to)!;
  const departureMs = zonedToUtc("2026-06-20", "10:00", A.timeZone)!;
  const route: number[] = [];
  const rec: number[] = [];
  let r!: ReturnType<typeof recommend>;
  for (let i = 0; i < 12; i++) {
    const [tr, x] = time(() => estimateTrajectory(A, B));
    const [res, y] = time(() => recommend({ trajectory: tr, departureMs, landmarks, terrain, clouds, ...airportInputs(from, to) }));
    if (i >= 2) { route.push(x); rec.push(y); }
    r = res;
  }
  console.log(`${from}-${to}  route: ${stats(route)}  recommend: ${stats(rec)}  -> ${r.verdict} ${r.side ?? "-"} L${r.left.score} R${r.right.score} ${r.pathsAgreeing}/5`);
  if (verbose) {
    explain(r).forEach((x) => console.log("   ", x));
    for (const side of ["left", "right"] as const)
      console.log("   ", side, r[side].sightings.length, r[side].sightings.slice(0, 9).map((s) => `${s.landmark.name}:${s.value.toFixed(2)}@${Math.round(s.window.startS / 60)}-${Math.round(s.window.endS / 60)}m/${Math.round(s.window.distanceKm)}km${s.both ? "*" : ""}`).join("; "));
  }
}
