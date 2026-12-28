"""Airports with an IATA code and scheduled service, from OurAirports."""
import csv
import io

from timezonefinder import TimezoneFinder

from common import OURAIRPORTS, fetch, write_json

SIZE = {"large_airport": 3, "medium_airport": 2, "small_airport": 1, "seaplane_base": 1}


def main():
    countries = {
        r["code"]: r["name"]
        for r in csv.DictReader(io.StringIO(fetch(OURAIRPORTS + "countries.csv", "countries.csv").read_text()))
    }
    rows = csv.DictReader(io.StringIO(fetch(OURAIRPORTS + "airports.csv", "airports.csv").read_text()))
    tf = TimezoneFinder()
    zones, zone_ids, out, seen = [], {}, [], set()
    for r in rows:
        iata = r["iata_code"].strip()
        if len(iata) != 3 or r["type"] not in SIZE or iata in seen:
            continue
        if r["scheduled_service"] != "yes" and r["type"] != "large_airport":
            continue
        seen.add(iata)
        lat, lon = float(r["latitude_deg"]), float(r["longitude_deg"])
        tz = tf.timezone_at(lat=lat, lng=lon) or "UTC"
        if tz not in zone_ids:
            zone_ids[tz] = len(zones)
            zones.append(tz)
        out.append([
            iata, r["icao_code"] or r["ident"], " ".join(r["name"].split()), r["municipality"],
            countries.get(r["iso_country"], r["iso_country"]),
            round(lat, 4), round(lon, 4), round(float(r["elevation_ft"] or 0) * 0.3048),
            zone_ids[tz], SIZE[r["type"]],
        ])
    out.sort(key=lambda a: (-a[9], a[0]))
    write_json("airports.json", {"zones": zones, "airports": out})
    print(len(out), "airports")


if __name__ == "__main__":
    main()
