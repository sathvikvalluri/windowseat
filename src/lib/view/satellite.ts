import { type LatLon, distanceKm } from "@/engine";
import { tilesNear } from "./tiles";

/**
 * Real ground colors for the window views, from satellite images taken in the summer of 2019: about 600 m
 * everywhere, 150 m along busy routes and around larger airports. Around famous places and busy airports, about 25 m,
 * from 2019 to 2021. See pipeline/build_satellite.py, build_satellite_fine.py and build_satellite_sharp.py.
 */
export const SATELLITE_ZOOM = 7;
export const FINE_ZOOM = 9;
/** Whole-map width in pixels of the airport squares: zoom 10. */
export const NEAR_WORLD = 2 ** 10 * 256;

/** The sharp squares: whole-map width in pixels at zoom 12, and pixels along each side. */
export const SHARP_WORLD = 2 ** 12 * 256;
export const SHARP_SIDE = 2048;

export interface SatelliteIndex {
  tiles: string[];
  near: string[];
  fine: string[];
  /** File number and middle of each sharp square. */
  sharp?: [n: number, lat: number, lon: number][];
}

/** Sharp squares within reach of a place, nearest first. */
export function sharpNear(index: SatelliteIndex, at: LatLon, km: number): { n: number; lat: number; lon: number }[] {
  return (index.sharp ?? []).filter(([, lat]) => Math.abs(lat - at.lat) < km / 110)
    .map(([n, lat, lon]) => ({ n, lat, lon, km: distanceKm(at, { lat, lon }) })).filter((s) => s.km < km).sort((a, b) => a.km - b.km);
}

/** Satellite files that cover the ground in view along a path, for saving a flight. */
export function satelliteFiles(index: SatelliteIndex, path: LatLon[], airports: string[]): string[] {
  const level = (have: string[], zoom: number, km: number) => {
    const want = new Set(path.flatMap((p) => tilesNear(p, km, zoom).map(([x, y]) => `${x}/${y}`)));
    return have.filter((t) => want.has(t)).map((t) => `satellite/${zoom}/${t}.webp`);
  };
  return [
    ...level(index.tiles, SATELLITE_ZOOM, 200), ...level(index.fine, FINE_ZOOM, 60),
    ...new Set(path.flatMap((p) => sharpNear(index, p, 45).map((s) => `satellite/sharp/${s.n}.webp`))),
    ...index.near.filter((c) => airports.includes(c)).map((c) => `satellite/near/${c}.webp`),
  ];
}
