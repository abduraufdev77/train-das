"""The line as the web simulator sees it (web/public/data/route.json): a 10 m grid of
lat/lon, limits, gradient and elevation, plus the stations.

All distances here are chainage from Toshkent-Janubiy, increasing towards Xo'jakent.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np

EARTH_RADIUS_M = 6_371_008.8
BIN_M = 50.0
PLATFORM_HALF_M = 150.0  # a train within this of a station's chainage is "at" it


@dataclass(frozen=True)
class Station:
    id: str
    name: str
    chainage_m: float
    lat: float
    lon: float
    dwell_s: float


class Track:
    def __init__(self, route: dict):
        self.name = route.get("name", "")
        self.step_m = float(route["step_m"])
        self.length_m = float(route["length_m"])
        self.lat = np.asarray(route["lat"], dtype=float)
        self.lon = np.asarray(route["lon"], dtype=float)
        n = len(self.lat)
        self.chainage = np.asarray(route["km"], dtype=float) * 1000.0 if "km" in route \
            else np.arange(n) * self.step_m
        self.limit_kmh = np.asarray(route["static_limit_kmh"], dtype=float)
        self.gradient = np.asarray(route.get("gradient_permille", [0.0] * n), dtype=float)
        self.elevation = np.asarray(route.get("elevation_m", [0.0] * n), dtype=float)
        self.curve_radius = np.asarray(route.get("curve_radius_m", [0.0] * n), dtype=float)
        self.stations = [
            Station(s["id"], s["name"], float(s["km"]) * 1000.0, float(s["lat"]), float(s["lon"]),
                    float(s.get("dwell_s", 0)))
            for s in route["stations"]
        ]
        self.station_by_id = {s.id: s for s in self.stations}
        self.lat0 = math.radians(float(self.lat.mean()))
        self.xy = self._to_xy(self.lon, self.lat)
        self.n_bins = int(math.ceil(self.length_m / BIN_M))

    @classmethod
    def load(cls, path: Path) -> "Track":
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))

    # ── geometry ────────────────────────────────────────────────────────────
    def _to_xy(self, lon, lat) -> np.ndarray:
        lon = np.radians(np.asarray(lon, dtype=float))
        lat = np.radians(np.asarray(lat, dtype=float))
        return np.stack([EARTH_RADIUS_M * lon * math.cos(self.lat0), EARTH_RADIUS_M * lat], axis=-1)

    def project(self, lat: float, lon: float, near_m: float | None = None,
                window_m: float = 1500.0) -> tuple[float, float]:
        """(chainage m, distance of the point from the track m). With near_m, only the
        track within window_m of that chainage is searched."""
        p = self._to_xy(lon, lat)
        lo, hi = 0, len(self.xy) - 1
        if near_m is not None:
            lo = max(0, int((near_m - window_m) / self.step_m))
            hi = min(len(self.xy) - 1, int(math.ceil((near_m + window_m) / self.step_m)))
            if hi - lo < 1:
                lo, hi = max(0, hi - 1), max(1, hi)
        a, b = self.xy[lo:hi], self.xy[lo + 1:hi + 1]
        d = b - a
        t = np.clip(((p - a) * d).sum(axis=1) / np.maximum((d ** 2).sum(axis=1), 1e-12), 0.0, 1.0)
        closest = a + t[:, None] * d
        dist2 = ((closest - p) ** 2).sum(axis=1)
        i = int(np.argmin(dist2))
        c0, c1 = self.chainage[lo + i], self.chainage[lo + i + 1]
        return float(c0 + t[i] * (c1 - c0)), float(math.sqrt(dist2[i]))

    def _interp(self, arr: np.ndarray, chainage_m: float) -> float:
        return float(np.interp(chainage_m, self.chainage, arr))

    def latlon_at(self, chainage_m: float) -> tuple[float, float]:
        return self._interp(self.lat, chainage_m), self._interp(self.lon, chainage_m)

    def limit_at(self, chainage_m: float) -> float:
        i = int(np.clip(round(chainage_m / self.step_m), 0, len(self.limit_kmh) - 1))
        return float(self.limit_kmh[i])

    def elevation_at(self, chainage_m: float) -> float:
        return self._interp(self.elevation, chainage_m)

    def gradient_at(self, chainage_m: float) -> float:
        return self._interp(self.gradient, chainage_m)

    def curve_at(self, chainage_m: float) -> float:
        return self._interp(self.curve_radius, chainage_m)

    def heading_at(self, chainage_m: float) -> float:
        """Bearing of the track (degrees from north) in the direction of rising chainage."""
        a = self.latlon_at(max(0.0, chainage_m - 20))
        b = self.latlon_at(min(self.length_m, chainage_m + 20))
        xa, xb = self._to_xy(a[1], a[0]), self._to_xy(b[1], b[0])
        dx, dy = xb[0] - xa[0], xb[1] - xa[1]
        return (math.degrees(math.atan2(dx, dy)) + 360.0) % 360.0

    # ── stations and bins ───────────────────────────────────────────────────
    def bin_of(self, chainage_m: float) -> int:
        return int(min(self.n_bins - 1, max(0, math.floor(chainage_m / BIN_M))))

    def station_at(self, chainage_m: float, half_m: float = PLATFORM_HALF_M) -> Station | None:
        best = min(self.stations, key=lambda s: abs(s.chainage_m - chainage_m))
        return best if abs(best.chainage_m - chainage_m) <= half_m else None

    def neighbours(self, chainage_m: float, direction: str | None) -> tuple[Station | None, Station | None]:
        """(previous, next) station in the direction of travel (up = rising chainage).
        A station the train is at counts as previous."""
        here = self.station_at(chainage_m)
        if direction == "down":
            behind = [s for s in self.stations if s.chainage_m >= chainage_m - 1e-6]
            ahead = [s for s in self.stations if s.chainage_m < chainage_m - 1e-6]
            prev = here or (behind[0] if behind else None)
            nxt = [s for s in ahead if s is not here]
            return prev, (nxt[-1] if nxt else None)
        behind = [s for s in self.stations if s.chainage_m <= chainage_m + 1e-6]
        ahead = [s for s in self.stations if s.chainage_m > chainage_m + 1e-6]
        prev = here or (behind[-1] if behind else None)
        nxt = [s for s in ahead if s is not here]
        return prev, (nxt[0] if nxt else None)
