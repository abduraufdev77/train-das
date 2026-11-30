"""Trip simulator: schedule -> online DAS advice every 5 s -> driver model -> physics (1 s, 4 sub-steps).

Run:  python3 -I generator/sim.py <project_root>
Writes data/schedule.csv, data/trips/<trip_id>/{telemetry_5s.csv, profile_50m.csv, stops.csv, summary.json},
data/trips_index.csv and data/ml_training_50m.csv.
"""
import csv
import json
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import das  # noqa: E402
from physics import Track, Train, load_specs  # noqa: E402

DT = 1.0
SUB = 4
TICK = 5.0  # DAS refresh period, s
TIMING_POINTS = {"TJN", "SLR", "CHR", "XJK"}
EXPRESS_STOPS = {"TJN", "TSH", "SLR", "QBR", "CHR", "GZK", "XJK"}  # tashtrans express timetable 11.2026


def hhmm(sec):
    sec = int(round(sec))
    return f"{sec // 3600:02d}:{sec % 3600 // 60:02d}:{sec % 60:02d}"


def to_sec(h):
    p = [int(x) for x in h.split(":")]
    return p[0] * 3600 + p[1] * 60 + (p[2] if len(p) > 2 else 0)


# ============================================================================ schedule
def load_timetable(path):
    rows = [r for r in csv.reader(l for l in open(path) if not l.startswith("#"))][1:]
    tt = {"up": {}, "down": {}}
    for r in rows:
        tt[r[0]][r[2]] = r[4:]
    return tt


def build_schedule(track, train, stop_ids, ref_times, ratio_default=1.10):
    """ref_times: {station_id: 'HH:MM'} at timing points (or None for a synthetic express).
    Within each section between timing points the running time is shared out in proportion to the
    technical minimum running time (= equal % running-time supplement), as timetable planners do."""
    stops = [st for st in track.stations if st["id"] in stop_ids]
    legs = []
    for a, b in zip(stops, stops[1:]):
        tmin, _ = das.min_time(track, train, track.idx(a["s"]), track.idx(b["s"]))
        legs.append(tmin)
    dwell = {st["id"]: st["dwell_s"] for st in stops}
    dwell[stops[0]["id"]] = 0
    dwell[stops[-1]["id"]] = 0
    tps = [i for i, st in enumerate(stops) if ref_times and st["id"] in TIMING_POINTS and st["id"] in ref_times]
    if not ref_times:
        tps = [0, len(stops) - 1]
    ratios = [ratio_default] * len(legs)
    if ref_times:
        for a, b in zip(tps, tps[1:]):
            t_a = to_sec(ref_times[stops[a]["id"]])
            t_b = to_sec(ref_times[stops[b]["id"]])
            if t_b < t_a:
                t_b += 86400
            dw = sum(dwell[stops[i]["id"]] for i in range(a + 1, b + 1)) if b != len(stops) - 1 else \
                sum(dwell[stops[i]["id"]] for i in range(a + 1, b))
            avail = t_b - t_a - dw
            r = avail / sum(legs[a:b])
            for i in range(a, b):
                ratios[i] = max(1.03, r)  # never plan tighter than a 3 % supplement
        t0 = to_sec(ref_times[stops[0]["id"]])
    else:
        t0 = 0  # synthetic service: times relative to departure, shifted by the caller
    out, t = [], t0
    for i, st in enumerate(stops):
        if i == 0:
            arr, dep = None, t
        else:
            run = round(legs[i - 1] * ratios[i - 1] / 5) * 5
            arr = t + run
            dep = None if i == len(stops) - 1 else arr + dwell[st["id"]]
            t = dep
        out.append({"station_id": st["id"], "name": st["name"], "km": st["km"], "s": st["s"],
                    "arr": arr, "dep": dep, "dwell_s": dwell[st["id"]],
                    "leg_min_run_s": round(legs[i - 1]) if i else None,
                    "leg_sched_run_s": round(legs[i - 1] * ratios[i - 1] / 5) * 5 if i else None,
                    "supplement_pct": round((ratios[i - 1] - 1) * 100, 1) if i else None,
                    "timing_point": st["id"] in TIMING_POINTS})
    return out


