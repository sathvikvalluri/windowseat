export type Units = "km" | "mi";

export const distance = (km: number, units: Units) =>
  `${Math.round(units === "km" ? km : km * 0.621371).toLocaleString("en-US")} ${units}`;

/** Aviation altitudes are quoted in feet everywhere; meters are the metric reading. */
export const altitude = (m: number, units: Units) =>
  units === "km" ? `${(Math.round(m / 10) * 10).toLocaleString("en-US")} m` : `${(Math.round((m * 3.28084) / 100) * 100).toLocaleString("en-US")} ft`;

export function elapsed(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

const POINTS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
export const compass = (deg: number) => POINTS[Math.round(deg / 45) % 8];

export function coordinates(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? "E" : "W"}`;
}
