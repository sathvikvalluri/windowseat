"""Sharper ground colors where most flights go: 512 pixel tiles at zoom 9 (about 150 m per pixel at the equator).

Uses the same mosaic, dates and colors as build_satellite.py, at its full 120 m resolution. The tiles are those
that known flight numbers pass over most often, along the shortest path between their airports. The contiguous US
is covered whole, because that is where the app has recorded paths.

Output: satellite/9/<x>/<y>.webp, and the list "fine" in satellite/index.json.
"""
import json
import math
import shutil
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from threading import Lock, Semaphore

import numpy as np
import rasterio
from PIL import Image, ImageFilter
from rasterio.enums import Resampling
from rasterio.io import MemoryFile
from rasterio.warp import reproject, transform_bounds

import build_satellite as sat
from common import CACHE, OUT, write_json

Z, TILE = 9, 512
COUNT = 4600
QUALITY = 22
SIDE = 2 * sat.R / 2**Z
STORE = CACHE / "satellite-fine"


def bounds(x, y):
    return x * SIDE - sat.R, sat.R - (y + 1) * SIDE, (x + 1) * SIDE - sat.R, sat.R - y * SIDE


def busiest(count):
    """Land tiles ranked by the flights that pass within about one tile."""
    where = {a[0]: (math.radians(a[5]), math.radians(a[6])) for a in json.loads((OUT / "airports.json").read_text())["airports"]}
    pairs = Counter()
    for f in (OUT / "routes").glob("*.json"):
        for route in json.loads(f.read_text()).values():
            stops = route.split("-")
            for a, b in zip(stops, stops[1:]):
                if a in where and b in where and a != b:
                    pairs[min(a, b), max(a, b)] += 1
    n = 2**Z
    grid = np.zeros((n, n))
    for (a, b), flights in pairs.items():
        v = [np.array([math.cos(p) * math.cos(q), math.cos(p) * math.sin(q), math.sin(p)]) for p, q in (where[a], where[b])]
        angle = math.acos(max(-1, min(1, float(v[0] @ v[1]))))
        if angle < 0.005:
            continue
        t = np.linspace(0, 1, max(2, int(angle * 6371 / 25)))[:, None]
        p = (np.sin((1 - t) * angle) * v[0] + np.sin(t * angle) * v[1]) / math.sin(angle)
        lat, lon = np.arcsin(np.clip(p[:, 2], -0.996, 0.996)), np.arctan2(p[:, 1], p[:, 0])
        x = ((lon / math.pi + 1) / 2 * n).astype(int) % n
        y = ((1 - np.arcsinh(np.tan(lat)) / math.pi) / 2 * n).astype(int).clip(0, n - 1)
        cells = np.unique(y * n + x)
        grid.ravel()[cells] += flights ** 0.5
    near = sum(np.roll(grid, (dy, dx), (0, 1)) for dy in (-1, 0, 1) for dx in (-1, 0, 1))
    coarse = {tuple(map(int, k.split("/"))) for k in json.loads((OUT / "satellite" / "index.json").read_text())["tiles"]}
    step = 2 ** (Z - sat.Z)
    left, top = (c * n for c in ((-125 + 180) / 360, (1 - math.asinh(math.tan(math.radians(49.5))) / math.pi) / 2))
    right, bottom = (c * n for c in ((-66.5 + 180) / 360, (1 - math.asinh(math.tan(math.radians(24.5))) / math.pi) / 2))
    near[int(top) : int(bottom) + 1, int(left) : int(right) + 1] += near.max()
    order = np.argsort(-near.ravel())
    out = []
    for i in order:
        y, x = divmod(int(i), n)
        if near[y, x] <= 0 or len(out) >= count:
            break
        if (x // step, y // step) in coarse:
            out.append((x, y))
    return out


def load(url):
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
        except OSError:
            pass
    raise RuntimeError(url)


def middle(a):
    """Middle of an odd number of images. Zero means no data and is left out where possible."""
    a = np.sort(np.stack(a), axis=0)
    good = (a > 0).sum(0)
    at = np.clip(len(a) - good + good // 2, 0, len(a) - 1)
    return np.take_along_axis(a, at[None], 0)[0]


def main():
    chosen = busiest(COUNT)
    print(len(chosen), "tiles", flush=True)
    zones = sorted({p.split("/")[3] for p in sat.listing("2019/7/30/")} | {p.split("/")[3] for p in sat.listing("2019/1/31/")})
    todo = {}
    for x, y in chosen:
        w, s, e, n = transform_bounds("EPSG:3857", "EPSG:4326", *bounds(x, y))
        for z in zones:
            zw, zs = sat.zone_box(z)
            if zw < e and zw + 6 > w and zs - 0.1 < n and zs + 8.1 > s:
                todo.setdefault(z, []).append((x, y))
    STORE.mkdir(exist_ok=True)
    finished = {p.stem for p in STORE.glob("*.done")}
    lock, room = Lock(), Semaphore(3)
    fetcher = ThreadPoolExecutor(24)

    def zone_job(zone):
        if zone in finished:
            return
        with room:
            days = sat.dates(zone[2])
            days = days if days is sat.TROPICS else days[::2]
            urls = [[f"{sat.BUCKET}/{d}/{zone}/{b}.tif" for d in days] for b in sat.BANDS]
            files = [list(fetcher.map(load, u)) for u in urls]
            rgb = []
            for band in files:
                images = []
                for raw in filter(None, band):
                    with MemoryFile(raw) as m, m.open() as d:
                        images.append(d.read(1))
                        where, crs = d.transform, d.crs
                if not images:
                    return
                rgb.append(middle(images))
            del files
            a = np.stack(rgb)
            a[:, a.min(0) == 0] = 0
            def tile(key):
                out = np.zeros((3, TILE, TILE), "u2")
                reproject(a, out, src_transform=where, src_crs=crs, src_nodata=0, dst_nodata=0, dst_crs="EPSG:3857",
                          dst_transform=rasterio.transform.from_bounds(*bounds(*key), TILE, TILE), resampling=Resampling.cubic)
                if not out.any():
                    return
                color = np.clip(np.round(sat.tone(out.astype("f4"))), 1, 255).astype("u1")
                color[:, out.min(0) == 0] = 0
                path = STORE / f"{key[0]}_{key[1]}.npy"
                with lock:
                    if path.exists():
                        old = np.load(path)
                        color = np.where(old.min(0) == 0, color, old)
                    np.save(path, color)
            with ThreadPoolExecutor(4) as pool:
                list(pool.map(tile, todo[zone]))
            (STORE / f"{zone}.done").touch()
            print(zone, len(todo[zone]), flush=True)

    # Zones with the most tiles first.
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(zone_job, sorted(todo, key=lambda z: -len(todo[z]))))

    land = sat.land_shapes()
    folder = OUT / "satellite" / str(Z)
    shutil.rmtree(folder, ignore_errors=True)

    def write(key):
        path = STORE / f"{key[0]}_{key[1]}.npy"
        if not path.exists():
            return None
        a = np.load(path).astype("f4")
        a[:, a.min(0) == 0] = np.nan
        a = sat.without_sea(a, bounds(*key), land, 10)
        if np.isnan(a[0]).mean() > 0.995:
            return None
        out = folder / str(key[0]) / f"{key[1]}.webp"
        out.parent.mkdir(parents=True, exist_ok=True)
        sat.picture(a).filter(ImageFilter.UnsharpMask(1.2, 60, 2)).save(out, quality=QUALITY, method=5)
        return f"{key[0]}/{key[1]}", out.stat().st_size

    with ThreadPoolExecutor(4) as pool:
        done = [r for r in pool.map(write, chosen) if r]
    print(len(done), "written,", round(sum(s for _, s in done) / 1e6, 1), "MB")
    index = json.loads((OUT / "satellite" / "index.json").read_text())
    write_json("satellite/index.json", {**index, "fine": sorted(k for k, _ in done)})


if __name__ == "__main__":
    main()
