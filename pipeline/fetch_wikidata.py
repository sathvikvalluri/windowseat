"""Well-known natural and built landmarks worldwide, and English names for Natural Earth features.

Wikidata is CC0. The number of Wikipedia languages covering an item stands in for how well known it is, which
balances Natural Earth's lean toward North America and Europe. Results are committed, so builds do not depend on
a live query. Run after build_landmarks.py has listed the Natural Earth items it uses.
"""
import json
import re
import time

from common import ROOT, natural_earth
from find_wikidata import sparql

# Wikidata class, category, fewest language editions, visible width km, label
KINDS = [
    ("Q8072", "volcano", 20, 12, "volcano"), ("Q169358", "volcano", 20, 12, "volcano"),
    ("Q8502", "mountain", 25, 8, "mountain"), ("Q35666", "geology", 20, 20, "glacier"),
    ("Q34038", "geology", 28, 1.5, "waterfall"), ("Q45776", "geology", 18, 25, "fjord"),
    ("Q150784", "geology", 20, 15, "canyon"), ("Q55818", "geology", 25, 15, "impact crater"),
    ("Q12323", "architecture", 14, 2, "dam"),
]


def point(text):
    if not text.startswith("Point("):
        return None  # places on other worlds carry a globe prefix
    lon, lat = map(float, text[6:-1].split())
    return lat, lon


def places():
    out = {}
    for q, cat, links, extent, label in KINDS:
        rows = sparql(f"""SELECT ?i ?c ?links ?e ?label ?country WHERE {{
          ?i wdt:P31 wd:{q}; wikibase:sitelinks ?links; wdt:P625 ?c. FILTER(?links >= {links})
          OPTIONAL {{ ?i p:P2044/psn:P2044/wikibase:quantityAmount ?e }}
          OPTIONAL {{ ?i wdt:P17 ?k. ?k rdfs:label ?country FILTER(lang(?country) = "en") }}
          ?i rdfs:label ?label FILTER(lang(?label) = "en") }}""")
        for r in rows:
            qid, at = r["i"]["value"].rsplit("/", 1)[1], point(r["c"]["value"])
            if not at or qid in out and out[qid]["kind"] != label:
                continue
            row = out.setdefault(qid, {"id": qid, "name": r["label"]["value"], "kind": label, "cat": cat, "extent": extent,
                                       "lat": round(at[0], 4), "lon": round(at[1], 4), "links": int(r["links"]["value"]),
                                       "elev": None, "countries": []})
            if "e" in r:
                row["elev"] = max(row["elev"] or -999, round(float(r["e"]["value"])))
            if "country" in r and r["country"]["value"] not in row["countries"]:
                row["countries"].append(r["country"]["value"])
        print(label, len(rows), flush=True)
        time.sleep(1)
    for row in out.values():
        row["countries"].sort()
    return sorted(out.values(), key=lambda r: (-r["links"], r["id"]))


def names():
    ids = set()
    for layer in ("ne_10m_geography_regions_elevation_points", "ne_10m_geography_regions_polys", "ne_10m_lakes"):
        for f in natural_earth(layer):
            p = f["properties"]
            q = p.get("wikidataid") or p.get("WIKIDATAID")
            if q and re.fullmatch(r"Q\d+", q):
                ids.add(q)
    ids, out = sorted(ids), {}
    for i in range(0, len(ids), 300):
        values = " ".join("wd:" + q for q in ids[i : i + 300])
        for r in sparql(f"""SELECT ?i ?label ?links ?gone WHERE {{ VALUES ?i {{ {values} }} ?i wikibase:sitelinks ?links.
          OPTIONAL {{ ?i wdt:P576 ?gone }} ?i rdfs:label ?label FILTER(lang(?label) = "en") }}"""):
            out[r["i"]["value"].rsplit("/", 1)[1]] = [r["label"]["value"], int(r["links"]["value"]), "gone" in r]
        time.sleep(1)
    print(len(out), "of", len(ids), "Natural Earth items named")
    return dict(sorted(out.items()))


if __name__ == "__main__":
    (ROOT / "pipeline" / "wikidata_places.json").write_text(
        json.dumps({"places": places(), "names": names()}, ensure_ascii=False, indent=0) + "\n")
