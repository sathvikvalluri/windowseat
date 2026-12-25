"""Global 0.1 degree elevation and water grids from the AWS Terrain Tiles.

Elevation is the mean of the zoom-5 pixels inside each cell. A mean understates
ridges, so when the engine reports that terrain blocks a view the claim is
conservative. Values are square-root encoded into one byte:
elev = (v / 255)^2 * 8500 m.
"""
import gzip
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image, ImageDraw

from common import GRID_H, GRID_W, MAX_ELEV_M, OUT, TERRARIUM, fetch, natural_earth

Z = 5
N = 2**Z * 256


def tile(xy):
    x, y = xy
    path = fetch(TERRARIUM.format(z=Z, x=x, y=y), f"terrarium/{Z}/{x}/{y}.png")
    a = np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)
    return x, y, a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def rasterise(layer: str) -> np.ndarray:
    scale = 2
    img = Image.new("L", (GRID_W * scale, GRID_H * scale), 0)
    draw = ImageDraw.Draw(img)
    px = lambda ring: [((x + 180) * 10 * scale, (90 - y) * 10 * scale) for x, y, *_ in ring]
    for f in natural_earth(layer):
        g = f["geometry"]
        for poly in g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]:
            draw.polygon(px(poly[0]), fill=1)
            for hole in poly[1:]:
                draw.polygon(px(hole), fill=0)
    a = np.asarray(img, dtype=np.float32)
    return a.reshape(GRID_H, scale, GRID_W, scale).mean(axis=(1, 3)) >= 0.5


def main():
    mosaic = np.zeros((N, N), np.float32)
    with ThreadPoolExecutor(16) as pool:
        for x, y, a in pool.map(tile, [(x, y) for x in range(2**Z) for y in range(2**Z)]):
            mosaic[y * 256 : y * 256 + 256, x * 256 : x * 256 + 256] = a

    # Summed-area table gives the exact mean over each cell's pixel rectangle.
    sat = np.zeros((N + 1, N + 1), np.float64)
    sat[1:, 1:] = np.maximum(mosaic, 0).cumsum(0).cumsum(1)
    lat_edges = np.clip(90 - np.arange(GRID_H + 1) / 10, -85.05, 85.05)
    merc = (1 - np.arcsinh(np.tan(np.radians(lat_edges))) / np.pi) / 2 * N
    y0 = np.clip(np.floor(merc[:-1]).astype(int), 0, N - 1)
    y1 = np.maximum(np.clip(np.ceil(merc[1:]).astype(int), 1, N), y0 + 1)
    xe = np.arange(GRID_W + 1) / GRID_W * N
    x0 = np.floor(xe[:-1]).astype(int)
    x1 = np.ceil(xe[1:]).astype(int)
    total = sat[y1][:, x1] - sat[y0][:, x1] - sat[y1][:, x0] + sat[y0][:, x0]
    elev = total / ((y1 - y0)[:, None] * (x1 - x0)[None, :])

    land = rasterise("ne_50m_land")
    water = ~land | rasterise("ne_10m_lakes")
    elev[~land] = 0
    code = np.round(np.sqrt(np.clip(elev, 0, MAX_ELEV_M) / MAX_ELEV_M) * 255).astype(np.uint8)
    OUT.mkdir(parents=True, exist_ok=True)
    for name, data in (
        ("terrain-elev.bin.gz", code.tobytes()),
        ("terrain-water.bin.gz", np.packbits(water).tobytes()),
    ):
        (OUT / name).write_bytes(gzip.compress(data, 9, mtime=0))
        print(name, (OUT / name).stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
