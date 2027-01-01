"""Tall buildings and bridges for the window views, as upright boxes in files of half a degree.

Needs cache/buildings.npy and cache/bridges.pkl from fetch_buildings.py (Overture Maps, ODbL 1.0). The source describes
bridges only as outlines on the ground, so their towers, cables and decks are put together here from published measurements.

Output: buildings/<row>_<column>.bin with eight 2-byte numbers per box: place within the cell, length, width, direction,
top, bottom and kind; and buildings/index.json, the list of files. src/lib/view/buildings.ts reads them.
"""
import math
import pickle
import shutil
from collections import defaultdict

import numpy as np
import shapely

from common import CACHE, OUT, write_json

CELL = 0.5
SPIRE, POINT = 100, 200
IRON, ORANGE, STONE = 1000, 1001, 1002
GRAY = 20  # an ordinary stone color

# Iron towers on four legs, built here because the source has them as solid blocks: place, height, width at the foot and
# direction of a side.
LATTICE = [
    (48.85826, 2.29450, 330, 125, 45, IRON),      # Eiffel Tower
    (35.65858, 139.74543, 333, 95, 0, ORANGE),    # Tokyo Tower
]


def cleaned(a):
    """Parts replace the building they belong to. Heights that cannot be right are dropped."""
    parts = a[a["part"] == 1]
    whole = a[(a["part"] == 0) & ~np.isin(a["parent"], parts["parent"])]
    bad = np.zeros(len(whole), bool)
    for i in np.flatnonzero(whole["top"] > 300):
        r = whole[i]
        d = np.hypot((a["lon"] - r["lon"]) * math.cos(math.radians(r["lat"])), a["lat"] - r["lat"]) * 111
        company = ((d < 2) & (a["top"] > 120)).sum()
        twins = ((d < 2) & (np.abs(a["top"] - r["top"]) < 0.01)).sum()
        chimney = r["long"] < 46 and r["long"] < 1.15 * r["wide"] and r["top"] <= 420
        # A lone giant is usually a height above sea level; many of the same height are a typing mistake.
        bad[i] = (company < 4 and not chimney and (r["top"] > 345 or r["long"] > 60)) or (twins > 4 and r["top"] > 320)
    print(len(parts), "parts,", len(whole) - bad.sum(), "buildings,", bad.sum(), "dropped for their height")
    return np.concatenate([parts, whole[~bad]])


def kinds(a):
    # Colors vary from building to building. Parts of one building share theirs.
    kind = (a["parent"] % 97 + 1).astype(int)
    slim = (a["long"] < 9) & (a["top"] - a["bottom"] > 25) & (a["top"] > 120)
    kind[slim] += SPIRE
    return kind


class Builder:
    """Boxes placed along a line between two points."""

    def __init__(self, a, b):
        self.a, self.b = a, b
        self.k = 111_320 * math.cos(math.radians((a[0] + b[0]) / 2))
        e, n = (b[1] - a[1]) * self.k, (b[0] - a[0]) * 110_950
        self.length, self.angle = math.hypot(e, n), math.degrees(math.atan2(e, n)) % 180
        self.along, self.right = (e / self.length, n / self.length), (n / self.length, -e / self.length)
        self.rows = []

    def box(self, at, side, long, wide, bottom, top, kind):
        """`at` is meters from the start, `side` meters to the right of the line."""
        e = self.along[0] * at + self.right[0] * side
        n = self.along[1] * at + self.right[1] * side
        self.rows.append((self.a[0] + n / 110_950, self.a[1] + e / self.k, long, wide, self.angle, top, bottom, kind))


