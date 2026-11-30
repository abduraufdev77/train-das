"""Longitudinal train dynamics and energy (single mass-point model).

Forces (N), v in m/s:
  traction   F_tr <= min(F_max, P_max / v)                         (constant force, then constant power)
  resistance R(v) = (a + b*V + c*V^2 + 700/R_curve) * m*g/1000     (Davis, V in km/h; N/kN units)
  gradient   G    = i[permille] * m*g/1000                         (+ uphill in the direction of travel)
  braking    F_b  = b_cmd * m_eff                                   (service brake, commanded deceleration)
  m_eff = tare*rotating_factor + payload

Energy, like Szkopinski & Kochan (Energies 2023, 16, 1764) but on the catenary side:
  E_mech  = sum F_tr * ds                       (mechanical work at the wheel)
  E_cat   = E_mech / eta + P_aux * dt - E_regen  (energy drawn from the 25 kV catenary)
  E_regen = F_eb * ds * eta_regen               (only for trains with regenerative braking)
"""
import json
import math

G = 9.81


class Train:
    def __init__(self, spec, passengers, season):
        self.spec = spec
        self.length = spec["length_m"]
        self.payload_t = passengers * spec["passenger_mass_kg"] / 1000.0
        self.mass_t = spec["tare_mass_t"] + self.payload_t
        self.m = self.mass_t * 1000.0
        self.m_eff = (spec["tare_mass_t"] * spec["rotating_mass_factor"] + self.payload_t) * 1000.0
        self.weight_kN = self.m * G / 1000.0
        self.F_max = spec["traction_force_max_kN"] * 1000.0
        self.P_max = spec["traction_power_max_kW"] * 1000.0
        self.eta = spec["traction_efficiency"]
        self.v_max = spec["v_max_kmh"] / 3.6
        self.w = spec["resistance_w0"]
        self.curve_k = spec["curve_resistance_coeff"]
        self.p_aux = spec["aux_power_kW"][season] * 1000.0
        rg = spec["regen"]
        self.regen = rg["available"]
        self.regen_eta = rg["efficiency"]
        self.F_eb = rg["force_max_kN"] * 1000.0
        self.P_eb = rg["power_max_kW"] * 1000.0
        self.b_plan = spec["brake_service_planning_mps2"]
        self.b_max = spec["brake_service_max_mps2"]
        self.b_emerg = spec["brake_emergency_mps2"]

    # --- forces -------------------------------------------------------------------------------
    def traction_max(self, v):
        if v >= self.v_max:
            return 0.0
        return min(self.F_max, self.P_max / max(v, 0.5))

    def resistance(self, v, radius):
        V = v * 3.6
        w = self.w["a"] + self.w["b"] * V + self.w["c"] * V * V
        if radius and radius < 3000:
            w += self.curve_k / radius
        return w * self.weight_kN  # (N/kN) * kN = N

    def grade_force(self, grade_permille):
        return grade_permille * self.weight_kN

    def regen_force(self, v, brake_force):
        if not self.regen or v < 2.0:
            return 0.0
        return min(brake_force, self.F_eb, self.P_eb / v)


def load_specs(path):
    return json.load(open(path))


class Track:
    """Route arrays re-indexed in the direction of travel. s = metres from the start of the trip."""

    def __init__(self, route, direction, train_length):
        n = len(route["km"])
        step = route["step_m"]
        order = list(range(n)) if direction == "up" else list(range(n - 1, -1, -1))
        sign = 1.0 if direction == "up" else -1.0
        self.direction = direction
        self.step = step
        self.n = n
        self.km = [route["km"][i] for i in order]
        self.lat = [route["lat"][i] for i in order]
        self.lon = [route["lon"][i] for i in order]
        self.grade = [sign * route["gradient_permille"][i] for i in order]
        self.radius = [route["curve_radius_m"][i] for i in order]
        self.limit_static = [route["static_limit_kmh"][i] for i in order]
        self.reason = [route["limit_reason"][i] for i in order]
        self.elev = [route["elevation_m"][i] for i in order]
        # a restriction holds until the tail of the train has cleared it
        nL = int(math.ceil(train_length / step))
        self.limit = [min(self.limit_static[max(0, k - nL): k + 1]) for k in range(n)]
        self.length = (n - 1) * step
        sts = route["stations"] if direction == "up" else list(reversed(route["stations"]))
        k0 = self.km[0]
        self.stations = [dict(st, s=abs(st["km"] - k0) * 1000.0) for st in sts]

    def idx(self, s):
        return max(0, min(self.n - 1, int(round(s / self.step))))

    def at(self, arr, s):
        return arr[self.idx(s)]
