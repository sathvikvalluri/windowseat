"""Sharp ground colors around famous places and busy airports: 2048 pixel squares at zoom 12 (about 25 m per pixel in
France, 29 m in California), from single Sentinel-2 images with almost no cloud.

Source: Sentinel-2 L2A cloud-optimized files at https://registry.opendata.aws/sentinel-2-l2a-cogs/. Images from 2019 to
2021, because later ones store their values with another offset.

Usage: build_satellite_sharp.py [--write]

Output: satellite/sharp/<n>.webp, and the list "sharp" in satellite/index.json: number, latitude and longitude.
"""
import json
import math
import re
import shutil
import sys
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import rasterio
from PIL import Image, ImageFilter
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.warp import reproject, transform, transform_bounds
from rasterio.windows import from_bounds

import build_satellite as sat
from common import CACHE, OUT, write_json
import curated_landmarks

BUCKET = "https://sentinel-cogs.s3.us-west-2.amazonaws.com"
Z, SIZE, QUALITY, COUNT = 12, 2048, 30, 260
RES = 2 * sat.R / (2**Z * 256)
STORE = CACHE / "satellite-sharp"
ENV = {**sat.ENV, "GDAL_HTTP_MULTIRANGE": "YES", "GDAL_HTTP_MERGE_CONSECUTIVE_RANGES": "YES", "GDAL_CACHEMAX": 256, "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif"}


def km(a, b):
    return 6371 * 2 * math.asin(math.sqrt(math.sin(math.radians(b[0] - a[0]) / 2) ** 2
                                          + math.cos(math.radians(a[0])) * math.cos(math.radians(b[0])) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2))


def places():
    """Famous places that fit in a square, then airports by the number of flights, each at least 22 km from the others."""
    out = []
    marks = [l for l in curated_landmarks.CURATED if l[5] <= 70]
    for l in sorted(marks, key=lambda l: -l[6]):
        if all(km((l[2], l[3]), p) > 22 for p in out):
            out.append((l[2], l[3]))
    where = {a[0]: (a[5], a[6]) for a in json.loads((OUT / "airports.json").read_text())["airports"]}
    flights = Counter(s for f in (OUT / "routes").glob("*.json") for r in json.loads(f.read_text()).values() for s in r.split("-"))
    for code, _ in flights.most_common(400):
        if code in where and len(out) < COUNT and all(km(where[code], p) > 22 for p in out):
            out.append(where[code])
    return out[:COUNT]