# ============================================================================ online DAS
class OnlineDAS:
    def __init__(self, track, train):
        self.track, self.train = track, train
        self.plan = None
        self.replans = 0

    def start_leg(self, k0, k1, t_now, t_arr_sched):
        T = max(1.0, t_arr_sched - t_now)
        self.k0, self.k1, self.t_arr = k0, k1, t_arr_sched
        self._set(das.plan(self.track, self.train, k0, k1, 0.0, T), t_now)
        self.last_replan = t_now

    def _set(self, p, t_base):
        self.plan, self.t_base = p, t_base
        self.pk0 = p["k0"]

    def lookup(self, k):
        j = max(0, min(len(self.plan["v"]) - 1, k - self.pk0))
        return self.plan["v"][j], self.plan["mode"][j], self.t_base + self.plan["t"][j]

    def tick(self, s, v, t):
        k = self.track.idx(s)
        vp, mode, tp = self.lookup(k)
        delay = t - tp
        if (abs(delay) > 20 or abs(v - vp) > 8 / 3.6) and t - self.last_replan >= 15 and k < self.k1 - 30 and v > 1:
            T = self.t_arr - t
            if T > 5:
                self._set(das.plan(self.track, self.train, k, self.k1, v, T, coarse=True), t)
                self.replans += 1
                self.last_replan = t
                vp, mode, tp = self.lookup(k)
                delay = t - tp
        # advice shown to the driver: plan speed slightly ahead (~2 s) so the needle leads the train
        ka = k + max(1, int(v * 2 / self.track.step))
        va, ma, _ = self.lookup(ka)
        lim = min(self.track.limit[k], self.track.limit[min(ka, self.track.n - 1)])
        va = min(va, (lim - 2.0) / 3.6)  # the needle never shows more than limit - 2 km/h
        return {"v": va, "mode": ma if ma != "STOP" else "BRAKE", "delay": delay}


# ============================================================================ drivers
class Driver:
    """kind: das_perfect | das_follower | experienced | aggressive"""

    def __init__(self, kind, rng, track, train):
        self.kind, self.rng, self.track, self.train = kind, rng, track, train
        self.bias = 0.0
        self.episodes = []
        p = {
            "das_perfect": dict(b=0.5, offset=0.0, coast_dist=0.0, comply=1.0, lag=0),
            "das_follower": dict(b=0.55, offset=0.0, coast_dist=0.0, comply=0.8, lag=3),
            "experienced": dict(b=0.55, offset=-4.0, coast_dist=900.0, comply=0.0, lag=0),
            "aggressive": dict(b=0.62, offset=-1.0, coast_dist=0.0, comply=0.0, lag=0),
        }[kind]
        self.__dict__.update(p)
        self.advice_hist = []
        self.leg_cap = 1e9
        self.over_tol = 1.5 / 3.6 if kind == "aggressive" else 0.0

    def start_leg(self, dist, run_time):
        """experienced drivers know the timetable: they cruise ~45 % above the average speed the
        schedule needs on this leg (enough to cover acceleration and braking), aggressive ones don't."""
        self.stopping = False  # latched once the driver starts the station stop
        avg = dist / max(run_time, 1.0)
        self.leg_cap = avg * 1.45 if self.kind == "experienced" else 1e9

    def plan_episodes(self, length):
        """das_follower: 1-3 sections (1-3 km) where the driver ignores the advice."""
        if self.kind != "das_follower":
            return
        for _ in range(self.rng.randint(1, 3)):
            a = self.rng.uniform(2000, length - 4000)
            self.episodes.append((a, a + self.rng.uniform(1000, 3000), self.rng.choice([+1, -1])))

    def limit_ahead(self, s, b):
        """Speed allowed now so that every restriction in the next 1.2 km can be met braking at b."""
        tr = self.track
        k = tr.idx(s)
        mg = 0.0 if self.kind == "aggressive" else 1.5  # drivers keep a small margin under the limit
        best = (tr.limit[k] - mg) / 3.6
        for j in range(k + 1, min(tr.n, k + 120)):
            d = (j - k) * tr.step
            best = min(best, math.sqrt(((tr.limit[j] - mg) / 3.6) ** 2 + 2 * (b if mg == 0 else 0.8 * b) * d))
        return best

    def decide(self, s, v, s_stop, advice, t):
        """Returns (target speed m/s, coast?, brake_for_stop?)."""
        self.advice_hist.append(advice)
        d_stop = s_stop - s
        # deceleration needed to stop at the platform, plus what a falling grade adds
        b_req = v * v / (2 * max(d_stop, 0.5)) + max(0.0, -self.track.grade[self.track.idx(s)] * 9.81 / 1000)
        if self.kind in ("das_perfect", "das_follower"):
            adv = self.advice_hist[-1 - min(self.lag, len(self.advice_hist) - 1)]
            vt = adv["v"] + self.bias
            coast = adv["mode"] == "COAST" and self.rng.random() < self.comply
            if self.kind == "das_follower":
                if self.rng.random() < 0.05:
                    self.bias = max(-1.1, min(1.1, self.bias + self.rng.gauss(0, 0.3)))  # m/s, ~ +-4 km/h
                for a, b, sign in self.episodes:
                    if a <= s <= b:
                        coast = False
                        vt = (self.limit_ahead(s, self.b) - 2 / 3.6) if sign > 0 else max(5 / 3.6, adv["v"] - 12 / 3.6)
            self.stopping |= b_req >= self.b * 0.97 and d_stop < 1500
            return min(vt, self.limit_ahead(s, self.b)), coast, self.stopping
        vt = min(self.limit_ahead(s, self.b) + self.offset / 3.6, max(self.leg_cap, 30 / 3.6))
        if self.kind == "aggressive" and self.track.reason[self.track.idx(s)] == "line" and self.rng.random() < 0.5:
            vt += 1.5 / 3.6  # habitual slight overspeed on plain line
        coast = self.coast_dist > 0 and d_stop < self.coast_dist and v > 40 / 3.6
        self.stopping |= b_req >= self.b and d_stop < 1500
        return vt, coast, self.stopping


