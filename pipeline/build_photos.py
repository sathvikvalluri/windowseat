"""Choose a freely licensed Wikimedia Commons photo for the most important landmarks.

Only public domain, CC0, CC BY and CC BY-SA files are accepted. Creator, license and source
page travel with every photo. Output: photos.json, keyed by landmark index.
"""
import html
import json
import re
import shutil
import time
import urllib.parse
import urllib.request

from PIL import Image

from common import CACHE, OUT, write_json
from find_wikidata import sparql

API = "https://commons.wikimedia.org/w/api.php?"
OK = re.compile(r"^(cc0|public domain|pd\b.*|cc by(-sa)? \d\.\d.*)$", re.I)
MIN_IMPORTANCE = 0.45
# Checked by eye: maps, false-color satellite images, paintings and pictures of something else.
UNSUITABLE = {
    "Q574853", "Q1898305", "Q27036", "Q192583", "Q5460053", "Q1641485",  # maps
    "Q1029702",  # shows most of Mexico
    "Q272463", "Q1640519", "Q1431500", "Q1638191", "Q126307",  # false color
    "Q7680307", "Q1052532",  # an ice core, a piece of amber
    "Q208198", "Q326896", "Q999162",  # a relief model, false color
    "Q184364", "Q812", "Q120314", "Q5582862", "Q330095",  # signs, buildings and close-ups
    "Q163855", "Q1247231",  # a painting, a 1910 postcard
}


def commons(titles):
    q = urllib.parse.urlencode({
        "action": "query", "format": "json", "formatversion": 2, "prop": "imageinfo", "titles": "|".join(titles),
        "iiprop": "url|extmetadata|mime|size", "iiurlwidth": 640, "maxlag": 5,
        "iiextmetadatafilter": "LicenseShortName|LicenseUrl|Artist|Restrictions",
    })
    for attempt in range(8):
        try:
            req = urllib.request.Request(API + q, headers={"User-Agent": "landmark-photo-pipeline/1.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)["query"]
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 7:
                raise
            time.sleep(max(2 ** attempt, int(e.headers.get("Retry-After", 1))))


def download(url, name):
    path = CACHE / "photos" / f"{name}.jpg"
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(8):
        if path.exists():
            return path
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "landmark-photo-pipeline/1.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                path.write_bytes(r.read())
            time.sleep(0.3)
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 7:
                raise
            time.sleep(max(2 ** attempt, int(e.headers.get("Retry-After", 1))))
    return path


def plain(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()


def main():
    features = json.loads((OUT / "landmarks.json").read_text())["features"]
    qids = {int(k): v for k, v in json.loads((CACHE / "landmark_qids.json").read_text()).items()}
    want = {i: q for i, q in qids.items() if features[i][2] >= MIN_IMPORTANCE and re.fullmatch(r"Q\d+", q) and q not in UNSUITABLE}
    image = {}
    ids = sorted(set(want.values()))
    for i in range(0, len(ids), 200):
        values = " ".join("wd:" + q for q in ids[i : i + 200])
        for r in sparql(f"SELECT ?i ?img WHERE {{ VALUES ?i {{ {values} }} ?i wdt:P18 ?img }}"):
            title = urllib.parse.unquote(r["img"]["value"].rsplit("/", 1)[1]).replace("_", " ")
            image.setdefault(r["i"]["value"].rsplit("/", 1)[1], "File:" + title)
    info, titles = {}, sorted(set(image.values()))
    for i in range(0, len(titles), 50):
        res = commons(titles[i : i + 50])
        back = {n["to"]: n["from"] for n in res.get("normalized", [])}
        for p in res["pages"]:
            if "imageinfo" in p:
                info[back.get(p["title"], p["title"])] = p["imageinfo"][0]
        time.sleep(2)
    out, refused = {}, {}
    for i, q in want.items():
        x = info.get(image.get(q))
        if not x:
            continue
        m = {k: v["value"] for k, v in x["extmetadata"].items()}
        lic = plain(m.get("LicenseShortName"))
        artist = plain(m.get("Artist"))[:80]
        needs_name = lic.lower().startswith("cc by")
        if not OK.match(lic) or x["mime"] != "image/jpeg" or x["width"] < 1000 or x["width"] < x["height"] or (needs_name and not artist) or "/thumb/" not in x["thumburl"]:
            refused[lic] = refused.get(lic, 0) + 1
            continue
        out[i] = [x["thumburl"].split("?")[0], artist or "Unknown", lic, m.get("LicenseUrl", ""), x["descriptionurl"]]
    folder = OUT / "photos"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    for i, row in list(out.items()):
        # Name files by Wikidata item, so they stay put when the landmark list is rebuilt.
        name = f"{want[i]}.webp"
        if not (folder / name).exists():
            picture = Image.open(download(row[0], want[i])).convert("RGB")
            picture.thumbnail((560, 420))
            picture.save(folder / name, quality=72, method=6)
        row[0] = name
    write_json("photos.json", out)
    print(len(want), "wanted,", len(out), "accepted, refused by license or format:", refused)


if __name__ == "__main__":
    main()
