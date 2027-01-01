import { type LatLon, norm180, toRad } from "@/engine";
import { dataUrl } from "../assets";

/** Tall buildings and bridges, in files of half a degree. See pipeline/build_buildings.py. */
export const CELL_DEG = 0.5;
const FIELDS = 8;
/** Numbers for each box as the shader reads them: place, shape, heights. */
export const BOX_FLOATS = 9;

export const cellOf = (lat: number, lon: number) => `${Math.floor(lat / CELL_DEG)}_${Math.floor(norm180(lon) / CELL_DEG)}`;
const merc = (lat: number) => Math.asinh(Math.tan(toRad(lat)));

/** Cells within reach of a place. */
export function cellsNear(at: LatLon, km: number): string[] {
  const dLat = km / 111;
  const dLon = Math.min(20, dLat / Math.max(0.1, Math.cos(toRad(at.lat))));
  const out = new Set<string>();
  for (let lat = Math.max(-85, at.lat - dLat); lat < at.lat + dLat + CELL_DEG; lat += CELL_DEG) {
    for (let lon = at.lon - dLon; lon < at.lon + dLon + CELL_DEG; lon += CELL_DEG) out.add(cellOf(Math.min(lat, at.lat + dLat), Math.min(lon, at.lon + dLon)));
  }
  return [...out];
}

export interface BoxGroup { lat: number; lon: number; boxes: Float32Array; count: number }

/** Unpack one file: place within the cell, length, width, direction, top, bottom and kind, two bytes each. */
export function decodeBoxes(cell: string, bytes: ArrayBuffer): BoxGroup {
  const v = new Uint16Array(bytes);
  const [row, col] = cell.split("_").map(Number);
  const south = row * CELL_DEG;
  const mid = { lat: south + CELL_DEG / 2, lon: (col + 0.5) * CELL_DEG };
  const count = v.length / FIELDS;
  const boxes = new Float32Array(count * BOX_FLOATS);
  for (let i = 0; i < count; i++) {
    const [x, y, long, wide, angle, top, bottom, kind] = v.subarray(i * FIELDS, (i + 1) * FIELDS);
    const lat = south + (y / 65535) * CELL_DEG;
    boxes.set([
      toRad((x / 65535 - 0.5) * CELL_DEG), merc(lat) - merc(mid.lat), long / 20_000, wide / 20_000, toRad(angle / 100),
      // Kinds from 1000 up are landmarks with a known color; the rest spread ordinary colors around.
      kind >= 1000 ? -(kind - 999) % 10 : (kind % 100) / 100, bottom / 10_000, top / 10_000, [1, 0.25, 0.02][Math.floor((kind % 1000) / 100)] ?? 1,
    ], i * BOX_FLOATS);
  }
  return { ...mid, boxes, count };
}

export async function loadBoxes(cell: string): Promise<BoxGroup> {
  const res = await fetch(dataUrl(`buildings/${cell}.bin`));
  if (!res.ok) throw new Error(`Could not load buildings ${cell}`);
  return decodeBoxes(cell, await res.arrayBuffer());
}