# ============================================================================ trip simulation
def run_trip(track, train, schedule, driver, seed):
    rng = random.Random(seed)
    dasys = OnlineDAS(track, train)
    driver.plan_episodes(track.length)
    m = train.m_eff
    s, v, t = schedule[0]["s"], 0.0, float(schedule[0]["dep"])
    E_tr = E_aux = E_reg = 0.0  # J
    log, stops = [], []
    advice = {"v": 0.0, "mode": "STOP", "delay": 0.0}
    for li in range(len(schedule) - 1):
        a, b = schedule[li], schedule[li + 1]
        s_stop = b["s"]
        k0, k1 = track.idx(a["s"]), track.idx(s_stop)
        dasys.start_leg(k0, k1, t, b["arr"])
        driver.start_leg(s_stop - a["s"], b["arr"] - t)
        t_dep = t
        e_leg0 = (E_tr + E_aux - E_reg)
        m_leg0 = (E_tr - E_reg)  # motors only (traction minus regenerated)
        next_tick = t
        while True:
            if t >= next_tick:
                advice = dasys.tick(s, v, t)
                next_tick = t + TICK
            vt, coast, brake_stop = driver.decide(s, v, s_stop, advice, t)
            # never stall short of the platform: keep at least a creep speed that can still stop
            vt = max(vt, min(15 / 3.6, math.sqrt(2 * 0.3 * max(s_stop - s - 1.0, 0.0))))
            if v < 1.0:
                coast = False
            k = track.idx(s)
            mode = "TRACTION"
            F_last = 0.0
            for _ in range(SUB):
                h = DT / SUB
                k = track.idx(s)
                R = train.resistance(v, track.radius[k])
                Gf = train.grade_force(track.grade[k])
                d_stop = s_stop - s
                Fm = train.traction_max(v)
                if brake_stop or d_stop < 3:
                    b_need = v * v / (2 * max(d_stop, 0.3)) - (R + Gf) / m
                    if d_stop < 0.3 or (v < 0.05 and d_stop < 2.0):
                        F, mode, v = 0.0, "STOP", 0.0
                    elif v < 1.0 and d_stop > 2.0:  # creep the last metres
                        F = min(Fm, m * 0.3 + R + Gf)
                        mode = "TRACTION"
                    else:
                        # service brake; the driver goes up to emergency deceleration if he misjudged
                        F = -max(0.0, min(train.b_emerg, b_need)) * m
                        mode = "BRAKE"
                else:
                    v_cap = min(vt, track.limit[k] / 3.6 + driver.over_tol)
                    if coast and v <= v_cap + 0.3:
                        F, mode = 0.0, "COAST"
                    else:
                        tau = 2.0 if v_cap >= v else 1.2  # speed-controller time constant, s
                        F = m * (v_cap - v) / tau + R + Gf
                        if F > 0:
                            F = min(Fm, F)
                            mode = "TRACTION" if F > R + Gf + 0.05 * m else "CRUISE"
                        elif v > v_cap + 0.05:
                            F, mode = max(F, -train.b_max * m), "BRAKE"
                        else:
                            F, mode = 0.0, "COAST"
                acc = (F - R - Gf) / m if mode != "STOP" else 0.0
                if F < 0:
                    acc = (F - R - Gf) / m
                vn = max(0.0, v + acc * h)
                ds = 0.5 * (v + vn) * h
                if s + ds > s_stop:
                    ds = max(0.0, s_stop - s)
                    vn = 0.0 if d_stop < 0.5 else vn
                if F > 0:
                    E_tr += F * ds / train.eta
                elif F < 0:
                    E_reg += train.regen_force(0.5 * (v + vn), -F) * ds * train.regen_eta
                E_aux += train.p_aux * h
                F_last = F
                s += ds
                v = vn
                if mode == "STOP":
                    break
            t += DT
            log.append(_row(t, s, v, F_last, mode, advice, track, E_tr, E_aux, E_reg, a, b, "RUN"))
            if mode == "STOP" or (s >= s_stop - 0.3 and v < 0.05):
                s, v = s_stop, 0.0
                break
            if t - t_dep > 4 * 3600:
                raise RuntimeError("trip did not converge")
        arr = t
        leg = {"from": a["station_id"], "to": b["station_id"], "dep_actual": t_dep, "arr_actual": arr,
               "arr_sched": b["arr"], "arr_delay_s": round(arr - b["arr"]),
               "energy_kwh": (E_tr + E_aux - E_reg - e_leg0) / 3.6e6, "motor_kwh": (E_tr - E_reg - m_leg0) / 3.6e6,
               "replans": dasys.replans}
        if b["dep"] is not None:  # dwell: at least the planned dwell, never leave before the timetable
            t_go = max(arr + b["dwell_s"], b["dep"])
            while t < t_go:
                t += DT
                E_aux += train.p_aux * DT
                log.append(_row(t, s, 0.0, 0.0, "DWELL", {"v": 0.0, "mode": "STOP", "delay": t - b["dep"]},
                                track, E_tr, E_aux, E_reg, b, schedule[li + 2], "DWELL"))
            leg["dep_next_actual"] = t
        leg["energy_kwh_incl_dwell"] = (E_tr + E_aux - E_reg - e_leg0) / 3.6e6
        stops.append(leg)
    return log, stops, {"traction_kwh": E_tr / 3.6e6, "aux_kwh": E_aux / 3.6e6, "regen_kwh": E_reg / 3.6e6,
                        "net_kwh": (E_tr + E_aux - E_reg) / 3.6e6, "replans": dasys.replans}


