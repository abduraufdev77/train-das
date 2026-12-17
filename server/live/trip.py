"""One live trip: every message from the phone (or a replay, or the virtual train) goes
in here; out come acks, a state message per second, 1 s rows and 50 m bins.

Everything runs on the data's own clock (the phone's UTC), so a replay at 20x gives
the same result as the live trip. The raw log is written before anything is done
with a message, and a trip folder that already has a raw log is rebuilt from it, so
a laptop restart loses nothing.
"""

from __future__ import annotations

import csv
import json
import math
import os
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Protocol

import numpy as np

from .bins import BIN_COLUMNS, BinAccumulator, Sample
from .locator import Locator
from .timetable import Run, Timetable, local_hhmm
from .track import BIN_M, Track

SCHEMA_VERSION = 1
STANDING_MPS = 0.5
DEPART_MPS = 0.5
HOLD_S = 5.0
HOLD_STEP_KMH = 3.0
# the system's approach to a stop (the RL model knows no stations), as the web simulator (engine/sim.ts)
STOP_BRAKE_MPS2 = 0.5  # ER9E planning brake rate (rolling_stock.json brake_service_planning_mps2)
STOP_TICK_S = 5.0  # one advice period of reaction time before braking
MAX_TICK_GAP_S = 30
# a sample that reached the server this much later than usual came after a gap in the link:
# its advice was never on the driver's screen (the phone shows it as paused after 3 s)
LATE_S = 3.0

ROW_COLUMNS = [
    "t_utc", "trip_s", "policy_s", "chainage_m", "bin", "speed_kmh", "accel_mps2", "limit_kmh",
    "lat", "lon", "quality", "n_fixes", "standing", "station", "direction", "run",
    "advice_kmh", "advice_mode", "shown_kmh", "shown_mode", "real_kwh", "regen_kwh", "rl_kwh",
    "baro_hpa", "baro_alt_m",
    # seconds this sample reached the server later than usual (resent after a gap in the link)
    "late_s",
    # the model's two simulators, as the web Live page's feed (live_feed.csv)
    "distance_m", "gps_offset_m", "rl_output", "rl_command", "rl_pos_m", "rl_speed_kmh",
    "driver_ratio", "driver_command", "driver_pos_m", "driver_speed_kmh",
]

# The web Live page's "Download CSV" columns (feat/live-api-client, LivePage.tsx).
LIVE_FEED_COLUMNS = [
    "time_s", "lon", "lat", "gps_offset_m", "distance_m", "speed_kmh", "limit_kmh", "rl_output",
    "rl_command", "rl_pos_m", "rl_speed_kmh", "rl_energy_kwh", "driver_ratio", "driver_command",
    "driver_pos_m", "driver_speed_kmh", "driver_energy_kwh",
]

FEED_KEYS = ("distance_m", "gps_offset_m", "rl_output", "rl_command", "rl_pos_m", "rl_speed_kmh",
             "driver_ratio", "driver_command", "driver_pos_m", "driver_speed_kmh")
AUTO_FINISH_S = 60.0  # standing this long at the run's last station closes the trip

RESULT_COLUMNS = [
    "trip_id", "direction", "rolling_stock", "driver_profile", "season", "train_mass_t", "s_m", "km",
    "leg", "dist_to_next_stop_m", "gradient_permille", "curve_radius_m", "limit_kmh", "elevation_m",
    "speed_kmh", "suggested_kmh", "das_advice", "ref_speed_kmh", "time_s", "ref_time_s",
    "energy_kwh", "ref_energy_kwh",
]


class Advisor(Protocol):
    """The RL model and the NeTrainSim mirrors of the real and the RL train."""

    def start(self, direction: str, chainage_m: float) -> None: ...

    def step(self, trip_s: float, policy_s: float, chainage_m: float, speed_mps: float,
             accel_mps2: float) -> dict: ...
    # returns target_kmh, coast, real_kwh, regen_kwh, rl_kwh, error

    def close(self) -> None: ...


def baro_altitude(hpa: float, p0: float = 1013.25) -> float:
    return 44330.0 * (1.0 - (hpa / p0) ** (1.0 / 5.255))


@dataclass
class Stop:
    station: str
    arrived_t: float | None
    departed_t: float | None
    scheduled_dep_t: float | None

    def as_dict(self) -> dict:
        on_time = None
        if self.scheduled_dep_t is not None and self.arrived_t is not None:
            on_time = self.arrived_t <= self.scheduled_dep_t + 59  # timetable is to the minute
        return {
            "station": self.station,
            "arrived": None if self.arrived_t is None else local_hhmm(self.arrived_t),
            "departed": None if self.departed_t is None else local_hhmm(self.departed_t),
            "scheduled_dep": None if self.scheduled_dep_t is None else local_hhmm(self.scheduled_dep_t),
            "arrived_t": self.arrived_t, "departed_t": self.departed_t,
            "scheduled_dep_t": self.scheduled_dep_t, "on_time": on_time,
            "dwell_s": None if self.arrived_t is None or self.departed_t is None
            else round(self.departed_t - self.arrived_t, 1),
        }


class AdviceHold:
    """What the driver sees: a new number at most every 5 s and only on a change of
    3 km/h or more; a mode change or a drop for a lower limit ahead shows at once."""

    def __init__(self):
        self.kmh: float | None = None
        self.mode: str | None = None
        self.since: float = 0.0

    def update(self, now: float, kmh: float, mode: str, limit_ahead_kmh: float) -> tuple[float, str, float]:
        if self.kmh is None or mode != self.mode:
            change = True
        elif kmh < self.kmh - HOLD_STEP_KMH and limit_ahead_kmh < self.kmh:
            change = True
        else:
            change = abs(kmh - self.kmh) >= HOLD_STEP_KMH and now - self.since >= HOLD_S
        if change:
            self.kmh, self.mode, self.since = kmh, mode, now
        return self.kmh, self.mode, now - self.since


