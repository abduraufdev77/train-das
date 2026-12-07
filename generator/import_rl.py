"""Import the RL model's speed plan (ERL, PPO on NeTrainSim) into the simulator.

    python3 -I generator/import_rl.py <project_root>

Inputs  (kept unchanged in data/rl/original/):
  speed_plan_50m.xlsx  sheets Forward / Return, one row per 50 m of the RL track:
                       time (Excel day fraction), distance, speed limit, model's chosen speed,
                       energy spent in the 50 m step, train speed, drive/coast, grade %, curvature %
  result_50m.csv       THE SOURCE: the RL model's output in the ML schema (not training data). The advised
                       speed shown in the simulator is its suggested_kmh, unchanged (held per 50 m row).
  speed_plan_50m.xlsx  optional: adds the model's drive/coast flag and the RL train's own speed
  energy_per_50m_oct-2026.xlsx  optional: the NeTrainSim driver, i.e. the real trip's recorded speeds run
                       through NeTrainSim (sheets Forward / Return, 50 m rows on the 75.0 km oct-2026 track);
                       aligned with our stations by its speed dips, added as driver_* columns

Outputs:
  data/rl/rl_plan_50m.csv          the plan on OUR track: 50 m grid in each direction's own distance
  web/public/data/rl_plan.json     the same arrays for the web simulator
  data/rl/health_report.md         what was checked and what is wrong in the inputs

Since v3 our route is built on the RL distances (generator/build_route.py), so the mapping between matched
stations is the identity; it is kept so that a future RL export on another track still lines up.
Only the standard library is used (the xlsx is read as zipped XML).
"""
import csv
import json
import math
import os
import re
import statistics as st
import sys
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
STEP = 50


# ------------------------------------------------------------------ xlsx (stdlib)
def read_xlsx(path):
    def col(ref):
        n = 0
        for ch in re.match(r"[A-Z]+", ref).group():
            n = n * 26 + ord(ch) - 64
        return n - 1

    z = zipfile.ZipFile(path)
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS):
            shared.append("".join(t.text or "" for t in si.iter("{%s}t" % NS["m"])))
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    sheets = {}
    for sh in wb.find("m:sheets", NS):
        tgt = rels[sh.get("{%s}id" % RNS)].lstrip("/")
        tgt = tgt if tgt.startswith("xl/") else "xl/" + tgt
        rows = []
        for r in ET.fromstring(z.read(tgt)).iter("{%s}row" % NS["m"]):
            vals = {}
            for c in r.findall("m:c", NS):
                t, v = c.get("t"), c.find("m:v", NS)
                if t == "s" and v is not None:
                    x = shared[int(v.text)]
                elif t == "inlineStr":
                    x = "".join(tt.text or "" for tt in c.iter("{%s}t" % NS["m"]))
                else:
                    x = v.text if v is not None else ""
                vals[col(c.get("r"))] = x
            if vals:
                rows.append([vals.get(i, "") for i in range(max(vals) + 1)])
        head = rows[0]
        sheets[sh.get("name")] = [dict(zip(head, r)) for r in rows[1:]]
    return sheets


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def plan_rows(rows):
    """Typed rows of one xlsx sheet (the trailing 'Total' row is dropped and returned separately)."""
    out, total = [], None
    for r in rows:
        if str(r.get("Time (h:mm:ss)", "")).strip().lower() == "total":
            total = num(r.get("Energy spent (kWh)"))
            continue
        out.append({
            "d": num(r["Distance (m)"]), "t": num(r["Time (h:mm:ss)"]) * 86400.0,
            "limit": num(r["Speed limit (km/h)"]), "sug": num(r["Model's chosen speed (km/h)"]),
            "e": num(r["Energy spent (kWh)"]), "v": num(r["Train speed (km/h)"]),
            "mode": r["Drive / coast"].strip().lower(), "grade": num(r["Grade (%)"]) * 10.0,
            "curv": num(r["Curvature (%)"]),
        })
    return out, total


