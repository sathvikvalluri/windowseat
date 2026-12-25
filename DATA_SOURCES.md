# Data sources

Checked on 2026-12-25. This is an engineering summary, not legal advice; recheck the terms before a commercial launch.

## In use

| Source | Used for | License | Cost and limits |
| --- | --- | --- | --- |
| [OurAirports](https://ourairports.com/data/) | 4,100 airports | Public domain | Free, bundled |
| [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) | Landmarks, outlines, water | Public domain | Free, bundled |
| [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/) | Elevation, map relief, window views | Mixed open licenses, [attribution required](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) | Free, no key, no uptime guarantee |
| [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data) | Flight number to airports | CC0 1.0 | Free, bundled |
| [timezonefinder](https://pypi.org/project/timezonefinder/) with [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder) data | Airport time zones | MIT code, ODbL data | Free, build time only |
| [AeroWhere Flight Tracks](https://source.coop/root-geospatial/flight-tracks) by Root Geospatial, derived from [adsb.lol](https://www.adsb.lol/docs/open-data/historical/) | Recorded paths and calibration, contiguous US | ODbL 1.0, credit "© AeroWhere by Root Geospatial" | Free, bundled |
| [Wikimedia Commons](https://commons.wikimedia.org/), chosen through [Wikidata](https://www.wikidata.org/) | Landmark photos | Per photo: public domain, CC0, CC BY or CC BY-SA. Wikidata is CC0 | Free, bundled, credited beside each photo |
| Curated landmarks | 144 famous places | Written for this project | Peaks checked against zoom-10 terrain |
| [Archivo](https://github.com/Omnibus-Type/Archivo), [B612 Mono](https://github.com/polarsys/b612) | Typefaces | SIL OFL 1.1 | Free, bundled |

Notes

- The map links to the full terrain attribution page. A printed or exported map must carry the attribution too.
- Airport time zones are derived from ODbL data. Decide before launch whether share-alike applies to `airports.json`.
- `public/data/tracks` is a database derived from ODbL data, so it stays under ODbL 1.0 (see the README in that folder). The app's code is separate.
- Photos are resized. CC BY-SA photos stay under their own license. `pipeline/build_photos.py` rejects any other license.
- Flight-number routes are community-maintained. They describe a usual route, not a schedule.

## Considered

| Source | Decision |
| --- | --- |
| [OpenSky Network](https://openskynetwork.github.io/opensky-api/rest.html) | Not used. A published [dataset license](https://zenodo.org/records/6325961/files/LICENSE.txt?download=1) limits use to non-profit research, education and internal evaluation. Commercial use needs written permission. |
| [adsb.lol history](https://www.adsb.lol/docs/open-data/historical/) | Raw global archives under ODbL 1.0. The route to recorded paths outside the US. |
| [adsbdb](https://github.com/mrjackwills/adsbdb) | Not used. Its route data may not be copied into other databases without permission. |
| [OpenFreeMap](https://openfreemap.org) | Not needed yet. Free, commercial use allowed, no service guarantee. A good source of street-level detail later. |
| OpenStreetMap (Overpass, public tiles) | Not used. ODbL share-alike, and the public servers are not meant for app backends. |
| OpenTopography, NASA SRTM | Not needed directly. The AWS tiles already include SRTM and are simpler to serve. |
| FlightAware, Flightradar24 and similar | Paid. Would supply live schedules. Not enabled. |
