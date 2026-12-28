"""Vector overlays for the map, from Natural Earth, rounded to 0.01 degrees."""
from common import natural_earth, tidy, write_json


def rounded(c):
    if not c:
        return c
    if isinstance(c[0], (int, float)):
        return [round(c[0], 2), round(c[1], 2)]
    out = [r for r in map(rounded, c) if r]
    if out and isinstance(out[0][0], (int, float)):  # drop repeats created by rounding
        out = [p for i, p in enumerate(out) if i in (0, len(out) - 1) or p != out[i - 1]]
    return out


def layer(name, props=lambda p: {}, keep=lambda p: True):
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": props(f["properties"]),
         "geometry": {"type": f["geometry"]["type"], "coordinates": rounded(f["geometry"]["coordinates"])}}
        for f in natural_earth(name) if keep(f["properties"]) and rounded(f["geometry"]["coordinates"])]}


write_json("map/land.json", layer("ne_50m_land"))
write_json("map/lakes.json", layer("ne_50m_lakes"))
write_json("map/rivers.json", layer("ne_50m_rivers_lake_centerlines", lambda p: {"r": p["scalerank"]}))
write_json("map/borders.json", {"type": "FeatureCollection", "features":
    layer("ne_50m_admin_0_boundary_lines_land", lambda p: {"k": 0})["features"]
    + layer("ne_50m_admin_1_states_provinces_lines", lambda p: {"k": 1})["features"]})
write_json("map/places.json", layer(
    "ne_10m_populated_places_simple", lambda p: {"n": tidy(p["name"]), "r": p["scalerank"]},
    lambda p: p["scalerank"] <= 4))
