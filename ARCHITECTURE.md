# Architecture

## Feasibility

| Need | Verdict |
| --- | --- |
| Airports, terrain, landmarks, sun | Feasible with free, commercially usable data. |
| Flight number to route | Feasible from a CC0 community list. It has no times and can be out of date. |
| Live schedules | Not available free with commercial rights. The traveler supplies the departure time. |
| Real flown paths | Feasible later from adsb.lol archives (ODbL). OpenSky's data license is non-commercial. |
| Weather and clouds | Out of scope. The app never implies it knows. |

## Shape of the system

```
pipeline/ (Python, offline)  ->  public/data/*  ->  browser
                                                    |- engine.worker.ts: recommendation
                                                    |- MapView: MapLibre globe
                                                    '- WindowView: view drawn from terrain
```

| Path | Role |
| --- | --- |
| `src/engine` | Pure functions, no I/O or framework imports. Runs in Node, a worker or the page. |
| `src/lib` | Data loading, time zones, flight lookup, explanations, map style. |
| `src/components` | React interface. |
| `pipeline` | Builds and validates the data files. |

### Decisions that differ from the suggested stack

- **The engine is TypeScript in the browser, not Python behind FastAPI.** A recommendation takes well under half a second, so a
  server adds latency, cost and a failure mode for no gain. Running locally also makes offline use possible and keeps
  itineraries private. Python is still used for the data pipeline, where its geospatial libraries matter.
- **No PostgreSQL or PostGIS.** The whole landmark set is about 28,000 points (about 300 KB compressed) and is scanned in
  memory. Revisit if user accounts or a much larger landmark set arrive.
- **MapLibre, not Cesium.** It has a globe, 3D terrain and a smaller footprint, and needs no token.
- **No tile vendor.** The map is styled from public elevation tiles and bundled Natural Earth outlines.

## The algorithm

### 1. Trajectory (`trajectory.ts`)

Positions interpolate between unit vectors along the great circle, so poles and the date line need no special cases. Altitude
rises as `1 - (1 - x)^1.5` over the climb, holds, then falls linearly; short sectors cruise lower. Speed follows altitude,
and time is the integral of distance over speed. Heading is the local direction of travel (wind drift is ignored).

`trajectoryFromFixes` builds the same `Trajectory` type from recorded positions, so real tracks can replace the model without
changes elsewhere. `crossTrackSigmaKm` gives the expected sideways error: `6 + min(150, 0.022 D) sin(pi f)` km for the model.
**That spread is an assumption**, to be calibrated against recorded flights.

### 2. Can it be seen? (`visibility.ts`)

- **Horizon:** `sqrt(2 R h)`, with `R` enlarged by 7/6 for refraction. Target height extends the range.
- **Angle below horizontal:** `atan((h_aircraft - h_target + d^2 / 2R) / d)`. Past 58 degrees the ground is under the sill.
- **Side:** bearing to the landmark minus heading; 0 to 180 is right. Views fade out within about 22 degrees of nose and tail.
- **Apparent size:** flat extent foreshortened by viewing angle, or relief, whichever is larger.
- **Haze:** contrast falls as `exp(-distance / L)`, with `L` from 45 km near the ground to 130 km at cruise (clear day).
- **Terrain:** the sight line is checked every 10 km against a 0.1 degree grid of mean elevations. Means understate ridges, so
  "blocked" is conservative and some real obstruction is missed.

### 3. Light (`sun.ts`, `lightFactor`)

NOAA solar equations, tested to within 0.05 degrees of astronomy-engine. Inputs are a UTC instant and a position; time zones
only affect how local times are read and shown. The sun is computed at the aircraft, not at each landmark. Natural features
fade out through civil twilight, cities glow at night, and looking toward a low sun reduces quality. Sunrise and sunset use
the lower horizon seen from altitude.

### 4. Score (`recommend.ts`)

For each landmark and side, sampled every minute:

```
value = importance * preference * sqrt(best quality) * (1 - exp(-quality minutes / 2.5))
```

Values are sorted and summed with a factor of `0.88^rank`, so many minor sights cannot drown out a great one. Low-sun viewing adds to
a side; "avoid direct sun" subtracts exposure. The displayed score is `100 (1 - exp(-raw / 3))`: a scenic index, not a probability.

### 5. Uncertainty and verdict

The flight is scored on five parallel paths, at -1.5 to +1.5 standard deviations, weighted by a Gaussian.

- **Clear:** at least 30% ahead, and ahead on all five paths.
- **Slight:** at least 10% ahead, and ahead on most paths.
- **Even:** anything less, or too little to see.

The app reports the number of paths that agree instead of a confidence percentage.

The weights, haze lengths and thresholds are reasoned choices, not fitted values. Phase 4 tests them against real window photos.

## Measured performance

Measured on 2026-12-25 in a 4-core Linux container, Node 22.24. Reproduce with the commands in the README.

| Route | Route model, median | Recommendation, median | Slowest of 10 |
| --- | --- | --- | --- |
| SEA-PDX | 0.1 ms | 9 ms | 9 ms |
| LHR-FCO | 0.2 ms | 55 ms | 61 ms |
| EWR-SFO | 0.4 ms | 96 ms | 101 ms |
| JFK-HKG | 0.7 ms | 251 ms | 288 ms |

Landmark data loads and parses in 14 ms in Node. In Chromium against a local production server with an empty cache, the
answer appeared in about 0.9 to 1.0 s. Playback ran at 60 fps with WebGL disabled, which isolates the app's own work. Frame rate
with the map has not been measured on a real GPU; under software rendering it was about 4 to 6 fps.
