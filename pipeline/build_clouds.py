"""Typical cloud for each calendar month, from ERA5 (2013 to 2022).

ERA5 gives the share of each cell covered by low, medium and high cloud. What matters from a window is
how often a line of sight gets through, so for every sampled hour the layers are combined first and
averaged afterwards. That keeps the fact that layers tend to come on the same days.

Output: clouds/MM.bin.gz with three 0.5 degree grids of 360 x 720 bytes, north to south from 180 W:
the typical clear share, times 255, looking up from the ground through (1) low cloud, (2) low and
medium cloud and (3) all three. High cloud is mostly thin, so it counts as half opaque.
"""
import gzip
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import numpy as np
from numcodecs import Blosc

from common import OUT

ARCO = "https://storage.googleapis.com/gcp-public-data-arco-era5/ar/full_37-1h-0p25deg-chunk-1.zarr-v3"
YEARS = range(2013, 2023)
DAYS = range(2, 29, 3)
HIGH_OPACITY = 0.5
blosc = Blosc()


def field(name, when):
    hour = int((when - datetime(1900, 1, 1)).total_seconds() // 3600)
    for attempt in range(5):
        try:
            with urllib.request.urlopen(f"{ARCO}/{name}/{hour}.0.0", timeout=60) as r:
                a = np.frombuffer(blosc.decode(r.read()), "<f4").reshape(721, 1440)
            if not np.isfinite(a).all():
                raise ValueError(f"missing values in {name} at {when}")
            return np.clip(a, 0, 1)
        except OSError:
            if attempt == 4:
                raise


def clear(when):
    low, medium, high = (field(f"{n}_cloud_cover", when) for n in ("low", "medium", "high"))
    a = 1 - low
    b = a * (1 - medium)
    return np.stack([a, b, b * (1 - HIGH_OPACITY * high)])


def half_degree(a):
    """721 x 1440 points starting at 0 E, to 360 x 720 cell means starting at 180 W."""
    a = np.roll(a, 720, axis=-1)
    rows = (a[:, :-1] + a[:, 1:]) / 2
    rows = (rows[:, ::2] + rows[:, 1::2]) / 2
    cols = (rows + np.roll(rows, -1, axis=-1)) / 2
    return (cols[..., ::2] + cols[..., 1::2]) / 2


def encode(grid):
    """Steps of 5/255. Sampling error is about twice that, so finer steps would only store noise."""
    return (np.round(grid * 51) * 5).astype("u1")


def main():
    folder = OUT / "clouds"
    folder.mkdir(exist_ok=True)
    with ThreadPoolExecutor(12) as pool:
        for month in range(1, 13):
            # Two opposite hours a day, moving through the day from one sample to the next.
            times = [datetime(y, month, d) + timedelta(hours=(3 * (n + y)) % 12 + h)
                     for y in YEARS for n, d in enumerate(DAYS) for h in (0, 12)]
            total = np.zeros((3, 721, 1440))
            for start in range(0, len(times), 24):
                for part in pool.map(clear, times[start : start + 24]):
                    total += part
            grid = half_degree(total / len(times))
            data = gzip.compress(encode(grid).tobytes(), 9, mtime=0)
            (folder / f"{month:02}.bin.gz").write_bytes(data)
            print(f"clouds/{month:02}: {len(times)} hours, {len(data) / 1024:.0f} KB, mean clear {grid.mean(axis=(1, 2)).round(2)}", flush=True)


if __name__ == "__main__":
    main()
