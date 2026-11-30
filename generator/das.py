"""Driver Advisory System (DAS) speed planner.

For one inter-station leg the planner finds the energy-optimal driving strategy of the classic
optimal-control structure (Howlett / Pontryagin, as used by C-DAS systems such as CATO cited in
the Warsaw paper):  MAX TRACTION -> CRUISE (speed hold at vc) -> COAST -> BRAKE.

Search: for each cruise speed vc the coasting point is found by bisection so that the running
time equals the scheduled time T; the (vc, coast point) pair with the lowest catenary energy wins.
If the schedule cannot be met even flat-out, the minimum-time profile is returned (feasible=False).

Distance domain with the track step (10 m). Speeds in m/s inside, km/h at the interface.
"""
import math

MODES = ("ACCELERATE", "CRUISE", "COAST", "BRAKE", "STOP")


def braking_envelope(track, train, k0, k1, margin_kmh, b):
    """Highest speed at every index from which the train can still respect all downstream limits
    (minus margin) and stop at k1 using deceleration b."""
    dx = track.step
    cap = [min(train.v_max, (track.limit[k] - margin_kmh) / 3.6) for k in range(k0, k1 + 1)]
    E = [0.0] * len(cap)
    E[-1] = 0.0
    for j in range(len(cap) - 2, -1, -1):
        E[j] = min(cap[j], math.sqrt(E[j + 1] ** 2 + 2 * b * dx))
    return E


def simulate(track, train, k0, k1, v0, E, vc, kc, t_limit=float("inf"), record=False):
    """Forward pass of the parametrised strategy. Returns (time, energy_J, profile|None)."""
    dx = track.step
    m = train.m_eff
    v, t, e = v0, 0.0, 0.0
    prof = [] if record else None
    for j, k in enumerate(range(k0, k1)):
        R = train.resistance(v, track.radius[k])
        Gf = train.grade_force(track.grade[k])
        nxt = E[j + 1]
        if k < kc:  # power / hold phase
            cap = min(nxt, vc)
            Fm = train.traction_max(v)
            v2 = v * v + 2 * (Fm - R - Gf) / m * dx
            if v2 >= cap * cap:
                vn = cap
                F = m * (vn * vn - v * v) / (2 * dx) + R + Gf
                if F > Fm:
                    F = Fm
                mode = "CRUISE" if abs(vn - v) < 0.05 and vn > 0 else ("ACCELERATE" if vn > v else "BRAKE")
                if F < 0:
                    F, mode = 0.0, "BRAKE" if vn < v - 0.01 or nxt < vc else "CRUISE"
            else:
                vn, F, mode = math.sqrt(max(v2, 0.0)), Fm, "ACCELERATE"
        else:  # coast phase
            F = 0.0
            v2 = v * v + 2 * (-R - Gf) / m * dx
            if v2 >= nxt * nxt:
                vn = nxt
                mode = "BRAKE" if vn < math.sqrt(max(v2, 0.0)) - 0.01 else "COAST"
            elif v2 <= 0.04 and j < (k1 - k0) - 3:
                return float("inf"), float("inf"), None  # would stall before the platform
            else:
                vn, mode = math.sqrt(max(v2, 0.0)), "COAST"
        vs = v + vn
        if vs <= 1e-6:
            return float("inf"), float("inf"), None
        dt = 2 * dx / vs
        t += dt
        if F > 0:
            e += F * dx / train.eta
        else:
            Fb = m * (v * v - vn * vn) / (2 * dx) - R - Gf
            if Fb > 0:
                e -= train.regen_force(0.5 * vs, Fb) * dx * train.regen_eta
        if record:
            prof.append((k, v, mode, t - dt, e))
        if t > t_limit:
            return float("inf"), float("inf"), None
        v = vn
    if record:
        prof.append((k1, v, "STOP", t, e))
    return t, e, prof


def plan(track, train, k0, k1, v0, T, margin_kmh=3.0, coarse=False):
    """Energy-optimal profile from index k0 (speed v0 m/s) to a stop at k1 within T seconds."""
    E = braking_envelope(track, train, k0, k1, margin_kmh, train.b_plan)
    vtop = max(E)
    step = 2.0 if coarse else 1.0
    cands, vk = [], 20.0
    while vk / 3.6 <= vtop + 1e-6:
        cands.append(vk / 3.6)
        vk += step
    cands.append(vtop)
    best = None
    for vc in cands:
        tf, ef, _ = simulate(track, train, k0, k1, v0, E, vc, k1, t_limit=T + 1e-6)
        if tf > T:
            continue
        lo, hi = k0, k1  # smallest coast index whose time still meets T
        while hi - lo > 1:
            mid = (lo + hi) // 2
            tm, _, _ = simulate(track, train, k0, k1, v0, E, vc, mid, t_limit=T + 1e-6)
            if tm <= T:
                hi = mid
            else:
                lo = mid
        t, e, _ = simulate(track, train, k0, k1, v0, E, vc, hi)
        if best is None or e < best[0] - 1.0:
            best = (e, vc, hi, t)
    feasible = best is not None
    if not feasible:  # schedule too tight: minimum-time driving
        tmin, emin, _ = simulate(track, train, k0, k1, v0, E, vtop, k1)
        best = (emin, vtop, k1, tmin)
    e, vc, kc, t = best
    _, _, prof = simulate(track, train, k0, k1, v0, E, vc, kc, record=True)
    return {
        "feasible": feasible, "vc_kmh": vc * 3.6, "coast_index": kc, "time_s": t, "energy_J": e,
        "k0": k0, "k1": k1,
        "k": [p[0] for p in prof], "v": [p[1] for p in prof], "mode": [p[2] for p in prof],
        "t": [p[3] for p in prof], "e": [p[4] for p in prof],
    }


def min_time(track, train, k0, k1, margin_kmh=3.0):
    E = braking_envelope(track, train, k0, k1, margin_kmh, train.b_plan)
    t, e, _ = simulate(track, train, k0, k1, 0.0, E, max(E), k1)
    return t, e