def bridge(a, b, towers, deck, top, width, kind, cable=True, deck_kind=None, leg=None):
    """A suspension or cable-stayed bridge. `towers` are meters from the first end; cables sag between them."""
    q = Builder(a, b)
    steps = max(1, round(q.length / 500))
    for i in range(steps):
        q.box((i + 0.5) * q.length / steps, 0, q.length / steps + 1, width, deck - 8, deck, kind if deck_kind is None else deck_kind)
    leg = leg or max(7, top * 0.045)
    for t in towers:
        for s in (-1, 1):
            q.box(t, s * (width / 2 + leg / 4), leg, leg * 0.7, 0, top, kind)
        for h in np.linspace(deck + (top - deck) * 0.33, top, 3):
            q.box(t, 0, leg * 0.6, width, h - 7, h - 1, kind)
    if cable:
        for i, t in enumerate(towers):
            # Half of the span on each side of a tower, or the way down to the shore.
            for to, low in ((towers[i - 1], "mid") if i else (max(0, t - (towers[1] - towers[0]) * 0.27 if len(towers) > 1 else t * 0.5), "end"),
                            (towers[i + 1], "mid") if i + 1 < len(towers) else (min(q.length, t + (towers[-1] - towers[-2]) * 0.27 if len(towers) > 1 else t + 200), "end")):
                reach = abs(to - t) / (2 if low == "mid" else 1)
                sign, n = (1 if to > t else -1), max(6, round(reach / 30))
                height = (lambda u: deck + 5 + (top - deck - 5) * (1 - u) ** 2) if low == "mid" else (lambda u: top + (deck - top) * u)
                for j in range(n):
                    h0, h1 = height(j / n), height((j + 1) / n)
                    for s in (-1, 1):
                        q.box(t + sign * (j + 0.5) * reach / n, s * width / 2, reach / n + 0.5, 1.6, h1 - 1, h0 + 1, kind)
    return q.rows


def lattice(lat, lon, height, foot, side, kind):
    """Four legs that curve together into one slim shaft, with three platforms. Proportions of the Eiffel Tower."""
    k, rows = 111_320 * math.cos(math.radians(lat)), []
    turn = math.radians(side)

    def box(x, y, wide, bottom, top):
        e, n = x * math.cos(turn) + y * math.sin(turn), y * math.cos(turn) - x * math.sin(turn)
        rows.append((lat + n / 110_950, lon + e / k, wide, wide, side, top, bottom, kind))

    levels = np.r_[np.linspace(0, 0.17, 6), np.linspace(0.17, 0.35, 6)[1:], np.linspace(0.35, 0.84, 12)[1:], 0.92, 1]
    half = np.interp(levels, [0, 0.085, 0.17, 0.26, 0.35, 0.5, 0.65, 0.84, 0.92, 1], np.array([1, 0.74, 0.55, 0.42, 0.31, 0.19, 0.125, 0.075, 0.03, 0.012]) * foot / 2)
    for h0, h1, w0, w1 in zip(levels, levels[1:], half, half[1:]):
        w = (w0 + w1) / 2
        if h1 <= 0.351:
            leg = foot * (0.2 - 0.34 * h0)
            for sx in (-1, 1):
                for sy in (-1, 1):
                    box(sx * (w - leg / 2), sy * (w - leg / 2), leg, h0 * height, h1 * height)
        else:
            box(0, 0, 2 * w, h0 * height, h1 * height)
    for h, w in ((0.175, 0.6), (0.352, 0.34), (0.84, 0.13)):
        box(0, 0, w * foot, h * height - 5, h * height + 1)
    return rows


def deck(points, height, width, kind=GRAY):
    """A long low bridge that follows a line."""
    rows = []
    line = [points[0]]
    for p in points[1:]:
        q = Builder(line[-1], p) if p != line[-1] else None
        if q is None or (q.length < 250 and p != points[-1]):
            continue
        for i in range(n := max(1, math.ceil(q.length / 600))):
            q.box((i + 0.5) * q.length / n, 0, q.length / n + 2, width, max(1, height - 5), height, kind)
        for i in range(n := max(1, round(q.length / 150))):
            q.box((i + 0.5) * q.length / n, 0, 6, width * 0.7, 0, max(2, height - 5), kind)
        rows += q.rows
        line.append(p)
    return rows


