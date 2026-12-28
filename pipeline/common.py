"""Shared paths, downloads and geometry helpers for the data pipeline."""
from __future__ import annotations

import gzip
import json
import math
import re
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "pipeline" / "cache"
OUT = ROOT / "public" / "data"

OURAIRPORTS = "https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/"
NATURAL_EARTH = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
VRS_ZIP = "https://codeload.github.com/vradarserver/standing-data/zip/refs/heads/main"
TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"

GRID_W, GRID_H = 3600, 1800  # 0.1 degree cells, row 0 at the north pole
MAX_ELEV_M = 8500.0


def fetch(url: str, name: str) -> Path:
    path = CACHE / name
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(url, headers={"User-Agent": "data-pipeline/1.0"})
        with urllib.request.urlopen(req, timeout=120) as r:
            data = r.read()
        tmp = path.with_suffix(path.suffix + ".part")
        tmp.write_bytes(data)
        tmp.rename(path)
    return path


def natural_earth(layer: str) -> list[dict]:
    path = fetch(NATURAL_EARTH + layer + ".geojson", f"ne/{layer}.geojson")
    return json.loads(path.read_text())["features"]


def write_json(name: str, value) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")))
    print(f"{name}: {path.stat().st_size / 1024:.0f} KB")


def haversine_km(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin((p2 - p1) / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * 6371.0088 * math.asin(min(1, math.sqrt(a)))


class Terrain:
    """The same coarse elevation grid the browser engine uses."""

    def __init__(self) -> None:
        raw = np.frombuffer(gzip.decompress((OUT / "terrain-elev.bin.gz").read_bytes()), np.uint8)
        self.elev = ((raw.reshape(GRID_H, GRID_W) / 255.0) ** 2) * MAX_ELEV_M

    def cell(self, lat, lon):
        r = min(GRID_H - 1, max(0, int((90 - lat) * 10)))
        return r, int(((lon + 180) % 360) * 10) % GRID_W

    def at(self, lat, lon) -> float:
        return float(self.elev[self.cell(lat, lon)])

    def relief(self, lat, lon, radius_cells=3) -> float:
        """Height above the lowest cell within ~30 km."""
        r, c = self.cell(lat, lon)
        rows = range(max(0, r - radius_cells), min(GRID_H, r + radius_cells + 1))
        cols = [(c + d) % GRID_W for d in range(-radius_cells, radius_cells + 1)]
        window = self.elev[np.ix_(list(rows), cols)]
        return float(self.elev[r, c] - window.min())


UNIT_PHRASES = {"NP & PRES": "National Park and Preserve", "NM & PRES": "National Monument and Preserve",
                "N PRES": "National Preserve", "NRRA": "National River and Recreation Area"}
WORDS = {"Ft.": "Fort", "N.": "North", "S.": "South", "E.": "East", "W.": "West"}


def tidy(name):
    """Spell out what is left of map abbreviations. Applied to names just before they are written."""
    name = re.sub(r"\s+", " ", name).replace(" S.A.R.", "")
    for short, full in UNIT_PHRASES.items():
        name = re.sub(rf" {short}$", f" {full}", name)
    first, _, rest = name.partition(" ")
    return f"{WORDS[first]} {rest}" if first in WORDS else name
