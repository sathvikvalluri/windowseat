"""Split position streams into flights and match them to airports."""
import json

from collections import defaultdict

import numpy as np

from common import CACHE, OUT, Terrain

R = 6371.0088
LOW_FT = 2500
MIN_AIRBORNE_S = 600
MAX_GAP_S = 900
# Out of reach of receivers, mostly over oceans and deserts. The path across is drawn straight, and the app says so.
MAX_OCEAN_GAP_S = 6 * 3600


def dist(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return 2 * R * np.arcsin(np.sqrt(np.clip(a, 0, 1)))


def airports(worldwide):
    rows = json.loads((OUT / "airports.json").read_text())["airports"]
    rows = [a for a in rows if worldwide or (24 < a[5] < 50 and -126 < a[6] < -66)]
    return [a[0] for a in rows], np.array([a[5] for a in rows]), np.array([a[6] for a in rows]), np.array([a[7] for a in rows])


def longest_gap(t):
    return int(np.diff(t).max())


def followed(a):
    """Seen all the way, or lost only at cruise for as long as flying straight on would take."""
    wait = np.diff(a["t"])
    for k in np.flatnonzero(wait > MAX_GAP_S):
        speed = dist(a["lat"][k], a["lon"][k], a["lat"][k + 1], a["lon"][k + 1]) / wait[k]
        if wait[k] > MAX_OCEAN_GAP_S or min(a["agl"][k], a["agl"][k + 1]) < 15_000 or not 0.17 < speed < 0.34:
            return False
    return wait[wait > MAX_GAP_S].sum() < 0.75 * (a["t"][-1] - a["t"][0])


def planned():
    """Airport pairs by callsign, from the same community list that the app searches."""
    out = {}
    for f in (OUT / "routes").glob("*.json"):
        for number, stops in json.loads(f.read_text()).items():
            s = stops.split("-")
            out[f"{f.stem}{number}".encode()] = list(zip(s, s[1:]))
    return out


def toward(lat1, lon1, lat2, lon2, share):
    """A place part of the way along the shortest path."""
    v = [np.array([np.cos(a) * np.cos(b), np.cos(a) * np.sin(b), np.sin(a)]) for a, b in (np.radians((lat1, lon1)), np.radians((lat2, lon2)))]
    angle = np.arccos(np.clip(v[0] @ v[1], -1, 1))
    p = (np.sin((1 - share) * angle) * v[0] + np.sin(share * angle) * v[1]) / np.sin(angle)
    return np.degrees(np.arcsin(p[2])), np.degrees(np.arctan2(p[1], p[0]))


def rest_of_way(t, lat, lon, alt, airport):
    """Fixes from where a flight was lost to its airport: straight on, then a usual descent. Times count up."""
    km = float(dist(lat, lon, airport[0], airport[1]))
    slope = max(0.0, alt - airport[2]) / 1000 * 19  # km needed to come down
    out = []
    if km > slope + 20:
        p = toward(lat, lon, *airport[:2], 1 - slope / km)
        t += (km - slope) / 0.23
        out.append((t, *p, alt))
        km = slope
    out.append((t + km / 0.14, airport[0], airport[1], airport[2]))
    return out


def partial(a, alt, pairs, where, seen=(None, None)):
    """A flight whose first or last part no receiver heard, when it is known where it was going.

    `seen` gives the airports at the ends that were heard. The missing part is filled in with a straight line, and used
    only where no flight was seen in full.
    """
    best = None
    for A, B in pairs:
        if A not in where or B not in where or (seen[0] or A, seen[1] or B) != (A, B):
            continue
        p, q = where[A], where[B]
        total = float(dist(p[0], p[1], q[0], q[1]))
        start, end = float(dist(a["lat"][0], a["lon"][0], p[0], p[1])), float(dist(a["lat"][-1], a["lon"][-1], q[0], q[1]))
        heard = float(dist(a["lat"][0], a["lon"][0], a["lat"][-1], a["lon"][-1]))
        # Flying from A to B, and not past either of them or off to somewhere else.
        if total < 100 or heard < 0.4 * total or start + heard + end > 1.12 * total + 60:
            continue
        # An aircraft first or last heard low down was at some other airport.
        if (start > 60 and a["agl"][0] < 4000) or (end > 60 and a["agl"][-1] < 4000):
            continue
        if best is None or start + end < best[0]:
            best = (start + end, A, B)
    if best is None:
        return None
    _, A, B = best
    t, lat, lon = a["t"].astype(float), a["lat"].astype(float), a["lon"].astype(float)
    rows = list(zip(t, lat, lon, alt))
    before = [] if seen[0] else [(2 * t[0] - r[0], *r[1:]) for r in rest_of_way(t[0], lat[0], lon[0], alt[0], where[A])][::-1]
    after = [] if seen[1] else rest_of_way(t[-1], lat[-1], lon[-1], alt[-1], where[B])
    lost = max(t[0] - before[0][0] if before else 0, after[-1][0] - t[-1] if after else 0, longest_gap(t))
    t, lat, lon, alt = (np.array(c) for c in zip(*before, *rows, *after))
    return A, B, t - t[0], lat, lon, alt, max(1, round(lost))


def likely_end(a, alt, options, where, last):
    """The airport an aircraft was heading for when it was lost on its way down, out of those served from the other end.

    With `last` False, the same backward in time for the airport it came from. None unless one answer stands out.
    """
    k, m = (-1, max(0, len(a) - 12)) if last else (0, min(len(a) - 1, 11))
    lat, lon, high = float(a["lat"][k]), float(a["lon"][k]), float(alt[k])
    # It must be low enough to be near its airport, and still on its way down.
    if a["agl"][k] > 17000 or float(alt[m]) < high + 300:
        return None
    scores = []
    for code in options:
        if code not in where:
            continue
        p = where[code]
        km = float(dist(lat, lon, p[0], p[1]))
        need = max(4.0, (high - p[2]) / 1000 * 19)
        if not 0.5 * need < km < 2.4 * need:
            continue
        k_ = np.cos(np.radians(lat))
        v = np.array([(lon - a["lon"][m]) * k_, lat - a["lat"][m]], float)
        w = np.array([(p[1] - lon) * k_, p[0] - lat], float)
        turn = np.degrees(np.arccos(np.clip(v @ w / (np.linalg.norm(v) * np.linalg.norm(w) + 1e-9), -1, 1)))
        if turn < 100:
            scores.append((abs(np.log(km / need / 1.15)) + turn / 90, code))
    scores.sort()
    return scores[0][1] if scores and (len(scores) == 1 or scores[1][0] > scores[0][0] + 0.3) else None


def steady(a):
    """Reject position glitches: no airliner covers more than about 0.36 km/s."""
    step = dist(a["lat"][:-1], a["lon"][:-1], a["lat"][1:], a["lon"][1:])
    return not (step > 0.36 * np.maximum(np.diff(a["t"]), 1) + 2).any()


def settled(t, alt):
    """Altitudes with false readings replaced from their neighbors: jumps away from the rest, or higher than airliners fly."""
    near = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(alt, 4, mode="edge"), 9), axis=1)
    good = (np.abs(alt - near) < 500) & (alt < 14_000)
    return np.interp(t, t[good], alt[good]) if good.any() else alt


