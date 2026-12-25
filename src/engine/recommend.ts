import { EARTH_RADIUS_KM, norm180, norm360, smoothstep, toRad } from "./geo";
import { sunPosition } from "./sun";
import type { TerrainGrid } from "./terrain";
import { offsetTrajectory } from "./trajectory";
import type {
  Category, Landmark, LandmarkPoint, Preference, Recommendation, Side, SideResult, Sighting, SunEvent,
  SunSummary, Trajectory, TrajectorySample, Verdict, ViewingWindow,
} from "./types";
import { type Look, horizonDipDeg, lookAt, maxRangeKm, sideOf, terrainBlocks, windowFactor } from "./visibility";

export interface RecommendInput {
  trajectory: Trajectory;
  /** Take-off instant, UTC milliseconds. */
  departureMs: number;
  landmarks: Landmark[];
  terrain?: TerrainGrid;
  preferences?: Preference[];
}

/** Sideways displacements tested, in standard deviations, with Gaussian weights. */
const PATHS = [-1.5, -0.75, 0, 0.75, 1.5].map((k) => ({ k, w: Math.exp((-k * k) / 2) }));
const PATH_WEIGHT = PATHS.reduce((s, p) => s + p.w, 0);

const TUNING = {
  /** Quality-minutes after which a landmark has given about 63% of its value. */
  saturationMin: 2.5,
  /** Each further landmark on a side counts for this fraction of the one before. */
  rankDecay: 0.88,
  /** Raw score that maps to an index of 63. */
  indexScale: 3,
  minSightingValue: 0.03,
  evenMargin: 0.1,
  clearMargin: 0.3,
  /** Below this raw score there is too little to see to prefer a side. */
  minRaw: 0.12,
} as const;

const GROUP: Record<Category, "nature" | "cities" | "coasts"> = {
  mountain: "nature", volcano: "nature", range: "nature", park: "nature", geology: "nature",
  desert: "nature", lake: "nature", river: "nature", city: "cities", architecture: "cities",
  coast: "coasts", island: "coasts",
};

function categoryWeight(category: Category, prefs: Set<Preference>): number {
  const themed = prefs.has("nature") || prefs.has("cities") || prefs.has("coasts");
  return !themed || prefs.has(GROUP[category]) ? 1 : 0.2;
}

/** How well a landmark shows in the light at hand. Cities also shine at night. */
export function lightFactor(category: Category, sunElevationDeg: number, photography = false): number {
  const day = smoothstep(-6, 4, sunElevationDeg);
  const night = 1 - smoothstep(-8, -3, sunElevationDeg);
  if (category === "city") return Math.max(day, 0.9 * night);
  if (category === "architecture") return Math.max(day, 0.35 * night);
  const golden = photography && sunElevationDeg > -1 && sunElevationDeg < 10 ? 1.3 : 1;
  return day * golden;
}

interface SunState {
  elevationDeg: number;
  azimuthDeg: number;
  relativeDeg: number;
  dipDeg: number;
}

function sunAlong(samples: TrajectorySample[], departureMs: number): SunState[] {
  return samples.map((s) => {
    const sun = sunPosition(departureMs + s.t * 1000, s.lat, s.lon);
    return {
      ...sun,
      relativeDeg: norm360(sun.azimuthDeg - s.headingDeg),
      dipDeg: horizonDipDeg(s.altM),
    };
  });
}

interface Candidate {
  landmark: Landmark;
  points: { point: LandmarkPoint; from: number; to: number }[];
}

/**
 * Broad phase. Coarse dot products against every fifth sample find the points
 * that come within range and the part of the flight where they do.
 */
