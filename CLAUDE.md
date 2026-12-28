# WindowSeat: project context

Recommends the left or right side of a plane from geometry. Read ARCHITECTURE.md before changing `src/engine`.

## Rules

- The engine is deterministic and pure: no I/O, no framework imports, no clock, no randomness, no AI APIs.
- Never invent flight data, weather, routes or benchmark numbers. Label estimates as estimates in the interface.
- No confidence percentages. Report how many route variations agree.
- Red always means left (port) and green always means right (starboard). Do not use them for anything else, and always pair
  them with a word.
- No paid services or API keys. Check a source's license and record it in DATA_SOURCES.md before using it.
- Commit messages carry no AI co-author or attribution lines.

## Conventions

- Internal units: km for distance, m for altitude, degrees for angles, seconds after take-off for flight time, UTC ms for
  instants. Convert only in `src/lib/format.ts` and `src/lib/time.ts`.
- Bearings are clockwise from true north. A relative bearing of 0 to 180 is the right side.
- Wrap longitude differences with `norm180`; do not subtract longitudes directly.
- Address files in `public/data` with `dataUrl()`, which adds the version that makes caching safe.
- Cache names in `public/sw.js` and `src/lib/offline.ts` must match.
- `public/data` is generated. Edit `pipeline/` and run `pipeline/run.sh`, never the output.
- Interface text is plain, short and in sentence case.

## Commands

`npm run dev`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e`, `npm run bench`.
Set `PLAYWRIGHT_CHROMIUM` to use an installed browser instead of the Playwright download.