class LiveTrip:
    def __init__(self, trip_id: str, directory: Path, track: Track, timetable: Timetable,
                 plan: dict | None = None, advisor_factory: Callable[[str], Advisor] | None = None,
                 deadlines: dict | None = None, rebuild: bool = True):
        self.id = trip_id
        self.dir = Path(directory)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.track = track
        self.timetable = timetable
        self.plan = plan or {}
        self.advisor_factory = advisor_factory
        self.deadlines = deadlines or {"up": 7680.0, "down": 7560.0}
        self.lock = threading.RLock()
        self.listeners: list[Callable[[dict], None]] = []
        self._reset_state()
        self._raw = None
        if rebuild and (self.dir / "raw.jsonl").is_file():
            self._rebuild()
        self._raw = open(self.dir / "raw.jsonl", "a", buffering=1)
        self._last_sync = time.monotonic()

    # ── state ───────────────────────────────────────────────────────────────
    def _reset_state(self):
        self.mode = "real"
        self.phone_from_front_m = 0.0
        self.locator = Locator(self.track)
        self.acked = 0  # every sequence number <= acked is stored
        self.pending: set[int] = set()
        self.seen_seq = 0
        self.next_tick: float | None = None
        self.t: float | None = None  # data time of the last tick
        self.start_t: float | None = None  # first tick with a position
        self.depart_t: float | None = None
        self.start_station: str | None = None
        self.run: Run | None = None
        self.run_fixed = False
        self.run_origin_t: float | None = None
        self.advisor: Advisor | None = None
        self.advisor_direction: str | None = None
        self.advisor_error: str | None = None
        self.advice: dict = {}
        self.hold = AdviceHold()
        self.sys_stop: str | None = None  # the stop the system is bringing the train to
        self.sys_v: float | None = None  # speed (m/s) when its approach began; None = the model advises
        self.sys_left: str | None = None  # the stop the train last stood at (never approached again)
        self._rx: float | None = None  # when the message being processed reached the server
        self._lag_min: float | None = None
        self._late_s: float | None = None
        self.energy = {"real_kwh": None, "regen_kwh": None, "rl_kwh": None}
        self.bins: BinAccumulator | None = None
        self._pre_bins: list[Sample] = []
        self.stops: list[Stop] = []
        self.n_fix_tick = 0
        self.baro_hpa: float | None = None
        self.late_packets = 0
        self.dup_packets = 0
        self.finished = False
        self.after_finish = 0  # packets acked but ignored after the trip was closed
        self.auto_finish = False  # set when the train has stood at its last station
        self.finished_by: str | None = None  # "driver" or "arrival"
        self.state: dict | None = None
        self.forced_direction: str | None = None
        self._rows_f = None
        self._bins_f = None

    def _open_outputs(self):
        if self._rows_f is None:
            new = not (self.dir / "rows_1s.csv").is_file() or self._rebuilding
            self._rows_f = open(self.dir / "rows_1s.csv", "w" if new else "a", newline="", buffering=1)
            self._rows = csv.DictWriter(self._rows_f, ROW_COLUMNS, extrasaction="ignore")
            if new:
                self._rows.writeheader()
            newb = not (self.dir / "bins_50m.csv").is_file() or self._rebuilding
            self._bins_f = open(self.dir / "bins_50m.csv", "w" if newb else "a", newline="", buffering=1)
            self._binw = csv.DictWriter(self._bins_f, BIN_COLUMNS)
            if newb:
                self._binw.writeheader()

    _rebuilding = False

    def _rebuild(self):
        """Process the raw log again (after a restart), without sending anything."""
        self._rebuilding = True
        try:
            with open(self.dir / "raw.jsonl") as f:
                for line in f:
                    try:
                        msg = json.loads(line)
                    except json.JSONDecodeError:
                        continue  # a line cut by a crash
                    m = msg.get("msg", msg)
                    self._rx = msg.get("rx") if isinstance(msg.get("rx"), (int, float)) else None
                    if self.finished:
                        # a log from before packets after finish were refused: count, don't use
                        if m.get("type") == "sensors" and isinstance(m.get("seq"), int):
                            self._ack_only(m["seq"])
                        continue
                    self._process(m)
        finally:
            self._rebuilding = False

    # ── input ───────────────────────────────────────────────────────────────
    def handle(self, msg: dict) -> list[dict]:
        """One message in; the messages to send back out."""
        with self.lock:
            if not isinstance(msg, dict) or "type" not in msg:
                return [{"type": "error", "error": "message needs a type"}]
            kind = msg["type"]
            if kind == "sensors":
                seq = msg.get("seq")
                if not isinstance(seq, int) or seq < 1:
                    return [{"type": "error", "error": "sensors needs seq >= 1"}]
                if seq <= self.acked or seq in self.pending:
                    self.dup_packets += 1
                    return [self._ack()]
            if self.finished and kind == "sensors":
                # a closed trip takes nothing more, but the phone may still empty its queue
                self._ack_only(seq)
                return [self._ack()]
            if kind in ("ping", "hello"):
                out = [self._ack()]
                if kind == "ping":
                    out.append({"type": "pong", "t": msg.get("t")})
                if kind == "hello" and self.state:
                    out.append(self.state)
                if kind == "hello" and self.finished:
                    out.append({"type": "finished", "trip": self.id, "files": self.files()})
                return out
            if self.finished and kind != "finish":
                return [self._ack()]
            self._rx = round(time.time(), 3)
            self._raw.write(json.dumps({"rx": self._rx, "msg": msg}, separators=(",", ":")) + "\n")
            if time.monotonic() - self._last_sync > 1.0:
                self._raw.flush()
                os.fsync(self._raw.fileno())
                self._last_sync = time.monotonic()
            states = self._process(msg)
            return [self._ack()] + states

    def _ack_only(self, seq: int) -> None:
        self.pending.add(seq)
        while self.acked + 1 in self.pending:
            self.acked += 1
            self.pending.discard(self.acked)
        self.after_finish += 1

    def _ack(self) -> dict:
        return {"type": "ack", "trip": self.id, "seq": self.acked}

    def _process(self, msg: dict) -> list[dict]:
        kind = msg.get("type")
        if kind == "sensors":
            return self._sensors(msg)
        if kind == "start_trip":
            self.mode = msg.get("mode", self.mode)
            self.phone_from_front_m = float(msg.get("phone_from_front_m", 0.0) or 0.0)
            self.locator.phone_from_front_m = self.phone_from_front_m
            d = msg.get("direction")
            if d in ("up", "down"):
                self.forced_direction = d
                self.locator.set_direction(d, "driver")
            run = msg.get("run")
            if run and run in self.timetable.by_id:
                self.run, self.run_fixed = self.timetable.by_id[run], True
                if self.forced_direction is None:
                    self.forced_direction = self.run.direction
                    self.locator.set_direction(self.run.direction, "driver")
            return []
        if kind == "mark_station":
            sid = msg.get("station")
            if sid in self.track.station_by_id and self.locator.kf is not None:
                st = self.track.station_by_id[sid]
                self.locator.kf.x[0] = st.chainage_m
            return []
        if kind == "finish":
            return self.finish()
        return []

    def _lateness(self, msg: dict) -> None:
        """How much later than usual this sample arrived. The usual delay is the smallest
        seen (it also holds the phone's clock offset, so the clocks need not agree)."""
        t = msg.get("t_utc_ms")
        if self._rx is None or not isinstance(t, (int, float)):
            self._late_s = None
            return
        lag = self._rx - t / 1000.0
        self._lag_min = lag if self._lag_min is None else min(self._lag_min, lag)
        self._late_s = lag - self._lag_min

    def _sensors(self, msg: dict) -> list[dict]:
        self._lateness(msg)
        seq = msg["seq"]
        self.pending.add(seq)
        while self.acked + 1 in self.pending:
            self.acked += 1
            self.pending.discard(self.acked)
        if self.acked == 0 and self.pending and min(self.pending) > 1 and not self.seen_seq:
            # the phone started counting later (it resumed a trip we do not have)
            self.acked = min(self.pending)
            self.pending.discard(self.acked)
        self.seen_seq = max(self.seen_seq, seq)

        t = msg.get("t_utc_ms")
        if not isinstance(t, (int, float)):
            return []
        t = t / 1000.0
        if self.t is not None and t < self.t - 0.5:
            self.late_packets += 1  # older than the last tick: stored, not used
            return []
        out: list[dict] = []
        if self.next_tick is None:
            self.next_tick = math.floor(t) + 1.0
        if t - self.next_tick > MAX_TICK_GAP_S:
            self.next_tick = float(math.floor(t))
        while self.next_tick <= t:
            st = self._tick(self.next_tick)
            if st:
                out.append(st)
            self.next_tick += 1.0

        loc = self.locator
        loc.advance(t)
        imu = msg.get("imu") or []
        if imu:
            accs = []
            for s in imu:
                try:
                    acc = np.array([float(s["ax"]), float(s["ay"]), float(s["az"])])
                except (KeyError, TypeError, ValueError):
                    continue
                loc.on_imu(t, acc)
                a = loc.imu_accel(acc)
                if a is not None:
                    accs.append(a)
            if accs:
                loc.on_imu_accel(float(np.mean(accs)))
        if isinstance(msg.get("baro_hpa"), (int, float)):
            self.baro_hpa = float(msg["baro_hpa"])
        g = msg.get("gnss")
        if isinstance(g, dict) and isinstance(g.get("lat"), (int, float)) and isinstance(g.get("lon"), (int, float)):
            tf = g.get("t_fix_ms", msg.get("t_utc_ms")) / 1000.0
            r = loc.on_gnss(tf, float(g["lat"]), float(g["lon"]), g.get("acc_h_m"),
                            g.get("spd_mps"), g.get("spd_acc_mps"))
            if r in ("used", "locked", "relocked"):
                self.n_fix_tick += 1
        if self.auto_finish and not self.finished:
            out.extend(self.finish(by="arrival"))
        return out

    # ── one second ──────────────────────────────────────────────────────────
    def _tick(self, t: float) -> dict | None:
        loc = self.locator
        loc.advance(t)
        self.t = t
        ch = loc.chainage()
        state = self._base_state(t)
        if ch is None:
            self.state = state
            self._emit(state)
            return state
        if self.start_t is None:
            self.start_t = t
        speed, accel = loc.speed(), loc.accel()
        standing = speed < STANDING_MPS
        station = self.track.station_at(ch) if standing else None

        if self.start_station is None:
            prev, _ = self.track.neighbours(ch, loc.direction)
            here = self.track.station_at(ch)
            self.start_station = (here or prev).id if (here or prev) else None
        self._choose_direction_and_run(t, ch, standing, station)
        if self.depart_t is None and speed >= DEPART_MPS:
            self.depart_t = t
        self._stops(t, station)
        self._check_end(t, standing, station)
        self._advise(t, ch, speed, accel)

        baro_alt = None if self.baro_hpa is None else baro_altitude(self.baro_hpa)
        trip_s = t - self.start_t
        sample = Sample(
            t=trip_s, chainage=ch, speed=speed, accel=accel,
            energy_kwh=self.energy["real_kwh"], regen_kwh=self.energy["regen_kwh"],
            advice_kmh=self.advice.get("target_kmh"), coast=bool(self.advice.get("coast")),
            quality=loc.quality(t), n_fixes=self.n_fix_tick, baro_alt_m=baro_alt,
            station=station.id if station else None)
        # bins start once the direction is seen; the seconds before wait for it
        self._pre_bins.append(sample)
        if self.bins is None and loc.direction_sure:
            self.bins = BinAccumulator(self.track, self.id, loc.direction)
        if self.bins is not None:
            for smp in self._pre_bins:
                self._write_bins(self.bins.add(smp))
            self._pre_bins.clear()

        state = self._full_state(t, ch, speed, accel, standing, station, state)
        self._write_row(t, trip_s, ch, speed, accel, standing, station, state, baro_alt)
        self.n_fix_tick = 0
        self.state = state
        self._emit(state)
        return state

    def _choose_direction_and_run(self, t, ch, standing, station):
        loc = self.locator
        if loc.direction is None or loc.direction_source == "timetable":
            guess = None
            if station is not None and station.id == self.track.stations[0].id:
                guess = "up"
            elif station is not None and station.id == self.track.stations[-1].id:
                guess = "down"
            elif self.start_station:
                pr = self.timetable.pick_run(self.start_station, None, t)
                guess = pr[0].direction if pr else None
            if guess and loc.direction is None:
                loc.set_direction(guess, "timetable")
        if loc.direction and self.start_station and not self.run_fixed:
            if self.run is None or self.run.direction != loc.direction or (
                    self.depart_t is None and standing):
                pr = self.timetable.pick_run(self.start_station, loc.direction, t)
                if pr:
                    self.run = pr[0]
                elif self.run is not None and self.run.direction != loc.direction:
                    self.run = None  # a run the other way is not this train
        if self.run is not None:
            self.run_origin_t = self.timetable.departure_epoch(self.run, self.run.origin, t)

    def end_station(self) -> str | None:
        """Where this trip ends: the run's terminus, or the end of the line."""
        if self.run is not None:
            return self.run.terminus
        d = self.locator.direction
        if d == "up":
            return self.track.stations[-1].id
        if d == "down":
            return self.track.stations[0].id
        return None

    def _check_end(self, t, standing, station):
        """The trip ends by itself once the train has run and stands at its last
        station for AUTO_FINISH_S (the driver can also finish it any time)."""
        last = self.stops[-1] if self.stops else None
        if (standing and station is not None and self.depart_t is not None and last is not None
                and last.station == station.id == self.end_station() and station.id != self.start_station
                and last.departed_t is None and t - last.arrived_t >= AUTO_FINISH_S):
            self.auto_finish = True

    def _stops(self, t, station):
        last = self.stops[-1] if self.stops else None
        if station is not None:
            if last is None or last.station != station.id or last.departed_t is not None:
                if last is not None and last.station == station.id and last.departed_t is not None \
                        and t - last.departed_t < 60:
                    last.departed_t = None  # a creep along the platform, same stop
                else:
                    sched = self.timetable.departure_epoch(self.run, station.id, t) if self.run else None
                    self.stops.append(Stop(station.id, t, None, sched))
        elif last is not None and last.departed_t is None:
            last.departed_t = t

    def _policy_time(self, t: float) -> float:
        """Trip time as the model counts it: from the run's scheduled departure at its
        origin, scaled so the run's scheduled duration equals the trained deadline."""
        d = self.locator.direction or "up"
        deadline = self.deadlines.get(d, 7680.0)
        if self.run is not None and self.run_origin_t is not None:
            end = self.timetable.departure_epoch(self.run, self.run.terminus, t)
            dur = max(60.0, (end or self.run_origin_t + deadline) - self.run_origin_t)
            return max(0.0, (t - self.run_origin_t) * deadline / dur)
        return 0.0 if self.depart_t is None else t - self.depart_t

    def _advise(self, t, ch, speed, accel):
        loc = self.locator
        if self.advisor_factory is None or loc.direction is None:
            return
        if self.advisor is not None and self.advisor_direction != loc.direction:
            # the direction guess was wrong: start the model again for the other way
            try:
                self.advisor.close()
            except Exception:
                pass
            self.advisor = None
        if self.advisor is None:
            try:
                self.advisor = self.advisor_factory(f"{self.id}-{loc.direction}")
                self.advisor.start(loc.direction, ch)
                self.advisor_direction = loc.direction
                self.advisor_error = None
            except Exception as exc:  # the trip goes on without advice
                self.advisor, self.advisor_error = None, f"{type(exc).__name__}: {exc}"
                return
        trip_s = 0.0 if self.depart_t is None else t - self.depart_t
        try:
            r = self.advisor.step(trip_s, self._policy_time(t), ch, speed, accel)
        except Exception as exc:
            self.advisor_error = f"{type(exc).__name__}: {exc}"
            return
        self.advice = r
        self.advisor_error = r.get("error")
        for k in ("real_kwh", "regen_kwh", "rl_kwh"):
            if r.get(k) is not None:
                self.energy[k] = r[k]

    # ── output ──────────────────────────────────────────────────────────────
    def _base_state(self, t: float) -> dict:
        loc = self.locator
        return {
            "type": "state", "v": SCHEMA_VERSION, "t": t, "mode": self.mode, "trip": self.id,
            "service": self.run.label() if self.run else None,
            "run": self.run.id if self.run else None,
            "end_station": self.end_station(), "finished": self.finished,
            "where": None, "speed_kmh": None, "accel_mps2": None, "limit_kmh": None,
            "next_stop": None, "advice": None, "energy": dict(self.energy), "stops": [],
            "health": {
                "gps": loc.quality(t), "model": "off" if self.advisor_factory is None
                else ("error" if self.advisor_error else ("ok" if self.advisor else "waiting")),
                "model_error": self.advisor_error, "recording": True,
                "fixes_used": loc.fixes_used, "fixes_rejected": loc.fixes_rejected,
                "late_packets": self.late_packets, "duplicates": self.dup_packets,
                "imu_calibrated": loc.imu.calibrated, "acked_seq": self.acked,
            },
        }

    def _full_state(self, t, ch, speed, accel, standing, station, state) -> dict:
        loc = self.locator
        prev, nxt = self.track.neighbours(ch, loc.direction)
        lat, lon = self.track.latlon_at(ch)
        limit = self.track.limit_at(ch)
        state["where"] = {
            "chainage_m": round(ch, 1), "bin": self.track.bin_of(ch), "lat": round(lat, 7),
            "lon": round(lon, 7),
            "offset_m": round(loc.last_fix.offset, 1) if loc.last_fix else None,
            "quality": loc.quality(t), "at_station": station.id if station else None,
            "prev_station": prev.id if prev else None, "next_station": nxt.id if nxt else None,
            "direction": loc.direction, "direction_source": loc.direction_source,
            "start_station": self.start_station,
        }
        state["speed_kmh"] = round(speed * 3.6, 1)
        state["accel_mps2"] = round(accel, 2)
        state["limit_kmh"] = limit
        state["trip_s"] = None if self.depart_t is None else round(t - self.depart_t)
        state["next_stop"] = self._next_stop(t, ch, speed, station)
        sys_kmh = self._stop_control(ch, speed, limit, station)
        if self.advice.get("target_kmh") is not None or sys_kmh is not None:
            model = self.advice.get("target_kmh")
            if sys_kmh is not None:
                # approaching a stop: the system's braking curve, shown at once as it falls
                target, mode, ahead = sys_kmh, "approach", 0.0
            else:
                target = float(model)
                mode = "coast" if self.advice.get("coast") else "power"
                ahead = self._limit_ahead(ch, 1000.0)
            if speed * 3.6 > limit + 2:
                mode = "brake"
            kmh, shown_mode, held = self.hold.update(t, round(target), mode, ahead)
            state["advice"] = {"target_kmh": kmh, "mode": shown_mode, "held_s": round(held),
                               "raw_kmh": None if model is None else round(float(model), 1),
                               "raw_mode": ("coast" if self.advice.get("coast") else "power") if model is not None else None,
                               "sys": sys_kmh is not None, "stop": self.sys_stop if sys_kmh is not None else None,
                               "ok": True}
        state["stops"] = [s.as_dict() for s in self.stops]
        return state

    def _stop_ahead(self, ch: float):
        """The next station the train stops at (the run's stops, else every station), by
        position: up to 30 m past a platform still counts (it may stop a little long), and
        the stop it last stood at is never the next one."""
        sign = self.locator.sign
        order = self.track.stations if sign > 0 else self.track.stations[::-1]
        for st in order:
            if (st.chainage_m - ch) * sign < -30.0 or st.id == self.sys_left:
                continue
            if self.run is not None and st.id not in self.run.times:
                continue
            return st
        return None

    def _stop_control(self, ch: float, speed: float, limit: float, station) -> float | None:
        """The approach to the next stop is the system's job, not the model's (it knows no
        stations, and stops and dwell times change). Once braking at the planning rate has
        to begin (braking distance + one advice period + 50 m reach the platform), a braking
        curve to the platform replaces the model's number until the train stands; after
        departure the model advises again. Same rule as the web simulator. km/h or None."""
        if station is not None:
            self.sys_left = station.id  # standing at a stop: the next leg starts fresh
        if station is not None or not self.locator.direction_sure:
            self.sys_stop, self.sys_v = None, None
            return None
        st = self._stop_ahead(ch)
        if st is None:
            return None
        if st.id != self.sys_stop:
            self.sys_stop, self.sys_v = st.id, None
        dist = (st.chainage_m - ch) * self.locator.sign
        if dist < -30.0:  # ran past it
            return None
        dist = max(0.0, dist)
        b, v = STOP_BRAKE_MPS2, speed
        if self.sys_v is None and dist <= v * v / (2 * b) + v * STOP_TICK_S + 50.0:
            self.sys_v = max(v, 5 / 3.6)
        if self.sys_v is None:
            return None
        v_curve = math.sqrt(2 * b * max(0.0, dist - v * 2.0))
        return min(self.sys_v, v_curve, max(0.0, (limit - 2) / 3.6)) * 3.6

    def _limit_ahead(self, ch: float, dist: float) -> float:
        sign = self.locator.sign
        pts = np.arange(0.0, dist + 1, 50.0)
        return float(min(self.track.limit_at(ch + sign * d) for d in pts))

    def _next_stop(self, t, ch, speed, station) -> dict | None:
        loc = self.locator
        order = [s.id for s in (self.track.stations if loc.direction != "down" else self.track.stations[::-1])]
        prev, nxt = self.track.neighbours(ch, loc.direction)
        sid = None
        if station is not None:
            sid = station.id  # standing at a stop: its departure is what matters
        elif loc.direction_sure:
            # by position, so the stop being approached stays "next" until the train stands there
            st = self._stop_ahead(ch)
            sid = st.id if st else None
        elif self.run is not None:
            sid = self.timetable.next_stop(self.run, prev.id if prev else None, order)
        elif nxt is not None:
            sid = nxt.id
        if sid is None:
            return None
        st = self.track.station_by_id[sid]
        dep = self.timetable.departure_epoch(self.run, sid, t) if self.run else None
        out = {"id": sid, "name": st.name, "dist_m": round(abs(st.chainage_m - ch)),
               "dep": None if dep is None else local_hhmm(dep),
               "time_to_dep_s": None if dep is None else round(dep - t),
               "status": None, "delay_s": 0}
        if dep is not None:
            out["status"] = "late" if t > dep + 59 else "on_time"
            out["delay_s"] = max(0, round(t - dep - 59)) if out["status"] == "late" else 0
        return out

    def _shown(self) -> bool:
        return self.mode != "record" and (self._late_s is None or self._late_s <= LATE_S)

    def _write_row(self, t, trip_s, ch, speed, accel, standing, station, state, baro_alt):
        self._open_outputs()
        adv = state.get("advice") or {}
        self._rows.writerow({
            "t_utc": t, "trip_s": round(trip_s, 1), "policy_s": round(self._policy_time(t), 1),
            "chainage_m": round(ch, 2), "bin": self.track.bin_of(ch), "speed_kmh": round(speed * 3.6, 2),
            "accel_mps2": round(accel, 3), "limit_kmh": state["limit_kmh"],
            "lat": state["where"]["lat"], "lon": state["where"]["lon"], "quality": state["where"]["quality"],
            "n_fixes": self.n_fix_tick, "standing": int(standing), "station": station.id if station else "",
            "direction": self.locator.direction or "", "run": self.run.id if self.run else "",
            "advice_kmh": adv.get("raw_kmh"), "advice_mode": adv.get("raw_mode"),
            # what was on the driver's screen: nothing in a record-only trip or for a sample
            # that came late (the phone showed the advice as paused)
            **({"shown_kmh": None, "shown_mode": None} if not self._shown()
               else {"shown_kmh": adv.get("target_kmh"), "shown_mode": adv.get("mode")}),
            "late_s": None if self._late_s is None else round(self._late_s, 1),
            "real_kwh": self.energy["real_kwh"], "regen_kwh": self.energy["regen_kwh"],
            "rl_kwh": self.energy["rl_kwh"], "baro_hpa": self.baro_hpa,
            "baro_alt_m": None if baro_alt is None else round(baro_alt, 2),
            **{k: self.advice.get(k) for k in FEED_KEYS},
        })

    def _write_bins(self, rows: list[dict]):
        if not rows:
            return
        self._open_outputs()
        for r in rows:
            self._binw.writerow(r)

    def _emit(self, state: dict):
        if self._rebuilding:
            return
        for fn in list(self.listeners):
            try:
                fn(state)
            except Exception:
                pass

    # ── end ─────────────────────────────────────────────────────────────────
    def finish(self, by: str = "driver") -> list[dict]:
        if self.finished:
            return [{"type": "finished", "trip": self.id, "by": self.finished_by, "files": self.files()}]
        self.finished = True
        self.finished_by = by
        if self.bins is not None:
            self._write_bins(self.bins.finish())
        self._write_result_50m()
        (self.dir / "stops.json").write_text(json.dumps([s.as_dict() for s in self.stops], indent=1))
        (self.dir / "summary.json").write_text(json.dumps(self.summary(), indent=1))
        if self.advisor is not None:
            try:
                self.advisor.close()
            except Exception:
                pass
        for f in (self._rows_f, self._bins_f):
            if f:
                f.flush()
        write_live_feed(self.dir)
        write_dataset(self.dir, self.track)
        (self.dir / "summary.json").write_text(json.dumps(self.summary(), indent=1))
        return [{"type": "finished", "trip": self.id, "by": by, "summary": self.summary(),
                 "files": self.files()}]

    def summary(self) -> dict:
        b = self.bins.rows if self.bins else []
        return {
            "trip": self.id, "direction": self.locator.direction, "run": self.run.id if self.run else None,
            "start_station": self.start_station, "bins": len(b),
            "distance_m": len({r["bin"] for r in b}) * BIN_M,
            "trip_s": None if self.depart_t is None or self.t is None else round(self.t - self.depart_t),
            "energy": dict(self.energy), "stops": len(self.stops),
            "fixes_used": self.locator.fixes_used, "fixes_rejected": self.locator.fixes_rejected,
            "late_packets": self.late_packets, "duplicates": self.dup_packets, "acked_seq": self.acked,
            "end_station": self.end_station(), "finished": self.finished, "finished_by": self.finished_by,
            "started_utc": self.start_t, "ended_utc": self.t, "mode": self.mode,
        }

    def files(self) -> list[str]:
        return sorted(p.name for p in self.dir.iterdir() if p.is_file())

    def _write_result_50m(self):
        """The bins in the result_50m columns, so the web simulator opens a recorded
        trip like the October file (ref_* = the model's plan on the same bin)."""
        if self.bins is None:
            return
        d = self.locator.direction or "up"
        plan = self.plan.get(d) or {}
        n_plan = len(plan.get("v", []))
        stations = self.track.stations
        rows = sorted((r for r in self.bins.rows), key=lambda r: r["bin"])
        first_t = min((r["t_in_s"] for r in rows), default=0.0)
        with open(self.dir / "result_50m.csv", "w", newline="") as f:
            w = csv.DictWriter(f, RESULT_COLUMNS)
            w.writeheader()
            for r in rows:
                s = r["s_m"]
                # plan index: up counts from Toshkent-Janubiy, down from Xo'jakent
                pi = int(round(s / BIN_M)) if d == "up" else int(round((self.track.length_m - s) / BIN_M))
                ok = 0 <= pi < n_plan
                sm = s + BIN_M / 2  # the bin's middle decides between which stations it lies
                ahead = [st for st in stations if (st.chainage_m > sm if d == "up" else st.chainage_m < sm)]
                nxt = (ahead[0] if d == "up" else ahead[-1]) if ahead else None
                behind = [st for st in stations if st not in ahead]
                prv = (behind[-1] if d == "up" else behind[0]) if behind else None
                w.writerow({
                    "trip_id": self.id, "direction": d, "rolling_stock": "ER9E", "driver_profile": "real",
                    "season": "", "train_mass_t": "", "s_m": s, "km": round(s / 1000, 2),
                    "leg": f"{prv.id if prv else ''}-{nxt.id if nxt else ''}",
                    "dist_to_next_stop_m": round(abs(nxt.chainage_m - sm)) if nxt else "",
                    "gradient_permille": round(self.track.gradient_at(s), 2),
                    "curve_radius_m": round(self.track.curve_at(s), 1),
                    "limit_kmh": r["limit_kmh"], "elevation_m": round(self.track.elevation_at(s), 2),
                    "speed_kmh": r["v_mean_kmh"],
                    "suggested_kmh": r["advice_kmh"] if r["advice_kmh"] is not None else "",
                    "das_advice": ("COAST" if r["coast_frac"] >= 0.5 else "POWER") if r["advice_kmh"] is not None else "",
                    "ref_speed_kmh": plan["v"][pi] if ok else "",
                    "time_s": round(r["t_out_s"] - first_t, 1),
                    "ref_time_s": plan["t"][pi] if ok else "",
                    "energy_kwh": r["energy_kwh"] if r["energy_kwh"] is not None else "",
                    "ref_energy_kwh": self._plan_bin_energy(plan, s, d),
                })

    def _plan_bin_energy(self, plan: dict, s: float, d: str):
        """The model's energy over the bin [s, s+50) from its cumulative curve."""
        e = plan.get("e") or []
        if d == "up":
            i0, i1 = round(s / BIN_M), round(s / BIN_M) + 1
        else:  # the down plan counts from Xo'jakent
            i0, i1 = round((self.track.length_m - s - BIN_M) / BIN_M), round((self.track.length_m - s) / BIN_M)
        if 0 <= i0 < i1 < len(e):
            return round(e[i1] - e[i0], 3)
        return ""

    def close(self):
        with self.lock:
            for f in (self._raw, self._rows_f, self._bins_f):
                try:
                    if f:
                        f.close()
                except Exception:
                    pass


