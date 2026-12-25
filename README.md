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

## Read more

- [ARCHITECTURE.md](ARCHITECTURE.md): feasibility, design decisions and the mathematics
- [DATA_SOURCES.md](DATA_SOURCES.md): sources, licenses and what was ruled out
- [ROADMAP.md](ROADMAP.md): what is done and what is next

## What it does not know

Routes are estimates (shortest path, typical climb and descent). It has no live flight data, weather or clouds, and flight
numbers come from a community list without times. The app says so wherever it matters.
