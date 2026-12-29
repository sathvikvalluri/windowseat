import { CloudNormals, NearTerrain, TerrainGrid } from "@/engine";
import { type AirportFile, type LandmarkFile, type RunwayFile, decodeAirports, decodeLandmarks } from "./decode";
import { type RecordedRoute, type TrackFile, decodeTrack } from "./tracks";
import { dataUrl } from "./assets";
import { Satellite, type SatelliteIndex } from "./satellite";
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
  decodeAirports((await (await get(dataUrl("airports.json"))).json()) as AirportFile));

export const loadLandmarks = once(async () =>
  decodeLandmarks((await (await get(dataUrl("landmarks.json"))).json()) as LandmarkFile));

export const loadTerrain = once(async () => {
  const [elev, water] = await Promise.all([
    binary(dataUrl("terrain-elev.bin.gz")),
    binary(dataUrl("terrain-water.bin.gz")),
  ]);
  return new TerrainGrid(elev, water);
});

const cloudFiles = new Map<string, () => Promise<CloudNormals>>();
export const cloudFile = (month: number) => `clouds/${String(month).padStart(2, "0")}.bin.gz`;
/** Typical cloud for a month, 1 to 12. */
export function loadClouds(month: number): Promise<CloudNormals> {
  const file = cloudFile(month);
  let load = cloudFiles.get(file);
  if (!load) cloudFiles.set(file, load = once(async () => new CloudNormals(await binary(dataUrl(file)))));
  return load();
}

export const loadRunways = once(async () => (await (await get(dataUrl("runways.json"))).json()) as RunwayFile);

const loadNearIndex = once(async () => new Set((await (await get(dataUrl("terrain-near/index.json"))).json()) as string[]));

/** Finer terrain for those of the given airports that have high ground nearby. */
export async function loadNearTerrain(codes: string[]): Promise<NearTerrain[]> {
  const index = await loadNearIndex();
  return Promise.all(codes.filter((c) => index.has(c)).map(async (c) =>
    new NearTerrain(new Uint8Array(await (await get(dataUrl(`terrain-near/${c}.bin`))).arrayBuffer()))));
}

const loadTrackIndex = once(async () =>
  new Set(((await (await get(dataUrl("tracks/index.json"))).json()) as { from: string[] }).from));

const trackFiles = new Map<string, () => Promise<TrackFile>>();
function loadTrackFile(from: string): Promise<TrackFile> {
  let load = trackFiles.get(from);
  if (!load) trackFiles.set(from, load = once(async () => (await (await get(dataUrl(`tracks/${from}.json`))).json()) as TrackFile));
  return load();
}

/** A recorded path between two airports, or null when none is available. */
export async function loadRecordedRoute(from: string, to: string): Promise<RecordedRoute | null> {
  try {
    if (!(await loadTrackIndex()).has(from)) return null;
    const file = await loadTrackFile(from);
    return file[to] ? decodeTrack(file[to]) : null;
  } catch {
    return null; // the estimate still works without it
  }
}

export const loadSatelliteIndex = once(async () => (await (await get(dataUrl("satellite/index.json"))).json()) as SatelliteIndex);
export const loadSatellite = once(async () => new Satellite(await loadSatelliteIndex()));

/** Landmark index to [file, creator, license, license link, source page]. */
export type Photo = [file: string, creator: string, license: string, licenseUrl: string, source: string];
export const loadPhotos = once(async () => (await (await get(dataUrl("photos.json"))).json()) as Record<string, Photo>);

const loadAirlines = once(async () => (await (await get(dataUrl("airlines.json"))).json()) as Airlines);

export const flightRoutes = bundledRoutes(
  loadAirlines,
  async (icao) => (await (await get(dataUrl(`routes/${encodeURIComponent(icao)}.json`))).json()) as Record<string, string>,
);
