"""1 s samples -> rows on the fixed 50 m grid (bin k covers chainage [50k, 50k+50) from
Toshkent-Janubiy). Each 1 s interval is split between the bins it crosses in
proportion to distance, so time, energy and stops add up exactly.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, replace

from .track import BIN_M, Track

BIN_COLUMNS = [
    "trip", "direction", "bin", "s_m", "t_in_s", "t_out_s", "dt_s",
    "v_in_kmh", "v_out_kmh", "v_mean_kmh", "v_min_kmh", "v_max_kmh", "a_mean_mps2",
    "energy_kwh", "regen_kwh", "net_kwh", "advice_kmh", "coast_frac", "limit_kmh",
    "gps_quality", "n_fixes", "baro_dh_m", "stopped", "stop_station", "stop_s", "partial",
]


@dataclass
class Sample:
    t: float  # trip time (s)
    chainage: float
    speed: float  # m/s
    accel: float
    energy_kwh: float | None = None  # cumulative, traction
    regen_kwh: float | None = None  # cumulative, regenerated
    advice_kmh: float | None = None
    coast: bool = False
    quality: str = "good"
    n_fixes: int = 0
    baro_alt_m: float | None = None
    station: str | None = None  # standing at this station


@dataclass
class _Bin:
    k: int
    t_in: float
    v_in: float
    e_in: float | None
    r_in: float | None
    h_in: float | None
    v_min: float = math.inf
    v_max: float = 0.0
    time: float = 0.0
    dist: float = 0.0
    a_int: float = 0.0
    adv_int: float = 0.0
    adv_time: float = 0.0
    coast_time: float = 0.0
    stop_time: float = 0.0
    stop_station: str | None = None
    n_fixes: int = 0
    qualities: dict = field(default_factory=dict)


QUALITY_ORDER = ["good", "fair", "gap", "lost", "finding"]


class BinAccumulator:
    def __init__(self, track: Track, trip: str, direction: str):
        self.track = track
        self.trip = trip
        self.direction = direction
        self.prev: Sample | None = None
        self.cur: _Bin | None = None
        self.rows: list[dict] = []
        self.first = True

    def add(self, s: Sample) -> list[dict]:
        """Feed the next 1 s sample; returns bins finished by it."""
        done: list[dict] = []
        p = self.prev
        if p is not None:
            # a train does not go back: jitter while standing on a bin edge stays in its bin
            back = s.chainage < p.chainage if self.direction == "up" else s.chainage > p.chainage
            if back:
                s = replace(s, chainage=p.chainage)
        self.prev = s
        if p is None:
            self.cur = self._open(self.track.bin_of(s.chainage), s, s)
            return done
        dc = s.chainage - p.chainage
        dt = s.t - p.t
        if dt <= 0:
            return done
        # boundaries crossed between p and s, in order of travel
        pieces: list[tuple[float, int]] = []  # (fraction where the piece ends, next bin)
        k = self.cur.k
        if abs(dc) > 1e-9:
            step = 1 if dc > 0 else -1
            while True:
                edge = (k + 1) * BIN_M if step > 0 else k * BIN_M
                f = (edge - p.chainage) / dc
                if not 0.0 <= f < 1.0:
                    break
                nk = k + step
                if nk < 0 or nk >= self.track.n_bins:
                    break
                pieces.append((f, nk))
                k = nk
        f0 = 0.0
        for f, nk in pieces:
            self._accumulate(p, s, f0, f)
            at = _lerp_sample(p, s, f)
            done.append(self._close(at, partial=self.first))
            self.first = False
            self.cur = self._open(nk, at, at)
            f0 = f
        self._accumulate(p, s, f0, 1.0)
        self.rows.extend(done)
        return done

    def finish(self) -> list[dict]:
        if self.cur is None or self.prev is None:
            return []
        row = self._close(self.prev, partial=True)
        self.cur = None
        self.rows.append(row)
        return [row]

    # ── internals ───────────────────────────────────────────────────────────
    def _open(self, k: int, at: Sample, _s: Sample) -> _Bin:
        return _Bin(k=k, t_in=at.t, v_in=at.speed, e_in=at.energy_kwh, r_in=at.regen_kwh,
                    h_in=at.baro_alt_m, v_min=at.speed, v_max=at.speed)

    def _accumulate(self, p: Sample, s: Sample, f0: float, f1: float) -> None:
        b = self.cur
        dt = (s.t - p.t) * (f1 - f0)
        a, c = _lerp_sample(p, s, f0), _lerp_sample(p, s, f1)
        b.time += dt
        b.dist += abs(c.chainage - a.chainage)
        b.a_int += 0.5 * (a.accel + c.accel) * dt
        b.v_min = min(b.v_min, a.speed, c.speed)
        b.v_max = max(b.v_max, a.speed, c.speed)
        if s.advice_kmh is not None:
            b.adv_int += s.advice_kmh * dt
            b.adv_time += dt
        if s.coast:
            b.coast_time += dt
        if s.station and s.speed < 0.3 and p.speed < 0.3:
            b.stop_time += dt
            b.stop_station = s.station
        if f1 >= 1.0:
            b.n_fixes += s.n_fixes
            b.qualities[s.quality] = b.qualities.get(s.quality, 0) + 1

    def _close(self, at: Sample, partial: bool) -> dict:
        b = self.cur
        e = None if b.e_in is None or at.energy_kwh is None else at.energy_kwh - b.e_in
        r = None if b.r_in is None or at.regen_kwh is None else at.regen_kwh - b.r_in
        worst = max(b.qualities, key=lambda q: (b.qualities[q], -QUALITY_ORDER.index(q))) \
            if b.qualities else ""
        return {
            "trip": self.trip, "direction": self.direction, "bin": b.k, "s_m": int(b.k * BIN_M),
            "t_in_s": round(b.t_in, 2), "t_out_s": round(at.t, 2), "dt_s": round(b.time, 2),
            "v_in_kmh": round(b.v_in * 3.6, 2), "v_out_kmh": round(at.speed * 3.6, 2),
            "v_mean_kmh": round(b.dist / b.time * 3.6, 2) if b.time > 0 else round(at.speed * 3.6, 2),
            "v_min_kmh": round(b.v_min * 3.6, 2), "v_max_kmh": round(b.v_max * 3.6, 2),
            "a_mean_mps2": round(b.a_int / b.time, 3) if b.time > 0 else 0.0,
            "energy_kwh": None if e is None else round(e, 4),
            "regen_kwh": None if r is None else round(r, 4),
            "net_kwh": None if e is None or r is None else round(e - r, 4),
            "advice_kmh": round(b.adv_int / b.adv_time, 1) if b.adv_time > 0 else None,
            "coast_frac": round(b.coast_time / b.time, 2) if b.time > 0 else 0.0,
            "limit_kmh": self.track.limit_at(b.k * BIN_M + BIN_M / 2),
            "gps_quality": worst, "n_fixes": b.n_fixes,
            "baro_dh_m": None if b.h_in is None or at.baro_alt_m is None
            else round(at.baro_alt_m - b.h_in, 2),
            "stopped": int(b.stop_time > 0), "stop_station": b.stop_station or "",
            "stop_s": round(b.stop_time, 1), "partial": int(partial),
        }


def _lerp(a, b, f):
    if a is None or b is None:
        return b if f >= 1.0 else a
    return a + (b - a) * f


def _lerp_sample(p: Sample, s: Sample, f: float) -> Sample:
    if f <= 0.0:
        return p
    if f >= 1.0:
        return s
    return Sample(
        t=_lerp(p.t, s.t, f), chainage=_lerp(p.chainage, s.chainage, f),
        speed=_lerp(p.speed, s.speed, f), accel=_lerp(p.accel, s.accel, f),
        energy_kwh=_lerp(p.energy_kwh, s.energy_kwh, f), regen_kwh=_lerp(p.regen_kwh, s.regen_kwh, f),
        advice_kmh=s.advice_kmh, coast=s.coast, quality=s.quality, n_fixes=0,
        baro_alt_m=_lerp(p.baro_alt_m, s.baro_alt_m, f), station=s.station,
    )
