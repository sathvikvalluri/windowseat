"""Low-zoom terrain tiles served by the app itself, for when the public tile host is unreachable.

Zoom 0 to 4 in Terrarium encoding, with heights rounded to 8 m so the files compress well.
Output terrain-tiles/{z}/{x}/{y}.png.
"""
import shutil
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

from common import OUT, TERRARIUM, fetch

STEP_M = 8


def one(t):
    z, x, y = t
    a = np.asarray(Image.open(fetch(TERRARIUM.format(z=z, x=x, y=y), f"terrarium/{z}/{x}/{y}.png")).convert("RGB")).astype(np.int32)
    v = np.round((a[..., 0] * 256 + a[..., 1] - 32768) / STEP_M).astype(np.int32) * STEP_M + 32768
    out = np.stack([v // 256, v % 256, np.zeros_like(v)], -1).astype(np.uint8)
    path = OUT / "terrain-tiles" / str(z) / str(x) / f"{y}.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(out).save(path, optimize=True)
    return path.stat().st_size


if __name__ == "__main__":
    shutil.rmtree(OUT / "terrain-tiles", ignore_errors=True)
    tiles = [(z, x, y) for z in range(5) for x in range(2**z) for y in range(2**z)]
    with ThreadPoolExecutor(8) as pool:
        sizes = list(pool.map(one, tiles))
    print(len(sizes), "tiles,", round(sum(sizes) / 1e6, 1), "MB")