# ------------------------------------------------------------------ station matching + mapping
def rl_stops(csv_rows):
    """Stop positions on the RL track (forward): where the up rows' leg label changes, plus the terminal.
    (dist_to_next_stop_m disagrees with the leg labels on the first legs, see the health report; the labels
    agree with where the RL train slows down, so they are used.)"""
    up = [r for r in csv_rows if r["direction"] == "up"]
    stops, prev = [], None
    for r in up:
        if r["leg"] != prev:
            stops.append(float(r["s_m"]))
            prev = r["leg"]
    last = up[-1]
    stops.append(float(last["s_m"]) + float(last["dist_to_next_stop_m"]))
    return stops


def match_stations(rl, ours):
    """Pairs (rl_pos, our_chainage). If the RL track has fewer stops, drop the our-station set that fits best."""
    best = None
    drop = len(ours) - len(rl)
    if drop < 0:
        raise SystemExit(f"RL has more stops ({len(rl)}) than our route ({len(ours)})")
    cands = [()] if drop == 0 else [(i,) for i in range(1, len(ours) - 1)] if drop == 1 else None
    if cands is None:
        raise SystemExit("more than one station differs; match by hand")
    for skip in cands:
        o = [x for i, x in enumerate(ours) if i not in skip]
        # residual after a straight-line fit rl ≈ a·our
        a = sum(p * q for p, q in zip(o, rl)) / sum(q * q for q in o)
        res = math.sqrt(sum((p - a * q) ** 2 for p, q in zip(rl, o)) / len(o))
        if best is None or res < best[0]:
            best = (res, skip, o)
    return best


def interp(x, xs, ys):
    if x <= xs[0]:
        return ys[0] + (x - xs[0]) * (ys[1] - ys[0]) / (xs[1] - xs[0])
    for i in range(1, len(xs)):
        if x <= xs[i]:
            return ys[i - 1] + (x - xs[i - 1]) * (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1])
    return ys[-1] + (x - xs[-1]) * (ys[-1] - ys[-2]) / (xs[-1] - xs[-2])


