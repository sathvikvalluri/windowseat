import { clamp } from "./geo";
import type { LandmarkPoint } from "./types";

const ROWS = 360;
const COLS = 720;
const CELLS = ROWS * COLS;

/** Heights above the ground, in meters, where low, medium and high cloud end. ERA5 draws the lines at 80% and 45% of surface pressure. */
const TOPS_M = [2000, 6300, 11_000] as const;

/** Clear share looking up from the ground through low, then also medium, then also high cloud. */
export type ClearShares = readonly [low: number, medium: number, high: number];

/**
 * How cloudy each place typically is in one calendar month: ten-year averages on a 0.5 degree grid,
 * see pipeline/build_clouds.py. These describe a usual month. They are not a forecast.
 */
export class CloudNormals {
  constructor(private readonly bytes: Uint8Array) {
    if (bytes.length !== 3 * CELLS) throw new RangeError("Unexpected cloud grid size");
  }

  shares(lat: number, lon: number): ClearShares {
    const y = clamp((90 - lat) * 2 - 0.5, 0, ROWS - 1);
    const x = (lon + 180) * 2 - 0.5;
    const r = Math.min(ROWS - 2, Math.floor(y));
    const c = Math.floor(x);
    const [fy, fx] = [y - r, x - c];
    const west = ((c % COLS) + COLS) % COLS;
    const east = (west + 1) % COLS;
    const at = (layer: number) => {
      const i = layer * CELLS + r * COLS;
      const b = this.bytes;
      const v = (b[i + west] * (1 - fx) + b[i + east] * fx) * (1 - fy) + (b[i + COLS + west] * (1 - fx) + b[i + COLS + east] * fx) * fy;
      return Math.max(0.01, v / 255); // never zero, so that shares can be divided
    };
    return [at(0), at(1), at(2)];
  }
}

/** A sight line that runs this far inside a layer, in km, meets as much cloud as one that crosses all of it. A judgment. */
const FULL_CROSSING_KM = 20;

/**
 * Given the shares at a landmark: the typical share of the time that no cloud lies between it and an
 * aircraft. The cloud over the landmark is used, because that is where a sloping line of sight is lowest.
 */
export function clearShare(
  shares: ClearShares, aircraftAltM: number, target: Pick<LandmarkPoint, "elevM" | "reliefM">, distanceKm: number,
): number {
  // A summit can stand clear above low cloud. ERA5 measures from the average ground of a cell, taken here as
  // halfway up the relief, which is more cautious than counting from the lowland.
  const targetM = target.reliefM / 2;
  const aircraftM = Math.max(0, aircraftAltM - target.elevM + targetM);
  const low = Math.min(targetM, aircraftM);
  const high = Math.max(targetM, aircraftM, low + 1);
  let clear = 1;
  for (let i = 0, floor = 0, before = 1; i < 3; floor = TOPS_M[i], before = shares[i], i++) {
    const inside = Math.min(high, TOPS_M[i]) - Math.max(low, floor);
    if (inside <= 0) continue;
    const across = inside / (TOPS_M[i] - floor);
    const along = ((inside / (high - low)) * distanceKm) / FULL_CROSSING_KM;
    clear *= Math.min(1, shares[i] / before) ** Math.min(1, Math.max(across, along));
  }
  return clear;
}
