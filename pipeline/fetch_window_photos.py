"""Where, how high and when geotagged photos were taken from aircraft, and what they are said to show.

Source: Wikimedia Commons, files under "Views from airplanes" with a camera position. Only facts about each
photo are kept (position, altitude, time, title, categories), not the photo. Altitude comes from the camera's own GPS
record, so photos without one are skipped. Output: cache/window_photos.json, read by scripts/photo-study.ts.
"""
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from common import CACHE

API = "https://commons.wikimedia.org/w/api.php?"
SEARCH = 'deepcategory:"Views from airplanes" hastemplate:Location filetype:bitmap'
MIN_ALT_M = 3000  # above this it is a passenger flight or something like it


def ask(params):
    q = urllib.parse.urlencode({"action": "query", "format": "json", "formatversion": 2, "maxlag": 5, **params})
    for _ in range(12):
        time.sleep(4)
        try:
            req = urllib.request.Request(API + q, headers={"User-Agent": "landmark-photo-pipeline/1.0"})
            with urllib.request.urlopen(req, timeout=90) as r:
                data = json.load(r)
            if "error" not in data:
                return data
            time.sleep(10)
        except urllib.error.HTTPError as e:
            if e.code != 429:
                raise
            time.sleep(int(e.headers.get("Retry-After", 30)) + 1)
    raise RuntimeError("Commons kept refusing")


def number(v):
    m = re.match(r"(-?[\d.]+)(?:/([\d.]+))?", str(v))
    return float(m[1]) / float(m[2] or 1) if m else None


def main():
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else 1500
    out, seen, offset = [], 0, 0
    while seen < limit:
        d = ask({"generator": "search", "gsrsearch": SEARCH, "gsrnamespace": 6, "gsrlimit": 50, "gsroffset": offset,
                 "gsrsort": "create_timestamp_desc", "prop": "imageinfo", "iiprop": "extmetadata|metadata",
                 "iiextmetadatafilter": "GPSLatitude|GPSLongitude|DateTimeOriginal|Categories|ImageDescription"})
        pages = d.get("query", {}).get("pages", [])
        for p in pages:
            seen += 1
            info = p.get("imageinfo", [{}])[0]
            ext = {k: v["value"] for k, v in (info.get("extmetadata") or {}).items()}
            exif = {m["name"]: m["value"] for m in (info.get("metadata") or []) if isinstance(m.get("value"), (str, int, float))}
            alt = number(exif.get("GPSAltitude", ""))
            if alt is None or alt < MIN_ALT_M or alt > 14_000 or "GPSLatitude" not in ext:
                continue
            out.append({"title": p["title"], "lat": float(ext["GPSLatitude"]), "lon": float(ext["GPSLongitude"]), "altM": round(alt),
                        "time": exif.get("DateTimeOriginal"), "direction": number(exif.get("GPSImgDirection", "")),
                        "text": " | ".join([p["title"], ext.get("Categories", ""), re.sub(r"<[^>]+>", " ", str(ext.get("ImageDescription", "")))[:400]])})
        (CACHE / "window_photos.json").write_text(json.dumps(out, ensure_ascii=False, indent=0))
        print(seen, "files read,", len(out), "usable", flush=True)
        if "continue" not in d or not pages:
            break
        offset = d["continue"]["gsroffset"]


if __name__ == "__main__":
    main()
