"""Writes src/data/line.json: the line every 100 m (lat, lon, km) and the stations,
from the web app's route.json. Run again when route.json changes:

    python3 scripts/make-line.py
"""
import json
from pathlib import Path

here = Path(__file__).resolve().parent
route = json.loads((here.parent.parent / "web/public/data/route.json").read_text())
step = max(1, round(100 / route["step_m"]))
idx = list(range(0, len(route["lat"]), step))
if idx[-1] != len(route["lat"]) - 1:
    idx.append(len(route["lat"]) - 1)
out = {
    "length_km": round(route["length_m"] / 1000, 3),
    "km": [round(route["km"][i], 2) for i in idx],
    "lat": [round(route["lat"][i], 5) for i in idx],
    "lon": [round(route["lon"][i], 5) for i in idx],
    "stations": [{"id": s["id"], "name": s["name"], "km": round(s["km"], 3), "lat": s["lat"], "lon": s["lon"]}
                 for s in route["stations"]],
}
(here.parent / "src/data/line.json").write_text(json.dumps(out, separators=(",", ":")))
print(len(idx), "points,", len(out["stations"]), "stations")
