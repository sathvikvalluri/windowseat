"""Runway directions per airport, with how often each was used where flights were recorded.

Runways come from OurAirports. Parallel runways are merged into one direction. Shares are measured from
the recorded flights fetched by fetch_tracks.py, so they exist only for busy airports in the contiguous US.
Output runways.json: {IATA: [[true heading, "34L/34R", departure share, arrival share], ...]}, most used first,
otherwise longest first. Shares are null where fewer than 30 flights were seen.
Usage: build_runways.py 2026-07-15 [...]
"""
import csv
import json
import math
import re
import sys
from collections import Counter, defaultdict

from common import OURAIRPORTS, OUT, fetch, write_json
from flights import dist, load_flights


def bearing(lat1, lon1, lat2, lon2):
    p1, p2, d = math.radians(lat1), math.radians(lat2), math.radians(lon2 - lon1)
    return math.degrees(math.atan2(math.sin(d) * math.cos(p2),
                                   math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(d))) % 360


def apart(a, b):
    return abs((a - b + 180) % 360 - 180)


def runway_directions():
    ident = {r["ident"]: r["iata_code"] for r in csv.DictReader(open(fetch(OURAIRPORTS + "airports.csv", "airports.csv"))) if r["iata_code"]}
    known = {a[0] for a in json.loads((OUT / "airports.json").read_text())["airports"]}
    runways = defaultdict(list)
    for r in csv.DictReader(open(fetch(OURAIRPORTS + "runways.csv", "runways.csv"))):
        iata = ident.get(r["airport_ident"])
        if iata not in known or r["closed"] != "0" or not re.match(r"\d", r["le_ident"]):
            continue
        ends = [r[k] for k in ("le_latitude_deg", "le_longitude_deg", "he_latitude_deg", "he_longitude_deg")]
        if all(ends):
            le = bearing(*map(float, ends))
        elif r["le_heading_degT"]:
            le = float(r["le_heading_degT"])
        else:
            le = int(re.match(r"\d+", r["le_ident"]).group()) * 10.0  # magnetic, so up to about 20 degrees off
        # A wrong coordinate shows up as a heading far from the painted number.
        painted = int(re.match(r"\d+", r["le_ident"]).group()) * 10
        if apart(le, painted) > 40:
            le = float(painted)
        runways[iata].append((float(r["length_ft"] or 0), le, r["le_ident"], r["he_ident"]))
    out = {}
    for iata, rows in runways.items():
        longest = max(r[0] for r in rows)
        groups = []
        for length, le, a, b in sorted(rows, reverse=True):
            if length < 0.55 * longest:
                continue
            for h, name in ((le, a), ((le + 180) % 360, b)):
                g = next((g for g in groups if apart(g[0], h) < 12), None)
                if g:
                    g[1].append(name)
                else:
                    groups.append([h, [name]])
        out[iata] = [(h, "/".join(sorted(filter(None, names)))) for h, names in groups]
    return out


def main():
    directions = runway_directions()
    used = {"dep": defaultdict(Counter), "arr": defaultdict(Counter)}
    matched = seen = 0

    def count(kind, iata, heading):
        nonlocal matched, seen
        seen += 1
        near = min(range(len(directions.get(iata, []))), key=lambda i: apart(directions[iata][i][0], heading), default=None)
        if near is not None and apart(directions[iata][near][0], heading) < 20:
            matched += 1
            used[kind][iata][near] += 1

    for day in sys.argv[1:]:
        for a, b, t, lat, lon, alt in load_flights(day):
            away, left = dist(lat, lon, lat[0], lon[0]), dist(lat, lon, lat[-1], lon[-1])
            i = next((k for k in range(1, len(lat)) if away[k] > 2.5), None)
            j = next((k for k in range(len(lat) - 2, -1, -1) if left[k] > 4), None)
            if i:
                count("dep", a, bearing(lat[0], lon[0], lat[i], lon[i]))
            if j is not None:
                count("arr", b, bearing(lat[j], lon[j], lat[-1], lon[-1]))
    out = {}
    for iata, dirs in sorted(directions.items()):
        share = {}
        for kind in used:
            total = sum(used[kind][iata].values())
            share[kind] = [round(used[kind][iata][i] / total, 2) if total >= 30 else None for i in range(len(dirs))]
        rows = [[round(h) % 360, name, share["dep"][i], share["arr"][i]] for i, (h, name) in enumerate(dirs)]
        rows.sort(key=lambda r: -((r[2] or 0) + (r[3] or 0)))
        out[iata] = rows
    write_json("runways.json", out)
    print(len(out), "airports,", sum(r[0][2] is not None for r in out.values()), "with measured use;",
          f"{matched}/{seen} movements lined up with a runway")
    for k in ("SEA", "LAX", "JFK", "DEN", "LHR"):
        print(k, out.get(k))


if __name__ == "__main__":
    main()
