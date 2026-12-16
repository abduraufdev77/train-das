#!/usr/bin/env python3
"""A stand-in for NeTrainSim's interactive mode (-I), for tests only.

Speaks the same protocol: one JSON command per line on stdin
({"target_frac": f}, {"target_speed_mps": v}, {"coast": true} or
{"sync": {"position_m": x, "speed_mps": v, "acceleration_mps2": a}}), one simulated
second per command, one "NTS_JSON {...}" line per second on stdout. The physics
is crude (constant acceleration and braking, energy from P = F v); it only has to
look like the real simulator to the server.

Test hooks (environment):
  FAKE_NTS_CRASH_NAME   the simulator whose -o folder ends with this name ...
  FAKE_NTS_CRASH_AFTER  ... exits with code 3 after this many steps
"""

import json
import os
import sys


def arg(flag: str) -> str:
    return sys.argv[sys.argv.index(flag) + 1]


def links(path: str) -> list[tuple[float, float]]:
    """(length m, speed limit m/s) per link, in file order."""
    rows = [line.split() for line in open(path, encoding="utf-8-sig").read().splitlines()[1:] if line.strip()]
    scale_len, scale_speed = float(rows[0][1]), float(rows[0][2])
    return [(float(r[3]) * scale_len, float(r[4]) * scale_speed) for r in rows[1:]]


def main() -> None:
    route = links(arg("-l"))
    length = sum(l for l, _ in route)
    ends, acc = [], 0.0
    for l, _ in route:
        acc += l
        ends.append(acc)
    crash_name = os.environ.get("FAKE_NTS_CRASH_NAME")
    crash_after = int(os.environ.get("FAKE_NTS_CRASH_AFTER", "0"))
    crash = bool(crash_name) and arg("-o").rstrip("/").endswith(crash_name)

    x = v = e = regen = 0.0
    t = 0
    for line in sys.stdin:
        if not line.strip():
            continue
        cmd = json.loads(line)
        i = next((k for k, end in enumerate(ends) if x < end), len(route) - 1)
        limit = route[i][1]
        coast = bool(cmd.get("coast"))
        sync = cmd.get("sync")
        target = cmd.get("target_speed_mps") or limit * float(cmd.get("target_frac", 0.0))
        target = min(target, limit)
        if sync is not None:
            if sync["position_m"] < 0 or sync["speed_mps"] < 0:
                sys.exit(1)
            v_new = float(sync["speed_mps"])
            a = float(sync.get("acceleration_mps2", v_new - v))
            # x is moved by (v + v_new) / 2 below, so this ends at position_m
            x = min(length, float(sync["position_m"])) - (v + v_new) / 2
        elif coast:
            a = -0.03
        elif v < target - 0.05:
            a = min(0.6, (target - v))
        elif v > target + 0.05:
            a = max(-0.6, target - v)
        else:
            a = 0.0
        if sync is None:
            v_new = max(0.0, v + a)
        f = 300_000 * a + 4_000  # N: inertia + running resistance
        p_kw = f * (v + v_new) / 2 / 1000
        if not coast and p_kw > 0:
            e += p_kw / 3600
        elif p_kw < 0:
            regen += -p_kw / 3600 * 0.5
        x = min(length, x + (v + v_new) / 2)
        v = v_new
        t += 1
        state = {
            "timestep": t, "speed_mps": v, "position_m": x, "acceleration_mps2": a,
            "speed_limit_mps": limit, "energy_consumed_kwh_cum": e,
            "energy_regenerated_kwh_cum": regen, "next_stop_m": 0.0,
            "notch": 0 if coast or a <= 0 else 5, "notch_max": 8, "coasting": coast,
            "synced": sync is not None,
            "terminated": x >= length - 0.5,
        }
        print("NTS_JSON " + json.dumps(state), flush=True)
        if crash and t >= crash_after:
            sys.exit(3)
        if state["terminated"]:
            break


if __name__ == "__main__":
    main()