def arch(a, b, span, top, height, width, kind):
    q = Builder(a, b)
    mid, n = q.length / 2, 28
    q.box(mid, 0, q.length, width, height - 7, height, kind)
    for i in range(n):
        u0, u1 = (2 * (i + j) / n - 1 for j in (0, 1))
        h0, h1 = (top - (top - 8) * u * u for u in (u0, u1))
        for s in (-1, 1):
            q.box(mid + (u0 + u1) / 4 * span, s * width * 0.4, span / n + 1, 3, min(h0, h1) - 14, max(h0, h1), kind)
    for t in (-span / 2 - 12, span / 2 + 12):
        for s in (-1, 1):
            q.box(mid + t, s * width * 0.6, 20, 14, 0, 89, STONE)
    return q.rows


def cantilever(a, b, towers, reach, top, height, width, kind):
    q = Builder(a, b)
    q.box(q.length / 2, 0, q.length, width, height - 8, height, kind)
    for t in towers:
        for i in range(-8, 8):
            u = abs(i + 0.5) / 8
            q.box(t + (i + 0.5) / 8 * reach, 0, reach / 8, 6, max(0, height - 8 - 40 * (1 - u)), height + (top - height) * (1 - u), kind)
    return q.rows


# Suspension and cable-stayed bridges: middle of the towers, spans between them, tower height, deck height, width in
# meters and color. Measurements from the operators and Wikipedia; direction and place from Overture.
CABLE = [
    (37.8199, -122.4786, [1280], 227, 70, 27, ORANGE),      # Golden Gate
    (37.7974, -122.3787, [704, 738, 704], 160, 58, 20, GRAY),  # San Francisco-Oakland Bay, west
    (40.7057, -73.9964, [486], 84, 41, 26, STONE),          # Brooklyn
    (40.7070, -73.9905, [448], 102, 41, 37, GRAY),          # Manhattan
    (40.6063, -74.0456, [1298], 211, 69, 31, GRAY),         # Verrazzano-Narrows
    (40.8518, -73.9535, [1067], 184, 65, 36, GRAY),         # George Washington
    (40.8033, -73.8306, [701], 115, 46, 23, GRAY),          # Bronx-Whitestone
    (40.8031, -73.7940, [549], 110, 43, 23, GRAY),          # Throgs Neck
    (39.9530, -75.1346, [533], 117, 41, 39, GRAY),          # Benjamin Franklin
    (39.6890, -75.5180, [655], 134, 53, 18, GRAY),          # Delaware Memorial
    (39.6885, -75.5188, [655], 134, 53, 18, GRAY),
    (45.8174, -84.7278, [1158], 168, 60, 21, GRAY),         # Mackinac
    (47.2681, -122.5511, [853], 155, 57, 18, GRAY),         # Tacoma Narrows
    (47.2688, -122.5509, [853], 155, 57, 18, GRAY),
    (49.3178, -123.1364, [473], 111, 61, 12, GRAY),         # Lions Gate
    (27.6208, -82.6553, [366], 131, 58, 29, GRAY),          # Sunshine Skyway
    (32.8036, -79.9209, [471], 175, 57, 43, STONE),         # Arthur Ravenel Jr.
    (51.6094, -2.6388, [988], 136, 47, 32, GRAY),           # Severn
    (53.7068, -0.4500, [1410], 155, 30, 28, GRAY),          # Humber
    (56.0007, -3.4041, [1006], 156, 46, 33, GRAY),          # Forth Road
    (56.0027, -3.4138, [650, 650], 207, 48, 40, STONE),     # Queensferry Crossing
    (49.4332, 0.2739, [856], 215, 55, 23, STONE),           # Normandie
    (49.4725, 0.4649, [608], 123, 50, 13, GRAY),            # Tancarville
    (38.6941, -9.1777, [1013], 190, 70, 21, ORANGE),        # 25 de Abril
    (55.5752, 12.8270, [490], 204, 60, 24, GRAY),           # Oresund
    (41.0455, 29.0344, [1074], 165, 64, 33, GRAY),          # 15 July Martyrs, Istanbul
    (41.0913, 29.0610, [1090], 110, 64, 39, GRAY),          # Fatih Sultan Mehmet
    (41.2032, 29.1116, [1408], 322, 70, 59, STONE),         # Yavuz Sultan Selim
    (40.7559, 29.5160, [1550], 252, 70, 36, GRAY),          # Osmangazi
    (40.3391, 26.6380, [2023], 318, 72, 45, ORANGE),        # 1915 Canakkale
    (34.6167, 135.0209, [1991], 298, 71, 35, GRAY),         # Akashi Kaikyo
    (34.3784, 133.8206, [990], 184, 70, 35, GRAY),          # North Bisan-Seto
    (34.4309, 133.8060, [940], 149, 60, 30, GRAY),          # Shimotsui-Seto
    (22.3509, 114.0732, [1377], 206, 70, 41, GRAY),         # Tsing Ma
    (22.3259, 114.1184, [1018], 298, 80, 51, GRAY),         # Stonecutters
    (38.3199, 21.7736, [560, 560, 560], 160, 57, 28, STONE),  # Rio-Antirrio
    (43.0633, 131.9079, [1104], 321, 76, 30, GRAY),         # Russky
    (35.1457, 129.1284, [500], 116, 40, 25, GRAY),          # Gwangan
]
# Long low bridges by name, with the height and width of the deck. Heights are typical ones, not surveyed.
LOW = {
    "Lake Pontchartrain Causeway": (7, 9), "Confederation Bridge": (40, 11), "New Seven Mile Bridge": (14, 12), "San Mateo - Hayward Bridge": (12, 15),
    "Chesapeake Bay Bridge": (35, 11), "Chesapeake Bay Bridge-Tunnel": (10, 10), "Richmond-San Rafael Bridge": (45, 12), "Mackinac Bridge": (40, 15),
    "Sunshine Skyway Bridge": (18, 13), "Ponte Vasco da Gama": (15, 15), "Ponte Rio-Niterói": (22, 14), "Atal Setu": (20, 14), "杭州湾跨海大桥": (15, 16),
    "港珠澳大桥": (22, 16), "港珠澳大橋香港連接路 Hong Kong-Zhuhai-Macao Bridge": (22, 30), "인천대교고속도로": (28, 15), "Öresundsbanan": (45, 24), "Øresundsbanen": (38, 24),
    "Jambatan Pulau Pinang": (20, 15), "Jambatan Sultan Abdul Halim Mu'adzam Shah": (18, 14), "Rajiv Gandhi Sea Link": (18, 16), "Astoria-Megler Bridge": (12, 9),
}