# ── exports and the report, from the files (work for any trip folder) ─────────────
def _num(v: str) -> float | None:
    try:
        return float(v) if v not in ("", None) else None
    except ValueError:
        return None


def write_live_feed(trip_dir: Path) -> Path | None:
    """rows_1s.csv in the columns of the web Live page's CSV (one row per second).
    lon/lat are the train's position on the track (the filtered GPS)."""
    src = trip_dir / "rows_1s.csv"
    if not src.is_file():
        return None
    out = trip_dir / "live_feed.csv"
    with open(src, newline="") as f, open(out, "w", newline="") as g:
        w = csv.DictWriter(g, LIVE_FEED_COLUMNS)
        w.writeheader()
        for r in csv.DictReader(f):
            if not r.get("chainage_m"):
                continue
            w.writerow({
                "time_s": round(float(r["trip_s"])), "lon": r["lon"], "lat": r["lat"],
                "gps_offset_m": r.get("gps_offset_m", ""), "distance_m": r.get("distance_m", ""),
                "speed_kmh": r["speed_kmh"], "limit_kmh": r["limit_kmh"],
                "rl_output": r.get("rl_output", ""), "rl_command": r.get("rl_command", ""),
                "rl_pos_m": r.get("rl_pos_m", ""), "rl_speed_kmh": r.get("rl_speed_kmh", ""),
                "rl_energy_kwh": r.get("rl_kwh", ""), "driver_ratio": r.get("driver_ratio", ""),
                "driver_command": r.get("driver_command", ""), "driver_pos_m": r.get("driver_pos_m", ""),
                "driver_speed_kmh": r.get("driver_speed_kmh", ""), "driver_energy_kwh": r.get("real_kwh", ""),
            })
    return out


