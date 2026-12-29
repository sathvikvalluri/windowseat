"""Real ground colors for the window views, from the Sentinel-2 L2A 120 m mosaic of 2019.

The mosaic has a cloud-reduced image every ten days. Taking the middle value of several dates removes most
of the cloud that is left. Dates are from the local summer, so there is little seasonal snow.

Output, all in web map projection:
  satellite/7/<x>/<y>.webp   512 pixel tiles of all land (about 600 m per pixel at the equator)
  satellite/near/<IATA>.webp 512 pixel squares centered on an airport, at zoom 10 (about 150 m)
  satellite/index.json       which tiles and airports there are
"""
import json
import math
import re
import shutil
import sys
import urllib.request
import warnings
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import rasterio
from PIL import Image, ImageFilter
from rasterio.features import rasterize
from rasterio.enums import Resampling
from rasterio.transform import rowcol
from rasterio.warp import reproject, transform, transform_bounds

from common import CACHE, OUT, natural_earth, write_json

BUCKET = "https://sentinel-s2-l2a-mosaic-120.s3.amazonaws.com"
NORTH = ["2019/7/10", "2019/7/30", "2019/8/9", "2019/8/29", "2019/9/8"]
SOUTH = ["2019/1/11", "2019/1/31", "2019/2/10", "2019/3/2", "2019/12/27"]
TROPICS = ["2019/1/21", "2019/3/12", "2019/6/10", "2019/7/30", "2019/9/18"]
BANDS = ("B04", "B03", "B02")
R = 6378137 * math.pi
Z, TILE = 7, 512
NEAR_Z, NEAR = 10, 512
WATER = (30, 72, 100)  # open sea, where the mosaic has seams or no data; the same color WindowView.tsx uses
warnings.filterwarnings("ignore", "All-NaN slice")
ENV = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="5", GDAL_HTTP_RETRY_DELAY="1", VSI_CACHE="TRUE")


def listing(prefix):
    out, token = [], ""
    while True:
        url = f"{BUCKET}/?list-type=2&delimiter=/&prefix={prefix}" + (f"&continuation-token={urllib.request.quote(token, safe='')}" if token else "")
        text = urllib.request.urlopen(url, timeout=60).read().decode()
        out += re.findall(r"<CommonPrefixes><Prefix>([^<]+)</Prefix>", text)
        more = re.search(r"<NextContinuationToken>([^<]+)", text)
        if not more:
            return out
        token = more[1]


def dates(band_letter):
    """Tropical zones use the whole year, because no single season is clear everywhere."""
    row = "CDEFGHJKLMNPQRSTUVWX".index(band_letter)  # 8 degrees each from 80 S; N starts at the equator
    return SOUTH if row < 7 else NORTH if row > 12 else TROPICS


def tone(v):
    """Surface reflectance (times 10,000) to a display color. One curve for every place, so places compare."""
    x = np.clip(v / 10000 * 3.0, 0, None)
    return 255 * np.clip(x / (1 + 0.25 * x), 0, 1) ** (1 / 1.7)


def read_zone(zone, level, window=None):
    """Middle value over the dates: float RGB with NaN where nothing was measured, and its transform and projection."""
    stack = []
    for date in dates(zone[2]):
        rgb = []
        try:
            for band in (*BANDS, "dataMask"):
                with rasterio.open(f"/vsicurl/{BUCKET}/{date}/{zone}/{band}.tif", overview_level=level) as d:
                    rgb.append(d.read(1, window=window).astype("f4"))
                    where = d.window_transform(window) if window else d.transform
                    crs = d.crs
        except rasterio.errors.RasterioIOError as e:
            if "404" in str(e) or "not exist" in str(e):
                continue
            raise
        a = np.stack(rgb[:3])
        a[:, (rgb[3] == 0) | (a.sum(0) == 0)] = np.nan
        stack.append(a)
    if not stack:
        return None
    with np.errstate(all="ignore"):
        return np.nanmedian(np.stack(stack), axis=0), where, crs


def warp(source, bounds, shape):
    a, where, crs = source
    out = np.full((3, *shape), np.nan, "f4")
    reproject(a, out, src_transform=where, src_crs=crs, src_nodata=np.nan, dst_nodata=np.nan, dst_crs="EPSG:3857",
              dst_transform=rasterio.transform.from_bounds(*bounds, shape[1], shape[0]), resampling=Resampling.average)
    return out


