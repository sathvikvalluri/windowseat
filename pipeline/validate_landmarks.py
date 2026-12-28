"""Check curated coordinates against independent elevation data (zoom-10 terrain tiles).

For peaks and volcanoes the highest ground within 4 km must be close to the stated
elevation. A wrong coordinate shows up as a large shortfall.
"""
import math
import sys

import numpy as np
from PIL import Image

from common import TERRARIUM, fetch
from curated_landmarks import CURATED

Z = 10


def highest_near(lat, lon, radius_km=4.0):
    n = 2**Z * 256
    px = (lon + 180) / 360 * n
    py = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    r = int(radius_km * 1000 / (40075016 * math.cos(math.radians(lat)) / n)) + 1
    best = -math.inf
    for tx in {int(px - r) // 256, int(px + r) // 256}:
        for ty in {int(py - r) // 256, int(py + r) // 256}:
            path = fetch(TERRARIUM.format(z=Z, x=tx % 2**Z, y=ty), f"terrarium/{Z}/{tx % 2**Z}/{ty}.png")
            a = np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)
            e = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
            yy, xx = np.mgrid[0:256, 0:256]
            near = np.hypot(xx + tx * 256 - px, yy + ty * 256 - py) <= r
            if near.any():
                best = max(best, float(e[near].max()))
    return best


def main():
    bad = 0
    for name, cat, lat, lon, elev, *_ in CURATED:
        if cat not in ("mountain", "volcano"):
            continue
        top = highest_near(lat, lon)
        limit = max(120, 0.05 * elev)
        if abs(top - elev) > limit:
            bad += 1
            print(f"CHECK {name}: stated {elev} m, highest ground within 4 km is {top:.0f} m")
    print("peaks outside tolerance:", bad)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
