import { EARTH_RADIUS_KM, clamp, smoothstep, toRad } from "@/engine";

/**
 * Light in a clear atmosphere: air molecules scatter blue most, and haze near the ground scatters all colors.
 * Both thin out with height. Colors are linear red, green and blue. Distances are in km.
 */
export type RGB = [number, number, number];

const AIR = { perKm: [0.0058, 0.0135, 0.0331], scaleKm: 8 } as const;
/** Haze for a clear day, seen about 90 km near the ground. */
const HAZE = { perKm: 0.034, scaleKm: 1.5 } as const;
/** Strength of sunlight above the atmosphere, in display units. */
const SUN = 3.1;
/** Path length through the atmosphere toward the horizon, as a multiple of straight up. */
const HORIZON_MASS = 36;

/** Straight-up multiples at an elevation of 0 degrees or more (Kasten and Young). */
const airMass = (deg: number) => Math.min(HORIZON_MASS, 1 / (Math.sin(toRad(deg)) + 0.50572 * (deg + 6.07995) ** -1.6364));

/** Amount of an exponentially thinning layer between two heights, along a slanted path. */
function along(scaleKm: number, fromKm: number, toKm: number, km: number): number {
  const a = Math.exp(-Math.max(0, fromKm) / scaleKm);
  const b = Math.exp(-Math.max(0, toKm) / scaleKm);
  const rise = Math.abs(fromKm - toKm);
  return rise < 0.05 ? km * (a + b) / 2 : (km * scaleKm * Math.abs(a - b)) / rise;
}

export class Atmosphere {
  /** Direct sunlight on a surface facing the sun, at ground level. */
  readonly sun: RGB;
  /** Light from the whole sky on level ground. */
  readonly sky: RGB;
  /** Brightness setting: eyes and cameras open up as it gets dark. */
  readonly exposure: number;
  private readonly source: RGB;
  private readonly glow: RGB;
  private readonly fill: RGB;

  constructor(readonly altKm: number, readonly sunElevationDeg: number) {
    // From high up the sun stays in view for longer.
    const e = sunElevationDeg;
    const day = smoothstep(-7, 6, e);
    const beam = (deg: number, thin: number): RGB => {
      const m = airMass(Math.max(0, deg)) * thin;
      return AIR.perKm.map((b) => SUN * Math.exp(-m * (b * AIR.scaleKm + HAZE.perKm * HAZE.scaleKm))) as RGB;
    };
    const up = smoothstep(-1.5, 1.5, e);
    this.sun = beam(e, 1).map((v) => v * up) as RGB;
    const night: RGB = [0.0035, 0.005, 0.009];
    this.sky = [0.2, 0.3, 0.46].map((v, i) => v * day * day + night[i]) as RGB;
    // Light that reaches the air itself passes less atmosphere on the way.
    const high = beam(e + 2, 0.5);
    const lit = smoothstep(-9, 1, e);
    this.source = high.map((v) => v * 0.23 * lit) as RGB;
    this.glow = high.map((v) => v * 0.1 * lit) as RGB;
    this.fill = [0.27, 0.36, 0.46].map((v, i) => v * day * day + night[i] * 1.5) as RGB;
    this.exposure = 1.14 + 2.3 * (1 - smoothstep(-6, 8, e));
  }

  /** Color of air so thick that nothing shows through, looking at an angle from the sun with cosine mu. */
  air(mu: number, out: RGB): RGB {
    const g = 0.74;
    const forward = Math.min(9, (1 - g * g) / (1 + g * g - 2 * g * mu) ** 1.5);
    const round = 0.75 * (1 + mu * mu);
    for (let i = 0; i < 3; i++) out[i] = this.source[i] * round + this.glow[i] * forward + this.fill[i];
    return out;
  }

  /** Share of light that survives the way to a point. */
  through(km: number, heightKm: number, out: RGB): RGB {
    const air = along(AIR.scaleKm, this.altKm, heightKm, km);
    const haze = along(HAZE.scaleKm, this.altKm, heightKm, km) * HAZE.perKm;
    for (let i = 0; i < 3; i++) out[i] = Math.exp(-(air * AIR.perKm[i] + haze));
    return out;
  }

  /** The same for a ray that leaves into space at an elevation, which may be slightly negative from high up. */
  throughSky(elevationDeg: number, out: RGB): RGB {
    const amount = (scale: number) => {
      const here = Math.exp(-this.altKm / scale) * scale;
      // The thinner a layer, the less the horizon can lengthen the path through it.
      const cap = Math.sqrt((Math.PI * EARTH_RADIUS_KM) / (2 * scale));
      if (elevationDeg >= 0) return here * Math.min(cap, airMass(elevationDeg));
      const lowest = this.altKm - EARTH_RADIUS_KM * (1 - Math.cos(toRad(elevationDeg)));
      return Math.max(0, 2 * cap * scale * Math.exp(-Math.max(0, lowest) / scale) - here * Math.min(cap, airMass(-elevationDeg)));
    };
    const air = amount(AIR.scaleKm);
    const haze = amount(HAZE.scaleKm) * HAZE.perKm;
    for (let i = 0; i < 3; i++) out[i] = Math.exp(-(air * AIR.perKm[i] + haze));
    return out;
  }
}

const STEPS = 4096;
const CURVE = Uint8ClampedArray.from({ length: STEPS + 1 }, (_, i) => 255 * (i / STEPS) ** (1 / 2.2));
/** Linear light to a display value, rolling off gently in the highlights. */
export const develop = (v: number) => CURVE[(clamp(1 - Math.exp(-v), 0, 1) * STEPS) | 0];
