"""The phone's accelerometer turned into the train's longitudinal acceleration.

The phone can sit in any orientation. Gravity is learned while the train stands;
the longitudinal axis is learned from the first accelerations, by correlating the
horizontal part of the accelerometer with the filter's acceleration (from GNSS).
"""

from __future__ import annotations

from collections import deque

import numpy as np

G = 9.80665


class ImuAxis:
    MIN_SAMPLES = 150  # 3 s at 50 Hz with a clear acceleration
    MIN_ACCEL = 0.15  # m/s², filter acceleration that counts as "clear"

    def __init__(self):
        self.gravity: np.ndarray | None = None
        self._g_n = 0
        self._corr = np.zeros(3)
        self._corr_n = 0
        self._corr_a2 = 0.0
        self.axis: np.ndarray | None = None  # unit vector: + = accelerating along travel
        self.recent = deque(maxlen=100)  # |acc| of the last 2 s, for standstill

    @property
    def calibrated(self) -> bool:
        return self.axis is not None

    def add(self, acc: np.ndarray) -> None:
        self.recent.append(float(np.linalg.norm(acc)))

    def quiet(self) -> bool | None:
        """True when the last 2 s of the accelerometer are still; None without data."""
        if len(self.recent) < 20:
            return None
        return float(np.std(self.recent)) < 0.08

    def learn_gravity(self, acc: np.ndarray) -> None:
        self._g_n += 1
        k = 1.0 / min(self._g_n, 3000)  # a minute of standing, over all stops
        self.gravity = acc.copy() if self.gravity is None else (1 - k) * self.gravity + k * acc

    def _horizontal(self, acc: np.ndarray) -> np.ndarray | None:
        if self.gravity is None:
            return None
        g = self.gravity
        gu = g / max(np.linalg.norm(g), 1e-6)
        lin = acc - g
        return lin - np.dot(lin, gu) * gu

    def learn_axis(self, acc: np.ndarray, along_travel_accel: float) -> None:
        """along_travel_accel: the filter's acceleration, + = speeding up."""
        if self.axis is not None or abs(along_travel_accel) < self.MIN_ACCEL:
            return
        h = self._horizontal(acc)
        if h is None:
            return
        self._corr += along_travel_accel * h
        self._corr_a2 += along_travel_accel ** 2
        self._corr_n += 1
        if self._corr_n >= self.MIN_SAMPLES:
            norm = float(np.linalg.norm(self._corr))
            if norm > 1e-6:
                self.axis = self._corr / norm

    def longitudinal(self, acc: np.ndarray) -> float | None:
        """Acceleration along travel (m/s², + = speeding up), once calibrated."""
        if self.axis is None:
            return None
        h = self._horizontal(acc)
        return None if h is None else float(np.dot(h, self.axis))
