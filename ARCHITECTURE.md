# Architecture

## Feasibility

| Need | Verdict |
| --- | --- |
| Airports, terrain, landmarks, sun | Feasible with free, commercially usable data. |
| Flight number to route | Feasible from a CC0 community list. It has no times and can be out of date. |
| Live schedules | Not available free with commercial rights. The traveler supplies the departure time. |
| Real flown paths | In use for the contiguous US, from adsb.lol data (ODbL). Elsewhere the route is estimated. OpenSky's data license is non-commercial. |
| Typical clouds | In use: monthly averages from ERA5. Said to be averages wherever they are shown. |
| Live weather | Left out. The owner chose averages over forecasts, which also say little more than a week or so ahead. |

## Shape of the system

```
pipeline/ (Python, offline)  ->  public/data/*  ->  browser
                                                    |- engine.worker.ts: recommendation
                                                    |- MapView: MapLibre globe
                                                    '- view.worker.ts: window views from terrain, satellite colors and typical cloud
```

| Path | Role |
| --- | --- |
| `src/engine` | Pure functions, no I/O or framework imports. Runs in Node, a worker or the page. |
| `src/lib` | Data loading, offline storage, tile fallback, time zones, flight lookup, explanations, map style. |
| `src/lib/view` | Draws the window views: ground, light and cloud. |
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

**Recorded routes.** For 5,844 directed airport pairs in the contiguous US the app uses a real flight instead. The pipeline
matched 86,146 airline flights from eight days across 2026 to airports, and stores the medoid
of each pair: the flight closest to all the others. Paths are never averaged, so each one was really flown.
`trajectoryFromFixes` turns it into the same `Trajectory` type the model produces.

**Runways (`runways.ts`).** The wind decides the runway, and the runway decides the first and last minutes of view. `withRunways`
replaces the 45 km next to an airport with a straight climb-out or final approach, one turn, and a join with the route. If the
traveler picks a direction it is used throughout. Otherwise the engine tests the two likeliest directions across its path
variations. How often each direction is used was measured for 161 US airports; elsewhere both directions count equally. A landmark
whose side hinges on this is marked in the itinerary.

**Sideways spread.** `crossTrackSigmaKm` says how far a flight may stray. For the model it is
`4 + min(220, 18 + 0.046 D) sin(pi f)^0.65` km, fitted on 35,361 flights from three of those days so that about 68% fall inside it. It was about half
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
  "blocked" is conservative and some real obstruction is missed. Within 60 km of the 2,000 airports that have high ground
  nearby, the check runs every 2 km against 0.02 degree means instead.

### 3. Light (`sun.ts`, `lightFactor`)

NOAA solar equations, tested to within 0.05 degrees of astronomy-engine. Inputs are a UTC instant and a position; time zones
only affect how local times are read and shown. The sun's height is computed at each landmark, and a summit keeps
its light longer because its horizon is lower. Natural features fade out through civil twilight, cities glow at night, and looking toward a low sun reduces quality. Sunrise and sunset use
the lower horizon seen from altitude.

After dark, a high and nearly full moon lights open country faintly (at most 0.22 of daylight quality, falling with the cube of
the lit fraction). That strength is a judgment, not a measurement. Moon position is tested to within one degree.

### 4. Typical cloud (`clouds.ts`)

`public/data/clouds/MM.bin.gz` holds, for each month and 0.5 degree cell, how often a view from the ground gets through low cloud,
low and medium cloud, and all three layers. Each figure averages 180 hours, spread over the day, from ERA5 for 2013 to 2022. Layers are combined
within each hour before averaging, because they tend to come on the same days. High cloud is mostly thin, so it counts as half
opaque; that is a judgment.

`clearShare` takes the layers between the aircraft and the landmark, over the landmark, where a sloping line of sight is lowest.
Heights count from halfway up the relief around a landmark, so high peaks can stand clear above low cloud.
The share multiplies the landmark's value, which makes the score an average over many such flights in that month.

Limits: ERA5 is a weather model corrected with observations, and is known to be weaker on low cloud along cool coasts. A sight line that runs 20 km inside a layer counts as
crossing all of it, which is a judgment, and longer ones are not penalized further. Peaks that make their own cloud are not captured. Time of day is averaged out. If the file will not load, the app assumes clear skies and says nothing about cloud.

### 5. Score (`recommend.ts`)

For each landmark and side, sampled every minute:

```
value = importance * preference * sqrt(best quality) * (1 - exp(-quality minutes / 2.5)) * typical clear share
```

Values are sorted and summed with a factor of `0.88^rank`, so many minor sights cannot drown out a great one. Low-sun viewing adds to
a side; "avoid direct sun" subtracts exposure. The displayed score is `100 (1 - exp(-raw / 3))`: a scenic index, not a probability.

### 6. Uncertainty and verdict

The flight is scored on five paths, at -1.5 to +1.5 standard deviations, weighted by a Gaussian. The outer four also carry the
runway variations.

- **Clear:** at least 30% ahead, and ahead on all five paths.
- **Slight:** at least 10% ahead, and ahead on most paths.
- **Even:** anything less, or too little to see.

The app reports the number of paths that agree instead of a confidence percentage.

