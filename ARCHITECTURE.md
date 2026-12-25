# Architecture

## Feasibility

| Need | Verdict |
| --- | --- |
| Airports, terrain, landmarks, sun | Feasible with free, commercially usable data. |
| Flight number to route | Feasible from a CC0 community list. It has no times and can be out of date. |
| Live schedules | Not available free with commercial rights. The traveler supplies the departure time. |
| Real flown paths | In use for the contiguous US, from adsb.lol data (ODbL). Elsewhere the route is estimated. OpenSky's data license is non-commercial. |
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

**Recorded routes.** For 5,080 directed airport pairs in the contiguous US the app uses a real flight instead. The pipeline
matched 35,361 airline flights from three days in 2026 (July 15, October 14, December 16) to airports, and stores the medoid
of each pair: the flight closest to all the others. Paths are never averaged, so each one was really flown.
`trajectoryFromFixes` turns it into the same `Trajectory` type the model produces.

**Sideways spread.** `crossTrackSigmaKm` says how far a flight may stray. For the model it is
`4 + min(220, 18 + 0.046 D) sin(pi f)^0.65` km, fitted so that about 68% of recorded flights fall inside it. It was about half
that before calibration, which made verdicts too sure. Beyond 4,500 km and outside the US it is an extrapolation. For a recorded
route it is the spread measured for that pair, or the typical value for its length when fewer than three flights were seen.

Modeled speeds are tuned to recorded flight times, to within 2% of the median for sectors of 290 to 3,200 km.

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

## Measured accuracy

`scripts/accuracy.ts` tests 600 flights from December 16, 2026, using typical paths built only from the other two days. The
reference is the engine's own answer on the path actually flown.

| Route used | Named a side, and it was right | "Clear" verdict, and it was right |
| --- | --- | --- |
| Recorded | 299 of 328 (91%) | 76 of 80 (95%) |
| Estimated | 255 of 321 (79%) | 53 of 58 (91%) |

The rest got "either side". This measures the cost of not knowing the route. It does **not** show that the scoring matches what
passengers see; that needs the photo study in Phase 4. All cases assume an 11:00 departure in June.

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
