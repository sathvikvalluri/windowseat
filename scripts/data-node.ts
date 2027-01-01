import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { CloudNormals, NearTerrain, TerrainGrid } from "@/engine";
import { type RunwayFile, decodeAirports, decodeLandmarks, decodeRunways } from "@/lib/decode";

const dir = path.resolve(import.meta.dirname, "../public/data");
export const readData = (name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));
export const readBytes = (name: string) => new Uint8Array(readFileSync(path.join(dir, name))).buffer;
const grid = (name: string) => new Uint8Array(gunzipSync(readFileSync(path.join(dir, name))));

export const loadAirports = () => decodeAirports(readData("airports.json"));
export const loadLandmarks = () => decodeLandmarks(readData("landmarks.json"));
export const loadTerrain = () => new TerrainGrid(grid("terrain-elev.bin.gz"), grid("terrain-water.bin.gz"));

export const loadClouds = (month: number) => new CloudNormals(grid(`clouds/${String(month).padStart(2, "0")}.bin.gz`));

const runways = readData("runways.json") as RunwayFile;
/** The runway and terrain inputs the app gives the engine for a pair of airports. */
export const airportInputs = (from: string, to: string) => ({
  runways: { departure: decodeRunways(runways, from), arrival: decodeRunways(runways, to) },
  nearTerrain: [from, to].map((c) => path.join(dir, `terrain-near/${c}.bin`)).filter(existsSync)
    .map((f) => new NearTerrain(new Uint8Array(readFileSync(f)))),
});