def land_shapes():
    """Land in map units. Clipped where the web map ends."""
    shapes = []
    for f in natural_earth("ne_10m_land"):
        g = f["geometry"]
        for poly in g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]:
            rings = [[merc(max(-85.05, min(85.05, y)), x) for x, y, *_ in ring] for ring in poly]
            xs, ys = zip(*rings[0])
            shapes.append(((min(xs), min(ys), max(xs), max(ys)), {"type": "Polygon", "coordinates": rings}))
    return shapes


def without_sea(rgb, bounds, land, coast_px):
    """Drop the open sea, keeping a strip of real water along the coast."""
    x0, y0, x1, y1 = bounds
    h, w = rgb.shape[1:]
    near = [g for (a, b, c, d), g in land if a < x1 and c > x0 and b < y1 and d > y0]
    mask = np.zeros((h, w), "u1")
    if near:
        rasterize(near, out=mask, transform=rasterio.transform.from_bounds(x0, y0, x1, y1, w, h), all_touched=True)
        mask = np.asarray(Image.fromarray(mask * 255).filter(ImageFilter.MaxFilter(2 * coast_px + 1))) > 0
    return np.where(mask, rgb, np.nan)


def picture(rgb):
    """Image from display colors, with sea where there are none."""
    out = rgb.copy()
    for i, c in enumerate(WATER):
        out[i][np.isnan(rgb[i])] = c
    return Image.fromarray(np.round(out).astype("u1").transpose(1, 2, 0))


def merc(lat, lon):
    return lon / 180 * R, math.asinh(math.tan(math.radians(lat))) / math.pi * R


def build_world(zones):
    size = 2**Z * TILE
    # Display colors as bytes, 0 for nothing. The file is sparse, so the sea takes no space.
    rgb = np.lib.format.open_memmap(CACHE / "satellite.npy", "w+", "u1", (3, size, size))
    res = 2 * R / size

    def one(zone):
        with rasterio.Env(**ENV):
            source = read_zone(zone, 1)  # 480 m
            if source is None:
                return None
            a, where, crs = source
            h, w = a.shape[1:]
            left, bottom, right, top = transform_bounds(crs, "EPSG:4326", *rasterio.transform.array_bounds(h, w, where), densify_pts=21)
            spans = [(left, right)] if left < right else [(left, 180), (-180, right)]
            parts = []
            for a0, a1 in spans:
                x0, y1 = merc(max(-85, bottom), a0)
                x1, y0 = merc(min(85, top), a1)
                c0, c1 = max(0, int((x0 + R) / res)), min(size, math.ceil((x1 + R) / res))
                r0, r1 = max(0, int((R - y0) / res)), min(size, math.ceil((R - y1) / res))
                b = (c0 * res - R, R - r1 * res, c1 * res - R, R - r0 * res)
                new = tone(warp(source, b, (r1 - r0, c1 - c0)))
                parts.append((r0, r1, c0, c1, np.nan_to_num(np.clip(np.round(new), 1, 255)).astype("u1")))
            return parts

    with ThreadPoolExecutor(6) as pool:
        for n, parts in enumerate(pool.map(one, zones)):
            for r0, r1, c0, c1, new in parts or []:
                old = rgb[:, r0:r1, c0:c1]
                rgb[:, r0:r1, c0:c1] = np.where(old == 0, new, old)
            if n % 50 == 0:
                print(n, "of", len(zones), "zones", flush=True)
    rgb.flush()


def write_world(land, quality):
    rgb = np.load(CACHE / "satellite.npy", mmap_mode="r")
    keys, total = [], 0
    folder = OUT / "satellite" / str(Z)
    shutil.rmtree(folder, ignore_errors=True)
    for y in range(2**Z):
        for x in range(2**Z):
            a = np.asarray(rgb[:, y * TILE : (y + 1) * TILE, x * TILE : (x + 1) * TILE]).astype("f4")
            if not a.any():
                continue
            a[a == 0] = np.nan
            side = 2 * R / 2**Z
            a = without_sea(a, (x * side - R, R - (y + 1) * side, (x + 1) * side - R, R - y * side), land, 2)
            if np.isnan(a[0]).mean() > 0.9995:
                continue
            path = folder / str(x) / f"{y}.webp"
            path.parent.mkdir(parents=True, exist_ok=True)
            picture(a).save(path, quality=quality, method=6)
            total += path.stat().st_size
            keys.append(f"{x}/{y}")
    print(len(keys), "tiles,", round(total / 1e6, 1), "MB", flush=True)
    return keys