function findCandidates(tr: Trajectory, landmarks: Landmark[]): Candidate[] {
  const stride = 5;
  const { samples } = tr;
  const coarse: { i: number; x: number; y: number; z: number }[] = [];
  for (let i = 0; i < samples.length; i += stride) coarse.push(unit(samples[i], i));
  if (coarse[coarse.length - 1].i !== samples.length - 1) {
    coarse.push(unit(samples[samples.length - 1], samples.length - 1));
  }
  const maxSigma = Math.max(...samples.map((s) => tr.crossTrackSigmaKm(s.t)));
  const slackKm = 1.5 * maxSigma + 75;

  const out: Candidate[] = [];
  for (const landmark of landmarks) {
    const points: Candidate["points"] = [];
    for (const point of landmark.points) {
      const u = unit(point, 0);
      const cos = Math.cos((maxRangeKm(tr.cruiseAltM, point.elevM) + slackKm) / EARTH_RADIUS_KM);
      let from = -1;
      let to = -1;
      for (const c of coarse) {
        if (u.x * c.x + u.y * c.y + u.z * c.z >= cos) {
          if (from < 0) from = c.i;
          to = c.i;
        }
      }
      if (from >= 0) {
        points.push({
          point,
          from: Math.max(0, from - stride),
          to: Math.min(samples.length - 1, to + stride),
        });
      }
    }
    if (points.length) out.push({ landmark, points });
  }
  return out;
}

function unit(p: { lat: number; lon: number }, i: number) {
  const lat = toRad(p.lat);
  const lon = toRad(p.lon);
  return { i, x: Math.cos(lat) * Math.cos(lon), y: Math.cos(lat) * Math.sin(lon), z: Math.sin(lat) };
}

interface Moment {
  i: number;
  q: number;
  look: Look;
  point: LandmarkPoint;
}

/** For each side, the best view of a landmark at every sampled moment of one path. */
function viewsOf(
  cand: Candidate,
  samples: TrajectorySample[],
  suns: SunState[],
  step: number,
  photography: boolean,
  terrain?: TerrainGrid,
): Record<Side, Moment[]> {
  const best: Record<Side, Map<number, Moment>> = { left: new Map(), right: new Map() };
  for (const { point, from, to } of cand.points) {
    for (let i = Math.ceil(from / step) * step; i <= to; i += step) {
      const light = lightFactor(cand.landmark.category, suns[i].elevationDeg, photography);
      if (light < 0.05) continue;
      const look = lookAt(samples[i], point, cand.landmark.extentKm);
      if (!look) continue;
      let q = look.quality * light;
      if (photography) q *= Math.exp(-look.distanceKm / 120);
      const towardSun = Math.abs(norm180(look.relativeBearingDeg - suns[i].relativeDeg));
      if (suns[i].elevationDeg > 0 && suns[i].elevationDeg < 35 && towardSun < 35) q *= 0.6;
      if (q < 0.01) continue;
      const seen = best[look.side].get(i);
      if (seen && seen.q >= q) continue;
      if (terrain && terrainBlocks(samples[i], point, look, terrain)) continue;
      best[look.side].set(i, { i, q, look, point });
    }
  }
  const sorted = (m: Map<number, Moment>) => [...m.values()].sort((a, b) => a.i - b.i);
  return { left: sorted(best.left), right: sorted(best.right) };
}

/** Diminishing returns: ten good views are better than one, but not ten times better. */
function combine(values: number[]): number {
  return values
    .sort((a, b) => b - a)
    .reduce((sum, v, rank) => sum + v * TUNING.rankDecay ** rank, 0);
}

const toIndex = (raw: number) => 100 * (1 - Math.exp(-Math.max(0, raw) / TUNING.indexScale));

