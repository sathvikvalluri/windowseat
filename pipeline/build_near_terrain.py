"""Finer elevation around airports with high ground nearby.

The global grid averages about 11 km, which hides the ridges that matter while an aircraft is low.
For each airport with real relief within 60 km this stores 0.02 degree cell means (about 2 km),
from zoom-8 terrain tiles. Means understate ridges, so a "blocked" result stays conservative.

Output terrain-near/<IATA>.bin: little-endian header (int16 row, int16 col, uint8 rows, uint8 cols) of the
north-west cell on a 0.02 degree grid, two spare bytes, then sqrt-encoded uint8 elevations as in build_terrain.py.
"""
import json
import math
import shutil
import struct
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

from common import GRID_H, GRID_W, MAX_ELEV_M, OUT, TERRARIUM, Terrain, fetch, write_json

Z = 8
N = 2**Z * 256
CELLS_PER_DEG = 50
RADIUS_KM = 60
MIN_RELIEF_M = 500


def tile(x, y):
    path = fetch(TERRARIUM.format(z=Z, x=x, y=y), f"terrarium/{Z}/{x}/{y}.png")
    a = np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)
    return np.maximum(0, a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768)


def merc(lat):
    return (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * N


def patch(lat, lon):
    """Cell bounds of the patch: first row, first column, rows, columns."""
    dlat = RADIUS_KM / 111.2
    dlon = min(2.5, dlat / math.cos(math.radians(lat)))
    r0, r1 = math.floor((90 - lat - dlat) * CELLS_PER_DEG), math.ceil((90 - lat + dlat) * CELLS_PER_DEG)
    c0, c1 = math.floor((lon + 180 - dlon) * CELLS_PER_DEG), math.ceil((lon + 180 + dlon) * CELLS_PER_DEG)
    return r0, c0, r1 - r0, min(255, c1 - c0)


def main():
    coarse = Terrain()
    chosen = []
    for a in json.loads((OUT / "airports.json").read_text())["airports"]:
        iata, lat, lon = a[0], a[5], a[6]
        if abs(lat) > 78:
            continue
        r, c = coarse.cell(lat, lon)
        dr = 6
        dc = min(40, round(6 / math.cos(math.radians(lat))))
        rows = np.arange(max(0, r - dr), min(GRID_H, r + dr + 1))
        cols = np.arange(c - dc, c + dc + 1) % GRID_W
        if coarse.elev[np.ix_(rows, cols)].max() - a[7] > MIN_RELIEF_M:
            chosen.append((iata, *patch(lat, lon)))

    def spans(r0, c0, h, w):
        edges_y = [merc(90 - (r0 + i) / CELLS_PER_DEG) for i in range(h + 1)]
        edges_x = [(c0 + i) / CELLS_PER_DEG / 360 * N for i in range(w + 1)]
        return edges_y, edges_x

    need = set()
    for _, *p in chosen:
        ey, ex = spans(*p)
        need |= {(x % 2**Z, y) for x in range(int(ex[0]) // 256, int(ex[-1]) // 256 + 1)
                 for y in range(int(ey[0]) // 256, int(ey[-1]) // 256 + 1)}
    print(len(chosen), "airports,", len(need), "tiles", flush=True)
    with ThreadPoolExecutor(16) as pool:
        list(pool.map(lambda t: fetch(TERRARIUM.format(z=Z, x=t[0], y=t[1]), f"terrarium/{Z}/{t[0]}/{t[1]}.png"), need))

    def build(item):
        iata, r0, c0, h, w = item
        ey, ex = spans(r0, c0, h, w)
        ty = range(int(ey[0]) // 256, int(ey[-1]) // 256 + 1)
        tx = range(int(ex[0]) // 256, int(ex[-1]) // 256 + 1)
        m = np.block([[tile(x % 2**Z, y) for x in tx] for y in ty])
        sat = np.zeros((m.shape[0] + 1, m.shape[1] + 1), np.float64)
        sat[1:, 1:] = m.cumsum(0).cumsum(1)
        y0 = np.clip(np.floor(np.array(ey[:-1]) - ty[0] * 256).astype(int), 0, m.shape[0] - 1)
        y1 = np.maximum(np.ceil(np.array(ey[1:]) - ty[0] * 256).astype(int), y0 + 1).clip(max=m.shape[0])
        x0 = np.floor(np.array(ex[:-1]) - tx[0] * 256).astype(int)
        x1 = np.maximum(np.ceil(np.array(ex[1:]) - tx[0] * 256).astype(int), x0 + 1).clip(max=m.shape[1])
        total = sat[y1][:, x1] - sat[y0][:, x1] - sat[y1][:, x0] + sat[y0][:, x0]
        mean = total / ((y1 - y0)[:, None] * (x1 - x0)[None, :])
        code = np.round(np.sqrt(np.clip(mean, 0, MAX_ELEV_M) / MAX_ELEV_M) * 255).astype(np.uint8)
        (OUT / "terrain-near" / f"{iata}.bin").write_bytes(struct.pack("<hhBBxx", r0, c0, h, w) + code.tobytes())
        return code.size

    shutil.rmtree(OUT / "terrain-near", ignore_errors=True)
    (OUT / "terrain-near").mkdir(parents=True)
    with ThreadPoolExecutor(4) as pool:
        sizes = list(pool.map(build, chosen))
    write_json("terrain-near/index.json", sorted(i[0] for i in chosen))
    print(round(sum(sizes) / 1e6, 1), "MB of patches")


if __name__ == "__main__":
    main()
