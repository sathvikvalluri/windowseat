# Roadmap

Everything that could be built and tested here is done. What is left needs a person, a real flight or an account.

## Left to do

- [ ] **Try it on real phones.** Smoothness has only been checked with software drawing.
- [ ] **Passenger study.** Collect sightings from at least 30 real flights, as described in `studies/README.md`. This is the only
  check that the chosen side is the better one.
- [ ] **Scoring weights.** Photos suggest people care more about nearby sights than the score does. Settle this with the passenger study
  before changing the weights.
- [ ] **Usability and screen readers.** Try the five tasks in `studies/README.md` with five people, and one session each with VoiceOver
  and TalkBack. Automatic checks cannot judge whether the page makes sense when heard.
- [ ] **Licenses before a commercial launch.** See the notes in `DATA_SOURCES.md`.

## Phase 1: working product (done)

- [x] Data research, architecture, repository, CI
- [x] Airport search and flight-number lookup
- [x] Estimated trajectory, interactive globe, scrubbing and playback
- [x] Deterministic recommendation with explanations and an "either side" result
- [x] Sunlight and sunset, preferences, timeline, terrain obstruction, 3D terrain, printable guide, themes, mobile layout

## Phase 2: better answers (done)

- [x] Licensed landmark photos from Wikimedia Commons with credits
- [x] More landmarks outside North America and Europe, corrected names, and importance balanced by how well known a place is
- [x] Sunlight at each landmark, moonlight, and finer terrain checks near airports
- [x] Departure and arrival runway directions
- [x] Typical cloud for each month in the scores, and satellite colors and clouds in the window views

## Phase 3: real flights and offline (done)

- [x] Recorded paths for the contiguous US from eight days across 2026, with a held-out accuracy test
- [x] Recorded paths worldwide, from six days of adsb.lol history
- [x] Save flights and open them offline
- [x] Polar regions
- [x] Ready to host

## Phase 4: launch (built; the studies with people are left)

- [x] Check against geotagged photos taken from aircraft, and a tool for passenger sightings
- [x] Automatic accessibility audit, keyboard-only use, 400% zoom
- [x] Optional private counts and error reports
- [x] Bundled fallback for terrain tiles

## Phase 5: views that match the real ones (done)

- [x] One continuous scene with terrain, tall buildings, bridges and landmarks in their real places
- [x] Sharper ground around 253 famous places and busy airports
- [x] Easy-to-find playback, tabs, expandable rows and large windows