function summarizeSun(samples: TrajectorySample[], suns: SunState[]): SunSummary {
  const summary: SunSummary = {
    events: [], directSunMin: { left: 0, right: 0 }, daylightMin: 0, twilightMin: 0, nightMin: 0,
  };
  // Height of the sun's upper edge above the horizon as seen from the aircraft.
  const above = suns.map((s) => s.elevationDeg + s.dipDeg + 0.83);
  let open: { from: number; rise: boolean; set: boolean } | null = null;
  const close = (to: number) => {
    if (!open) return;
    const kind = open.rise === open.set ? "golden" : open.rise ? "sunrise" : "sunset";
    let mid = Math.round((open.from + to) / 2);
    for (let i = open.from; i <= to; i++) if (Math.abs(above[i]) < Math.abs(above[mid])) mid = i;
    const rel = suns[mid].relativeDeg;
    const event: SunEvent = {
      kind,
      startS: samples[open.from].t,
      endS: samples[to].t,
      side: windowFactor(rel) > 0.15 ? sideOf(rel) : "ahead-or-behind",
      relativeBearingDeg: rel,
    };
    if (event.endS - event.startS >= 120) summary.events.push(event);
    open = null;
  };

  for (let i = 0; i < samples.length; i++) {
    const minutes = i === 0 ? 0 : (samples[i].t - samples[i - 1].t) / 60;
    const el = suns[i].elevationDeg;
    if (above[i] > 0) summary.daylightMin += minutes;
    else if (el > -12) summary.twilightMin += minutes;
    else summary.nightMin += minutes;
    if (above[i] > 0 && el < 55 && windowFactor(suns[i].relativeDeg) > 0.15) {
      summary.directSunMin[sideOf(suns[i].relativeDeg)] += minutes;
    }
    if (above[i] > -4 && el < 5) {
      open ??= { from: i, rise: false, set: false };
      if (i > 0 && above[i - 1] <= 0 && above[i] > 0) open.rise = true;
      if (i > 0 && above[i - 1] > 0 && above[i] <= 0) open.set = true;
    } else close(i - 1);
  }
  close(samples.length - 1);
  return summary;
}

/** Minutes of low sun in view from each side, weighted by how squarely it faces the window. */
function lowSunMinutes(samples: TrajectorySample[], suns: SunState[]): Record<Side, number> {
  const out = { left: 0, right: 0 };
  for (let i = 1; i < samples.length; i++) {
    const s = suns[i];
    if (s.elevationDeg + s.dipDeg > -4 && s.elevationDeg < 5) {
      out[sideOf(s.relativeDeg)] += (windowFactor(s.relativeDeg) * (samples[i].t - samples[i - 1].t)) / 60;
    }
  }
  return out;
}

function windowAround(moments: Moment[], samples: TrajectorySample[], suns: SunState[]): ViewingWindow {
  let peak = 0;
  moments.forEach((m, n) => { if (m.q > moments[peak].q) peak = n; });
  const floor = moments[peak].q * 0.3;
  let a = peak;
  let b = peak;
  while (a > 0 && moments[a - 1].q >= floor && moments[a].i - moments[a - 1].i === 1) a--;
  while (b < moments.length - 1 && moments[b + 1].q >= floor && moments[b + 1].i - moments[b].i === 1) b++;
  const { look, i, point } = moments[peak];
  return {
    startS: samples[moments[a].i].t,
    endS: samples[moments[b].i].t,
    bestS: samples[i].t,
    distanceKm: look.distanceKm,
    relativeBearingDeg: look.relativeBearingDeg,
    depressionDeg: look.depressionDeg,
    bearingDeg: look.bearingDeg,
    sunElevationDeg: suns[i].elevationDeg,
    point,
  };
}

