"""Along-track Kalman filter: state = chainage s (m), speed v (m/s, + = rising chainage),
acceleration a (m/s²), driven by white jerk.

Measurements: GNSS position projected on the track, GNSS speed (signed by the
direction of travel) and the IMU's longitudinal acceleration.
"""

from __future__ import annotations

import numpy as np


class AlongTrackKF:
    def __init__(self, s0: float, v0: float = 0.0, a0: float = 0.0,
                 jerk_psd: float = 0.05, pos_var: float = 25.0):
        self.x = np.array([s0, v0, a0], dtype=float)
        self.P = np.diag([pos_var, 4.0, 0.25])
        self.q = jerk_psd

    @property
    def s(self) -> float:
        return float(self.x[0])

    @property
    def v(self) -> float:
        return float(self.x[1])

    @property
    def a(self) -> float:
        return float(self.x[2])

    def predict(self, dt: float) -> None:
        if dt <= 0:
            return
        F = np.array([[1.0, dt, 0.5 * dt * dt], [0.0, 1.0, dt], [0.0, 0.0, 1.0]])
        q = self.q
        Q = q * np.array([
            [dt ** 5 / 20, dt ** 4 / 8, dt ** 3 / 6],
            [dt ** 4 / 8, dt ** 3 / 3, dt ** 2 / 2],
            [dt ** 3 / 6, dt ** 2 / 2, dt],
        ])
        self.x = F @ self.x
        self.P = F @ self.P @ F.T + Q

    def _update(self, i: int, z: float, r: float) -> float:
        """Scalar update of state component i; returns the normalised innovation²."""
        H = np.zeros(3)
        H[i] = 1.0
        y = z - self.x[i]
        S = self.P[i, i] + r
        K = self.P[:, i] / S
        self.x = self.x + K * y
        self.P = (np.eye(3) - np.outer(K, H)) @ self.P
        self.P = 0.5 * (self.P + self.P.T)
        return float(y * y / S)

    def innovation2(self, i: int, z: float, r: float) -> float:
        y = z - self.x[i]
        return float(y * y / (self.P[i, i] + r))

    def update_position(self, s: float, sigma_m: float) -> float:
        return self._update(0, s, sigma_m ** 2)

    def update_speed(self, v: float, sigma_mps: float) -> float:
        return self._update(1, v, sigma_mps ** 2)

    def update_acceleration(self, a: float, sigma_mps2: float) -> float:
        return self._update(2, a, sigma_mps2 ** 2)

    def hold(self) -> None:
        """Standing still: speed and acceleration are exactly 0."""
        self.x[1] = 0.0
        self.x[2] = 0.0
        self.P[1, :] = self.P[:, 1] = 0.0
        self.P[2, :] = self.P[:, 2] = 0.0
        self.P[1, 1] = 0.01
        self.P[2, 2] = 0.01

    def no_reverse(self, sign: float) -> None:
        """A train does not roll backwards in service: clamp speed against the direction."""
        if self.x[1] * sign < 0:
            self.x[1] = 0.0
            if self.x[2] * sign < 0:
                self.x[2] = 0.0