def axis(shape):
    """The ends of an outline, along its length."""
    k = math.cos(math.radians(shape.centroid.y))
    ring = shapely.get_coordinates(shapely.minimum_rotated_rectangle(shapely.transform(shape, lambda p: p * (k, 1)))) / (k, 1)
    a, b, c, d = ring[:4]
    if np.hypot(*((b - a) * (k, 1))) > np.hypot(*((c - b) * (k, 1))):
        a, b, c, d = b, c, d, a
    return [tuple(((p + q) / 2)[::-1]) for p, q in ((a, b), (c, d))]


def bridges():
    found = [(name, shapely.from_wkb(w)) for name, *_, w in pickle.load(open(CACHE / "bridges.pkl", "rb")) if name]
    areas = [g for _, g in found if "Polygon" in g.geom_type]
    where = np.array([(g.centroid.y, g.centroid.x) for g in areas])
    rows = []
    for lat, lon, spans, top, height, width, kind in CABLE:
        k = math.cos(math.radians(lat))
        d = np.hypot((where[:, 1] - lon) * k, where[:, 0] - lat) * 111
        g = areas[int(d.argmin())]
        if d.min() > 1:
            g = min((g for _, g in found if "Line" in g.geom_type), key=lambda g: g.distance(shapely.Point(lon, lat)))
            print("by line:", lat, lon)
        a, b = axis(g)
        q = Builder(a, b)
        # Where the middle of the towers falls along the line.
        e, n = (lon - a[1]) * q.k, (lat - a[0]) * 110_950
        mid = e * q.along[0] + n * q.along[1]
        if d.min() < 0.05:
            mid = q.length / 2
        at = mid - sum(spans) / 2
        rows += bridge(a, b, [at + sum(spans[:i]) for i in range(len(spans) + 1)], height, top, width, kind, deck_kind=kind if kind == ORANGE else GRAY)
    for name, g in found:
        if name in LOW and g.geom_type == "LineString":
            rows += deck([p[::-1] for p in g.coords], *LOW[name])
    for name, g in found:
        if name == "Sydney Harbour Bridge":
            rows += arch((-33.8554, 151.2083), (-33.8490, 151.2126), 503, 134, 52, 49, GRAY)
            break
    for name, g in found:
        if name == "Forth Bridge" and "Polygon" in g.geom_type:
            a, b = axis(g)
            m = Builder(a, b).length / 2
            rows += cantilever(a, b, [m - 600, m, m + 600], 415, 110, 46, 12, ORANGE)
    return rows