DATASET_COLUMNS = [
    # where and when
    "trip_id", "direction", "bin", "s_m", "km", "lat", "lon", "leg", "dist_to_next_stop_m",
    "t_in_utc", "time_in_s", "time_out_s", "dt_s",
    # the line
    "limit_kmh", "gradient_permille", "curve_radius_m", "elevation_m",
    # the real train: the phone's GPS, accelerometer and barometer through the along-track filter
    "speed_in_kmh", "speed_out_kmh", "speed_mean_kmh", "speed_min_kmh", "speed_max_kmh", "accel_mean_mps2",
    "gps_quality", "gps_fixes", "gps_offset_m", "baro_dh_m", "stopped", "stop_station", "stop_s", "partial",
    # the real train's energy: NeTrainSim synced to it every second
    "energy_kwh", "regen_kwh", "net_kwh", "energy_cum_kwh",
    # the RL model, live: its advice to this train here; what the driver was shown (the system's
    # braking curve replaces the model's number when approaching a stop)
    "advised_kmh", "advice", "shown_kmh", "stop_approach",
    # the RL model's own NeTrainSim train on the same 50 m (it drives its own way from the start)
    "rl_time_in_s", "rl_dt_s", "rl_speed_mean_kmh", "rl_energy_kwh", "rl_energy_cum_kwh",
    # real minus model, motor energy only
    "excess_kwh",
    # the model's plan made before (rl_plan.json) on the same 50 m
    "plan_speed_kmh", "plan_time_s", "plan_energy_kwh",
]


