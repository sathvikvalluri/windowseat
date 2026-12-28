"""Find the Wikidata item of each curated landmark by English label and position.

Writes curated_wikidata.json, which is reviewed by hand and committed.
"""
import json
import re
import time
import urllib.parse
import urllib.request

from common import ROOT, haversine_km
from curated_landmarks import CURATED

UA = {"User-Agent": "landmark-photo-pipeline/1.0", "Accept": "application/sparql-results+json"}
ALIASES = {
    "Manhattan skyline": "Manhattan", "Chicago lakefront": "Chicago", "Los Angeles basin": "Los Angeles",
    "Washington, D.C. monuments": "National Mall", "Miami and Miami Beach": "Miami", "White Sands": "White Sands National Park",
    "Canyonlands": "Canyonlands National Park", "Banff and Lake Louise": "Lake Louise", "Great Sand Dunes": "Great Sand Dunes National Park and Preserve",
    "Badlands": "Badlands National Park", "Istanbul and the Bosphorus": "Bosporus", "Jungfrau and the Aletsch Glacier": "Jungfrau",
    "Athens and the Acropolis": "Acropolis of Athens", "Table Mountain and Cape Town": "Table Mountain", "Pyramids of Giza": "Giza pyramid complex",
    "Dubai and Palm Jumeirah": "Palm Jumeirah", "Maldives atolls": "Maldives", "Great Wall at Badaling": "Badaling",
    "Seoul and the Han River": "Seoul", "Singapore Strait": "Singapore", "Semeru and Bromo": "Semeru", "Sossusvlei dunes": "Sossusvlei",
    "Meeting of Waters, Manaus": "Meeting of Waters", "Sydney Harbour": "Port Jackson", "Aoraki / Mount Cook": "Aoraki / Mount Cook",
    "Torres del Paine": "Torres del Paine National Park", "Geirangerfjord": "Geirangerfjord", "Lofoten Islands": "Lofoten",
    "Iguazu Falls": "Iguazu Falls", "Meteor Crater": "Meteor Crater", "Mississippi River Delta": "Mississippi River Delta",
    "Zion Canyon": "Zion National Park", "Hạ Long Bay": "Hạ Long Bay", "Mayon": "Mayon", "Dolomites": "Dolomites",
    "Lima and the Costa Verde": "Lima", "La Paz and El Alto": "La Paz", "Lençóis Maranhenses": "Lençóis Maranhenses National Park",
    "Luxor and the Valley of the Kings": "Luxor", "Drakensberg Amphitheatre": "Drakensberg", "Musandam fjords": "Musandam Peninsula",
    "Beijing and the Forbidden City": "Forbidden City", "Komodo Islands": "Komodo National Park", "Raja Ampat Islands": "Raja Ampat Islands",
    "Lake Issyk-Kul": "Issyk-Kul", "Tahiti and Moorea": "Tahiti", "Twelve Apostles": "The Twelve Apostles", "Fiordland": "Fiordland National Park",
    "Whitsunday Islands": "Whitsunday Islands", "Guilin karst": "Guilin", "Darvaza gas crater": "Darvaza gas crater",
}


def sparql(query):
    data = urllib.parse.urlencode({"query": query}).encode()
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request("https://query.wikidata.org/sparql", data, UA), timeout=70) as r:
                return json.load(r)["results"]["bindings"]
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 3:
                raise
            time.sleep(int(e.headers.get("Retry-After", 10)))


def main():
    found = {}
    todo = {name: (lat, lon) for name, _, lat, lon, *_ in CURATED}
    names = list(todo)
    for i in range(0, len(names), 40):
        chunk = names[i : i + 40]
        want = {}
        for n in chunk:
            for label in {n, ALIASES.get(n, n), re.sub(r"^Mount ", "", n), f"Mount {n}"}:
                want.setdefault(label, []).append(n)
        values = " ".join(json.dumps(w, ensure_ascii=False) + "@en" for w in want)
        rows = sparql(f"""SELECT ?item ?l ?c ?links ?img WHERE {{ VALUES ?l {{ {values} }}
          ?item rdfs:label ?l; wdt:P625 ?c; wdt:P18 ?img; wikibase:sitelinks ?links. FILTER(?links > 8) }}""")
        for r in rows:
            if not r["c"]["value"].startswith("Point("):
                continue  # places on other worlds carry a globe prefix
            lon, lat = map(float, r["c"]["value"][6:-1].split())
            for n in want[r["l"]["value"]]:
                km = haversine_km(lat, lon, *todo[n])
                exact = r["l"]["value"] == ALIASES.get(n, n)
                if km < 120:
                    key = (exact, int(r["links"]["value"]))
                    if n not in found or key > found[n][0]:
                        found[n] = (key, r["item"]["value"].rsplit("/", 1)[1], r["l"]["value"], round(km))
        time.sleep(1)
    (ROOT / "pipeline" / "curated_wikidata.json").write_text(
        json.dumps({n: found[n][1] for n in names if n in found}, ensure_ascii=False, indent=1) + "\n")
    print(len(found), "of", len(names), "missing:", [n for n in names if n not in found])
    print([(n, *f[2:]) for n, f in found.items() if f[3] > 25 or f[2] != n])


if __name__ == "__main__":
    main()