def sample(rows, d, key):
    """Linear interpolation of a plan column at RL distance d (clamped to the plan)."""
    ds = [r["d"] for r in rows]
    if d <= ds[0]:
        return rows[0][key]
    if d >= ds[-1]:
        return rows[-1][key]
    i = min(len(ds) - 1, int(d // STEP) + 1)
    while ds[i] < d:
        i += 1
    while ds[i - 1] > d:
        i -= 1
    a, b = rows[i - 1], rows[i]
    w = (d - a["d"]) / (b["d"] - a["d"])
    return a[key] + w * (b[key] - a[key])


def held(rows, d):
    """The model row in force at RL distance d: the last row at or before d (the model's value is not interpolated)."""
    i = max(0, min(len(rows) - 1, int(math.floor(d / STEP + 1e-9))))
    while i > 0 and rows[i]["d"] > d + 1e-6:
        i -= 1
    return rows[i]


def nearest(rows, d, key):
    i = max(0, min(len(rows) - 1, int(round(d / STEP))))
    return rows[i][key]


# ------------------------------------------------------------------ NeTrainSim driver (real trip)
DRIVER_FILE = "energy_per_50m_oct-2026.xlsx"
DRIVER_E_COL = "Energy consumption without regenerative braking if train moves with this speed (kWh)"


def driver_rows(rows):
    """One sheet of the driver xlsx: 50 m rows on the oct-2026 track (own travel distance) + the 'Total' row."""
    out, total = [], None
    for r in rows:
        if str(r.get("Simulation time (s)", "")).strip().lower() == "total":
            total = num(r.get(DRIVER_E_COL))
            continue
        out.append({"d": num(r["Distance (m)"]), "t": num(r["Simulation time (s)"]),
                    "v": num(r["Speed (km/h)"]), "e": num(r[DRIVER_E_COL])})
    # running energy at each row start; one extra point closes the last 50 m cell
    cum = 0.0
    for x in out:
        x["ecum"] = cum
        cum += x["e"]
    last = out[-1]
    out.append({"d": last["d"] + STEP, "t": last["t"] + STEP / max(last["v"] / 3.6, 0.5),
                "v": last["v"], "e": 0.0, "ecum": cum})
    return out, total


def driver_stops(rows, ours_s, L):
    """The driver track is ~75 km and its stations sit a few hundred metres from ours. The recorded speed dips at
    every stop, so each of our stops is matched to the slowest driver row within 700 m of its length-scaled position."""
    Ld = rows[-1]["d"]
    dips = []
    for p in ours_s[1:-1]:
        q = p * Ld / L
        cand = [x for x in rows if abs(x["d"] - q) <= 700]
        dips.append(min(cand, key=lambda x: x["v"])["d"])
    return [0.0] + dips + [Ld]


# ------------------------------------------------------------------ health checks
def check_plan(name, rows, total):
    out = []
    ok = lambda c, txt: out.append(("OK " if c else "BAD") + " " + txt)  # noqa: E731
    ds = Counter(round(b["d"] - a["d"], 3) for a, b in zip(rows, rows[1:]))
    ok(len(ds) == 1 and STEP in ds, f"{name}: {len(rows)} rows, distance every 50 m (0 … {rows[-1]['d']:.0f} m)")
    ok(all(b["t"] >= a["t"] for a, b in zip(rows, rows[1:])), f"{name}: time never goes back (total {rows[-1]['t']:.0f} s = {rows[-1]['t'] / 60:.1f} min)")
    miss = sum(1 for r in rows for k in ("t", "limit", "sug", "e", "v", "grade", "curv") if r[k] is None)
    ok(miss == 0, f"{name}: no empty or non-numeric cells ({miss} found)")
    ok(set(r["mode"] for r in rows) <= {"drive", "coast"}, f"{name}: Drive / coast holds only drive/coast "
       f"({sum(r['mode'] == 'drive' for r in rows)} drive, {sum(r['mode'] == 'coast' for r in rows)} coast)")
    over_v = sum(r["v"] > r["limit"] + 0.5 for r in rows)
    over_s = sum(r["sug"] > r["limit"] + 0.5 for r in rows)
    ok(over_v == 0 and over_s == 0, f"{name}: train speed and chosen speed stay under the limit ({over_v} / {over_s} over)")
    neg = sum(r["e"] < 0 for r in rows)
    ok(neg == 0, f"{name}: step energy is never negative ({neg} negative; ER9E has no regenerative braking)")
    s = sum(r["e"] for r in rows)
    ok(total is None or abs(s - total) < 0.01, f"{name}: step energies add up to the Total row ({s:.1f} vs {total})")
    ratios = []
    for a, b in zip(rows, rows[1:]):
        v = (a["v"] + b["v"]) / 2 / 3.6
        if v > 1:
            ratios.append((b["t"] - a["t"]) * v / STEP)
    med = st.median(ratios)
    ok(0.9 < med < 1.1, f"{name}: time steps agree with the train speed (median Δt·v/50 m = {med:.3f})")
    return out


def check_result_csv(rows, sheets, extra=(), drv_totals=None):
    """result_50m.csv is the RL model's OUTPUT written in the ML schema (it is not training data).
    Part 1 checks the model's own columns against the xlsx; part 2 the other columns around them."""
    out = []
    ok = lambda c, txt: out.append(("OK " if c else "BAD") + " " + txt)  # noqa: E731
    by = defaultdict(list)
    for r in rows:
        by[r["direction"]].append(r)
    up, dn = by["up"], by["down"]
    out.append(f"INFO {len(rows)} model rows, trips {', '.join(sorted(set(r['trip_id'] for r in rows)))}; "
               f"{len(rows[0])} columns, the same as data/ml_training_50m.csv")
    if extra:
        out.append(f"INFO {len(extra)} more rows have no model values (" +
                   ", ".join(f"{r['direction']} {r['s_m']} m" for r in extra) + "): past the model's last row, skipped")
    out.append("")
    out.append("**Model output columns** (what the simulator relies on):")
    for c, k, tol in [("suggested_kmh", "sug", 0.051), ("time_s", "t", 1.01), ("ref_energy_kwh", "e", 0.0011),
                      ("gradient_permille", "grade", 0.011)]:
        diff = {d: sum(abs(float(r[c]) - p[k]) > tol for r, p in zip(by[d], sheets[d])) for d in ("up", "down")}
        ok(not any(diff.values()), f"{c} equals the xlsx in both directions (differs in {diff['up']} up / {diff['down']} down rows)")
    re_ = [float(r["ref_energy_kwh"]) for r in up]
    out.append(f"NOTE ref_energy_kwh holds the model's energy per 50 m step (sum {sum(re_):.2f} kWh up, "
               f"{sum(float(r['ref_energy_kwh']) for r in dn):.2f} kWh down), not a running total")
    # limits: up as in the xlsx; down should be the up zones seen from the other end of the 74.889 km track
    up_lim = sheets["up"]
    L = float(up[-1]["s_m"]) + float(up[-1]["dist_to_next_stop_m"])   # the RL terminal, 74 889 m
    def mirror(sd):
        c = L - (sd + STEP / 2)
        return held(up_lim, c)["limit"]
    diff_up = sum(abs(float(r["limit_kmh"]) - p["limit"]) > 0.05 for r, p in zip(up, sheets["up"]))
    ok(diff_up == 0, f"limit_kmh (up) equals the xlsx ({diff_up} rows differ)")
    csv_m = sum(abs(float(r["limit_kmh"]) - mirror(float(r["s_m"]))) > 0.05 for r in dn)
    xl_m = sum(abs(p["limit"] - mirror(p["d"])) > 0.05 for p in sheets["down"])
    xl_c = sum(abs(float(r["limit_kmh"]) - p["limit"]) > 0.05 for r, p in zip(dn, sheets["down"]))
    ok(csv_m <= xl_m, f"limit_kmh (down) is the up zones mirrored: {csv_m} rows off the mirror (the xlsx Return sheet: {xl_m}); "
       f"it differs from the xlsx in {xl_c} rows, the zone ends 100 m apart")
    out.append("")
    out.append("**Other columns** (not used by the simulator):")
    for c in ("das_advice", "ref_speed_kmh", "ref_time_s"):
        ok(any(r[c] for r in rows), f"{c} is filled ({'empty in every row' if not any(r[c] for r in rows) else 'ok'})")
    for c in ("speed_kmh", "energy_kwh", "elevation_m", "leg", "dist_to_next_stop_m"):
        same = sum(a[c] == b[c] for a, b in zip(up, dn))
        ok(same < len(dn) * 0.5, f"down rows have their own {c} ({same} of {len(dn)} rows are a copy of the up rows)")
    for d, rr in (("up", up + [r for r in extra if r["direction"] == "up"]), ("down", dn + [r for r in extra if r["direction"] == "down"])):
        e = [num(r["energy_kwh"]) for r in rr]
        miss = sum(x is None for x in e)
        e = [x for x in e if x is not None]
        ref = f"; energy_per_50m_oct-2026.xlsx says {drv_totals[d]:.1f} kWh" if drv_totals else ""
        ok(min(e) >= 0 and miss == 0, f"energy_kwh ({d}) per 50 m: sum {sum(e):.1f} kWh, {sum(x < 0 for x in e)} negative, "
           f"{miss} empty{ref}")
    out.append("NOTE speed_kmh / energy_kwh are a NeTrainSim driver run on its own 75 km grid, not the model's; "
               "the simulator takes the real trip from energy_per_50m_oct-2026.xlsx, which also has the time")
    z = sum(r["curve_radius_m"] in ("0", "0.0") for r in rows)
    ok(z == 0, f"straight track is empty in curve_radius_m ({z} rows say radius 0 m)")
    big = sum(1 for r in rows if num(r["curve_radius_m"]) and num(r["curve_radius_m"]) > 20000)
    out.append(f"NOTE curve_radius_m ({big} rows above 20 km): the curvature unit is unconfirmed in ERL too")
    m = set(r["train_mass_t"] for r in rows)
    out.append(f"NOTE train_mass_t = {', '.join(sorted(m))} t (our ER9E with 400 passengers ≈ 311 t; ERL README says 373 t)")
    return out


# ------------------------------------------------------------------ main
def main(root):
    src = os.path.join(root, "data", "rl", "original")
    sheets_raw = read_xlsx(os.path.join(src, "speed_plan_50m.xlsx"))
    fwd, fwd_total = plan_rows(sheets_raw["Forward"])
    ret, ret_total = plan_rows(sheets_raw["Return"])
    all_rows = list(csv.DictReader(open(os.path.join(src, "result_50m.csv"))))
    # rows past the model's run carry no model values (the 2026-12 file has two such up rows at 74.90 and 74.95 km)
    res_rows = [r for r in all_rows if r["suggested_kmh"].strip()]
    extra_rows = [r for r in all_rows if not r["suggested_kmh"].strip()]

    route = json.load(open(os.path.join(root, "web", "public", "data", "route.json")))
    L = route["length_m"]
    stations = sorted(route["stations"], key=lambda s: s["km"])
    ours = [s["km"] * 1000 for s in stations]
    rl = rl_stops(res_rows)
    res, skip, ours_m = match_stations(rl, ours)
    pairs = list(zip(rl, ours_m))
    rl_len = rl[-1]
    skipped = [stations[i]["id"] for i in skip]

    # our chainage → RL forward position (inverse map) and back
    to_rl = lambda c: interp(c, [p[1] for p in pairs], [p[0] for p in pairs])  # noqa: E731

    grid = list(range(0, int(L) + 1, STEP))
    if grid[-1] != L:
        grid.append(L)
    # The model output (result_50m.csv) is the source. Rows per direction in the model's own distance
    # (down: from Xo'jakent). The xlsx, when given, adds drive/coast and the RL train speed for the same rows.
    by_dir = defaultdict(list)
    for r in res_rows:
        by_dir[r["direction"]].append(r)
    xl = {"up": fwd, "down": ret}
    plans = {}
    for direction in ("up", "down"):
        rows = sorted(by_dir[direction], key=lambda r: float(r["s_m"]))
        xrows = {round(x["d"]): x for x in xl.get(direction, [])}
        # a row's energy is spent over its own 50 m step [d, d + 50) (the d = 0 row starts from standstill at t = 0),
        # so the running total at a row's start excludes that row; a closing point at the RL terminal holds the total
        plan, cum = [], 0.0
        for r in rows:
            d = float(r["s_m"])
            x = xrows.get(round(d))
            plan.append({"d": d, "sug": float(r["suggested_kmh"]), "t": float(r["time_s"]), "ecum": cum,
                         "limit": float(r["limit_kmh"]), "mode": x["mode"] if x else "drive", "v": x["v"] if x else None})
            cum += float(r["ref_energy_kwh"])
        last = plan[-1]
        if rl_len > last["d"]:
            v_end = max((last["v"] or last["sug"]) / 3.6, 0.5)
            plan.append({**last, "d": rl_len, "t": last["t"] + (rl_len - last["d"]) / v_end, "ecum": cum})
        else:
            last["ecum"] = cum
        plans[direction] = plan

    out_web = {"source": "ERL RL model output (result_50m.csv suggested_kmh; drive/coast from speed_plan_50m.xlsx), mapped onto our track",
               "step_m": STEP, "rl_track_m": rl_len, "stations_matched": len(pairs), "stations_not_in_rl": skipped,
               "rl_totals": {d: {"time_s": plans[d][-1]["t"],
                                 "energy_kwh": round(sum(float(r["ref_energy_kwh"]) for r in by_dir[d]), 2)} for d in plans}}
    # NeTrainSim driver: the real trip's recorded speeds run through NeTrainSim (optional input)
    drv_path = os.path.join(src, DRIVER_FILE)
    drv = {}
    if os.path.exists(drv_path):
        dsh = read_xlsx(drv_path)
        for direction, sheet in (("up", "Forward"), ("down", "Return")):
            rows, total = driver_rows(dsh[sheet])
            ours_s = [0.0] + (ours[1:-1] if direction == "up" else [L - x for x in reversed(ours[1:-1])]) + [L]
            drv[direction] = {"rows": rows, "total": total, "ours_s": ours_s, "stops": driver_stops(rows, ours_s, L)}
        out_web["driver_source"] = ("NeTrainSim driver: the real train's recorded speeds (oct-2026 trip, no stops) "
                                    "run through NeTrainSim; energy per 50 m without regenerative braking")
        out_web["driver_totals"] = {d: {"time_s": round(x["rows"][-1]["t"], 1), "energy_kwh": round(x["total"], 2),
                                        "track_m": x["rows"][-1]["d"]} for d, x in drv.items()}

    rows_out = []
    for direction, plan in plans.items():
        sug, vrl, coast, trl, erl, lim = [], [], [], [], [], []
        dv, dt, de = [], [], []
        dx = drv.get(direction)
        for s in grid:
            chain = s if direction == "up" else L - s
            p = to_rl(chain)
            d = p if direction == "up" else rl_len - p
            # the model row is chosen at the middle of the 50 m cell [s, s + 50): the simulator holds this value over
            # the whole cell, and our track ends may sit a metre off the RL stops (down: our s = 0 is 1 m before
            # Xo'jakent), so taking it at the cell start would pick the previous row
            sm = min(s + STEP / 2, L)
            pm = to_rl(sm if direction == "up" else L - sm)
            row = held(plan, pm if direction == "up" else rl_len - pm)
            sug.append(row["sug"])                     # the model's output as it is, no smoothing or caps
            vrl.append(None if row["v"] is None else round(sample(plan, d, "v"), 1))
            coast.append(1 if row["mode"] == "coast" else 0)
            trl.append(round(sample(plan, d, "t"), 1))
            erl.append(round(sample(plan, d, "ecum"), 3))
            lim.append(row["limit"])
            out_row = {"direction": direction, "s_m": s, "chainage_km": round(chain / 1000, 3), "rl_pos_m": round(d, 1),
                       "suggested_kmh": sug[-1], "rl_mode": "coast" if coast[-1] else "drive", "rl_speed_kmh": vrl[-1],
                       "rl_limit_kmh": lim[-1], "rl_time_s": trl[-1], "rl_energy_kwh": erl[-1]}
            if dx:
                q = interp(s, dx["ours_s"], dx["stops"])   # our distance → driver distance, station to station
                dv.append(round(sample(dx["rows"], q, "v"), 1))
                dt.append(round(sample(dx["rows"], q, "t"), 1))
                de.append(round(sample(dx["rows"], q, "ecum"), 3))
                out_row.update({"driver_speed_kmh": dv[-1], "driver_time_s": dt[-1], "driver_energy_kwh": de[-1]})
            rows_out.append(out_row)
        out_web[direction] = {"sug": sug, "v": vrl, "coast": coast, "t": trl, "e": erl, "limit": lim}
        if dx:
            out_web[direction]["driver"] = {"v": dv, "t": dt, "e": de}

    os.makedirs(os.path.join(root, "data", "rl"), exist_ok=True)
    with open(os.path.join(root, "data", "rl", "rl_plan_50m.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows_out[0]))
        w.writeheader()
        w.writerows(rows_out)
    with open(os.path.join(root, "web", "public", "data", "rl_plan.json"), "w") as f:
        json.dump(out_web, f, separators=(",", ":"))

    # ---- health report
    lines = ["# RL data health check", "",
             "Inputs: `data/rl/original/speed_plan_50m.xlsx` (RL speed plan) and `data/rl/original/result_50m.csv` (the RL model's output in the ML schema; it is not used for training).",
             "Re-run: `python3 -I generator/import_rl.py .`", "", "## speed_plan_50m.xlsx", ""]
    lines += [f"- {x}" for x in check_plan("Forward (up)", fwd, fwd_total) + check_plan("Return (down)", ret, ret_total)]
    lines += ["", "## result_50m.csv", ""]
    lines += [("" if x == "" else x if x.startswith("**") else f"- {x}") for x in check_result_csv(res_rows, {"up": fwd, "down": ret}, extra_rows,
                                                                                 {d: x["total"] for d, x in drv.items()} if drv else None)]
    stop_v = [round(sample(fwd, p, "v"), 1) for p in rl[1:-1]]
    lines += ["", "## Fit with our route", "",
              f"- RL track {rl_len / 1000:.3f} km with {len(rl)} stops; our route {L / 1000:.3f} km with {len(ours)} stations.",
              f"- Matched {len(pairs)} stations; not in the RL data: {', '.join(skipped) or 'none'} (residual {res:.0f} m after a straight-line fit).",
              "- Station offsets RL − ours (m): " + ", ".join(f"{s['id']} {p - o:+.0f}" for (p, o), s in zip(pairs, [x for i, x in enumerate(stations) if i not in skip])),
              f"- RL speed limits: {sorted(set(r['limit'] for r in fwd))} km/h in {1 + sum(a['limit'] != b['limit'] for a, b in zip(fwd, fwd[1:]))} zones; our route uses exactly these limits.",
              f"- The RL train never stops: speed at the intermediate stops is {min(stop_v)}–{max(stop_v)} km/h and there is no dwell time.",
              f"- RL trip: up {fwd[-1]['t'] / 60:.1f} min, {sum(r['e'] for r in fwd):.1f} kWh; down {ret[-1]['t'] / 60:.1f} min, {sum(r['e'] for r in ret):.1f} kWh (NeTrainSim physics, catenary energy).",
              "", "## How the simulator uses it", "",
              "- The advised speed on screen is the model's output `suggested_kmh` from result_50m.csv, unchanged: the value of the model row the train is on. No smoothing, no caps.",
              "- The simulator REPLAYS the runs instead of simulating them: \"with advice\" is the model's own run (time, speed and energy per 50 m from the xlsx) and \"used\" is the real trip (energy_per_50m), so the totals at the end are exactly the files' (motor energy only).",
              "- Timetable rule: a stop is on time if the train gets there by its departure time; early, it waits (no motor energy); late, it leaves at once.",
              ""]
    if drv:
        lines += ["## NeTrainSim driver (real trip)", "",
                  f"Input: `data/rl/original/{DRIVER_FILE}`: the real train's recorded speeds (oct-2026 trip) run through NeTrainSim, one row per 50 m. "
                  "Columns `driver_speed_kmh`, `driver_time_s`, `driver_energy_kwh` (running total) in rl_plan_50m.csv.", ""]
        for direction, x in drv.items():
            rows = x["rows"]
            offs = [b - a for a, b in zip(x["ours_s"][1:-1], x["stops"][1:-1])]
            stop_v = [round(sample(rows, q, "v"), 1) for q in x["stops"][1:-1]]
            model_e = out_web["rl_totals"][direction]["energy_kwh"]
            lines += [f"- {direction}: {rows[-1]['d'] / 1000:.2f} km, {rows[-1]['t'] / 60:.1f} min, {x['total']:.1f} kWh "
                      f"(sum of rows {sum(r['e'] for r in rows):.1f}); the model: {model_e:.1f} kWh, "
                      f"{out_web['rl_totals'][direction]['time_s'] / 60:.1f} min ({(model_e - x['total']) / x['total'] * 100:+.0f} % energy).",
                      f"  - Stops matched by the speed dips: driver − ours {min(offs):+.0f}…{max(offs):+.0f} m (median {st.median(offs):+.0f} m); "
                      f"speed at the stops {min(stop_v)}–{max(stop_v)} km/h, so it never stands and there is no dwell energy."]
        lines += ["- Both energies come from NeTrainSim (motors, no auxiliary systems), so they compare with each other; "
                  "the simulator's own kWh include auxiliary systems and are not comparable with these.", ""]
    with open(os.path.join(root, "data", "rl", "health_report.md"), "w") as f:
        f.write("\n".join(lines))
    print("\n".join(lines))


if __name__ == "__main__":
    main(os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..")))