def write_dataset(trip_dir: Path, track: Track) -> Path | None:
    """The trip's one combined file, a row per 50 m in travel order: the real train
    (GPS, phone sensors), its NeTrainSim energy, the RL model's advice and its own
    train, and the plan. Built from bins_50m.csv, result_50m.csv and rows_1s.csv, so a
    finished trip is needed."""
    bins_p, res_p, rows_p = trip_dir / "bins_50m.csv", trip_dir / "result_50m.csv", trip_dir / "rows_1s.csv"
    if not (bins_p.is_file() and res_p.is_file()):
        return None
    summary = json.loads((trip_dir / "summary.json").read_text()) if (trip_dir / "summary.json").is_file() else {}
    t0 = summary.get("started_utc")
    with open(bins_p, newline="") as f:
        bins = sorted(csv.DictReader(f), key=lambda r: float(r["t_in_s"] or 0))
    with open(res_p, newline="") as f:
        res = {int(float(r["s_m"])): r for r in csv.DictReader(f)}
    rows = []
    if rows_p.is_file():
        with open(rows_p, newline="") as f:
            rows = [r for r in csv.DictReader(f) if r.get("chainage_m")]

    # GPS distance from the track and the advice shown, per bin
    off: dict[int, list[float]] = {}
    shown: dict[int, list[float]] = {}
    approach: set[int] = set()
    for r in rows:
        if not r.get("bin"):
            continue
        k = int(r["bin"])
        if r.get("gps_offset_m"):
            off.setdefault(k, []).append(float(r["gps_offset_m"]))
        if r.get("shown_kmh"):
            shown.setdefault(k, []).append(float(r["shown_kmh"]))
        if r.get("shown_mode") == "approach":
            approach.add(k)

    # the model's train: its NeTrainSim position -> our chainage, through the pairs the
    # real train gives (NeTrainSim distance and our chainage at the same second)
    pairs = sorted({float(r["distance_m"]): float(r["chainage_m"]) for r in rows if r.get("distance_m")}.items())
    rl: dict[int, dict] = {}
    if len(pairs) >= 2:
        dx = np.array([p[0] for p in pairs])
        cx = np.array([p[1] for p in pairs])
        slope = 1.0 if cx[-1] >= cx[0] else -1.0

        def to_ch(d: float) -> float:
            if d < dx[0]:
                return float(cx[0] + slope * (d - dx[0]))
            if d > dx[-1]:
                return float(cx[-1] + slope * (d - dx[-1]))
            return float(np.interp(d, dx, cx))

        prev_b, prev_cum = None, None
        for r in rows:
            if not r.get("rl_pos_m") or not r.get("rl_kwh"):
                continue
            ch = min(max(to_ch(float(r["rl_pos_m"])), 0.0), track.length_m - 0.01)
            b, t, cum = track.bin_of(ch), float(r["trip_s"]), float(r["rl_kwh"])
            v = _num(r.get("rl_speed_kmh", ""))
            e = rl.setdefault(b, {"t_in": t, "t_out": t, "v": [], "e": 0.0, "cum": cum})
            e["t_out"] = t
            if v is not None:
                e["v"].append(v)
            if prev_cum is not None:
                e["e"] += max(0.0, cum - prev_cum) if prev_b is not None else 0.0
            e["cum"] = cum
            prev_b, prev_cum = b, cum

    out = trip_dir / "dataset_50m.csv"
    cum = 0.0
    with open(out, "w", newline="") as g:
        w = csv.DictWriter(g, DATASET_COLUMNS)
        w.writeheader()
        for b in bins:
            k = int(b["bin"])
            s_m = int(float(b["s_m"]))
            x = res.get(s_m, {})
            lat, lon = track.latlon_at(min(track.length_m, s_m + BIN_M / 2))
            e = _num(b.get("energy_kwh", ""))
            cum += e or 0.0
            m = rl.get(k)
            rl_e = round(m["e"], 3) if m else None
            t_in = float(b["t_in_s"])
            w.writerow({
                "trip_id": b["trip"], "direction": b["direction"], "bin": k, "s_m": s_m, "km": round(s_m / 1000, 2),
                "lat": round(lat, 7), "lon": round(lon, 7), "leg": x.get("leg", ""),
                "dist_to_next_stop_m": x.get("dist_to_next_stop_m", ""),
                "t_in_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(t0 + t_in)) if t0 else "",
                "time_in_s": b["t_in_s"], "time_out_s": b["t_out_s"], "dt_s": b["dt_s"],
                "limit_kmh": b["limit_kmh"], "gradient_permille": x.get("gradient_permille", ""),
                "curve_radius_m": x.get("curve_radius_m", ""), "elevation_m": x.get("elevation_m", ""),
                "speed_in_kmh": b["v_in_kmh"], "speed_out_kmh": b["v_out_kmh"], "speed_mean_kmh": b["v_mean_kmh"],
                "speed_min_kmh": b["v_min_kmh"], "speed_max_kmh": b["v_max_kmh"], "accel_mean_mps2": b["a_mean_mps2"],
                "gps_quality": b["gps_quality"], "gps_fixes": b["n_fixes"],
                "gps_offset_m": round(sum(off[k]) / len(off[k]), 1) if off.get(k) else "",
                "baro_dh_m": b["baro_dh_m"], "stopped": b["stopped"], "stop_station": b["stop_station"],
                "stop_s": b["stop_s"], "partial": b["partial"],
                "energy_kwh": b["energy_kwh"], "regen_kwh": b["regen_kwh"], "net_kwh": b["net_kwh"],
                "energy_cum_kwh": round(cum, 3) if e is not None else "",
                "advised_kmh": b["advice_kmh"], "advice": x.get("das_advice", ""),
                "shown_kmh": round(sum(shown[k]) / len(shown[k]), 1) if shown.get(k) else "",
                "stop_approach": int(k in approach),
                "rl_time_in_s": round(m["t_in"], 1) if m else "", "rl_dt_s": round(m["t_out"] - m["t_in"] + 1, 1) if m else "",
                "rl_speed_mean_kmh": round(sum(m["v"]) / len(m["v"]), 2) if m and m["v"] else "",
                "rl_energy_kwh": rl_e if rl_e is not None else "", "rl_energy_cum_kwh": round(m["cum"], 3) if m else "",
                "excess_kwh": round(e - rl_e, 3) if e is not None and rl_e is not None else "",
                "plan_speed_kmh": x.get("ref_speed_kmh", ""), "plan_time_s": x.get("ref_time_s", ""),
                "plan_energy_kwh": x.get("ref_energy_kwh", ""),
            })
    return out


