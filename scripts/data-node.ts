import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { TerrainGrid } from "@/engine";
import { decodeAirports, decodeLandmarks } from "@/lib/decode";

const dir = path.resolve(import.meta.dirname, "../public/data");
export const readData = (name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));
const grid = (name: string) => new Uint8Array(gunzipSync(readFileSync(path.join(dir, name))));

export const loadAirports = () => decodeAirports(readData("airports.json"));
export const loadLandmarks = () => decodeLandmarks(readData("landmarks.json"));
export const loadTerrain = () => new TerrainGrid(grid("terrain-elev.bin.gz"), grid("terrain-water.bin.gz"));