def _row(t, s, v, F, mode, adv, track, E_tr, E_aux, E_reg, a, b, phase):
    k = track.idx(s)
    return (t, s, v, F, mode, adv["v"], adv["mode"], adv["delay"], k, E_tr, E_aux, E_reg,
            a["station_id"], b["station_id"], b["s"], phase)


# ============================================================================ outputs & report
def write_csv(path, rows):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


def telemetry_rows(trip_id, date, log, track, train):
    rows, prev_v, prev_t = [], 0.0, None
    for r in log:
        (t, s, v, F, mode, sv, smode, delay, k, Etr, Eaux, Ereg, fr, to, s_to, phase) = r
        acc = 0.0 if prev_t is None else (v - prev_v) / (t - prev_t)
        prev_v, prev_t = v, t
        if int(round(t)) % int(TICK) and mode != "STOP" and r is not log[-1]:
            continue  # keep every 5th second plus each arrival (STOP) row
        p_cat = (F * v / train.eta if F > 0 else -train.regen_force(v, -F) * v * train.regen_eta) + train.p_aux
        rows.append({
            "trip_id": trip_id, "timestamp": f"{date}T{hhmm(t)}", "t_s": round(t - log[0][0] + DT),
            "phase": phase, "from_station": fr, "to_station": to,
            "km": track.km[k], "s_m": round(s, 1), "lat": track.lat[k], "lon": track.lon[k],
            "elevation_m": track.elev[k], "gradient_permille": track.grade[k],
            "speed_kmh": round(v * 3.6, 2), "accel_mps2": round(acc, 3),
            "suggested_kmh": round(sv * 3.6, 1), "das_advice": smode,
            "limit_kmh": track.limit[k], "limit_reason": track.reason[k],
            "driver_mode": mode, "traction_force_kN": round(F / 1000, 1) if F > 0 else 0.0,
            "brake_force_kN": round(-F / 1000, 1) if F < 0 else 0.0,
            "power_catenary_kW": round(p_cat / 1000, 1),
            "energy_kwh": round((Etr + Eaux - Ereg) / 3.6e6, 3),
            "energy_traction_kwh": round(Etr / 3.6e6, 3), "energy_aux_kwh": round(Eaux / 3.6e6, 3),
            "energy_regen_kwh": round(Ereg / 3.6e6, 3),
            "dist_to_next_stop_m": round(max(0.0, s_to - s)), "delay_vs_plan_s": round(delay),
        })
    return rows


