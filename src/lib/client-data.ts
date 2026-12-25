import { TerrainGrid } from "@/engine";
import { type AirportFile, type LandmarkFile, decodeAirports, decodeLandmarks } from "./decode";
import { type Airlines, bundledRoutes } from "./flights";

async function get(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  return res;
}

/** Loads once; a failed load is forgotten so the next call can retry. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => (pending ??= load().catch((e) => { pending = null; throw e; }));
}

/** Some hosts decompress .gz files in transit, so check the bytes instead of the name. */
async function binary(url: string): Promise<Uint8Array> {
  const bytes = new Uint8Array(await (await get(url)).arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const loadAirports = once(async () =>
  decodeAirports((await (await get("/data/airports.json")).json()) as AirportFile));

export const loadLandmarks = once(async () =>
  decodeLandmarks((await (await get("/data/landmarks.json")).json()) as LandmarkFile));

export const loadTerrain = once(async () => {
  const [elev, water] = await Promise.all([
    binary("/data/terrain-elev.bin.gz"),
    binary("/data/terrain-water.bin.gz"),
  ]);
  return new TerrainGrid(elev, water);
});

const loadAirlines = once(async () => (await (await get("/data/airlines.json")).json()) as Airlines);

export const flightRoutes = bundledRoutes(
  loadAirlines,
  async (icao) => (await (await get(`/data/routes/${encodeURIComponent(icao)}.json`)).json()) as Record<string, string>,
);