def main():
    a = cleaned(np.load(CACHE / "buildings.npy"))
    built = bridges()
    # Towers of these bridges that the source lists as buildings would stand there twice.
    towers = np.array([(r[0], r[1]) for r in built if r[5] > 100])
    near = np.zeros(len(a), bool)
    for lat, lon in np.unique(towers.round(4), axis=0):
        near |= (np.abs(a["lat"] - lat) < 0.0006) & (np.abs(a["lon"] - lon) < 0.0008) & (a["top"] > 90)
    for lat, lon, *_ in LATTICE:
        near |= np.hypot((a["lon"] - lon) * math.cos(math.radians(lat)), a["lat"] - lat) * 111 < 0.09
    a = a[~near]
    rows = [(*(r[n] for n in ("lat", "lon", "long", "wide", "angle")), r["top"], r["bottom"], k) for r, k in zip(a, kinds(a))]
    rows += built
    for tower in LATTICE:
        rows += lattice(*tower)
    # The pyramids of Giza. Square, in line with the compass.
    rows += [(29.97923, 31.13420, 230, 230, 0, 139, 0, STONE + POINT), (29.97604, 31.13078, 215, 215, 0, 136, 0, STONE + POINT),
             (29.97247, 31.12827, 105, 105, 0, 61, 0, STONE + POINT)]
    cells = defaultdict(list)
    for lat, lon, long, wide, angle, top, bottom, kind in rows:
        r, c = math.floor(lat / CELL), math.floor(lon / CELL)
        cells[r, c].append((round((lon / CELL - c) * 65535), round((lat / CELL - r) * 65535), *(min(65535, max(1, round(v * 10))) for v in (long, wide)),
                            round(angle % 180 * 100), round(top * 10), round(max(0, bottom) * 10), kind))
    folder = OUT / "buildings"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    names = []
    for (r, c), boxes in sorted(cells.items()):
        # A single tower block far from anything says little from the air.
        if len(boxes) < 2 and boxes[0][5] < 800:
            continue
        # Tallest first.
        np.array(sorted(boxes, key=lambda b: -b[5]), "<u2").tofile(folder / f"{r}_{c}.bin")
        names.append(f"{r}_{c}")
    write_json("buildings/index.json", names)
    print(len(rows), "boxes in", len(names), "files,", round(sum(f.stat().st_size for f in folder.iterdir()) / 1e6, 1), "MB,", len(built), "of them bridges")


if __name__ == "__main__":
    main()
