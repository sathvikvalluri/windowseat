"""Merge curated landmarks with Natural Earth features into one compact file.

Large features are stored as several sample points, so a range or a coast can be
visible on one side, on both sides, or on each side in turn.

Output: {"features": [[name, category, importance, extentKm, description, points], ...]}
where points is a flat list [lat, lon, elevation m, relief m, ...] in 0.01 degrees.
"""
import json
import math
import re
import unicodedata
from collections import defaultdict

from shapely import STRtree, prepare
from shapely.geometry import Point, shape

from common import CACHE, ROOT, Terrain, haversine_km, natural_earth, tidy, write_json
from curated_landmarks import CURATED
from validate_landmarks import highest_near

terrain = Terrain()


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\b(mount|mt|mts|mountains?|lake|lago|lac|the|of|national|park|recreation|area|valley|canyon|river|volcano|san|cerro|island|islands|i|is)\b", " ", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def importance(rank, top=0.85, step=0.085, floor=0.12):
    return round(max(floor, top - step * max(0, rank)), 2)


def fame(links):
    """Importance from the number of Wikipedia languages: 25 gives 0.34, 100 gives 0.55."""
    return round(min(0.7, max(0.12, 0.1 + 0.35 * math.log10(max(links, 1) / 5))), 2)


def border(countries):
    known = [country({"People's Republic of China": "China"}.get(c, c)) for c in countries]
    return f" on the border of {known[0]} and {known[1]}" if len(known) == 2 else f" in {known[0]}" if len(known) == 1 else ""


def thin(points, spacing_km, limit):
    """Greedy spacing filter; doubles the spacing until the count fits."""
    while True:
        kept = []
        for p in points:
            if all(abs(p[0] - q[0]) * 111 > spacing_km or haversine_km(*p, *q) > spacing_km for q in kept):
                kept.append(p)
        if len(kept) <= limit:
            return kept
        spacing_km *= 1.6


def english(props):
    """English name with map abbreviations spelled out."""
    name = (props.get("name_en") or props.get("NAME_EN") or props.get("name") or props.get("NAME") or "").strip()
    if name.isupper():
        name = name.title()
    for short, full in (("Mts.", "Mountains"), ("Mtns.", "Mountains"), ("Plat.", "Plateau"), ("Pen.", "Peninsula"),
                        ("Is.", "Islands"), ("Ra.", "Range"), ("Arch.", "Archipelago")):
        name = name.replace(short, full)
    return name


# Natural Earth labels the Quebec stretch of the Ottawa River in French.
RIVERS = {"R. des Outaouais": "Ottawa"}


def lake_name(name):
    """English labels often drop the generic word: "Erie" becomes "Lake Erie"."""
    known = r"lake|lago|lac|laguna|lagoon|reservoir|see|sj[oö]|j[aä]rvi|loch|lough|sea|dam|bay|salar|salt|hu|nor|k[oö]l|g[oö]l"
    return name if re.search(rf"({known})\b", name, re.I) else f"Lake {name}"


PARK_UNITS = {"NP": "National Park", "NRA": "National Recreation Area", "NM": "National Monument",
              "NS": "National Seashore", "NPRES": "National Preserve", "NL": "National Lakeshore"}


def park_name(name):
    head, _, unit = name.rpartition(" ")
    return f"{head} {PARK_UNITS[unit.upper()]}" if unit.upper() in PARK_UNITS else name


def country(name):
    name = {"United States of America": "United States"}.get(name, name)
    needs_the = ("United", "Netherlands", "Philippines", "Bahamas", "Maldives", "Czech Rep", "Dominican Rep")
    return f"the {name}" if name.startswith(needs_the) else name


def pack(points, elev=None):
    out = []
    for lat, lon in points:
        e = terrain.at(lat, lon) if elev is None else elev
        relief = max(0.0, terrain.relief(lat, lon) + (max(0.0, e - terrain.at(lat, lon))))
        out += [round(lat * 100), round(lon * 100), round(e), round(relief)]
    return out


def polygon_points(geom, spacing_km, limit):
    minx, miny, maxx, maxy = geom.bounds
    prepare(geom)
    dlat = max(0.1, spacing_km / 111)
    pts, lat = [], miny + dlat / 2
    while lat < maxy:
        dlon = dlat / max(0.15, math.cos(math.radians(lat)))
        lon = minx + dlon / 2
        while lon < maxx:
            if geom.contains(Point(lon, lat)):
                pts.append((lat, lon))
            lon += dlon
        lat += dlat
    if not pts:
        p = geom.representative_point()
        pts = [(p.y, p.x)]
    return thin(pts, spacing_km, limit)


def extent_km(geom):
    minx, miny, maxx, maxy = geom.bounds
    mid = (miny + maxy) / 2
    return max(haversine_km(miny, 0, maxy, 0), haversine_km(mid, 0, mid, min(180, maxx - minx)))


