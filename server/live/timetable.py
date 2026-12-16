"""The tashtrans 11.2026 timetable (web/public/data/timetable_default.json).

Times are local (Tashkent, UTC+5, no daylight saving). A stop is on time if the
train arrives by its departure time; trip time counts from the departure of the
station the trip started at.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

TASHKENT = timezone(timedelta(hours=5))


@dataclass(frozen=True)
class Run:
    id: str
    direction: str  # up = Toshkent-Janubiy -> Xo'jakent
    service: str  # regular / express
    times: dict  # station id -> "HH:MM" (departure; arrival at the last station)

    @property
    def stops(self) -> list[str]:
        return list(self.times)

    @property
    def origin(self) -> str:
        return self.stops[0]

    @property
    def terminus(self) -> str:
        return self.stops[-1]

    def label(self) -> str:
        return f"{self.times[self.origin]} {self.direction}" + (" express" if self.service == "express" else "")


def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def clock_epoch(hhmm: str, ref_epoch: float) -> float:
    """The unix time of a local HH:MM, on the day that puts it closest to ref_epoch."""
    ref = datetime.fromtimestamp(ref_epoch, TASHKENT)
    m = _minutes(hhmm)
    day = ref.replace(hour=0, minute=0, second=0, microsecond=0)
    best = None
    for k in (-1, 0, 1):
        t = (day + timedelta(days=k, minutes=m)).timestamp()
        if best is None or abs(t - ref_epoch) < abs(best - ref_epoch):
            best = t
    return float(best)


def local_hhmm(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, TASHKENT).strftime("%H:%M")


class Timetable:
    def __init__(self, data: dict):
        self.source = data.get("source", "")
        self.runs = [Run(r["id"], r["direction"], r.get("service", "regular"), dict(r["times"]))
                     for r in data["runs"]]
        self.by_id = {r.id: r for r in self.runs}

    @classmethod
    def load(cls, path: Path) -> "Timetable":
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))

    def departure_epoch(self, run: Run, station_id: str, ref_epoch: float) -> float | None:
        """Scheduled departure of `run` from a station (arrival at the terminus), as the
        unix time on the day of the run that is closest to ref_epoch."""
        if station_id not in run.times:
            return None
        origin = clock_epoch(run.times[run.origin], ref_epoch)
        # the run's own day: a run that starts before midnight keeps counting after it
        delta = (_minutes(run.times[station_id]) - _minutes(run.times[run.origin])) % (24 * 60)
        t = origin + delta * 60
        # pick the occurrence of the whole run nearest to ref_epoch
        for k in (-1, 1):
            alt = t + k * 86400
            if abs(alt - ref_epoch) < abs(t - ref_epoch):
                t = alt
        return float(t)

    def pick_run(self, station_id: str, direction: str | None, now_epoch: float,
                 late_ok_s: float = 20 * 60, ahead_s: float = 60 * 60) -> tuple[Run, float] | None:
        """The run that leaves this station (not its terminus) nearest to now, in this
        direction if given. Runs that left more than late_ok_s ago are skipped, so a
        train standing at the platform gets its upcoming departure; runs more than
        ahead_s away are not this train (no run then, rather than tomorrow's)."""
        best = None
        for run in self.runs:
            if direction and run.direction != direction:
                continue
            if station_id not in run.times or station_id == run.terminus:
                continue
            dep = self.departure_epoch(run, station_id, now_epoch)
            if dep is None or dep < now_epoch - late_ok_s or dep > now_epoch + ahead_s:
                continue
            score = abs(dep - now_epoch)
            if best is None or score < best[2]:
                best = (run, dep, score)
        return (best[0], best[1]) if best else None

    def next_stop(self, run: Run, after_station: str | None, order: list[str]) -> str | None:
        """The run's next stop after a station, along `order` (station ids in the
        direction of travel)."""
        start = order.index(after_station) + 1 if after_station in order else 0
        for sid in order[start:]:
            if sid in run.times:
                return sid
        return None