def ends_of(a, r0, r1, codes, alat, alon):
    """First and last position of a flight and the airports there, which are None where it was not seen to the ground."""
    # Walk outward through the low part to the position closest to the ground.
    i, j = r0, r1 - 1
    while i > 0 and a["agl"][i - 1] < a["agl"][i] and a["t"][i] - a["t"][i - 1] < 300:
        i -= 1
    while j < len(a) - 1 and a["agl"][j + 1] < a["agl"][j] and a["t"][j + 1] - a["t"][j] < 300:
        j += 1
    ends = []
    for k in (i, j):
        near = dist(a["lat"][k], a["lon"][k], alat, alon)
        n = int(near.argmin())
        ends.append(codes[n] if a["agl"][k] <= 900 and near[n] < 9 else None)
    return i, j, *ends


def load_flights(day, partly=False):
    """Yield (from, to, t, lat, lon, altitude m) for flights seen from ground to ground.

    With `partly`, also flights heard for only part of the way, and a seventh item: the longest time in seconds for
    which the path had to be filled in at an end, or 0 for flights seen from ground to ground.
    Give consecutive days as "2026-10-14-world,2026-10-15-world" to keep flights that cross midnight.
    """
    # Days ending in "-world" come from import_globe_history.py, the others from fetch_tracks.py.
    d = np.concatenate([np.load(CACHE / "tracks" / f"{one}.npy") for one in day.split(",")])
    if "," in day:
        d = d[np.lexsort((d["t"], d["icao"]))]
    plans = planned() if partly and "call" in d.dtype.names else {}
    served = defaultdict(set)  # airports linked by any known flight number, in either direction
    for pair in {p for v in plans.values() for p in v}:
        served[pair[0]].add(pair[1])
        served[pair[1]].add(pair[0])
    codes, alat, alon, aelev = airports(day.endswith("-world"))
    where = {c: (alat[i], alon[i], aelev[i]) for i, c in enumerate(codes)}
    terrain = Terrain()
    rows = np.clip(((90 - d["lat"]) * 10).astype(int), 0, 1799)
    cols = (((d["lon"] + 180) * 10).astype(int)) % 3600
    ground = terrain.elev[rows, cols]
    out = []
    cuts = np.flatnonzero(d["icao"][1:] != d["icao"][:-1]) + 1
    for s, e in zip(np.r_[0, cuts], np.r_[cuts, len(d)]):
        a = d[s:e]
        high = a["agl"] >= LOW_FT
        edge = high[1:] != high[:-1]
        if partly:
            # Out of sight for a while and hardly any closer to anywhere: it landed and took off again.
            dt = np.diff(a["t"])
            edge |= (dt > 900) & (dist(a["lat"][:-1], a["lon"][:-1], a["lat"][1:], a["lon"][1:]) < 0.08 * dt) & (a["agl"][:-1] < 25000)
        edge = np.flatnonzero(edge) + 1
        runs = np.r_[0, edge, len(a)]
        for r0, r1 in zip(runs[:-1], runs[1:]):
            if not high[r0] or a["t"][r1 - 1] - a["t"][r0] < MIN_AIRBORNE_S:
                continue
            i, j, A, B = ends_of(a, r0, r1, codes, alat, alon)
            f, alt = a[i : j + 1], a["agl"][i : j + 1] * 0.3048 + ground[s:e][i : j + 1]
            good = followed(f) and steady(f)
            if A and B and (good or A == B):
                if A != B:
                    out.append((A, B, f["t"] - f["t"][0], f["lat"].astype(float), f["lon"].astype(float), alt, *([0] if partly else [])))
                continue
            if not plans:
                continue
            found = None
            # Two flights in a row can look like one when the landing between them was not heard.
            calls, counts = np.unique(f["call"][f["call"] != b""], return_counts=True)
            for call in calls[counts > 10]:
                if call not in plans:
                    continue
                k = np.flatnonzero(f["call"] == call)
                # A flight takes its callsign a little after it is first heard.
                k0, k1 = (0 if k[0] < 20 else k[0]), (len(f) - 1 if k[-1] > len(f) - 20 else k[-1])
                one = f[k0 : k1 + 1]
                if one["t"][-1] - one["t"][0] > MIN_AIRBORNE_S and followed(one) and steady(one):
                    got = partial(one, alt[k0 : k1 + 1], plans[call], where, (A if k0 == 0 else None, B if k1 == len(f) - 1 else None))
                    if got:
                        out.append(got)
                        found = got
            if good and not found and bool(A) != bool(B):
                other = likely_end(f, alt, served[A or B], where, last=bool(A))
                if other:
                    got = partial(f, alt, [(A or other, B or other)], where, (A, B))
                    if got:
                        out.append(got)
    return out


def cross_track(lat, lon, A, B):
    """Along-track fraction and signed cross-track km (positive to the right of travel)."""
    v = lambda la, lo: np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1)
    a, b, p = v(*np.radians(A)), v(*np.radians(B)), v(np.radians(lat), np.radians(lon))
    n = np.cross(a, b)
    n /= np.linalg.norm(n)
    along = np.arctan2(p @ np.cross(n, a), p @ a)
    total = np.arccos(np.clip(a @ b, -1, 1))
    return along / total, -R * np.arcsin(np.clip(p @ n, -1, 1)), total * R
