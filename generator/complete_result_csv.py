"""Complete the RL result CSV: keep every value it has, fill what is missing from the other files.

    python3 -I generator/complete_result_csv.py <project_root>

Input   data/rl/original/result_50m.csv                (the latest fixed CSV, 2026-12-07; kept unchanged)
Sources data/rl/original/speed_plan_50m.xlsx           (the model's run: time, train speed, drive/coast)
        data/rl/original/energy_per_50m_oct-2026.xlsx  (the real trip in NeTrainSim: time, speed, energy)
Output  data/rl/result_50m_completed.csv               (same 22 columns, same rows)
        data/rl/result_50m_completed.md                (what was filled, from where, and what is still open)

Column meaning (ML schema): time_s / speed_kmh / energy_kwh = the real trip; ref_time_s / ref_speed_kmh /
ref_energy_kwh / suggested_kmh / das_advice = the model. The real-trip rows are on the real trip's own 75.0 km
grid (s_m 0…74 950 m), the model rows on the 74.889 km RL track, so both match their source row by s_m.
Only the standard library is used.
"""
import csv
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(__file__))
import import_rl as I  # noqa: E402

STEP = 50


def fmt(x, d):
    return "" if x is None else f"{x:.{d}f}"


def main(root):
    src = os.path.join(root, "data", "rl", "original")
    rows = list(csv.DictReader(open(os.path.join(src, "result_50m.csv"))))
    cols = list(rows[0])
    sp = I.read_xlsx(os.path.join(src, "speed_plan_50m.xlsx"))
    model = {"up": I.plan_rows(sp["Forward"])[0], "down": I.plan_rows(sp["Return"])[0]}
    dx = I.read_xlsx(os.path.join(src, I.DRIVER_FILE))
    real = {"up": I.driver_rows(dx["Forward"])[0][:-1], "down": I.driver_rows(dx["Return"])[0][:-1]}
    M = {d: {round(p["d"]): p for p in v} for d, v in model.items()}
    R = {d: {round(p["d"]): p for p in v} for d, v in real.items()}

    # stops on the RL track (forward) from the up rows' leg labels, and the terminal
    up_rows = [r for r in rows if r["direction"] == "up" and r["leg"]]
    stops, legs, prev = [], [], None
    for r in up_rows:
        if r["leg"] != prev:
            stops.append(float(r["s_m"]))
            legs.append(r["leg"])
            prev = r["leg"]
    L = float(up_rows[-1]["s_m"]) + float(up_rows[-1]["dist_to_next_stop_m"])  # 74 889 m
    stops.append(L)
    elev = [(float(r["s_m"]), float(r["elevation_m"])) for r in up_rows]
    elev.append((L, elev[-1][1]))

    def elev_at(c):
        return I.interp(c, [e[0] for e in elev], [e[1] for e in elev])

    # down: the same stops seen from Xo'jakent; leg names count back (ST24-ST23, …)
    n_st = len(stops)
    dstops = [L - s for s in reversed(stops)]
    dlegs = [f"ST{n_st - i:02d}-ST{n_st - i - 1:02d}" for i in range(n_st - 1)]

    filled = Counter()
    changed = Counter()
    notes = []

    def put(r, c, v, why, change=False):
        if v == "" or r[c] == v:
            return
        (changed if change else filled)[(r["direction"], c, why)] += 1
        r[c] = v

    for r in rows:
        d, s = r["direction"], round(float(r["s_m"]))
        m, q = M[d].get(s), R[d].get(s)
        # model: ref_time_s is empty; the CSV's time_s holds the model's time (equal to the xlsx in every row)
        if m:
            if r["time_s"].strip() and abs(float(r["time_s"]) - m["t"]) <= 1.01 and not r["ref_time_s"].strip():
                put(r, "ref_time_s", fmt(m["t"], 0), "model time, moved from time_s (speed_plan_50m.xlsx)")
            elif not r["ref_time_s"].strip():
                put(r, "ref_time_s", fmt(m["t"], 0), "model time (speed_plan_50m.xlsx)")
            if not r["ref_speed_kmh"].strip() and m["v"] is not None:
                put(r, "ref_speed_kmh", fmt(m["v"], 2), "model train speed (speed_plan_50m.xlsx)")
            if not r["das_advice"].strip():
                adv = "COAST" if m["mode"] == "coast" else "ACCELERATE" if m["sug"] > (m["v"] or 0) + 1 else "CRUISE"
                put(r, "das_advice", adv, "from the model's drive/coast and target (speed_plan_50m.xlsx)")
        # real trip: time_s must be the real trip's; take it from the real-trip file on the same 50 m row
        if q:
            was_model = m is not None and r["time_s"].strip() and abs(float(r["time_s"]) - m["t"]) <= 1.01
            if not r["time_s"].strip():
                put(r, "time_s", fmt(q["t"], 0), "real-trip time (energy_per_50m_oct-2026.xlsx)")
            elif was_model:
                put(r, "time_s", fmt(q["t"], 0), "real-trip time replaces the model's (energy_per_50m_oct-2026.xlsx)", change=True)
            if not r["speed_kmh"].strip():
                put(r, "speed_kmh", fmt(q["v"], 2), "real-trip speed (energy_per_50m_oct-2026.xlsx)")
            if not r["energy_kwh"].strip():
                put(r, "energy_kwh", fmt(q["e"], 3), "real-trip energy (energy_per_50m_oct-2026.xlsx)")
        if not r["km"].strip():
            put(r, "km", f"{s / 1000:.2f}", "from s_m")
        # down: elevation / leg / distance to the next stop were copies of the up rows
        if d == "down" and s <= L:
            c = L - s
            put(r, "elevation_m", fmt(elev_at(c), 2), "down: elevation at this point, from the up rows", change=True)
            i = max(k for k in range(len(dstops) - 1) if dstops[k] <= s + 1e-6)
            put(r, "leg", dlegs[i], "down: its own leg, counted from Xo'jakent", change=True)
            put(r, "dist_to_next_stop_m", fmt(dstops[i + 1] - s, 0), "down: distance to its own next stop", change=True)
        # up: distance to the next stop must point at the end of the row's leg
        if d == "up" and r["leg"]:
            i = legs.index(r["leg"])
            want = stops[i + 1] - float(r["s_m"])
            if abs(float(r["dist_to_next_stop_m"]) - want) > 60:
                put(r, "dist_to_next_stop_m", fmt(want, 0), "up: pointed at another stop", change=True)

    out = os.path.join(root, "data", "rl", "result_50m_completed.csv")
    with open(out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)

    # totals and what is still open
    tot = {}
    for d in ("up", "down"):
        rr = [r for r in rows if r["direction"] == d]
        g = lambda k: [float(r[k]) for r in rr if r[k].strip()]  # noqa: E731
        tot[d] = {"energy": sum(g("energy_kwh")), "ref_energy": sum(g("ref_energy_kwh")),
                  "time": max(g("time_s")), "ref_time": max(g("ref_time_s")), "xlsx_real": sum(p["e"] for p in real[d]),
                  "empty": {k: sum(1 for r in rr if not r[k].strip()) for k in cols if any(not r[k].strip() for r in rr)}}
    md = ["# result_50m_completed.csv", "",
          "Made by `python3 -I generator/complete_result_csv.py .` from `data/rl/original/result_50m.csv` (the latest fixed CSV). "
          "Every value the CSV had is kept, except the ones listed under *Corrected*.", "",
          "| | up | down |", "|---|---|---|",
          f"| model energy (`ref_energy_kwh`) | {tot['up']['ref_energy']:.2f} kWh | {tot['down']['ref_energy']:.2f} kWh |",
          f"| model time (`ref_time_s`, last row) | {tot['up']['ref_time']:.0f} s | {tot['down']['ref_time']:.0f} s |",
          f"| real-trip energy (`energy_kwh`) | {tot['up']['energy']:.2f} kWh | {tot['down']['energy']:.2f} kWh |",
          f"| real-trip time (`time_s`, last row) | {tot['up']['time']:.0f} s | {tot['down']['time']:.0f} s |",
          f"| real-trip energy in energy_per_50m_oct-2026.xlsx | {tot['up']['xlsx_real']:.2f} kWh | {tot['down']['xlsx_real']:.2f} kWh |",
          "", "## Filled (the cell was empty)", ""]
    md += [f"- {d} `{c}`: {n} rows — {why}" for (d, c, why), n in sorted(filled.items())]
    md += ["", "## Corrected (the cell had a wrong value)", ""]
    md += [f"- {d} `{c}`: {n} rows — {why}" for (d, c, why), n in sorted(changed.items())]
    md += ["", "## Still open", "",
           f"- The real trip's `energy_kwh` (up {tot['up']['energy']:.1f}, down {tot['down']['energy']:.1f} kWh) is from another NeTrainSim "
           f"run than energy_per_50m_oct-2026.xlsx (up {tot['up']['xlsx_real']:.1f}, down {tot['down']['xlsx_real']:.1f} kWh), "
           "and `speed_kmh` matches neither exactly. `time_s` now comes from the xlsx run, so time and energy of the real trip "
           "are not from one run. A `time_s` from the same run as `energy_kwh` would close this.",
           "- The real trip is on its own 75.0 km grid and the model on the 74.889 km RL track: one `s_m` is not the same "
           "place for both (stations 300–400 m apart). Up rows 74 900 and 74 950 m are real-trip only.",
           "- `curve_radius_m` is kept as is: ~57 × the earlier values (e.g. 30 971 m instead of 540.5 m) and 0 on straight "
           "track; the curvature unit is unconfirmed.",
           f"- Empty cells left: up {tot['up']['empty']}, down {tot['down']['empty']}.", ""]
    with open(os.path.join(root, "data", "rl", "result_50m_completed.md"), "w") as f:
        f.write("\n".join(md))
    print("\n".join(md))


if __name__ == "__main__":
    main(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..")))
