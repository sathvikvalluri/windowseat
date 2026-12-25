"""Download one day of recorded airliner positions over the contiguous US.

Source: AeroWhere Flight Tracks by Root Geospatial, derived from adsb.lol (ODbL 1.0).
Each source row is a short segment with a start position, time and height above ground.
Rows are filtered to airliners and thinned to one position per aircraft every 30 s,
so about 2 GB of downloads becomes a small file. Usage: fetch_tracks.py 2026-12-16 [...]
"""
import io
import re
import sys
import urllib.request
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pyarrow.compute as pc
import pyarrow.parquet as pq

from common import CACHE

BUCKET = "https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop/"
PREFIX = "root-geospatial/flight-tracks/"
AIRLINERS = (
    r"^(A19N|A2[01]N|A3(0B|06|10|18|19|2[01]|3[2-9]|4\d|59|5K|88)|B37M|B38M|B39M|B3XM|B7(12|2\d|3\d|4\d|5\d|6\d|7\w|8\w)"
    r"|BCS[13]|CRJ[1279X]|E1[347]\d|E19\d|E29\d|E75[LS]|E45X|MD\d\d|DC10|AT[47]\d|DH8\w)$"
)
STEP_S = 30


def tiles():
    url = f"{BUCKET}?list-type=2&prefix={PREFIX}quadkey_z8%3D&delimiter=/&max-keys=1000"
    text = urllib.request.urlopen(url, timeout=60).read().decode()
    return sorted(set(re.findall(r"quadkey_z8=(\d+)/", text)))


def one(args):
    tile, day = args
    y, m, d = day.split("-")
    url = f"{BUCKET}{PREFIX}quadkey_z8%3D{tile}/year%3D{y}/month%3D{int(m)}/day%3D{int(d)}/flights-{day}.parquet"
    for attempt in range(3):
        try:
            raw = urllib.request.urlopen(url, timeout=120).read()
            break
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None, 0
            if attempt == 2:
                raise
        except OSError:
            if attempt == 2:
                raise
    t = pq.read_table(io.BytesIO(raw), columns=["geometry", "icao", "aircraft_type", "start_t", "start_height_agl_ft"])
    t = t.filter(pc.match_substring_regex(pc.fill_null(t["aircraft_type"], ""), AIRLINERS)).combine_chunks()
    if t.num_rows == 0:
        return None, len(raw)
    g = t["geometry"].combine_chunks()
    first = g.offsets.to_numpy()[:-1]
    xy = g.values
    icao = np.array([int(re.sub(r"[^0-9a-f]", "", s), 16) for s in t["icao"].to_pylist()], np.uint32)
    ts = t["start_t"].to_numpy().astype("datetime64[s]").astype(np.int64)
    out = np.zeros(len(icao), [("icao", "u4"), ("t", "i8"), ("lat", "f4"), ("lon", "f4"), ("agl", "f4")])
    out["icao"], out["t"] = icao, ts
    out["lon"] = xy.field("x").to_numpy()[first]
    out["lat"] = xy.field("y").to_numpy()[first]
    out["agl"] = t["start_height_agl_ft"].to_numpy(zero_copy_only=False)
    out.sort(order=["icao", "t"])
    slot = out["t"] // STEP_S
    keep = np.r_[True, (slot[1:] != slot[:-1]) | (out["icao"][1:] != out["icao"][:-1])]
    return out[keep], len(raw)


def main():
    keys = tiles()
    for day in sys.argv[1:]:
        dest = CACHE / "tracks" / f"{day}.npy"
        if dest.exists():
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        with ProcessPoolExecutor(8) as pool:
            parts = list(pool.map(one, [(k, day) for k in keys]))
        rows = np.concatenate([p for p, _ in parts if p is not None])
        rows.sort(order=["icao", "t"])
        np.save(dest, rows)
        print(day, len(keys), "tiles,", round(sum(n for _, n in parts) / 1e9, 2), "GB read,", len(rows), "positions,",
              len(np.unique(rows["icao"])), "aircraft", flush=True)


if __name__ == "__main__":
    main()