The weights, haze lengths and thresholds are reasoned choices, not fitted values. "Measured accuracy" below says how far they have been checked.

## Window views

`src/lib/view` draws the pictures in a worker of its own, so a slow picture never holds up the page. `render.ts` is a pure function from
a moment, a side and the ground to pixels. Each window first gets a quick picture 200 pixels wide, then one 432 wide; while the
flight plays, only the quick one. `npx tsx scripts/render-views.ts out` draws sample views to PNG files, to see what a change does.

- **Ground.** Each column marches outward to find the terrain, and every pixel then gets its own distance and color. Heights come from
  tiles of about 200 m near the aircraft and 400 m beyond. Colors come from Sentinel-2 images of the local summer of 2019: about 600 m
  per pixel everywhere, and 150 m along the busiest routes, across the contiguous US and around the 1,101 largest airports. They are
  real colors, but not of the day: snow, crops and leaves do not follow the season, and buildings are flat.
- **Light.** The sun is where it is at that moment. Air scatters blue light and haze scatters all colors, both thinning out with height
  (`atmosphere.ts`), which sets the sky, the horizon and how distant ground fades. The haze is that of a clear day, not a measurement.
- **Clouds.** The amount in each of three layers is the monthly average. The patterns are ranked so that they cover exactly that share
  of the sky (`cloud-field.ts`). Low and middle clouds have thickness and shade themselves and the ground; high cloud is a thin sheet.
- **Invented.** Cloud shapes and heights within a layer, ground texture finer than the images, and the pattern of city lights. The
  caption says so for the first two, and a button hides the clouds.

A flight opens on the best sighting from the recommended side, because the ground at take-off says little about the flight.

## Offline and fallbacks

- `public/sw.js` keeps the page, scripts and data files the browser has already used. Data addresses carry a fingerprint of
  `public/data`, so a stored file is never out of date and a new release never mixes old and new files.
- "Save for offline" (`offline.ts`) stores every file one flight needs, plus map tiles along the route. After a release, saved
  flights fetch the new files the next time the app is opened with a connection.
- Map terrain (`tiles.ts`) comes from the public host first, then from a saved or bundled coarser tile, enlarged. The
  recommendation never depends on that host.
- Web map tiles stop at 85 degrees. The loader evens out the heights at that edge, and flights beyond 74 degrees also get a small
  map seen from above the pole.

## Measured accuracy

### Against the path really flown

`scripts/accuracy.ts` tests 600 flights from December 16, 2026, using typical paths and runway use taken only from the other seven
days. The reference is the engine's own answer on the path actually flown.

| Route used | Named a side, and it was right | "Clear" verdict, and it was right |
| --- | --- | --- |
| Recorded | 289 of 321 (90%) | 61 of 65 (94%) |
| Recorded, without runway variations | 295 of 335 (88%) | 72 of 79 (91%) |
| Estimated | 214 of 281 (76%) | 24 of 25 (96%) |
| Estimated, without runway variations | 225 of 289 (78%) | 37 of 39 (95%) |

The rest got "either side". Testing runway variations makes little difference: slightly better on recorded routes and slightly
worse on estimated ones, both within what chance could produce. They are kept because they show which sights depend on the
runway. This measures the cost of not knowing the route.
Typical cloud for June is counted on both sides of the comparison. With clear skies assumed instead (`--clear-skies`) the first
row was 298 of 317 (94%) and 59 of 61 (97%), so counting cloud makes the pick a little more sensitive to the route. It does **not** show that the scoring matches what passengers see. All
cases assume an 11:00 departure in June.

### Against photos taken from aircraft

`scripts/photo-study.ts` uses geotagged Wikimedia Commons photos taken from aircraft above 3,000 m (the newest 1,100 files, read
on 2026-12-28). After dropping near-duplicates there were 156, of which 96 name a landmark the app knows.

- The named landmark was one the engine calls visible from that spot in 102 of 107 cases (95%). The five misses were two
  cities, and a county named after a third, more than 230 km away. The titles give those as the route or the region, not the subject.
- About 25 landmarks were visible around the aircraft at the median. The photographed one was in the engine's top three 33% of the
  time and its top ten 70% of the time. Simply ranking by distance did better for the top three (45%) and the same for the top ten (71%).

So the visibility model holds up, but the score probably undervalues nearness. The weights were not changed to fit, because captions
often name whatever is below, and the sample leans toward a few photographers and the western US. The photos do not give the
aircraft's heading, so they say nothing about left against right.

## Measured performance

Measured on 2026-12-28 in a 4-core Linux container, Node 22.24. Reproduce with the commands in the README.

| Route | Route model, median | Recommendation, median | Slowest of 10 |
| --- | --- | --- | --- |
| SEA-PDX | 0.1 ms | 16 ms | 17 ms |
| LHR-FCO | 0.2 ms | 95 ms | 96 ms |
| EWR-SFO | 0.4 ms | 140 ms | 167 ms |
| JFK-HKG | 0.9 ms | 359 ms | 367 ms |

In Chromium against a local production server with an empty cache, the answer appeared in 0.6 to 1.0 s after about 2.1 MB of
downloads. The map starts after the answer, because drawing it first delayed the answer. Frame rate with the map has not been
measured on a real GPU; under software rendering it was about 4 to 6 fps.
