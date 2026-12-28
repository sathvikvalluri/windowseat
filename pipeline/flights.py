"""Split position streams into flights and match them to airports."""
import json

import numpy as np

from common import CACHE, OUT, Terrain

R = 6371.0088
LOW_FT = 2500
MIN_AIRBORNE_S = 600
MAX_GAP_S = 900


def dist(lat1, lon1, lat2, lon2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return 2 * R * np.arcsin(np.sqrt(np.clip(a, 0, 1)))


def airports(worldwide):
    rows = json.loads((OUT / "airports.json").read_text())["airports"]
    rows = [a for a in rows if worldwide or (24 < a[5] < 50 and -126 < a[6] < -66)]
    return [a[0] for a in rows], np.array([a[5] for a in rows]), np.array([a[6] for a in rows]), np.array([a[7] for a in rows])


def load_flights(day):
    """Yield (from, to, t, lat, lon, altitude m) for flights seen from ground to ground."""
    # Days ending in "-world" come from import_globe_history.py, the others from fetch_tracks.py.
    d = np.load(CACHE / "tracks" / f"{day}.npy")
    codes, alat, alon, aelev = airports(day.endswith("-world"))
    terrain = Terrain()
    rows = np.clip(((90 - d["lat"]) * 10).astype(int), 0, 1799)
    cols = (((d["lon"] + 180) * 10).astype(int)) % 3600
    ground = terrain.elev[rows, cols]
    out = []
    cuts = np.flatnonzero(d["icao"][1:] != d["icao"][:-1]) + 1
    for s, e in zip(np.r_[0, cuts], np.r_[cuts, len(d)]):
        a = d[s:e]
        high = a["agl"] >= LOW_FT
        edge = np.flatnonzero(high[1:] != high[:-1]) + 1
        runs = np.r_[0, edge, len(a)]
        for r0, r1 in zip(runs[:-1], runs[1:]):
            if not high[r0] or r0 == 0 or r1 == len(a) or a["t"][r1 - 1] - a["t"][r0] < MIN_AIRBORNE_S:
                continue
            # Walk outward through the low part to the position closest to the ground.
            i = r0 - 1
            while i > 0 and a["agl"][i - 1] < a["agl"][i] and a["t"][i] - a["t"][i - 1] < 300:
                i -= 1
            j = r1
            while j < len(a) - 1 and a["agl"][j + 1] < a["agl"][j] and a["t"][j + 1] - a["t"][j] < 300:
                j += 1
            if a["agl"][i] > 900 or a["agl"][j] > 900 or np.diff(a["t"][i : j + 1]).max() > MAX_GAP_S:
                continue
            ends = []
            for k in (i, j):
                near = dist(a["lat"][k], a["lon"][k], alat, alon)
                n = int(near.argmin())
                ends.append(n if near[n] < 9 else None)
            if None in ends or ends[0] == ends[1]:
                continue
            seg = slice(i, j + 1)
            lat, lon = a["lat"][seg].astype(float), a["lon"][seg].astype(float)
            # Reject position glitches: no airliner covers more than about 0.36 km/s.
            step = dist(lat[:-1], lon[:-1], lat[1:], lon[1:])
            if (step > 0.36 * np.maximum(np.diff(a["t"][seg]), 1) + 2).any():
                continue
            alt = a["agl"][seg] * 0.3048 + ground[s:e][seg]
            out.append((codes[ends[0]], codes[ends[1]], a["t"][seg] - a["t"][i], lat, lon, alt))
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
