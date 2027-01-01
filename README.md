# WindowSeat

Tells you which side of the plane to sit on. Enter a flight and WindowSeat works out what passes each window from the
route, the terrain, the horizon and the position of the sun, then recommends left, right or neither.

There is no AI in the recommendation and no account, API key or database. The engine is plain TypeScript, runs in
your browser and gives the same answer every time.

## Run it

Needs Node 22 or newer.

```sh
npm ci
npm run dev        # http://localhost:3000
```

Good first routes: SEA to PDX (volcanoes on the left), ZRH to MXP (the Alps), SYD to LAX (date line and sunset).

## Check it

```sh
npm run lint && npm run typecheck
npm test                                  # engine, data and time handling
npm run build
npx playwright install chromium           # first time only
npm run test:e2e                          # browser tests against the build
npm run bench                             # engine timings on real routes; add "-- --verbose" for full results
node scripts/bench-browser.mjs            # browser timings; needs "npm start" running
```

Or with Docker: `docker build -t windowseat . && docker run -p 3000:3000 windowseat`

## Rebuild the data

The generated files in `public/data` are committed, so this is only needed to refresh them.

```sh
python3 -m venv .venv && .venv/bin/pip install -r pipeline/requirements.txt
./pipeline/run.sh
```

Recorded paths and photos are separate steps, because they download a lot (about 2 GB per day of flights):

```sh
cd pipeline
days="2026-01-21 2026-03-11 2026-04-22 2026-06-10 2026-07-15 2026-09-09 2026-10-14 2026-12-16"
../.venv/bin/python fetch_tracks.py $days
../.venv/bin/python build_tracks.py $days
../.venv/bin/python build_runways.py $days # runway directions and how often each is used
../.venv/bin/python build_photos.py        # after build_landmarks.py
cd .. && npx tsx scripts/accuracy.ts       # recommendation accuracy on held-out flights
```

Paths outside the US come from whole days of [adsb.lol history](https://github.com/adsblol/globe_history_2026/releases), about 4 GB
each in parts to be joined in order. Two days in a row keep the flights that cross midnight:

```sh
cat v2026.10.14-planes-readsb-prod-0.tar.* | ../.venv/bin/python import_globe_history.py 2026-10-14   # and the same for the 15th
../.venv/bin/python build_tracks.py --add 2026-10-14-world,2026-10-15-world
```

"Import worldwide flight paths" in the Actions tab on GitHub does the same for one day, and puts the missing airport pairs on a new
branch for you to review.

## Put it online

The app is a static page plus files, with one small optional endpoint. It needs no database, keys or environment variables.

On Vercel: import the repository, keep the detected Next.js settings and deploy. The free Hobby plan is for personal,
non-commercial use. Any host that runs Node 22 or Docker works too.

To count visits and catch errors, set `NEXT_PUBLIC_TELEMETRY=on` and redeploy. The app then sends "opened", "answer shown",
"saved offline" and error messages to `/api/events`, which writes them to the host's log. It sends no cookies, identifiers,
airports or dates, and respects Do Not Track and Global Privacy Control. It is off by default.

## Use it in the air

Choose "Save for offline" on a flight, then open WindowSeat in the same browser with no connection. A short flight takes about
15 MB. Window views use coarser elevation offline.

## Read more

- [ARCHITECTURE.md](ARCHITECTURE.md): feasibility, design decisions and the mathematics
- [DATA_SOURCES.md](DATA_SOURCES.md): sources, licenses and what was ruled out
- [ROADMAP.md](ROADMAP.md): what is done and what is next
- [studies/README.md](studies/README.md): how to check the app on real flights

## What it does not know

33,113 airport pairs worldwide (each direction counted) use a real recorded flight from 2026. Every other route is an estimate: it
follows a real flight between nearby airports or on the way back if there is one, and otherwise the shortest path.
The window views use real terrain, satellite colors and tall buildings, but draw clouds, building colors and city lights. The app does not know which runway will be
in use, so it tests the likely directions unless you choose one. Cloud is counted as the average for the month, not a forecast. There is no live flight data or weather, and flight
numbers come from a community list without times. The app says so wherever it matters.
