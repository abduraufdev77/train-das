"""A virtual train that produces the phone's packets: GNSS 1 Hz with noise, dropouts
and outliers, a 50 Hz accelerometer in a tilted phone, and a barometer.

It drives a simple ER9E-like profile: up to 90 % of the limit, braking to every
stop of its run, standing for the dwell time. Used for tests and the "virtual"
source; the truth (chainage, speed per second) is kept for checking.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass, field

import numpy as np

from .timetable import Run, Timetable
from .track import Track

G = 9.80665
ACCEL = 0.45  # m/s², at low speed
BRAKE = 0.5  # m/s², planned
DT = 0.1


@dataclass
class Noise:
    gnss_sigma_m: float = 3.0
    gnss_acc_m: float = 4.0
    speed_sigma_mps: float = 0.2
    dropout: float = 0.02  # chance a fix is missing
    outlier: float = 0.01  # chance a fix is 60-150 m off
    gap_s: tuple[float, float] | None = None  # (from trip s, length s): no fixes at all
    imu_sigma: float = 0.05
    vibration: float = 0.12
    baro_sigma_hpa: float = 0.03


@dataclass
class VirtualTrain:
    track: Track
    direction: str  # up / down
    start_station: str
    stops: list[str] | None = None  # station ids to stop at; default all ahead
    start_epoch: float = 1_797_400_000.0
    wait_before_s: float = 30.0
    dwell_s: float = 30.0
    end_dwell_s: float = 20.0
    end_station: str | None = None
    noise: Noise = field(default_factory=Noise)
    phone_yaw_deg: float = 37.0
    phone_pitch_deg: float = 8.0
    seed: int = 1
    trip: str = "virtual"

    def __post_init__(self):
        self.rng = random.Random(self.seed)
        st = self.track.station_by_id
        sign = 1.0 if self.direction == "up" else -1.0
        self.sign = sign
        self.c0 = st[self.start_station].chainage_m
        order = self.track.stations if sign > 0 else self.track.stations[::-1]
        ids = [s.id for s in order]
        ahead = ids[ids.index(self.start_station) + 1:]
        if self.end_station:
            ahead = ahead[:ahead.index(self.end_station) + 1]
        stops = [s for s in ahead if self.stops is None or s in self.stops]
        if ahead and ahead[-1] not in stops:
            stops.append(ahead[-1])
        self.stop_ids = stops
        self.stop_ch = [st[s].chainage_m for s in stops]
        self.truth: list[tuple[float, float, float]] = []  # (trip s, chainage, speed)
        self._rot = self._rotation()

    @classmethod
    def for_run(cls, track: Track, timetable: Timetable, run: Run, start_station: str | None = None,
                **kw) -> "VirtualTrain":
        start = start_station or run.origin
        epoch = timetable.departure_epoch(run, start, kw.pop("start_epoch", 1_797_400_000.0))
        wait = kw.get("wait_before_s", 30.0)
        return cls(track, run.direction, start, stops=run.stops, start_epoch=epoch - wait, **kw)

    def _rotation(self) -> np.ndarray:
        y, p = math.radians(self.phone_yaw_deg), math.radians(self.phone_pitch_deg)
        rz = np.array([[math.cos(y), -math.sin(y), 0], [math.sin(y), math.cos(y), 0], [0, 0, 1]])
        rx = np.array([[1, 0, 0], [0, math.cos(p), -math.sin(p)], [0, math.sin(p), math.cos(p)]])
        return rx @ rz  # train frame (x forward, y left, z up) -> phone frame

    def _allowed(self, c: float, stop_c: float) -> float:
        """Speed allowed here: 90 % of the limit, braking curves to the next stop and to
        lower limits within 1.5 km."""
        v = 0.9 * self.track.limit_at(c) / 3.6
        dist = (stop_c - c) * self.sign
        v = min(v, max(0.4, math.sqrt(max(0.0, 2 * BRAKE * dist))))
        for d in range(50, 1501, 50):
            cc = c + self.sign * d
            if (cc - stop_c) * self.sign > 0:
                break
            vl = 0.9 * self.track.limit_at(cc) / 3.6
            v = min(v, math.sqrt(vl * vl + 2 * BRAKE * d))
        return v

    def packets(self):
        """Yield the phone's messages (dicts), 10 per second."""
        rng, n = self.rng, self.noise
        t = 0.0
        c, v, a = self.c0, 0.0, 0.0
        seq = 0
        stop_i = 0
        dwell_left = self.wait_before_s
        next_fix = 0.0
        elev0 = self.track.elevation_at(c)
        imu_t = 0.0
        while True:
            # dynamics
            if dwell_left > 0:
                a, v = 0.0, 0.0
                dwell_left -= DT
            elif stop_i < len(self.stop_ch):
                target = self.stop_ch[stop_i]
                va = self._allowed(c, target)
                acc_cap = ACCEL * max(0.35, 1.0 - v / 25.0)
                if v < va - 0.2:
                    a = acc_cap
                elif v > va + 0.05:
                    a = -min(1.0, (v - va) / DT * 0.5 + BRAKE * 0.6)
                else:
                    a = 0.0
                v = max(0.0, v + a * DT)
                c += self.sign * v * DT
                if (c - target) * self.sign >= -0.3:
                    c, v, a = target, 0.0, 0.0
                    stop_i += 1
                    dwell_left = self.dwell_s if stop_i < len(self.stop_ch) else self.end_dwell_s
            else:
                break  # stood its time at the last stop
            t += DT
            seq += 1
            t_ms = int(round((self.start_epoch + t) * 1000))
            if abs(t - round(t)) < 1e-6:
                self.truth.append((round(t), c, v))

            # accelerometer, 5 samples per packet
            imu = []
            for k in range(5):
                vib = n.vibration * min(1.0, v / 5.0)
                f_train = np.array([a + rng.gauss(0, vib), rng.gauss(0, vib), G + rng.gauss(0, vib)])
                f_phone = self._rot @ f_train + np.array([rng.gauss(0, n.imu_sigma) for _ in range(3)])
                imu.append({"dt_ms": k * 20, "ax": round(float(f_phone[0]), 4),
                            "ay": round(float(f_phone[1]), 4), "az": round(float(f_phone[2]), 4)})
                imu_t += 0.02
            h = self.track.elevation_at(c)
            pkt = {"type": "sensors", "v": 1, "trip": self.trip, "seq": seq, "t_mono_ms": int(t * 1000),
                   "t_utc_ms": t_ms, "imu": imu,
                   "baro_hpa": round(1013.25 * (1 - h / 44330.0) ** 5.255 + rng.gauss(0, n.baro_sigma_hpa), 3),
                   "device": {"battery": 0.8, "charging": True}}
            if t + 1e-9 >= next_fix:
                next_fix += 1.0
                in_gap = n.gap_s is not None and n.gap_s[0] <= t < n.gap_s[0] + n.gap_s[1]
                if not in_gap and rng.random() >= n.dropout:
                    pkt["gnss"] = self._fix(t_ms, c, v, rng)
            yield pkt
        self.end_t = t
        _ = elev0

    def _fix(self, t_ms: int, c: float, v: float, rng: random.Random) -> dict:
        n = self.noise
        lat, lon = self.track.latlon_at(c)
        e, nn = rng.gauss(0, n.gnss_sigma_m), rng.gauss(0, n.gnss_sigma_m)
        if rng.random() < n.outlier:
            ang = rng.uniform(0, 2 * math.pi)
            r = rng.uniform(60, 150)
            e, nn = r * math.cos(ang), r * math.sin(ang)
        lat += nn / 111_320.0
        lon += e / (111_320.0 * math.cos(math.radians(lat)))
        spd = max(0.0, v + rng.gauss(0, n.speed_sigma_mps)) if v > 0.05 else abs(rng.gauss(0, 0.05))
        return {"t_fix_ms": t_ms, "lat": round(lat, 7), "lon": round(lon, 7), "alt_m": 450.0,
                "acc_h_m": round(n.gnss_acc_m + abs(rng.gauss(0, 1)), 1), "acc_v_m": 6.0,
                "spd_mps": round(spd, 3), "spd_acc_mps": 0.4, "bearing": 0.0, "sats": 15}
