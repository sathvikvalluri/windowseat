"""Typical recorded path for each airport pair, from fetched positions.

For each pair the representative is the medoid: the real flight closest to all the
others. Nothing is averaged, so every stored path was actually flown. Spread is the
68th percentile of the other flights' distance from it.
Output tracks/<FROM>.json: {TO: [flights, spreadKm, date, [min, lat, lon, alt, ...]]}
with minutes in tenths, degrees in hundredths and altitude in tens of meters. Where the flight was out of reach of
receivers, a fifth item gives the longest gap in minutes.

Usage: build_tracks.py 2026-07-15 [...]        rebuild everything from these days
       build_tracks.py --add 2026-10-14-world  keep what is there and add pairs that are missing
"""
import json
import shutil
import sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from functools import partial

import numpy as np

from common import CACHE, OUT, write_json
from flights import MAX_GAP_S, cross_track, dist, load_flights, longest_gap, settled

FR = np.linspace(0.08, 0.92, 22)


def usable(flights, pos):
    """Group flights by pair with their cross-track signature; drop diversions and holds."""
    pairs = defaultdict(list)
    for day, (a, b, t, lat, lon, alt, *lost) in flights:
        f, x, D = cross_track(lat, lon, pos[a], pos[b])
        flown = dist(lat[:-1], lon[:-1], lat[1:], lon[1:]).sum()
        if D < 100 or flown > 1.5 * D + 60:
            continue
        o = np.argsort(f)
        pairs[a, b].append((day, t, lat, lon, settled(t, alt), np.interp(FR, f[o], x[o]), D, lost[0] if lost else 0))
    return {k: best_seen(g) for k, g in pairs.items()}


def best_seen(group):
    """Prefer flights heard from ground to ground, then those lost for the shortest time."""
    group = [g for g in group if not g[7]] or group
    gaps = [max(longest_gap(g[1]), g[7]) for g in group]
    limit = max(MAX_GAP_S, 1.3 * min(gaps))
    return [g for g, gap in zip(group, gaps) if gap <= limit]


def medoid(group):
    x = np.array([g[5] for g in group])
    cost = np.sqrt(((x[:, None] - x[None]) ** 2).mean(2))
    best = int(np.median(cost, 1).argmin() if len(group) > 2 else cost.sum(1).argmin())
    others = np.abs(np.delete(x, best, 0) - x[best])
    return best, (float(np.percentile(others, 68)) if len(others) else None)


def simplify(t, lat, lon, alt):
    """Greedy: keep the point worst predicted by straight interpolation until all fit."""
    lon = np.unwrap(lon, period=360)
    t_gap = np.flatnonzero(np.diff(t) > MAX_GAP_S)
    keep = sorted({0, len(t) - 1, *t_gap, *(t_gap + 1)})
    while len(keep) < 80:
        k = np.array(sorted(keep))
        err = np.maximum.reduce([
            dist(lat, lon, np.interp(t, t[k], lat[k]), np.interp(t, t[k], lon[k])) / 2,
            np.abs(alt - np.interp(t, t[k], alt[k])) / 350,
        ])
        worst = int(err.argmax())
        if err[worst] <= 1:
            break
        keep.append(worst)
    return np.array(sorted(keep))


def load_all(days, partly=False):
    """Flights of all days, in order. Two days at a time, because each needs a few gigabytes."""
    with ProcessPoolExecutor(2) as pool:
        return [(d, f) for d, found in zip(days, pool.map(partial(load_flights, partly=partly), days)) for f in found]


def holdout(days, pos):
    """Typical paths from all but the last day, and a sample of last-day flights to test them on."""
    pairs = usable(load_all(days), pos)
    cases = []
    for (a, b), group in sorted(pairs.items()):
        train = [g for g in group if g[0] != days[-1]]
        test = [g for g in group if g[0] == days[-1]]
        if len(train) < 2 or not test:
            continue
        i, spread = medoid(train)
        fixes = lambda g: [[int(g[1][j]), round(g[2][j], 4), round(g[3][j], 4), round(max(0, g[4][j]))]
                           for j in simplify(g[1].astype(float), g[2], g[3], g[4])]
        cases.append({"from": a, "to": b, "n": len(train), "spread": spread, "typical": fixes(train[i]), "actual": fixes(test[0])})
    rng = np.random.default_rng(1)
    pick = [cases[i] for i in sorted(rng.choice(len(cases), min(600, len(cases)), replace=False))]
    (CACHE / "holdout.json").write_text(json.dumps(pick))
    print("holdout:", len(pick), "of", len(cases), "pairs, tested on", days[-1])


def main():
    pos = {a[0]: (a[5], a[6]) for a in json.loads((OUT / "airports.json").read_text())["airports"]}
    add = sys.argv[1] == "--add"
    days = sys.argv[2:] if add else sys.argv[1:]
    if not add:
        holdout(days, pos)
    pairs = usable(load_all(days, partly=True), pos)
    out, sizes = defaultdict(dict), []
    for (a, b), group in sorted(pairs.items()):
        i, spread = medoid(group)
        day, t, lat, lon, alt, _, _, lost = group[i]
        k = simplify(t.astype(float), lat, lon, alt)
        flat = []
        for j in k:
            flat += [round(t[j] / 6), round(lat[j] * 100), round(lon[j] * 100), round(max(0, alt[j]) / 10)]
        out[a][b] = [len(group), None if spread is None else round(spread), day[:10], flat]
        gap = max(longest_gap(t), lost)
        if lost or gap > MAX_GAP_S:
            out[a][b].append(round(gap / 60))
        sizes.append(len(k))
    if add:
        old = json.loads((OUT / "tracks" / "index.json").read_text())
        days = sorted({*old["days"], *(d.removesuffix("-world") for g in days for d in g.split(","))})
        before = sum(len(v) for v in out.values())
        for a in old["from"]:
            have = json.loads((OUT / "tracks" / f"{a}.json").read_text())
            before -= len(have.keys() & out[a].keys())
            out[a] = dict(sorted({**out[a], **have}.items()))
        print(before, "pairs added")
    shutil.rmtree(OUT / "tracks", ignore_errors=True)
    for a, v in out.items():
        path = OUT / "tracks" / f"{a}.json"
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(v, separators=(",", ":")))
    (OUT / "tracks" / "README.md").write_text(
        "Recorded flight paths, one file per departure airport.\n\n"
        "Derived from AeroWhere Flight Tracks (c) AeroWhere by Root Geospatial\n"
        "(https://source.coop/root-geospatial/flight-tracks), itself derived from adsb.lol, and for other pairs\n"
        "directly from adsb.lol history (https://github.com/adsblol/globe_history_2026), ODbL 1.0.\n"
        "This database is available under the Open Database License 1.0:\n"
        "https://opendatacommons.org/licenses/odbl/1-0/\n")
    write_json("tracks/index.json", {"days": days, "from": sorted(out)})
    n = sum(len(g) for g in pairs.values())
    print(n, "flights,", len(pairs), "pairs,", np.median(sizes), "points each")
    pooled = [(g[0][6], medoid(g)[1]) for g in pairs.values() if len(g) >= 4]
    for lo, hi in ((100, 400), (400, 800), (800, 1500), (1500, 2500), (2500, 4500)):
        s = [v for D, v in pooled if lo <= D < hi]
        print(f"  {lo}-{hi} km: median spread around the typical path {np.median(s):.0f} km ({len(s)} pairs)")


if __name__ == "__main__":
    main()