def trip_report(trip_dir: Path, track: Track, max_points: int = 500) -> dict:
    """What the phone shows for a recorded trip: summary, stops, speed and energy
    along the line, the path on the map."""
    summary = json.loads((trip_dir / "summary.json").read_text()) if (trip_dir / "summary.json").is_file() else {}
    stops = json.loads((trip_dir / "stops.json").read_text()) if (trip_dir / "stops.json").is_file() else []
    rows = []
    if (trip_dir / "rows_1s.csv").is_file():
        with open(trip_dir / "rows_1s.csv", newline="") as f:
            rows = [r for r in csv.DictReader(f) if r.get("chainage_m")]
    step = max(1, math.ceil(len(rows) / max_points))
    pick = rows[::step] + ([rows[-1]] if rows and (len(rows) - 1) % step else [])
    series = {k: [] for k in ("t_s", "km", "speed_kmh", "limit_kmh", "advice_kmh", "real_kwh", "rl_kwh")}
    path = []
    for r in pick:
        series["t_s"].append(round(float(r["trip_s"])))
        series["km"].append(round(float(r["chainage_m"]) / 1000, 3))
        series["speed_kmh"].append(_num(r["speed_kmh"]))
        series["limit_kmh"].append(_num(r["limit_kmh"]))
        series["advice_kmh"].append(_num(r.get("advice_kmh", "")))
        series["real_kwh"].append(_num(r.get("real_kwh", "")))
        series["rl_kwh"].append(_num(r.get("rl_kwh", "")))
        if r.get("lat") and r.get("lon"):
            path.append([round(float(r["lat"]), 6), round(float(r["lon"]), 6)])
    names = {s.id: s.name for s in track.stations}
    for st in stops:
        st["name"] = names.get(st["station"], st["station"])
    return {
        "trip": trip_dir.name, "summary": summary, "stops": stops, "series": series, "path": path,
        "station_names": names,
        "files": sorted(p.name for p in trip_dir.iterdir() if p.is_file()) + (
            [] if (trip_dir / "live_feed.csv").is_file() else ["live_feed.csv"]),
    }
