"""Turn one day of adsb.lol's worldwide history into the same position file that fetch_tracks.py makes.

Source: https://github.com/adsblol/globe_history_2026 (ODbL 1.0), a tar of gzip-compressed JSON traces, one per
aircraft, described in https://github.com/wiedehopf/readsb/blob/dev/README-json.md. The tar is read as a stream,
so about 4 GB never has to touch the disk:

    cat v2026.10.14-planes-readsb-prod-0.tar.a? | python import_globe_history.py 2026-10-14

Output: cache/tracks/<day>-world.npy. Then run: build_tracks.py --add <day>-world
"""
import gzip
import json
import re
import sys
import tarfile
import zlib

import numpy as np

from common import CACHE, Terrain

AIRLINERS = re.compile(
    r"^(A19N|A2[01]N|A3(0B|06|10|18|19|2[01]|3[2-9]|4\d|59|5K|88)|B37M|B38M|B39M|B3XM|B7(12|2\d|3\d|4\d|5\d|6\d|7\w|8\w)"
    r"|BCS[13]|CRJ[1279X]|E1[347]\d|E19\d|E29\d|E75[LS]|E45X|MD\d\d|DC10|AT[47]\d|DH8\w)$"
)
TYPE = re.compile(rb'"t": ?"([^"]*)"')
STEP_S = 30
STALE = 1
DTYPE = [("icao", "u4"), ("t", "i8"), ("lat", "f4"), ("lon", "f4"), ("agl", "f4"), ("call", "S8")]


def positions(trace, terrain):
    """One position per 30 s for an airliner's trace, with height above ground in feet, or None."""
    if not AIRLINERS.match(trace.get("t") or "") or not re.fullmatch(r"[0-9a-f]{6}", trace.get("icao", "")):
        return None
    icao, start, rows, last, call = int(trace["icao"], 16), trace["timestamp"], [], None, b""
    for p in trace["trace"]:
        at, lat, lon, alt, flags = p[0], p[1], p[2], p[3], p[6]
        t = int(start + at)
        # Callsigns come now and then and hold until the next one.
        if len(p) > 8 and p[8] and p[8].get("flight"):
            call = p[8]["flight"].strip().encode("ascii", "ignore")
        if alt is None or lat is None or lon is None or flags & STALE or t // STEP_S == last:
            continue
        last = t // STEP_S
        agl = 0.0 if alt == "ground" else alt - terrain.at(lat, lon) / 0.3048
        rows.append((icao, t, lat, lon, agl, call))
    return np.array(rows, DTYPE) if rows else None


def main():
    day, terrain, parts, files = sys.argv[1], Terrain(), [], 0
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as tar:
        for member in tar:
            if not member.isfile() or not re.search(r"traces/.*trace_full_[0-9a-f]{6}\.json$", member.name):
                continue
            raw = tar.extractfile(member).read()
            files += 1
            # The type is near the start. Reading only that much first skips most small aircraft quickly.
            packed = raw[:2] == b"\x1f\x8b"
            kind = TYPE.search(zlib.decompressobj(31).decompress(raw, 600) if packed else raw[:600])
            if kind and not AIRLINERS.match(kind[1].decode()):
                continue
            trace = json.loads(gzip.decompress(raw) if packed else raw)
            found = positions(trace, terrain)
            if found is not None:
                parts.append(found)
            if files % 10_000 == 0:
                print(files, "aircraft read,", len(parts), "airliners", flush=True)
    if not parts:
        sys.exit("No airliner traces found. Check that the parts are complete and in order.")
    rows = np.concatenate(parts)
    rows.sort(order=["icao", "t"])
    dest = CACHE / "tracks" / f"{day}-world.npy"
    dest.parent.mkdir(parents=True, exist_ok=True)
    np.save(dest, rows)
    print(files, "aircraft,", len(parts), "airliners,", len(rows), "positions")


if __name__ == "__main__":
    main()
