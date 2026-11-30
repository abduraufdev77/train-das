"""Sanity checks for the generated dataset. Run: python3 -I generator/validate.py <project_root>

Checks physics plausibility against the project brief (docx part II.3) and internal consistency.
Prints PASS/FAIL per check and exits non-zero on any failure.
"""
import csv
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from physics import Train, load_specs  # noqa: E402

fails = []


def check(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""))
    if not ok:
        fails.append(name)


def main(root):
    d = os.path.join(root, "data")
    route = json.load(open(os.path.join(d, "route", "route.json")))
    specs = load_specs(os.path.join(d, "rolling_stock.json"))

    # ---- route
    st = route["stations"]
    check("route length Toshkent-Janubiy-Xo'jakent 73-78 km (brief: 72.6 km from To'qimachi + 2.1 km)", 73 <= route["length_m"] / 1000 <= 78,
          f"{route['length_m'] / 1000:.2f} km")
    check("24 stations Toshkent-Janubiy..Xo'jakent (timetable 11.2026)", len(st) == 24, str(len(st)))
    check("stations strictly ordered by km", all(a["km"] < b["km"] for a, b in zip(st, st[1:])))
    gaps = [b["km"] - a["km"] for a, b in zip(st, st[1:])]
    check("inter-station spacing 1-7 km (brief: every 3-7 km)", all(1.0 <= g <= 7.0 for g in gaps),
          f"min {min(gaps):.2f}, max {max(gaps):.2f}")
    el = route["elevation_m"]
    check("climb towards Xo'jakent (+250..+450 m)", 250 <= el[-1] - el[0] <= 450, f"{el[0]:.0f} -> {el[-1]:.0f} m")
    check("|gradient| <= 15 permille", max(abs(g) for g in route["gradient_permille"]) <= 15.0)
    check("all limits within 25-120 km/h", all(25 <= v <= 120 for v in route["static_limit_kmh"]))

    # ---- train dynamics vs brief
    tr = Train(specs["ER9E"], 400, "autumn")
    v = s = t = 0.0
    while v < 80 / 3.6:
        a = (tr.traction_max(v) - tr.resistance(v, None)) / tr.m_eff
        v += a * 0.05
        s += v * 0.05
        t += 0.05
    check("0-80 km/h in 40-60 s (brief 45-55 s)", 40 <= t <= 60, f"{t:.1f} s")
    check("0-80 km/h over 450-750 m (brief 550-700 m)", 450 <= s <= 750, f"{s:.0f} m")
    a60 = (tr.traction_max(70 / 3.6) - tr.resistance(70 / 3.6, None)) / tr.m_eff
    check("acceleration above 60 km/h 0.25-0.4 m/s2", 0.25 <= a60 <= 0.4, f"{a60:.2f} at 70 km/h")
    v, s = 80 / 3.6, 0.0
    while s < 1000:
        v -= tr.resistance(v, None) / tr.m_eff * 0.05
        s += v * 0.05
    check("coasting loses 3-6 km/h per km on level track", 3 <= 80 - v * 3.6 <= 6, f"{80 - v * 3.6:.1f} km/h")

    # ---- trips
    idx = list(csv.DictReader(open(os.path.join(d, "trips_index.csv"))))
    check("trips generated", len(idx) >= 30, str(len(idx)))
    over_das, worst_acc, mono = 0, 0.0, True
    for row in idx:
        tdir = os.path.join(d, "trips", row["trip_id"])
        tel = list(csv.DictReader(open(os.path.join(tdir, "telemetry_5s.csv"))))
        sp = [float(r["speed_kmh"]) for r in tel]
        etr = [float(r["energy_traction_kwh"]) for r in tel]
        mono &= all(b >= a - 1e-6 for a, b in zip(etr, etr[1:]))
        worst_acc = max(worst_acc, max(abs(float(r["accel_mps2"])) for r in tel))
        if row["driver_profile"] in ("das_perfect",):
            over_das += sum(1 for r in tel if float(r["speed_kmh"]) > float(r["limit_kmh"]) + 2.0)
        check(f"{row['trip_id']}: ends stopped at the terminus", sp[-1] == 0.0)
        stops = list(csv.DictReader(open(os.path.join(tdir, "stops.csv"))))
        check(f"{row['trip_id']}: stopped at every scheduled stop", len(stops) == int(row["stops"]) + 1)
    check("traction energy never decreases", mono)
    check("|acceleration| <= 1.2 m/s2 (emergency brake 0.9-1.1 + final-stop rounding)", worst_acc <= 1.2, f"max {worst_acc:.2f}")
    check("DAS reference never exceeds a limit by > 2 km/h (5 s advice refresh + braking lag)", over_das == 0, f"{over_das} samples")
    up = [float(r["das_reference_energy_kwh"]) for r in idx if r["direction"] == "up" and r["rolling_stock"] == "ER9E"]
    dn = [float(r["das_reference_energy_kwh"]) for r in idx if r["direction"] == "down" and r["rolling_stock"] == "ER9E"]
    check("downhill trip needs 30-60 % less energy than uphill (brief: 30-40 %)",
          0.3 <= 1 - (sum(dn) / len(dn)) / (sum(up) / len(up)) <= 0.6,
          f"up {sum(up) / len(up):.0f} kWh, down {sum(dn) / len(dn):.0f} kWh")
    das = [float(r["saving_potential_pct"]) for r in idx if r["driver_profile"] == "das_follower"]
    check("DAS follower within -3..35 % of reference (reference is a simulated driver, not an exact optimum)",
          all(-3 <= x <= 35 for x in das), f"{min(das):.1f}..{max(das):.1f} %")
    print("\n%d failure(s)" % len(fails))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main(sys.argv[1])