export function recommend(input: RecommendInput): Recommendation {
  const { trajectory: tr, departureMs, landmarks, terrain } = input;
  const prefs = new Set(input.preferences ?? []);
  const photography = prefs.has("photography");
  const suns = sunAlong(tr.samples, departureMs);
  const candidates = findCandidates(tr, landmarks);

  const perPath = PATHS.map(() => ({ left: [] as number[], right: [] as number[] }));
  const sightings: Record<Side, Sighting[]> = { left: [], right: [] };
  const paths = PATHS.map(({ k }) => offsetTrajectory(tr, k));

  for (const cand of candidates) {
    const weight = cand.landmark.importance * categoryWeight(cand.landmark.category, prefs);
    const value: Record<Side, number> = { left: 0, right: 0 };
    const agree: Record<Side, number> = { left: 0, right: 0 };
    let center: Record<Side, Moment[]> | null = null;

    PATHS.forEach(({ k, w }, n) => {
      const step = k === 0 ? 1 : 2;
      const views = viewsOf(cand, paths[n], suns, step, photography, terrain);
      if (k === 0) center = views;
      const v = { left: 0, right: 0 };
      for (const side of ["left", "right"] as const) {
        const minutes = views[side].reduce((s, m) => s + m.q, 0) * step;
        // The peak term stops a long, hazy, distant view from rivaling a short, close one.
        const peak = views[side].reduce((best, m) => Math.max(best, m.q), 0);
        v[side] = weight * Math.sqrt(peak) * (1 - Math.exp(-minutes / TUNING.saturationMin));
        if (v[side] > 0) perPath[n][side].push(v[side]);
        value[side] += (v[side] * w) / PATH_WEIGHT;
      }
      if (v.left > 0 || v.right > 0) agree[v.left >= v.right ? "left" : "right"] += w / PATH_WEIGHT;
    });

    for (const side of ["left", "right"] as const) {
      const moments = center![side];
      if (value[side] < TUNING.minSightingValue || moments.length === 0) continue;
      const other = value[side === "left" ? "right" : "left"];
      sightings[side].push({
        landmark: cand.landmark,
        side,
        window: windowAround(moments, tr.samples, suns),
        value: value[side],
        pathAgreement: agree[side],
        both: other >= 0.4 * value[side] && other >= TUNING.minSightingValue,
      });
    }
  }

  const sun = summarizeSun(tr.samples, suns);
  const lowSun = lowSunMinutes(tr.samples, suns);
  const sunRaw = (side: Side) => {
    const show = (prefs.has("sunsets") ? 2.2 : 0.35) * (1 - Math.exp(-lowSun[side] / 8));
    const exposure = (sun.directSunMin[side] * 60) / tr.durationS;
    return show - (prefs.has("avoid-sun") ? 2 * exposure : 0);
  };

  const raws = perPath.map((p) => ({
    left: combine(p.left) + sunRaw("left"),
    right: combine(p.right) + sunRaw("right"),
  }));
  const mean = (side: Side) =>
    raws.reduce((s, r, n) => s + (r[side] * PATHS[n].w) / PATH_WEIGHT, 0);
  const raw = { left: mean("left"), right: mean("right") };

  const lead: Side = raw.left >= raw.right ? "left" : "right";
  const trail: Side = lead === "left" ? "right" : "left";
  const top = Math.max(Math.abs(raw.left), Math.abs(raw.right));
  const margin = top > 0 ? (raw[lead] - raw[trail]) / top : 0;
  const pathsAgreeing = raws.filter((r) => r[lead] > r[trail]).length;

  let verdict: Verdict = "slight";
  if (top < TUNING.minRaw || margin < TUNING.evenMargin || pathsAgreeing <= PATHS.length / 2) verdict = "even";
  else if (margin >= TUNING.clearMargin && pathsAgreeing === PATHS.length) verdict = "clear";

  const result = (side: Side): SideResult => {
    const s = sunRaw(side);
    return {
      score: Math.round(toIndex(raw[side])),
      scenery: raw[side] - s,
      sun: s,
      sightings: sightings[side].sort((a, b) => b.value - a.value || a.landmark.id - b.landmark.id),
    };
  };
  return {
    verdict,
    side: verdict === "even" ? null : lead,
    pathsAgreeing,
    pathsTested: PATHS.length,
    leader: lead,
    sparse: top < TUNING.minRaw,
    left: result("left"),
    right: result("right"),
    sun,
  };
}
