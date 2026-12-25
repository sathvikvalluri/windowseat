"""Measure how real flights differ from the great-circle model."""
import json
import sys
from collections import defaultdict

import numpy as np

from common import OUT
from flights import dist, load_flights, cross_track

pos = {a[0]: (a[5], a[6]) for a in json.loads((OUT / "airports.json").read_text())["airports"]}
flights = [f for day in sys.argv[1:] for f in load_flights(day)]
print(len(flights), "flights,", len({f[:2] for f in flights}), "directed pairs")
rows = []
prof = defaultdict(list)
for a, b, t, lat, lon, alt in flights:
    f, x, D = cross_track(lat, lon, pos[a], pos[b])
    if D < 150:
        continue
    flown = dist(lat[:-1], lon[:-1], lat[1:], lon[1:]).sum()
    if flown > 1.6 * D:
        continue
    fr = np.linspace(0.05, 0.95, 19)
    o = np.argsort(f)
    rows.append((D, t[-1], flown / D, alt.max(), *np.interp(fr, f[o], x[o])))
    s = np.r_[0, np.cumsum(dist(lat[:-1], lon[:-1], lat[1:], lon[1:]))]
    if D > 900:
        prof["climb"].append(s[np.argmax(alt > 0.95 * alt.max())])
        last = len(alt) - 1 - np.argmax(alt[::-1] > 0.95 * alt.max())
        prof["descent"].append(s[-1] - s[last])
r = np.array(rows)
print("climb/descent km median", {k: round(float(np.median(v))) for k, v in prof.items()})
for lo, hi in ((150, 400), (400, 800), (800, 1500), (1500, 2500), (2500, 4500)):
    q = r[(r[:, 0] >= lo) & (r[:, 0] < hi)]
    if not len(q):
        continue
    x = np.sqrt((q[:, 4:] ** 2).mean(0))
    p68 = np.percentile(np.abs(q[:, 4:]), 68, axis=0)
    print(f"{lo}-{hi} km n={len(q)} hours={np.median(q[:,1])/3600:.2f} kmh={np.median(q[:,0]/q[:,1])*3600:.0f} flown/D={np.median(q[:,2]):.3f} maxalt={np.median(q[:,3]):.0f}")
    print("   p68 |xtk| km by fraction .05...95:", " ".join(f"{v:.0f}" for v in p68[::2]), " rms mid", round(x[9]))