def square(lat, lon):
    """Name of the 100 km square of the military grid, such as 31/U/DQ, that holds a place."""
    zone = int((lon + 180) // 6) % 60 + 1
    if 56 <= lat < 64 and 3 <= lon < 12:
        zone = 32
    band = "CDEFGHJKLMNPQRSTUVWXX"[int((lat + 80) // 8)]
    (x,), (y,) = transform("EPSG:4326", f"EPSG:{32600 + zone}", [lon], [lat])
    col = "ABCDEFGHJKLMNPQRSTUVWXYZ"[((zone - 1) % 3) * 8 + int(x // 100_000) - 1]
    row = "ABCDEFGHJKLMNPQRSTUV"[(int(y // 100_000) + (0 if zone % 2 else 5)) % 20]
    return f"{zone}/{band}/{col}{row}"


def get(url):
    for attempt in range(5):
        try:
            return urllib.request.urlopen(url, timeout=60).read().decode()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
        except OSError:
            pass
    return None


def images(where, lat):
    """Images of a square, least cloud and most complete first."""
    months = (6, 7, 8, 9) if lat > 32 else (12, 1, 2, 3) if lat < -25 else range(1, 13)

    def listed(when):
        return re.findall(r"<CommonPrefixes><Prefix>([^<]+)</Prefix>", get(f"{BUCKET}/?list-type=2&delimiter=/&prefix=sentinel-s2-l2a-cogs/{where}/{when}/") or "")

    def rate(p):
        text = get(f"{BUCKET}/{p}{p.split('/')[-2]}.json")
        if not text:
            return None
        q = json.loads(text)["properties"]
        if not q.get("earthsearch:boa_offset_applied", True) and q.get("s2:processing_baseline", "0") >= "04":
            return None
        return q.get("eo:cloud_cover", 100) + 0.6 * q.get("s2:nodata_pixel_percentage", 0), p

    with ThreadPoolExecutor(24) as pool:
        names = [p for some in pool.map(listed, [f"{y}/{m}" for y in (2019, 2020, 2021) for m in months]) for p in some]
        return [p for _, p in sorted(filter(None, pool.map(rate, names)))]


def build(item):
    n, (lat, lon) = item
    keep = STORE / f"{lat:.3f}_{lon:.3f}.npy"
    if keep.exists():
        return
    y, x = sat.merc(lat, lon)[::-1]
    half = SIZE / 2 * RES
    box = (x - half, y - half, x + half, y + half)
    w, s, e, t = transform_bounds("EPSG:3857", "EPSG:4326", *box)
    out = np.zeros((4, SIZE, SIZE), "f4")
    squares = Counter(square(a, b) for a in np.linspace(s, t, 7) for b in np.linspace(w, e, 7))
    with rasterio.Env(**ENV):
        for where, _ in squares.most_common():
            for p in images(where, lat)[:3]:
                if (out[:3].min(0) > 0).mean() > 0.999:
                    break
                try:
                    rgb = []
                    # The last one says what kind of ground there is, at 20 m. The colors are read at 20 m too.
                    for band in (*sat.BANDS, "SCL"):
                        with rasterio.open(f"/vsicurl/{BUCKET}/{p}{band}.tif", **({} if band == "SCL" else {"overview_level": 0})) as d:
                            b = transform_bounds("EPSG:3857", d.crs, *box)
                            win = from_bounds(*b, d.transform).intersection(rasterio.windows.Window(0, 0, d.width, d.height)).round_offsets().round_lengths()
                            rgb.append(d.read(1, window=win))
                            at, crs = d.window_transform(win), d.crs
                except (rasterio.errors.RasterioError, rasterio.errors.WindowError):
                    continue
                shape = tuple(min(b.shape[i] for b in rgb) for i in (0, 1))
                a = np.stack([b[: shape[0], : shape[1]] for b in rgb]).astype("f4")
                none = a[:3].min(0) == 0
                # Share of water, from 1 to 1,001, because 0 means no data.
                a[3] = 1 + 1000 * (a[3] == 6)
                a[:, none] = 0
                new = np.zeros_like(out)
                reproject(a, new, src_transform=at, src_crs=crs, src_nodata=0, dst_nodata=0, dst_crs="EPSG:3857",
                          dst_transform=rasterio.transform.from_bounds(*box, SIZE, SIZE), resampling=Resampling.cubic)
                new = np.where(new[:3].min(0) > 0, np.maximum(new, 1), 0)
                out = np.where(out[:3].min(0) > 0, out, new)
    np.save(keep, np.clip(out, 0, 65535).astype("u2"))
    print(n, f"{lat:.2f} {lon:.2f}", f"{(out[:3].min(0) > 0).mean():.0%}", flush=True)


def around(x, y):
    """The same square from the coarser tiles, or nothing where there are none."""
    out = np.zeros((3, 256, 256), "f4")
    span = SIZE * RES
    for z in (sat.Z, 9):
        side = 2 * sat.R / 2**z
        for c in range(int((x - span / 2 + sat.R) // side), int((x + span / 2 + sat.R) // side) + 1):
            for r in range(int((sat.R - y - span / 2) // side), int((sat.R - y + span / 2) // side) + 1):
                f = OUT / "satellite" / str(z) / str(c) / f"{r}.webp"
                if f.exists():
                    a = np.asarray(Image.open(f).convert("RGB")).transpose(2, 0, 1).astype("f4")
                    new = np.zeros_like(out)
                    reproject(a, new, src_transform=rasterio.transform.from_bounds(c * side - sat.R, sat.R - (r + 1) * side, (c + 1) * side - sat.R, sat.R - r * side, 512, 512),
                              src_crs="EPSG:3857", dst_crs="EPSG:3857", dst_transform=rasterio.transform.from_bounds(x - span / 2, y - span / 2, x + span / 2, y + span / 2, 256, 256),
                              resampling=Resampling.average)
                    out = np.where(new.min(0) > 0, new, out)
    return out


def main():
    chosen = places()
    print(len(chosen), "places", flush=True)
    if "--list" in sys.argv:
        return
    STORE.mkdir(exist_ok=True)
    if "--write" not in sys.argv:  # with it, only what has been fetched already is written
        with ThreadPoolExecutor(8) as pool:
            list(pool.map(build, enumerate(chosen)))
    land = sat.land_shapes()
    folder = OUT / "satellite" / "sharp"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)

    def write(item):
        n, (lat, lon) = item
        if not (STORE / f"{lat:.3f}_{lon:.3f}.npy").exists():
            return None
        raw = np.load(STORE / f"{lat:.3f}_{lon:.3f}.npy").astype("f4")
        water, raw = np.clip((raw[3] - 300) / 400, 0, 1), raw[:3]
        none = raw.min(0) == 0
        if none.mean() > 0.3:
            return None
        a = sat.tone(raw)
        # Another day has other light, so shift each color to agree with the tiles around it.
        x, y = sat.merc(lat, lon)
        ref = around(x, y)
        small = np.stack([np.asarray(Image.fromarray(c).resize((256, 256), Image.BOX)) for c in a])
        blue = np.abs(ref - np.array(sat.WATER)[:, None, None]).max(0) < 6
        ok = (ref.min(0) > 0) & (small.min(0) > 0) & ~blue
        if ok.mean() > 0.05:
            for i in range(3):
                a[i] *= np.clip(np.median(ref[i][ok]) / np.median(small[i][ok]), 0.6, 1.6)
        # Muddy rivers and harbors look like land. Turn them a little bluer, which is how the app knows water.
        a = a * (1 - water) + np.stack([np.minimum(a[0] * 0.62, 55), np.minimum(a[1] * 0.86, 88), np.clip(a[0] * 1.5, 60, 112)]) * water
        a = np.clip(a, 1, 255)
        a[:, none] = np.nan
        span = SIZE * RES / 2
        # Blend into the plain color of the open sea about 3 km from the coast, as the coarser tiles do.
        box = (x - span, y - span, x + span, y + span)
        near = [g for (x0, y0, x1, y1), g in land if x0 < box[2] and x1 > box[0] and y0 < box[3] and y1 > box[1]]
        mask = rasterize(near, out_shape=(256, 256), transform=rasterio.transform.from_bounds(*box, 256, 256), all_touched=True) * 255 if near else np.zeros((256, 256), "u1")
        coast = Image.fromarray(mask.astype("u1")).filter(ImageFilter.MaxFilter(15)).filter(ImageFilter.GaussianBlur(3)).resize((SIZE, SIZE), Image.BILINEAR)
        share = np.asarray(coast) / 255
        a = np.where(none, np.nan, a * share + np.array(sat.WATER)[:, None, None] * (1 - share))
        f = folder / f"{n}.webp"
        sat.picture(a).filter(ImageFilter.UnsharpMask(1.0, 50, 2)).save(f, quality=QUALITY, method=5)
        return [n, round(lat, 4), round(lon, 4)], f.stat().st_size

    with ThreadPoolExecutor(4) as pool:
        done = [r for r in pool.map(write, enumerate(chosen)) if r]
    print(len(done), "written,", round(sum(s for _, s in done) / 1e6, 1), "MB")
    index = json.loads((OUT / "satellite" / "index.json").read_text())
    write_json("satellite/index.json", {**index, "sharp": [d for d, _ in done]})


if __name__ == "__main__":
    main()
