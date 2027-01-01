import { type LatLon, type Trajectory, norm180, toRad } from "@/engine";
import { DATA_VERSION, dataUrl } from "./assets";
import { cloudFile, loadBuildingIndex, loadSatelliteIndex } from "./client-data";
import { TILE_HOST } from "./tiles";
import { cellsNear } from "./view/buildings";
import { satelliteFiles } from "./view/satellite";

/** A flight kept on this device. The address search holds everything needed to rebuild it. */
export interface SavedFlight {
  search: string;
  from: string;
  to: string;
  /** Local departure, as entered: YYYY-MM-DD and HH:MM. */
  date: string;
  time: string;
  verdict: string;
  /** Data files, without their version, and map tiles. */
  files: string[];
  tiles: string[];
  version: string;
}

const KEY = "saved-flights";
// The names match public/sw.js.
const APP = "app-v1";
const DATA = "data-v1";
const TILES = "tiles-v1";

const CORE = [
  "airports.json", "landmarks.json", "photos.json", "runways.json", "terrain-elev.bin.gz", "terrain-water.bin.gz",
  "terrain-near/index.json", "satellite/index.json", "buildings/index.json", "tracks/index.json", ...["land", "lakes", "rivers", "borders", "places"].map((n) => `map/${n}.json`),
];

export const offlineSupported = () => "serviceWorker" in navigator && "caches" in window;

export function savedFlights(): SavedFlight[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Map tiles that cover a route: everything while zoomed out, then a corridor around the path. */
export function tilesAlong(points: LatLon[], maxZoom: number): string[] {
  const out = new Set<string>();
  for (let z = 0; z <= maxZoom; z++) {
    const n = 2 ** z;
    if (z <= 2) {
      for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) out.add(`${z}/${x}/${y}`);
      continue;
    }
    for (const p of points) {
      const lat = Math.max(-85, Math.min(85, p.lat));
      const x = Math.floor(((norm180(p.lon) + 180) / 360) * n);
      const y = Math.floor(((1 - Math.asinh(Math.tan(toRad(lat))) / Math.PI) / 2) * n);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (y + dy >= 0 && y + dy < n) out.add(`${z}/${(x + dx + n) % n}/${y + dy}`);
        }
      }
    }
  }
  return [...out];
}

async function store(cacheName: string, urls: string[], optional: boolean): Promise<void> {
  const cache = await caches.open(cacheName);
  const queue = [...urls];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let url = queue.pop(); url; url = queue.pop()) {
      if (await cache.match(url)) continue;
      try {
        await cache.add(url);
      } catch (e) {
        if (!optional) throw e;
      }
    }
  }));
}

/** Scripts, styles and fonts this page is running on, including those only the worker loaded. */
function appFiles(workerFiles: string[]): string[] {
  const loaded = performance.getEntriesByType("resource").map((r) => r.name);
  const own = [...loaded, ...workerFiles].map((u) => u.split("#")[0]).filter((u) => u.startsWith(`${location.origin}/_next/static/`));
  return ["/", "/vendor/maplibre-gl-worker.mjs", "/vendor/maplibre-gl-shared.mjs", ...new Set(own)];
}

export interface SaveInput {
  flight: Omit<SavedFlight, "files" | "tiles" | "version">;
  trajectory: Trajectory;
  /** Departure airport whose recorded paths hold the route, or null for an estimate. */
  trackFile: string | null;
  photoFiles: string[];
  workerFiles: string[];
}

/** Store everything a flight needs. Throws, saving nothing in the list, if a required file will not load. */
export async function saveFlight({ flight, trajectory, trackFile, photoFiles, workerFiles }: SaveInput): Promise<void> {
  const near = new Set((await (await fetch(dataUrl("terrain-near/index.json"))).json()) as string[]);
  const cells = new Set(trajectory.samples.flatMap((s) => cellsNear(s, 40)));
  const files = [
    ...CORE, cloudFile(Number(flight.date.slice(5, 7))),
    ...satelliteFiles(await loadSatelliteIndex(), trajectory.samples, [flight.from, flight.to]),
    ...[flight.from, flight.to].filter((c) => near.has(c)).map((c) => `terrain-near/${c}.bin`),
    ...(trackFile ? [`tracks/${trackFile}.json`] : []),
    ...(await loadBuildingIndex()).filter((c) => cells.has(c)).map((c) => `buildings/${c}.bin`),
    ...photoFiles.map((f) => `photos/${f}`),
  ];
  const tiles = tilesAlong(trajectory.samples, trajectory.distanceKm > 3000 ? 6 : 7);
  await store(APP, appFiles(workerFiles), false);
  await store(DATA, files.map(dataUrl), false);
  // The map still draws without these, only less sharply.
  await store(TILES, tiles.map((t) => `${TILE_HOST}/${t}.png`), true);
  await navigator.storage?.persist?.().catch(() => false);
  const others = savedFlights().filter((s) => s.search !== flight.search);
  localStorage.setItem(KEY, JSON.stringify([...others, { ...flight, files, tiles, version: DATA_VERSION }]));
}

export async function removeFlight(search: string): Promise<void> {
  const all = savedFlights();
  const gone = all.find((s) => s.search === search);
  const rest = all.filter((s) => s.search !== search);
  localStorage.setItem(KEY, JSON.stringify(rest));
  if (!gone) return;
  const keepFiles = new Set([...CORE, ...rest.flatMap((s) => s.files)]);
  const keepTiles = new Set(rest.flatMap((s) => s.tiles));
  const [data, tiles] = await Promise.all([caches.open(DATA), caches.open(TILES)]);
  await Promise.all([
    ...gone.files.filter((f) => !keepFiles.has(f)).map((f) => data.delete(dataUrl(f))),
    ...gone.tiles.filter((t) => !keepTiles.has(t)).map((t) => tiles.delete(`${TILE_HOST}/${t}.png`)),
  ]);
}

/** After an update, fetch the new version of the files that saved flights use, then drop the old ones. */
export async function refreshSaved(): Promise<void> {
  const all = savedFlights();
  const data = await caches.open(DATA);
  if (all.some((s) => s.version !== DATA_VERSION)) {
    await store(DATA, [...new Set(all.flatMap((s) => s.files))].map(dataUrl), false);
    localStorage.setItem(KEY, JSON.stringify(savedFlights().map((s) => ({ ...s, version: DATA_VERSION }))));
  }
  for (const request of await data.keys()) {
    if (new URL(request.url).searchParams.get("v") !== DATA_VERSION) await data.delete(request);
  }
}
