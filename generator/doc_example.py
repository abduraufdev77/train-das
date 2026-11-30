"""Numbers for docs/calculations.html: the built-in planner worked through on one real leg, plus the driver-profile
table from the generated trips.

    python3 -I generator/doc_example.py <project_root>

Reads data/route/route.json, data/rolling_stock.json, data/schedule.csv and data/trips_index.csv, and writes
docs/calculations.html from docs/calculations.src.html (the /*DATA*/null placeholder is replaced by the numbers).
"""
import csv
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import das  # noqa: E402
from physics import Track, Train, load_specs  # noqa: E402

RUN, FROM, TO = "up_0746", "NRH", "QDR"  # Nurhayot -> Qodiriya: one limit change, enough slack to coast
STOCK, PAX, SEASON = "ER9E", 400, "autumn"


def kwh(j):
    return round(j / 3.6e6, 2)


def main(root):
    route = json.load(open(os.path.join(root, "data", "route", "route.json")))
    specs = load_specs(os.path.join(root, "data", "rolling_stock.json"))
    train = Train(specs[STOCK], PAX, SEASON)
    track = Track(route, "up", train.length)
    st = {s["id"]: s for s in track.stations}
    k0, k1 = track.idx(st[FROM]["s"]), track.idx(st[TO]["s"])
    sched = {r["station_id"]: r for r in csv.DictReader(open(os.path.join(root, "data", "schedule.csv"))) if r["run"] == RUN}
    T = float(sched[TO]["leg_sched_run_s"])

    best = das.plan(track, train, k0, k1, 0.0, T)
    E = das.braking_envelope(track, train, k0, k1, 3.0, train.b_plan)
    tmin, emin = das.min_time(track, train, k0, k1)
    km0 = track.km[k0]
    prof = []
    for j, k in enumerate(best["k"]):
        if (k - k0) % 5 and k != k1:  # every 50 m
            continue
        prof.append([round(abs(track.km[k] - km0), 3), round(best["v"][j] * 3.6, 1), best["mode"][j],
                     track.limit[k], round(E[k - k0] * 3.6, 1), round(track.grade[k], 1)])

    cands, vk = [], 20.0
    while vk / 3.6 <= max(E) + 1e-6:
        vc = vk / 3.6
        tn, en, _ = das.simulate(track, train, k0, k1, 0.0, E, vc, k1)
        c = {"vc": vk, "t_nocoast": round(tn, 1), "e_nocoast": kwh(en)}
        if tn <= T:
            lo, hi = k0, k1
            while hi - lo > 1:
                mid = (lo + hi) // 2
                tm, _, _ = das.simulate(track, train, k0, k1, 0.0, E, vc, mid, t_limit=T + 1e-6)
                if tm <= T:
                    hi = mid
                else:
                    lo = mid
            t, e, _ = das.simulate(track, train, k0, k1, 0.0, E, vc, hi)
            c.update({"coast_km": round(abs(track.km[hi] - km0), 2), "t": round(t, 1), "e": kwh(e)})
        cands.append(c)
        vk += 2.0

    sens = []
    for dT in (-60, -30, 0, 30, 60, 120):
        Tx = T + dT
        if Tx < tmin:
            continue
        p = das.plan(track, train, k0, k1, 0.0, Tx)
        sens.append({"T": Tx, "vc": round(p["vc_kmh"]), "coast_km": round(abs(track.km[p["coast_index"]] - km0), 2),
                     "e": kwh(p["energy_J"]), "feasible": p["feasible"]})

    drivers = {}
    for r in csv.DictReader(open(os.path.join(root, "data", "trips_index.csv"))):
        if r["service"] != "regular":
            continue
        d = drivers.setdefault(r["driver_profile"], {}).setdefault(r["direction"], [])
        d.append(float(r["saving_potential_pct"]))
    drivers = {k: {dr: [round(min(v)), round(max(v))] for dr, v in dd.items()} for k, dd in drivers.items()}

    leg = {
        "from": st[FROM]["name"], "to": st[TO]["name"], "dist_km": round(abs(track.km[k1] - km0), 2),
        "mass_t": round(train.mass_t), "T": T,
        "fast": {"t": round(tmin, 1), "e": kwh(emin)},
        "best": {"vc": round(best["vc_kmh"]), "coast_km": round(abs(track.km[best["coast_index"]] - km0), 2),
                 "t": round(best["time_s"], 1), "e": kwh(best["energy_J"])},
        "sens": sens, "prof": prof, "cands": cands, "drivers": drivers,
    }
    src = open(os.path.join(root, "docs", "calculations.src.html")).read()
    assert "/*DATA*/null" in src
    open(os.path.join(root, "docs", "calculations.html"), "w").write(
        src.replace("/*DATA*/null", json.dumps(leg, ensure_ascii=False, separators=(",", ":"))))
    print(json.dumps({k: leg[k] for k in ("from", "to", "dist_km", "mass_t", "T", "fast", "best", "sens", "drivers")}, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1])
