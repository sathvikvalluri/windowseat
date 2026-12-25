# Roadmap

## Phase 1: working product (done)

- [x] Data research, architecture, repository, CI
- [x] Airport search and flight-number lookup
- [x] Estimated trajectory, interactive globe, scrubbing and playback
- [x] Deterministic recommendation with explanations and an "either side" result

Finished early from later phases: sunlight and sunset, preferences, timeline, terrain obstruction, 3D terrain, printable guide,
light and dark themes, mobile layout.

## Phase 2: better answers

- [x] Licensed landmark photos from Wikimedia Commons with credits
- [ ] More landmarks outside North America and Europe; review Natural Earth names and importance
- [ ] Per-landmark sunlight, moonlight, and finer terrain checks near airports
- [ ] Departure and arrival runway directions, which decide the first and last minutes of view

## Phase 3: real flights and offline

- [x] Recorded paths for the contiguous US, with a measured path spread and a held-out accuracy test
- [ ] Recorded paths outside the US, from the raw adsb.lol archives; more days, to cover seasons and winds
- [ ] Save itineraries and open them offline with a service worker
- [ ] Render polar regions properly (web map tiles stop at 85 degrees)
- [ ] Choose hosting and deploy

## Phase 4: launch

- [ ] Accuracy study: compare predictions with geotagged window-seat photos
- [ ] Screen-reader and keyboard audit, usability sessions
- [ ] Privacy-friendly analytics and error monitoring
- [ ] Mirror terrain tiles or add a fallback host
