# Data sources

Checked on 2026-12-28; satellite and cloud sources on 2026-12-29; adsb.lol, Overture Maps and the sharper satellite images on 2027-01-01. This is an engineering summary, not legal advice; recheck the terms before a commercial launch.

## In use

| Source | Used for | License | Cost and limits |
| --- | --- | --- | --- |
| [OurAirports](https://ourairports.com/data/) | 4,100 airports and the runways of 3,901 | Public domain | Free, bundled |
| [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) | Landmarks, outlines, water | Public domain | Free, bundled |
| [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/) | Elevation, map relief, window views, finer terrain at 2,000 airports, and a coarse copy (zoom 0 to 4) served by the app | Mixed open licenses, [attribution required](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) | Free, no key, no uptime guarantee |
| [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data) | Flight number to airports | CC0 1.0 | Free, bundled |
| [timezonefinder](https://pypi.org/project/timezonefinder/) with [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder) data | Airport time zones | MIT code, ODbL data | Free, build time only |
| [AeroWhere Flight Tracks](https://source.coop/root-geospatial/flight-tracks) by Root Geospatial, derived from [adsb.lol](https://www.adsb.lol/docs/open-data/historical/) | Recorded paths, calibration and runway use, contiguous US | ODbL 1.0, credit "© AeroWhere by Root Geospatial" | Free, bundled |
| [adsb.lol history](https://www.adsb.lol/docs/open-data/historical/) | Recorded paths worldwide, from six days in June, October and December 2026 | ODbL 1.0, credit adsb.lol | Free, bundled |
| [Overture Maps](https://docs.overturemaps.org/attribution/) 2026-12-16.0, buildings and bridges | Tall buildings in the window views, outlines of long bridges | ODbL 1.0, credit "© OpenStreetMap contributors, Overture Maps Foundation" | Free, bundled |
| [Sentinel-2 L2A cloud-optimized files](https://registry.opendata.aws/sentinel-2-l2a-cogs/) by Element 84, images from 2019 to 2021 | Sharper ground colors around 253 places | [Copernicus Sentinel data terms](https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice), credit "Contains modified Copernicus Sentinel data 2019 to 2021" | Free, bundled, commercial use allowed |
| [Wikimedia Commons](https://commons.wikimedia.org/), chosen through [Wikidata](https://www.wikidata.org/) | Landmark photos | Per photo: public domain, CC0, CC BY or CC BY-SA. Wikidata is CC0 | Free, bundled, credited beside each photo |
| [Wikidata](https://www.wikidata.org/) | About 600 well-known peaks, volcanoes, waterfalls, fjords and dams, corrected names, and how well known each place is | CC0 | Free, stored in `pipeline/wikidata_places.json` |
| [Sentinel-2 L2A 120 m mosaic](https://registry.opendata.aws/sentinel-s2-l2a-mosaic-120/) by Sentinel Hub | Ground colors in the window views | [CC BY 4.0](https://sentinel-s2-l2a-mosaic-120.s3.amazonaws.com/readme.html), credit "Contains modified Copernicus data 2019 processed by Sentinel Hub" | Free, bundled, commercial use allowed. Sharper global mosaics were checked and left out: EOX s2cloudless is limited to non-commercial use or a paid license, and USGS imagery covers only the US and would add a host to depend on |
| [ERA5 hourly data on single levels](https://doi.org/10.24381/cds.adbb2d47), read from the [public Google Cloud copy](https://github.com/google-research/arco-era5) | Typical cloud by month | [CC BY](https://cds.climate.copernicus.eu/datasets/reanalysis-era5-single-levels), credit "Contains modified Copernicus Climate Change Service information". Neither the European Commission nor ECMWF is responsible for its use | Free, bundled, commercial use allowed |
| Curated landmarks | 212 famous places | Written for this project | Peaks checked against zoom-10 terrain |
| [Archivo](https://github.com/Omnibus-Type/Archivo), [B612 Mono](https://github.com/polarsys/b612) | Typefaces | SIL OFL 1.1 | Free, bundled |

Notes

- The map links to the full terrain attribution page. A printed or exported map must carry the attribution too.
- `runways.json` contains usage shares measured from ODbL track data, so treat it as ODbL too.
- Wikidata peaks are kept only if independent elevation tiles agree with their stated height; 80 were refused.
- There is no second public host for the terrain tiles. The EU copy named in the registry refuses public requests, so the app carries its own.
- Airport time zones are derived from ODbL data. Decide before launch whether share-alike applies to `airports.json`.
- `public/data/tracks` is a database derived from ODbL data, so it stays under ODbL 1.0 (see the README in that folder). The same goes for `public/data/buildings`. The app's code is separate.
- Photos are resized. CC BY-SA photos stay under their own license. `pipeline/build_photos.py` rejects any other license.
- Flight-number routes are community-maintained. They describe a usual route, not a schedule.

## Considered

| Source | Decision |
| --- | --- |
| [OpenSky Network](https://openskynetwork.github.io/opensky-api/rest.html) | Not used. A published [dataset license](https://zenodo.org/records/6325961/files/LICENSE.txt?download=1) limits use to non-profit research, education and internal evaluation. Commercial use needs written permission. |
| [adsbdb](https://github.com/mrjackwills/adsbdb) | Not used. Its route data may not be copied into other databases without permission. |
| [OpenFreeMap](https://openfreemap.org) | Not needed yet. Free, commercial use allowed, no service guarantee. A good source of street-level detail later. |
| OpenStreetMap (Overpass, public tiles) | Not used. ODbL share-alike, and the public servers are not meant for app backends. |
| OpenTopography, NASA SRTM | Not needed directly. The AWS tiles already include SRTM and are simpler to serve. |
| FlightAware, Flightradar24 and similar | Paid. Would supply live schedules. Not enabled. |
