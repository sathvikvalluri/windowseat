"""Flight number to airport list, from the CC0 Virtual Radar Server standing data.

Community-maintained: it says which airports a callsign usually serves. It holds
no times, dates or live status, and the app says so.
Output: airlines.json (IATA -> [[ICAO, name], ...]) and routes/<ICAO>.json
(number -> "KEW-SFO" style IATA chains).
"""
import csv
import io
import json
import re
import shutil
import zipfile
from collections import defaultdict

from common import OUT, VRS_ZIP, fetch, write_json


def main():
    airports = json.loads((OUT / "airports.json").read_text())["airports"]
    iata_of = {a[1]: a[0] for a in airports}
    z = zipfile.ZipFile(fetch(VRS_ZIP, "standing-data.zip"))
    read = lambda n: csv.DictReader(io.StringIO(z.read(n).decode("utf-8-sig")))
    names = z.namelist()

    routes = defaultdict(dict)
    dropped = 0
    for n in names:
        if "/routes/schema-01/" not in n or not n.endswith(".csv"):
            continue
        for r in read(n):
            legs = [iata_of.get(c) for c in r["AirportCodes"].split("-")]
            if len(legs) < 2 or None in legs or not re.fullmatch(r"[A-Z]{3}", r["Code"]):
                dropped += 1
                continue
            routes[r["Code"]][r["Number"]] = "-".join(legs)

    airlines = defaultdict(list)
    for r in read(next(n for n in names if n.endswith("/airlines/schema-01/airlines.csv"))):
        if r["IATA"] and r["ICAO"] in routes:
            airlines[r["IATA"]].append([r["ICAO"], r["Name"]])
    for v in airlines.values():  # busiest operator first when a code is shared
        v.sort(key=lambda a: -len(routes[a[0]]))

    shutil.rmtree(OUT / "routes", ignore_errors=True)
    (OUT / "routes").mkdir(parents=True)
    keep = {i for v in airlines.values() for i, _ in v}
    for code in keep:
        (OUT / "routes" / f"{code}.json").write_text(
            json.dumps(routes[code], separators=(",", ":"), sort_keys=True))
    write_json("airlines.json", dict(sorted(airlines.items())))
    print(sum(len(routes[c]) for c in keep), "flight numbers,", len(keep), "airlines,", dropped, "rows dropped")


if __name__ == "__main__":
    main()
