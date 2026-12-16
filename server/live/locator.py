"""Where the train is: first fix anywhere on the line, then map matching near the
filtered position, outlier rejection, standstill and direction.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass

import numpy as np

from .imu import ImuAxis
from .kalman import AlongTrackKF
from .track import Track

LOCK_FIXES = 5  # consecutive agreeing fixes needed for the first position
LOCK_MAX_ACC_M = 20.0
LOCK_MAX_OFFSET_M = 50.0
TRACK_MAX_ACC_M = 30.0
TRACK_MAX_OFFSET_M = 30.0
RELOCK_AFTER = 8  # consecutive rejected but self-consistent fixes -> jump there
STAND_SPEED_MPS = 0.3
DIRECTION_AFTER_M = 50.0
MAX_SPEED_MPS = 40.0
DR_ACCEL_S = 60.0  # without a fix for longer, hold the speed: no IMU, no acceleration guess
GRAVITY_DELAY_S = 4.0


@dataclass
class Fix:
    t: float
    chainage: float
    offset: float
    acc_h: float
    speed: float | None
    speed_acc: float | None
    lat: float
    lon: float


class Locator:
    def __init__(self, track: Track, phone_from_front_m: float = 0.0):
        self.track = track
        self.phone_from_front_m = phone_from_front_m
        self.kf: AlongTrackKF | None = None
        self.t: float | None = None  # filter time (s)
        self.candidates: deque[Fix] = deque(maxlen=LOCK_FIXES)
        self.rejected: deque[Fix] = deque(maxlen=RELOCK_AFTER)
        self.direction: str | None = None
        self.direction_source: str | None = None
        self.lock_chainage: float | None = None
        self.standing = False
        self.last_fix: Fix | None = None
        self.last_fix_t: float | None = None
        self.fixes_used = 0
        self.fixes_rejected = 0
        self.imu = ImuAxis()
        self.relocks = 0
        self.standing_since: float | None = None
        self._grav_pending: deque = deque()
        self._depart_acc: deque = deque(maxlen=25)  # 0.5 s at 50 Hz

    def _set_standing(self, value: bool) -> None:
        if value == self.standing:
            return
        self.standing = value
        self.standing_since = None
        self._grav_pending.clear()
        self._depart_acc.clear()

    # ── state ───────────────────────────────────────────────────────────────
    @property
    def locked(self) -> bool:
        return self.kf is not None

    @property
    def direction_sure(self) -> bool:
        """Direction seen from movement or set by the driver (not a timetable guess)."""
        return self.direction_source in ("movement", "driver")

    @property
    def sign(self) -> float:
        return -1.0 if self.direction == "down" else 1.0

    def chainage(self) -> float | None:
        """Chainage of the front of the train."""
        if self.kf is None:
            return None
        s = self.kf.s + self.sign * self.phone_from_front_m
        return float(min(self.track.length_m, max(0.0, s)))

    def _travel_sign(self) -> float:
        """+1 along the travel direction; before it is seen, the way the filter moves."""
        if self.direction_sure or self.kf is None:
            return self.sign
        return 1.0 if self.kf.v >= 0 else -1.0

    def speed(self) -> float:
        """Speed along the direction of travel (m/s, >= 0)."""
        return 0.0 if self.kf is None else max(0.0, self._travel_sign() * self.kf.v)

    def accel(self) -> float:
        return 0.0 if self.kf is None else self._travel_sign() * self.kf.a

    def quality(self, now: float) -> str:
        if self.kf is None:
            return "finding"
        if self.last_fix_t is None or now - self.last_fix_t > 30:
            return "lost"
        if now - self.last_fix_t > 5:
            return "gap"
        f = self.last_fix
        if f and f.acc_h <= 10 and f.offset <= 15:
            return "good"
        return "fair"

    def _dead_reckoning(self) -> bool:
        return self.last_fix_t is not None and self.t is not None and self.t - self.last_fix_t > DR_ACCEL_S

    def set_direction(self, direction: str, source: str) -> None:
        """Set from the timetable or the driver; movement overrides a guess."""
        if self.direction_source == "movement" and source != "driver":
            return
        self.direction, self.direction_source = direction, source

    # ── inputs ──────────────────────────────────────────────────────────────
    def advance(self, t: float) -> None:
        if self.kf is None:
            self.t = t
            return
        if self.t is not None and t > self.t:
            self.kf.predict(t - self.t)
            if self.standing:
                self.kf.hold()
            if self.direction_sure:
                self.kf.no_reverse(self.sign)
            # dead reckoning through a GNSS gap (tunnel, dead phone GPS): keep the last
            # speed, never extrapolate an acceleration for minutes, never above the
            # line's top speed, and stop at the line's ends
            if self.last_fix_t is not None and t - self.last_fix_t > DR_ACCEL_S:
                self.kf.x[2] = 0.0
            self.kf.x[1] = min(MAX_SPEED_MPS, max(-MAX_SPEED_MPS, self.kf.x[1]))
            if self.kf.x[0] <= 0.0 or self.kf.x[0] >= self.track.length_m:
                self.kf.x[1] = self.kf.x[2] = 0.0
            self.kf.x[0] = min(self.track.length_m, max(0.0, self.kf.x[0]))
        self.t = t if self.t is None else max(self.t, t)

    def on_imu(self, t: float, acc: np.ndarray) -> None:
        self.imu.add(acc)
        # gravity: learn from a sample only once the train has stood for 4 s after it,
        # so the first seconds of a departure (GNSS still says ~0, fixes may be
        # missing) never count as "still"
        if self.standing:
            if self.standing_since is None:
                self.standing_since = t
            self._grav_pending.append((t, acc))
            while self._grav_pending and self._grav_pending[0][0] < t - GRAVITY_DELAY_S:
                ts, a0 = self._grav_pending.popleft()
                if ts >= self.standing_since + 1.0:
                    self.imu.learn_gravity(a0)
            # the accelerometer sees a departure before GNSS does
            a_long = self.imu.longitudinal(acc)
            if a_long is not None:
                self._depart_acc.append(a_long)
                if len(self._depart_acc) == self._depart_acc.maxlen and \
                        float(np.mean(self._depart_acc)) > 0.2:
                    self._set_standing(False)
            return
        if self.kf is not None and self.direction_sure:
            self.imu.learn_axis(acc, self.accel())

    def imu_accel(self, acc: np.ndarray) -> float | None:
        a = self.imu.longitudinal(acc)
        return None if a is None else self.sign * a  # in chainage frame

    def on_gnss(self, t: float, lat: float, lon: float, acc_h: float | None,
                speed: float | None, speed_acc: float | None) -> str:
        """Feed one fix (t in s). Returns 'locked', 'used', 'rejected' or 'waiting'."""
        acc_h = 99.0 if acc_h is None else float(acc_h)
        if self.kf is None:
            return self._try_lock(t, lat, lon, acc_h, speed, speed_acc)

        self.advance(t)
        if acc_h > TRACK_MAX_ACC_M:
            return self._reject(None)
        c, off = self.track.project(lat, lon, near_m=self.kf.s, window_m=1500.0)
        if self.t is not None and self.t > t:
            c += self.kf.v * (self.t - t)  # the filter is already past the fix time
        if off > TRACK_MAX_OFFSET_M:
            # not near where the filter thinks: maybe the filter is wrong (a long gap),
            # so look along the whole line, which lets _reject relock there
            c, off = self.track.project(lat, lon)
            return self._reject(Fix(t, c, off, acc_h, speed, speed_acc, lat, lon))
        fix = Fix(t, c, off, acc_h, speed, speed_acc, lat, lon)
        sigma = max(3.0, acc_h)
        gate = 50.0 + 3.0 * math.sqrt(max(self.kf.P[0, 0], 0.0))
        if abs(c - self.kf.s) > gate:
            return self._reject(fix)

        self.rejected.clear()
        self.last_fix, self.last_fix_t = fix, t
        self.fixes_used += 1
        moving_gnss = speed is not None and speed >= STAND_SPEED_MPS
        quiet = self.imu.quiet()
        self._set_standing((not moving_gnss) and (quiet is None or quiet) and speed is not None)
        if self.standing:
            self.kf.hold()
            if abs(c - self.kf.s) > 30.0:  # moved while we thought it stood
                self.kf.update_position(c, sigma)
            return "used"

        self.kf.update_position(c, sigma)
        if speed is not None:
            if not self.direction_sure:
                # direction not seen yet: sign from the drift since the lock, if clear
                trend = self.kf.s - (self.lock_chainage if self.lock_chainage is not None else self.kf.s)
                s_sign = (1.0 if trend > 0 else -1.0) if abs(trend) >= 10.0 else (
                    (1.0 if self.kf.v > 0 else -1.0) if abs(self.kf.v) >= 0.5 else None)
            else:
                s_sign = self.sign
            if s_sign is not None:
                self.kf.update_speed(s_sign * speed, max(0.3, speed_acc or 0.5))
        self._detect_direction()
        if self.direction_sure:
            self.kf.no_reverse(self.sign)
        return "used"

    def on_imu_accel(self, a_chainage: float) -> None:
        if self.kf is not None and not self.standing and not self._dead_reckoning():
            self.kf.update_acceleration(a_chainage, 0.25)

    # ── helpers ─────────────────────────────────────────────────────────────
    def _try_lock(self, t, lat, lon, acc_h, speed, speed_acc) -> str:
        self.t = t
        if acc_h > LOCK_MAX_ACC_M:
            self.candidates.clear()
            return "waiting"
        near = self.candidates[-1].chainage if self.candidates else None
        c, off = self.track.project(lat, lon, near_m=near, window_m=2000.0) if near is not None \
            else self.track.project(lat, lon)
        if off > LOCK_MAX_OFFSET_M:
            self.candidates.clear()
            return "waiting"
        fix = Fix(t, c, off, acc_h, speed, speed_acc, lat, lon)
        if self.candidates:
            # consecutive fixes must agree with the speed GNSS reports, so one jump
            # (multipath at a platform) cannot pass as a position
            prev = self.candidates[-1]
            dt = max(1e-3, t - prev.t)
            v = max(speed or 0.0, prev.speed or 0.0) if speed is not None else MAX_SPEED_MPS
            if abs(c - prev.chainage) > 3.0 * max(acc_h, prev.acc_h, 5.0) + (v + 2.0) * dt:
                self.candidates.clear()
        self.candidates.append(fix)
        if len(self.candidates) < LOCK_FIXES:
            return "waiting"

        fixes = list(self.candidates)
        first, last = fixes[0], fixes[-1]
        span_t = max(1e-3, last.t - first.t)
        # a straight line through the fixes: robust start position and speed
        ts = np.array([f.t - last.t for f in fixes])
        cs = np.array([f.chainage for f in fixes])
        slope, icpt = np.polyfit(ts, cs, 1) if span_t > 0.5 else (0.0, float(np.median(cs)))
        moving = last.speed is not None and last.speed >= STAND_SPEED_MPS
        v0 = float(slope) if moving else 0.0
        c0 = float(icpt) if moving else float(np.median(cs))
        self.kf = AlongTrackKF(c0, v0=v0, pos_var=max(9.0, last.acc_h ** 2))
        self.lock_chainage = c0
        self.last_fix, self.last_fix_t = last, t
        self.fixes_used += LOCK_FIXES
        self._set_standing(speed is not None and speed < STAND_SPEED_MPS)
        if self.standing:
            self.kf.hold()
        self._detect_direction()
        return "locked"

    def _reject(self, fix: Fix | None) -> str:
        self.fixes_rejected += 1
        if fix is None:
            return "rejected"
        if self.rejected:
            prev = self.rejected[-1]
            dt = max(1e-3, fix.t - prev.t)
            if abs(fix.chainage - prev.chainage) > 30.0 + MAX_SPEED_MPS * dt or fix.offset > TRACK_MAX_OFFSET_M:
                self.rejected.clear()
        if fix.offset <= TRACK_MAX_OFFSET_M:
            self.rejected.append(fix)
        if len(self.rejected) >= RELOCK_AFTER:
            # the filter is wrong, not the fixes: start again from them
            last = self.rejected[-1]
            first = self.rejected[0]
            v = (last.chainage - first.chainage) / max(1e-3, last.t - first.t)
            self.kf = AlongTrackKF(last.chainage, v0=v, pos_var=max(9.0, last.acc_h ** 2))
            self.t = last.t
            self.last_fix, self.last_fix_t = last, last.t
            self.rejected.clear()
            self.relocks += 1
            return "relocked"
        return "rejected"

    def _detect_direction(self) -> None:
        if self.direction_source in ("movement", "driver") or self.lock_chainage is None:
            return
        moved = self.kf.s - self.lock_chainage
        # 50 m from the lock and the filter moving the same way at walking speed or more
        if abs(moved) >= DIRECTION_AFTER_M and self.kf.v * moved > 0 and abs(self.kf.v) >= 1.0:
            self.direction = "up" if moved > 0 else "down"
            self.direction_source = "movement"
