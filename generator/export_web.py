"""Export the static inputs the web simulator needs into web/public/data/.

    python3 -I generator/export_web.py <project_root>

route.json / route.geojson / rolling_stock.json are copied as they are.
timetable_default.json is the starting timetable the admin can edit in Settings:
  * all runs = data/schedule.csv (tashtrans 11.2026 times at timing points, smoothed in between, regular and
    express), rounded to whole minutes like a public timetable.
"""
import csv
import json
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def round_min(hms):
    h, m, s = (int(x) for x in hms.split(":"))
    t = h * 3600 + m * 60 + s
    t = int((t + 30) // 60) * 60
    return f"{t // 3600 % 24:02d}:{t % 3600 // 60:02d}"


def main(root):
    out = os.path.join(root, "web", "public", "data")
    os.makedirs(out, exist_ok=True)
    for f in ("route/route.json", "route/route.geojson", "rolling_stock.json"):
        shutil.copy(os.path.join(root, "data", f), os.path.join(out, os.path.basename(f)))

    route = json.load(open(os.path.join(root, "data", "route", "route.json")))
    st_rows = list(csv.DictReader(open(os.path.join(root, "data", "route", "stations.csv"))))
    stations = [{"id": r["station_id"], "name": r["name_uz"], "name_ru": r["name_ru"], "kind": r["kind"],
                 "km": float(r["km"]), "dwell_s": int(r["planned_dwell_s"]), "express": r["express_stop"] == "1"}
                for r in st_rows if r["in_scope"] == "1"]

    runs = {}
    for r in csv.DictReader(open(os.path.join(root, "data", "schedule.csv"))):
        run = runs.setdefault(r["run"], {"id": r["run"], "direction": r["run"].split("_")[0], "service": r["service"], "times": {}})
        t = r["dep"] or r["arr"]
        run["times"][r["station_id"]] = round_min(t)

    # version 2: 11.2026 timetable on the RL distances (the web app drops an admin-edited timetable of another version)
    json.dump({"version": 2, "source": "tashtrans.uz 11.2026, regular + express (smoothed between timing points)",
               "stations": stations, "runs": list(runs.values())},
              open(os.path.join(out, "timetable_default.json"), "w"), ensure_ascii=False, indent=1)
    print(f"exported {len(stations)} stations, {len(runs)} runs -> {out}")


if __name__ == "__main__":
    main(sys.argv[1])