def by_distance(log, grid):
    """Sample a time log at distance grid points (first time each point is reached, while running)."""
    out, j = [], 0
    run = [r for r in log if r[15] == "RUN"]
    for g in grid:
        while j < len(run) - 1 and run[j][1] < g:
            j += 1
        r = run[j]
        out.append(r)
    return out


def profile_rows(trip_id, track, log, ref_log):
    grid = [x * 50.0 for x in range(int(track.length // 50) + 1)]
    A, B = by_distance(log, grid), by_distance(ref_log, grid)
    t0a, t0b = log[0][0] - DT, ref_log[0][0] - DT
    rows = []
    for g, a, b in zip(grid, A, B):
        k = track.idx(g)
        rows.append({
            "trip_id": trip_id, "s_m": g, "km": track.km[k], "leg": f"{a[12]}-{a[13]}",
            "speed_kmh": round(a[2] * 3.6, 2), "suggested_kmh": round(a[5] * 3.6, 1), "das_advice": a[6],
            "ref_speed_kmh": round(b[2] * 3.6, 2), "delta_vs_suggested_kmh": round((a[2] - a[5]) * 3.6, 2),
            "limit_kmh": track.limit[k], "gradient_permille": track.grade[k],
            "curve_radius_m": track.radius[k] if track.radius[k] < 10000 else "",
            "elevation_m": track.elev[k], "driver_mode": a[4],
            "time_s": round(a[0] - t0a), "ref_time_s": round(b[0] - t0b),
            "energy_kwh": round((a[9] + a[10] - a[11]) / 3.6e6, 3),
            # following the advice changes only the motors' energy; auxiliary power runs on the timetable's time
            # either way, so the reference carries the same auxiliary energy as the actual run (a[10])
            "ref_energy_kwh": round((b[9] - b[11] + a[10]) / 3.6e6, 3),
            "dist_to_next_stop_m": round(max(0.0, a[14] - g)),
        })
    return rows


def deviation_sections(prof, names, thr=5.0, min_len=300.0):
    secs, cur = [], None
    for r in prof:
        d = r["delta_vs_suggested_kmh"]
        sign = 1 if d >= thr else (-1 if d <= -thr else 0)
        if r["dist_to_next_stop_m"] < 150 or r["suggested_kmh"] < 1:
            sign = 0
        if sign and cur and cur["sign"] == sign and r["s_m"] - cur["s_end"] <= 100:
            cur["s_end"] = r["s_m"]
            cur["rows"].append(r)
        else:
            if cur:
                secs.append(cur)
            cur = {"sign": sign, "s_start": r["s_m"], "s_end": r["s_m"], "rows": [r]} if sign else None
    if cur:
        secs.append(cur)
    out = []
    for c in secs:
        if c["s_end"] - c["s_start"] < min_len:
            continue
        rs = c["rows"]
        a_, b_ = rs[0], rs[-1]
        de = (b_["energy_kwh"] - a_["energy_kwh"]) - (b_["ref_energy_kwh"] - a_["ref_energy_kwh"])
        fr, to = a_["leg"].split("-")
        out.append({
            "leg": f"{names[fr]} - {names[to]}", "km_start": a_["km"], "km_end": b_["km"],
            "length_m": round(c["s_end"] - c["s_start"]), "direction": "faster" if c["sign"] > 0 else "slower",
            "mean_delta_kmh": round(sum(r["delta_vs_suggested_kmh"] for r in rs) / len(rs), 1),
            "max_delta_kmh": round(max((r["delta_vs_suggested_kmh"] for r in rs), key=abs), 1),
            "extra_energy_kwh": round(de, 2),
        })
    return out


def report_text_uz(summary, sections, names):
    e, er = summary["energy_kwh"], summary["das_reference_energy_kwh"]
    lines = [f"Elektrichka safar davomida {e:.1f} kVt·soat energiya sarfladi."]
    for sct in sorted(sections, key=lambda x: -abs(x["extra_energy_kwh"]))[:4]:
        word = "tezroq" if sct["direction"] == "faster" else "sekinroq"
        lines.append(f"{sct['leg']} oralig'ida (km {sct['km_start']:.1f}–{sct['km_end']:.1f}) tizim taklif qilgan "
                     f"tezlikdan o'rtacha {abs(sct['mean_delta_kmh']):.0f} km/soat {word} yurdi "
                     f"({sct['extra_energy_kwh']:+.1f} kVt·soat"
                     + ("; orqada qolgani uchun keyin kuchliroq tezlanishga to'g'ri keldi"
                        if sct["direction"] == "slower" and sct["extra_energy_kwh"] > 1 else "") + ").")
    if e - er > 0.5:
        lines.append(f"Agar taklif qilingan tezlikda yurganda {er:.1f} kVt·soat sarflagan bo'lar edi "
                     f"(tejash imkoniyati {e - er:.1f} kVt·soat, {100 * (e - er) / e:.1f}%).")
    else:
        lines.append(f"Taklif qilingan tezlik rejimida sarf {er:.1f} kVt·soat — haydovchi tavsiyaga deyarli to'liq amal qildi.")
    lines.append(f"Yakuniy bekatga {('kechikish ' + str(summary['arrival_delay_s']) + ' s') if summary['arrival_delay_s'] > 0 else 'o`z vaqtida'} yetib keldi.")
    return " ".join(lines)


# ============================================================================ main
def main(root):
    route = json.load(open(os.path.join(root, "data", "route", "route.json")))
    specs = load_specs(os.path.join(root, "data", "rolling_stock.json"))
    tt = load_timetable(os.path.join(root, "data", "raw", "timetable_tashtrans_2026-11.csv"))
    ttx = load_timetable(os.path.join(root, "data", "raw", "timetable_tashtrans_express_2026-11.csv"))
    names = {st["id"]: st["name"] for st in route["stations"]}
    out_trips = os.path.join(root, "data", "trips")
    os.makedirs(out_trips, exist_ok=True)

    dates = {"winter": "2026-01-20", "summer": "2026-07-15", "autumn": "2026-11-16"}
    plan = []
    load_by_hour = lambda h, d: 950 if (d == "down" and h < 9) or (d == "up" and 16 <= h < 20) else (550 if 9 <= h < 16 else 400)
    for d in ("up", "down"):
        origin = "TJN" if d == "up" else "XJK"
        for col in range(4):
            dep = tt[d][origin][col]
            pax = load_by_hour(int(dep[:2]), d)
            for di, kind in enumerate(("das_perfect", "das_follower", "experienced", "aggressive")):
                season = ("autumn", "winter", "summer", "autumn")[(col + di) % 4]
                plan.append(dict(direction=d, col=col, stock="ER9E", driver=kind, season=season, pax=pax, service="regular"))
    for d in ("up", "down"):
        for j in range(2):
            for kind in ("das_perfect", "aggressive"):
                plan.append(dict(direction=d, col=j, stock="EMU_REGEN", driver=kind,
                                 season=("autumn", "summer")[j], pax=(700, 450)[j], service="express"))

    schedules, index, ml_rows = [], [], []
    ref_cache = {}
    for n, p in enumerate(plan):
        spec = specs[p["stock"]]
        train = Train(spec, p["pax"], p["season"])
        track = Track(route, p["direction"], train.length)
        src = tt if p["service"] == "regular" else ttx
        ref = {sid: src[p["direction"]][sid][p["col"]] for sid in src[p["direction"]]}
        stop_ids = {st["id"] for st in track.stations} if p["service"] == "regular" else EXPRESS_STOPS
        sched = build_schedule(track, train, stop_ids, ref)
        run_name = (f"{p['direction']}_{ref['TJN' if p['direction'] == 'up' else 'XJK'].replace(':', '')}"
                    + ("x" if p["service"] == "express" else ""))
        trip_id = f"{run_name}_{p['stock']}_{p['driver']}"
        date = dates[p["season"]]
        print(f"[{n + 1}/{len(plan)}] {trip_id} ({p['season']}, {p['pax']} pax)", flush=True)

        key = (run_name, p["stock"], p["season"], p["pax"])
        if key not in ref_cache:
            ref_cache[key] = run_trip(track, train, sched, Driver("das_perfect", random.Random(0), track, train), 0)
        ref_log, ref_stops, ref_tot = ref_cache[key]
        if p["driver"] == "das_perfect":
            log, stops, tot = ref_log, ref_stops, ref_tot
        else:
            seed = 1000 + n
            log, stops, tot = run_trip(track, train, sched, Driver(p["driver"], random.Random(seed), track, train), seed)

        tdir = os.path.join(out_trips, trip_id)
        os.makedirs(tdir, exist_ok=True)
        tel = telemetry_rows(trip_id, date, log, track, train)
        write_csv(os.path.join(tdir, "telemetry_5s.csv"), tel)
        prof = profile_rows(trip_id, track, log, ref_log)
        write_csv(os.path.join(tdir, "profile_50m.csv"), prof)
        secs = deviation_sections(prof, names)

        stop_rows = []
        for lg, rl in zip(stops, ref_stops):
            lsecs = [x for x in secs if x["leg"] == f"{names[lg['from']]} - {names[lg['to']]}"]
            ref_leg = rl["motor_kwh"] + (lg["energy_kwh"] - lg["motor_kwh"])  # reference motors + same auxiliary energy
            txt = (f"{names[lg['from']]} → {names[lg['to']]}: {lg['energy_kwh']:.1f} kVt·soat sarflandi "
                   f"(tavsiya rejimida {ref_leg:.1f} kVt·soat).")
            for x in lsecs:
                txt += (f" km {x['km_start']:.1f}–{x['km_end']:.1f}: taklifdan o'rtacha {abs(x['mean_delta_kmh']):.0f} km/soat "
                        f"{'tezroq' if x['direction'] == 'faster' else 'sekinroq'}.")
            stop_rows.append({
                "trip_id": trip_id, "from": lg["from"], "to": lg["to"],
                "dep_actual": hhmm(lg["dep_actual"]), "arr_actual": hhmm(lg["arr_actual"]),
                "arr_sched": hhmm(lg["arr_sched"]), "arr_delay_s": lg["arr_delay_s"],
                "run_time_s": round(lg["arr_actual"] - lg["dep_actual"]),
                "energy_kwh": round(lg["energy_kwh"], 2), "das_energy_kwh": round(ref_leg, 2),
                "saving_potential_kwh": round(lg["energy_kwh"] - ref_leg, 2),
                "deviation_sections": len(lsecs), "report_uz": txt,
            })
        write_csv(os.path.join(tdir, "stops.csv"), stop_rows)

        # reference = DAS motor energy + this trip's own auxiliary energy (standing time is never "excess")
        ref_net = ref_tot["traction_kwh"] - ref_tot["regen_kwh"] + tot["aux_kwh"]
        summary = {
            "trip_id": trip_id, "date": date, "direction": p["direction"], "service": p["service"],
            "rolling_stock": p["stock"], "rolling_stock_label": spec["label"], "driver_profile": p["driver"],
            "season": p["season"], "passengers": p["pax"], "train_mass_t": round(train.mass_t, 1),
            "from": names[sched[0]["station_id"]], "to": names[sched[-1]["station_id"]],
            "dep_sched": hhmm(sched[0]["dep"]), "arr_sched": hhmm(sched[-1]["arr"]),
            "arr_actual": hhmm(stops[-1]["arr_actual"]),
            "arrival_delay_s": stops[-1]["arr_delay_s"],
            "distance_km": round(abs(sched[-1]["km"] - sched[0]["km"]), 3), "stops": len(sched) - 2,
            "energy_kwh": round(tot["net_kwh"], 2), "energy_traction_kwh": round(tot["traction_kwh"], 2),
            "energy_aux_kwh": round(tot["aux_kwh"], 2), "energy_regen_kwh": round(tot["regen_kwh"], 2),
            "das_reference_energy_kwh": round(ref_net, 2),
            "saving_potential_kwh": round(tot["net_kwh"] - ref_net, 2),
            "saving_potential_pct": round(100 * (tot["net_kwh"] - ref_net) / tot["net_kwh"], 2),
            "kwh_per_km": round(tot["net_kwh"] / abs(sched[-1]["km"] - sched[0]["km"]), 2),
            "max_speed_kmh": round(max(r[2] for r in log) * 3.6, 1),
            "overspeed_seconds": sum(1 for r in log if r[2] * 3.6 > track.limit[r[8]] + 0.5),
            "das_replans": tot["replans"],
            "deviation_sections": secs,
        }
        summary["report_uz"] = report_text_uz(summary, secs, names)
        json.dump(summary, open(os.path.join(tdir, "summary.json"), "w"), ensure_ascii=False, indent=2)

        index.append({k: summary[k] for k in ("trip_id", "date", "direction", "service", "rolling_stock", "driver_profile",
                                              "season", "passengers", "dep_sched", "arr_sched", "arr_actual",
                                              "arrival_delay_s", "distance_km", "stops", "energy_kwh",
                                              "das_reference_energy_kwh", "saving_potential_kwh",
                                              "saving_potential_pct", "kwh_per_km", "max_speed_kmh",
                                              "overspeed_seconds")})
        if p["driver"] == "das_perfect":
            for r in sched:
                schedules.append({"run": run_name, "rolling_stock": p["stock"], "station_id": r["station_id"],
                                  "name": r["name"], "km": r["km"],
                                  "arr": hhmm(r["arr"]) if r["arr"] is not None else "",
                                  "dep": hhmm(r["dep"]) if r["dep"] is not None else "",
                                  "dwell_s": r["dwell_s"], "leg_min_run_s": r["leg_min_run_s"] or "",
                                  "leg_sched_run_s": r["leg_sched_run_s"] or "",
                                  "supplement_pct": "" if r["supplement_pct"] is None else r["supplement_pct"],
                                  "timing_point": int(r["timing_point"]),
                                  "service": p["service"],
                                  "tashtrans_time": src[p["direction"]][r["station_id"]][p["col"]],
                                  "delta_vs_tashtrans_min": round(((r["dep"] if r["dep"] is not None else r["arr"])
                                                                   - to_sec(src[p["direction"]][r["station_id"]][p["col"]])) / 60, 1)})
        for r in prof:
            ml_rows.append({**{"trip_id": trip_id, "direction": p["direction"], "rolling_stock": p["stock"],
                               "driver_profile": p["driver"], "season": p["season"], "train_mass_t": round(train.mass_t, 1)},
                            **{k: r[k] for k in ("s_m", "km", "leg", "dist_to_next_stop_m", "gradient_permille",
                                                 "curve_radius_m", "limit_kmh", "elevation_m", "speed_kmh",
                                                 "suggested_kmh", "das_advice", "ref_speed_kmh", "time_s", "ref_time_s",
                                                 "energy_kwh", "ref_energy_kwh")}})
    write_csv(os.path.join(root, "data", "schedule.csv"), schedules)
    write_csv(os.path.join(root, "data", "trips_index.csv"), index)
    write_csv(os.path.join(root, "data", "ml_training_50m.csv"), ml_rows)


if __name__ == "__main__":
    main(sys.argv[1])