def line_points(geom, step_deg=0.25):
    lines = geom.geoms if hasattr(geom, "geoms") else [geom]
    for line in lines:
        n = max(1, int(line.length / step_deg))
        for i in range(n + 1):
            p = line.interpolate(i / n, normalized=True)
            yield (p.y, p.x)


def main():
    features, taken, qids = [], defaultdict(list), {}
    wikidata = json.loads((ROOT / "pipeline" / "wikidata_places.json").read_text())
    known = wikidata["names"]

    def item(props):
        """Wikidata id, a corrected name and importance for a Natural Earth feature. The name is None if it is gone."""
        q = props.get("wikidataid") or props.get("WIKIDATAID")
        if q not in known:
            return None, english(props), lambda imp: imp
        label, links, gone = known[q]
        return q, None if gone else label[0].upper() + label[1:], lambda imp: round((imp + fame(links)) / 2, 2)

    curated_qids = json.loads((ROOT / "pipeline" / "curated_wikidata.json").read_text())

    def duplicate(name, lat, lon, km):
        return any(haversine_km(lat, lon, a, b) < km for a, b in taken[norm(name)])

    def add(name, cat, imp, extent, desc, pts, elev=None, dedupe_km=150, qid=None):
        if not name or not pts or qid and qid in qids.values():
            return
        lat, lon = pts[len(pts) // 2]
        if duplicate(name, lat, lon, dedupe_km):
            return
        taken[norm(name)].append((lat, lon))
        if qid:
            qids[len(features)] = qid
        features.append([tidy(name), cat, imp, round(extent, 1), desc.replace(" S.A.R.", ""), pack(pts, elev)])

    for name, cat, lat, lon, elev, extent, imp, desc in CURATED:
        add(name, cat, imp, extent, desc, [(lat, lon)], elev, 0, curated_qids.get(name))
    curated_cities = [(f[5][0] / 100, f[5][1] / 100) for f in features if f[1] == "city"]

    peaks = [(f[5][0] / 100, f[5][1] / 100) for f in features if f[1] in ("mountain", "volcano")]
    refused = 0
    for p in wikidata["places"]:
        lat, lon, elev = p["lat"], p["lon"], p["elev"]
        name = p["name"][0].upper() + p["name"][1:]
        if p["cat"] in ("mountain", "volcano"):
            if any(haversine_km(lat, lon, *q) < 8 for q in peaks):
                continue
            # A wrong coordinate or height shows up against independent elevation tiles.
            top = highest_near(lat, lon) if abs(lat) < 84 else elev
            elev = round(top) if elev is None else elev
            if abs(top - elev) > max(150, 0.07 * elev) or elev < 300:
                refused += 1
                continue
            peaks.append((lat, lon))
            text = f"A {elev:,} m {'volcano' if p['cat'] == 'volcano' else 'summit'}{border(p['countries'])}."
        else:
            elev = None
            text = f"{p['kind'].capitalize()}{border(p['countries'])}."
        add(name, p["cat"], fame(p["links"]), p["extent"], text, [(lat, lon)], elev, 60, p["id"])
    print("Wikidata peaks refused by the height check:", refused)

    for f in natural_earth("ne_10m_geography_regions_elevation_points"):
        p = f["properties"]
        if p["featurecla"] != "mountain" or not p["elevation"]:
            continue
        lon, lat = f["geometry"]["coordinates"]
        e = p["elevation"]
        rank = p["scalerank"] + (0 if e > 3500 else 1 if e > 2000 else 2)
        where = p["subregion"] or p["region"]
        qid, name, weigh = item(p)
        if any(haversine_km(lat, lon, *q) < 8 for q in peaks):
            continue
        add(name, "mountain", weigh(importance(rank)), 8, f"A {e:,} m summit in {where}." if where else f"A {e:,} m summit.",
            [(lat, lon)], e, 60, qid)

    kinds = {
        "Range/mtn": ("range", "Mountain range", 45, 60), "Desert": ("desert", "Desert", 60, 50),
        "Plateau": ("geology", "Plateau", 80, 30), "Island": ("island", "Island", 40, 24),
        "Island group": ("island", "Island group", 50, 30), "Delta": ("river", "River delta", 40, 12),
        "Pen/cape": ("coast", "Peninsula or cape", 40, 16), "Peninsula": ("coast", "Peninsula", 40, 16),
    }
    for f in natural_earth("ne_10m_geography_regions_polys"):
        p = f["properties"]
        if p["FEATURECLA"] not in kinds:
            continue
        cat, label, spacing, limit = kinds[p["FEATURECLA"]]
        geom = shape(f["geometry"]).buffer(0)
        ext = extent_km(geom)
        # Labels such as "British Isles" cover too much ground to point at from a window.
        if geom.is_empty or ext > (800 if cat == "island" else 6000):
            continue
        qid, name, weigh = item(p)
        where = p["SUBREGION"] or p["REGION"]
        imp = weigh(importance(p["SCALERANK"], 0.85 if cat == "range" else 0.7))
        add(name, cat, imp, min(ext, 60), f"{label} in {where}." if where else f"{label}.",
            polygon_points(geom, spacing, limit), qid=qid)

    for f in natural_earth("ne_10m_lakes"):
        p = f["properties"]
        if not p["name"] or p["scalerank"] > 7:
            continue
        geom = shape(f["geometry"]).buffer(0)
        if geom.is_empty:
            continue
        ext = extent_km(geom)
        kind = {"Reservoir": "Reservoir", "Alkaline Lake": "Salt lake"}.get(p["featurecla"], "Lake")
        qid, name, weigh = item(p)
        add(name if qid else lake_name(name), "lake", weigh(importance(p["scalerank"], 0.8)), min(ext, 80),
            f"{kind} about {ext:,.0f} km across at its longest.", polygon_points(geom, 25, 40), qid=qid)

    rivers = defaultdict(list)
    for f in natural_earth("ne_10m_rivers_lake_centerlines"):
        p = f["properties"]
        if p["name"] and p["featurecla"] == "River" and p["scalerank"] <= 6:
            rivers[RIVERS.get(english(p), english(p))].append((p["scalerank"], shape(f["geometry"])))
    for name, parts in rivers.items():
        pts = [q for _, g in parts for q in line_points(g)]
        label = name if re.search(r"river|creek|canal|\\brio\\b|\\brío\\b|brook|channel", name, re.I) else f"{name} River"
        add(label, "river", importance(min(r for r, _ in parts), 0.55, 0.05), 25, "Major river.",
            thin(pts, 25, 80), dedupe_km=1e9)

    for f in natural_earth("ne_10m_parks_and_protected_lands_area"):
        geom = shape(f["geometry"]).buffer(0)
        name = f["properties"]["unit_name"] or f["properties"]["name"]
        if name and not geom.is_empty:
            add(park_name(name), "park", 0.55, min(extent_km(geom), 40),
                "Land managed by the U.S. National Park Service.", polygon_points(geom, 25, 12))

    for f in natural_earth("ne_10m_populated_places_simple"):
        p = f["properties"]
        pop = p["pop_max"]
        if pop < 150_000 and not (p["adm0cap"] and pop > 50_000):
            continue
        lat, lon = p["latitude"], p["longitude"]
        if any(haversine_km(lat, lon, a, b) < 25 for a, b in curated_cities):
            continue
        imp = round(min(0.75, 0.12 + 0.17 * max(0, math.log10(pop / 100_000)) + (0.15 if p["worldcity"] else 0)), 2)
        size = f"{pop / 1e6:.1f} million" if pop >= 1e6 else f"{round(pop, -4):,}"
        add(p["name"], "city", imp, min(40, 4 + 10 * math.sqrt(pop / 1e6)),
            f"City of about {size} people in {country(p['adm0name'])}.", [(lat, lon)], None, 20)

    # Coasts, named after the country (or the state, in very large countries).
    big = {"United States of America", "Canada", "Australia", "Brazil", "Russia", "China", "India", "Mexico",
           "Indonesia", "Argentina", "Chile", "Japan"}
    states = [f for f in natural_earth("ne_10m_admin_1_states_provinces") if f["properties"]["name"]]
    geoms = [shape(f["geometry"]) for f in states]
    tree = STRtree(geoms)
    seas = [f for f in natural_earth("ne_10m_geography_marine_polys") if f["properties"]["name"] and f["properties"]["featurecla"] != "river"]
    sea_tree = STRtree([shape(f["geometry"]) for f in seas])
    coasts = defaultdict(list)
    for f in natural_earth("ne_50m_land"):
        g = shape(f["geometry"])
        if g.length < 3:
            continue
        for lat, lon in line_points(g.boundary, 0.3):
            if lat < -60 or abs(lon) > 179.9:
                continue
            i = tree.query_nearest(Point(lon, lat))
            if len(i) == 0:
                continue
            p = states[int(i[0])]["properties"]
            region = (p["name_en"] or p["name"]) if p["admin"] in big else p["admin"]
            j = sea_tree.query(Point(lon, lat).buffer(0.15), predicate="intersects")
            # Prefer the most local water body: a bay over the ocean that contains it.
            sea = max((seas[int(k)]["properties"] for k in j), key=lambda s: s["scalerank"], default=None)
            coasts[(region, p["admin"], english(sea) if sea else "")].append((lat, lon))
    for (region, admin, sea), pts in coasts.items():
        if len(pts) < 3:
            continue
        name = f"{region} coast" + (f", {sea}" if sea else "")
        add(name, "coast", 0.4, 40, f"Coastline of {country(admin)}" + (f" along the {sea}." if sea else "."),
            thin(pts, 40, 60), 0, 0)

    write_json("landmarks.json", {"features": features})
    (CACHE / "landmark_qids.json").write_text(json.dumps(qids))
    counts = defaultdict(int)
    for f in features:
        counts[f[1]] += 1
    print(len(features), "features,", sum(len(f[5]) // 4 for f in features), "points", dict(counts))


if __name__ == "__main__":
    main()