def zone_box(zone):
    """The published squares overlap, so any one of the right zone and row covers an airport and most of its patch."""
    n, row = int(zone[:2]), "CDEFGHJKLMNPQRSTUVWX".index(zone[2])
    return n * 6 - 186, row * 8 - 80


def build_near(zones, land, quality):
    airports = [a for a in json.loads((OUT / "airports.json").read_text())["airports"] if a[9] == 3 and abs(a[5]) < 72]
    boxes = [(z, *zone_box(z)) for z in zones]
    res = 2 * R / (2**NEAR_Z * 256)
    folder = OUT / "satellite" / "near"
    if "--keep" not in sys.argv:
        shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True, exist_ok=True)

    def one(a):
        path = folder / f"{a[0]}.webp"
        if path.exists():
            return a[0], path.stat().st_size
        lat, lon = a[5], a[6]
        # Snap to whole map pixels, as the app does when it reads the square back.
        cx, cy = merc(lat, lon)
        left = round((cx + R) / res) * res - R - NEAR / 2 * res
        top = R - round((R - cy) / res) * res + NEAR / 2 * res
        b = (left, top - NEAR * res, left + NEAR * res, top)
        w, s, e, n = transform_bounds("EPSG:3857", "EPSG:4326", *b)
        out = np.full((3, NEAR, NEAR), np.nan, "f4")
        near = [z for z, zw, zs in boxes if zw < e and zw + 6 > w and zs < n and zs + 8 > s]
        near.sort(key=lambda z: abs(zone_box(z)[0] + 3 - lon) + abs(zone_box(z)[1] + 4 - lat))
        with rasterio.Env(**ENV):
            for zone in near:
                if not np.isnan(out).any():
                    break
                probe = f"/vsicurl/{BUCKET}/{dates(zone[2])[1]}/{zone}/B04.tif"
                with rasterio.open(probe) as d:
                    x0, y0, x1, y1 = transform_bounds("EPSG:3857", d.crs, *b, densify_pts=21)
                    r0, c0 = rowcol(d.transform, x0, y1)
                    r1, c1 = rowcol(d.transform, x1, y0)
                    r0, c0, r1, c1 = max(0, r0 - 2), max(0, c0 - 2), min(d.height, r1 + 3), min(d.width, c1 + 3)
                if r1 <= r0 or c1 <= c0:
                    continue
                source = read_zone(zone, None, rasterio.windows.Window(c0, r0, c1 - c0, r1 - r0))
                if source:
                    new = tone(warp(source, b, (NEAR, NEAR)))
                    out = np.where(np.isnan(out), new, out)
        out = without_sea(out, b, land, 10)
        if np.isnan(out[0]).mean() > 0.997:
            return None
        picture(out).save(path, quality=quality, method=6)
        return a[0], path.stat().st_size

    done = []
    with ThreadPoolExecutor(32) as pool:
        for n, r in enumerate(pool.map(one, airports)):
            if r:
                done.append(r)
            if n % 100 == 0:
                print(n, "of", len(airports), "airports", round(sum(s for _, s in done) / 1e6, 1), "MB", flush=True)
    return sorted(i for i, _ in done)


def main():
    zones = sorted({p.split("/")[3] for p in listing("2019/7/30/")} | {p.split("/")[3] for p in listing("2019/1/31/")})
    print(len(zones), "zones", flush=True)
    # --keep reuses what the last run stored; --world and --near rebuild only that part.
    if "--near" not in sys.argv and "--keep" not in sys.argv:
        build_world(zones)
    land = land_shapes()
    index = OUT / "satellite" / "index.json"
    tiles = json.loads(index.read_text())["tiles"] if "--near" in sys.argv else write_world(land, 38)
    near = json.loads(index.read_text())["near"] if "--world" in sys.argv else build_near(zones, land, 40)
    write_json("satellite/index.json", {"tiles": tiles, "near": near})


if __name__ == "__main__":
    main()
