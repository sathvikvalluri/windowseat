import type { Airport, Category, Landmark } from "@/engine";

type AirportRow = [string, string, string, string, string, number, number, number, number, number];
type LandmarkRow = [string, Category, number, number, string, number[]];
export interface AirportFile { zones: string[]; airports: AirportRow[] }
export interface LandmarkFile { features: LandmarkRow[] }

export function decodeAirports(file: AirportFile): Airport[] {
  return file.airports.map(([iata, icao, name, city, country, lat, lon, elevationM, zone, size]) => ({
    iata, icao, name, city, country, lat, lon, elevationM, timeZone: file.zones[zone], size,
  }));
}

export function decodeLandmarks(file: LandmarkFile): Landmark[] {
  return file.features.map(([name, category, importance, extentKm, description, flat], id) => {
    const points = [];
    for (let i = 0; i < flat.length; i += 4) {
      points.push({ lat: flat[i] / 100, lon: flat[i + 1] / 100, elevM: flat[i + 2], reliefM: flat[i + 3] });
    }
    return { id, name, category, importance, extentKm, description, points };
  });
}
