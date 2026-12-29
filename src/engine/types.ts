export type Side = "left" | "right";

export type Category =
  | "mountain" | "volcano" | "range" | "park" | "geology" | "desert"
  | "city" | "architecture" | "coast" | "island" | "lake" | "river";

export interface LatLon {
  lat: number;
  lon: number;
}

export interface Airport extends LatLon {
  iata: string;
  icao: string;
  name: string;
  city: string;
  country: string;
  elevationM: number;
  timeZone: string;
  /** 3 large, 2 medium, 1 small */
  size: number;
}

/** One direction in which an airport's runways can be used. */
export interface RunwayDirection {
  /** Direction of travel along the runway, true degrees. */
  headingDeg: number;
  /** Runway names, such as "34L/34R". */
  names: string;
  /** Share of recorded take-offs and landings that used it, or null when not measured. */
  departureShare: number | null;
  arrivalShare: number | null;
}

export interface TrajectorySample extends LatLon {
  /** Seconds after take-off. */
  t: number;
  altM: number;
  /** Direction of travel, degrees clockwise from true north. */
  headingDeg: number;
  distanceKm: number;
  groundSpeedKmh: number;
}

export interface Trajectory {
  /** "estimated" is a model; "recorded" comes from real position reports. */
  source: "estimated" | "recorded";
  samples: TrajectorySample[];
  distanceKm: number;
  durationS: number;
  cruiseAltM: number;
  /** One standard deviation of cross-track error, in km, at time t. */
  crossTrackSigmaKm(t: number): number;
}

export interface LandmarkPoint extends LatLon {
  elevM: number;
  /** Height above the lowest ground within roughly 30 km. */
  reliefM: number;
}

export interface Landmark {
  id: number;
  name: string;
  category: Category;
  /** Editorial importance, 0 to 1. */
  importance: number;
  /** Visible width in km of the feature around each point. */
  extentKm: number;
  description: string;
  points: LandmarkPoint[];
}

export type Preference =
  | "nature" | "cities" | "coasts" | "photography" | "sunsets" | "avoid-sun";

export interface ViewingWindow {
  startS: number;
  endS: number;
  bestS: number;
  distanceKm: number;
  /** Degrees clockwise from the nose, 0 to 360. */
  relativeBearingDeg: number;
  /** Degrees below the horizontal. */
  depressionDeg: number;
  /** Height of the sun at the landmark, not at the aircraft. */
  sunElevationDeg: number;
  /** How the landmark is lit when it is best seen. */
  light: "front" | "side" | "back" | "low" | "moon" | "dark";
  /** Direction from aircraft to landmark, true degrees. */
  bearingDeg: number;
  point: LandmarkPoint;
}

export interface Sighting {
  landmark: Landmark;
  side: Side;
  window: ViewingWindow;
  /** Contribution to the side's score. */
  value: number;
  /** Typical share of the time, in this month, that cloud leaves it in view. Null when cloud was not counted. */
  clearShare: number | null;
  /** Share of plausible paths (0 to 1) that keep the landmark on this side. */
  pathAgreement: number;
  /** Seen so close to an airport that the runway in use decides the side. */
  runwayDependent: boolean;
  /** Also worth seeing from the other side. */
  both: boolean;
}

export type SunEventKind = "sunrise" | "sunset" | "golden";

export interface SunEvent {
  kind: SunEventKind;
  startS: number;
  endS: number;
  side: Side | "ahead-or-behind";
  relativeBearingDeg: number;
}

export interface SunSummary {
  events: SunEvent[];
  /** Minutes with the sun shining in on each side. */
  directSunMin: Record<Side, number>;
  /** Minutes of daylight, twilight and night at the aircraft. */
  daylightMin: number;
  twilightMin: number;
  nightMin: number;
}

export interface SideResult {
  /** 0 to 100 scenic index. Comparable between sides and flights; not a probability. */
  score: number;
  scenery: number;
  sun: number;
  sightings: Sighting[];
}

export type Verdict = "clear" | "slight" | "even";

export interface Recommendation {
  verdict: Verdict;
  /** Null when neither side has a meaningful advantage. */
  side: Side | null;
  /** Paths tested that favor the leading side, and paths tested. */
  pathsAgreeing: number;
  pathsTested: number;
  /** The side with the higher score, even when the lead is too small to recommend. */
  leader: Side;
  /** Too little is visible from either side for a preference to mean much. */
  sparse: boolean;
  left: SideResult;
  right: SideResult;
  sun: SunSummary;
  /** Typical share of clear sky along the route in this month. Null when cloud was not counted. */
  clearShare: number | null;
}
