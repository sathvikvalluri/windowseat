"""Fetch tall buildings and long bridges worldwide from Overture Maps, and reduce each building to an upright box.

Source: https://docs.overturemaps.org/guides/buildings/ (ODbL 1.0), GeoParquet on a public S3 bucket, 278 GB. Only
row groups that hold something tall are read, and only the columns needed.

Output: cache/buildings.npy with one row per box: position, size in meters, direction of the long side, height of the
top and of the bottom above ground, and whether it is a part of a larger building (a spire, a dome, a leg). And cache/bridges.pkl with one
(name, class, height, length in km, outline) per bridge.
"""
import os
import pickle
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pyarrow.compute as pc
import pyarrow.fs as fs
import pyarrow.parquet as pq
import shapely

from common import CACHE

RELEASE = "overturemaps-us-west-2/release/2026-12-16.0/theme=buildings"
BRIDGES = "overturemaps-us-west-2/release/2026-12-16.0/theme=base/type=infrastructure"
TALL_M = 40
LONG_KM = 0.7
DTYPE = [("lat", "f8"), ("lon", "f8"), ("long", "f4"), ("wide", "f4"), ("angle", "f4"), ("top", "f4"), ("bottom", "f4"), ("part", "u1"), ("parent", "u8")]


def storage():
    proxy, ca = os.environ.get("HTTPS_PROXY"), os.environ.get("SSL_CERT_FILE")
    return fs.S3FileSystem(anonymous=True, region="us-west-2", request_timeout=120, connect_timeout=30,
                           **({"proxy_options": proxy} if proxy else {}), **({"tls_ca_file_path": ca} if ca else {}))


def key(s):
    """Overture ids are UUIDs; 60 bits are plenty to match parts to buildings."""
    return int(s.replace("-", "")[-15:], 16) if s else 0


def boxes(table, part):
    """Smallest rectangle around each footprint."""
    h, floors = (table[c].to_numpy(zero_copy_only=False).astype(float) for c in ("height", "num_floors"))
    h = np.where(np.isnan(h), floors * 3.5 + 2, h)
    table, h = table.filter(h >= TALL_M), h[h >= TALL_M]
    if not len(h):
        return None
    geom = shapely.from_wkb(table["geometry"].to_numpy(zero_copy_only=False))
    mid = shapely.get_coordinates(shapely.centroid(geom))
    scale = np.cos(np.radians(mid[:, 1]))
    out = np.zeros(len(h), DTYPE)
    for i, g in enumerate(geom):
        local = shapely.transform(g, lambda p: (p - mid[i]) * (111_320 * scale[i], 110_950))
        ring = shapely.get_coordinates(shapely.minimum_rotated_rectangle(local))
        if len(ring) < 5:
            continue
        a, b = ring[1] - ring[0], ring[2] - ring[1]
        la, lb = np.hypot(*a), np.hypot(*b)
        # A round or L-shaped building fills only part of its rectangle, so shrink that to the same area.
        fill = np.sqrt(min(1, local.area / max(1, la * lb)))
        x, y = (ring[0] + ring[2]) / 2
        v = a if la >= lb else b
        out[i] = (mid[i, 1] + y / 110_950, mid[i, 0] + x / (111_320 * scale[i]), max(la, lb) * fill, min(la, lb) * fill,
                  np.degrees(np.arctan2(v[0], v[1])) % 180, h[i], 0, part, 0)
    low = table["min_height"].to_numpy(zero_copy_only=False).astype(float)
    out["bottom"] = np.nan_to_num(low)
    ids = table["building_id" if part else "id"].to_pylist()
    out["parent"] = [key(s) for s in ids]
    return out[out["long"] > 0]


def read(path, part, s3):
    f = pq.ParquetFile(path, filesystem=s3)
    names = [f.metadata.row_group(0).column(i).path_in_schema for i in range(f.metadata.num_columns)] if f.metadata.num_row_groups else []
    at = {n: names.index(n) for n in ("height", "num_floors")}
    want = []
    for g in range(f.metadata.num_row_groups):
        group = f.metadata.row_group(g)
        high = []
        for name, unit in (("height", 1), ("num_floors", 3.5)):
            stats = group.column(at[name]).statistics
            high.append(stats.max * unit + 2 if stats and stats.has_min_max else 0)
        if max(high) >= TALL_M:
            want.append(g)
    columns = ["height", "min_height", "num_floors", "geometry", "building_id" if part else "id"]
    found = []
    for g in want:
        # Most groups hold a handful of tall buildings, so look at the heights before fetching the shapes.
        t = f.read_row_group(g, columns=["height", "num_floors"])
        tall = pc.or_kleene(pc.greater_equal(t["height"], TALL_M), pc.greater_equal(t["num_floors"], TALL_M // 3.5))
        if (pc.sum(tall).as_py() or 0) < (1 if part else 2):
            continue
        b = boxes(f.read_row_group(g, columns=columns), part)
        if b is not None:
            found.append(b)
    return np.concatenate(found) if found else np.zeros(0, DTYPE)


def bridges(s3):
    def job(item):
        path, group = item
        for attempt in range(4):
            try:
                t = pq.ParquetFile(path, filesystem=s3).read_row_group(group, columns=["subtype", "class", "height", "names", "geometry"])
                break
            except OSError as e:
                print("retry", path[-40:], str(e)[:120], flush=True)
        else:
            sys.exit(f"Could not read {path}")
        t = t.filter(pc.equal(t["subtype"], "bridge"))
        found = []
        for names, kind, height, wkb in zip(*(t[c].to_pylist() for c in ("names", "class", "height", "geometry"))):
            if len(wkb) < 100:  # a plain line or a box, with no usable shape
                continue
            w, s, e, n = shapely.from_wkb(wkb).bounds
            km = float(np.hypot((e - w) * np.cos(np.radians(s)), n - s) * 111)
            if km > LONG_KM:
                found.append((names and names.get("primary"), kind, height, km, wkb))
        return found

    groups = [(i.path, g) for i in s3.get_file_info(fs.FileSelector(BRIDGES))
              for g in range(pq.ParquetFile(i.path, filesystem=s3).metadata.num_row_groups)]
    with ThreadPoolExecutor(16) as pool:
        return [b for found in pool.map(job, groups) for b in found]


def main():
    s3, rows = storage(), []
    store = CACHE / "buildings"
    store.mkdir(parents=True, exist_ok=True)

    def job(item):
        path, part = item
        keep = store / f"{'part' if part else 'whole'}-{path.rsplit('/', 1)[1][:10]}.npy"
        if not keep.exists():
            for attempt in range(4):
                try:
                    np.save(keep, read(path, part, s3))
                    break
                except OSError as e:
                    print("retry", path[-40:], str(e)[:120], flush=True)
            else:
                sys.exit(f"Could not read {path}")
        return np.load(keep)

    paths = [(i.path, part) for kind, part in (("building_part", 1), ("building", 0))
             for i in s3.get_file_info(fs.FileSelector(f"{RELEASE}/type={kind}"))]
    with ThreadPoolExecutor(8) as pool:
        for n, r in enumerate(pool.map(job, paths)):
            rows.append(r)
            if n % 32 == 0:
                print(n, "of", len(paths), "files,", sum(map(len, rows)), "boxes", flush=True)
    all_rows = np.concatenate(rows)
    np.save(CACHE / "buildings.npy", all_rows)
    print(len(all_rows), "boxes")
    if not (CACHE / "bridges.pkl").exists():
        found = bridges(s3)
        (CACHE / "bridges.pkl").write_bytes(pickle.dumps(found))
        print(len(found), "bridges")


if __name__ == "__main__":
    main()
