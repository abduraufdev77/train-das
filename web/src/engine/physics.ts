/* Longitudinal train dynamics — TypeScript port of generator/physics.py (keep the two in sync). */
import type { Direction, RouteData, Season, StationDef, StockSpec } from "./types";

export const G = 9.81;

export class Train {
  length: number; payloadT: number; massT: number; m: number; mEff: number; weightKN: number;
  Fmax: number; Pmax: number; eta: number; vMax: number; w: { a: number; b: number; c: number };
  curveK: number; pAux: number; regen: boolean; regenEta: number; Feb: number; Peb: number;
  bPlan: number; bMax: number; bEmerg: number;

  constructor(spec: StockSpec, passengers: number, season: Season) {
    this.length = spec.length_m;
    this.payloadT = (passengers * spec.passenger_mass_kg) / 1000;
    this.massT = spec.tare_mass_t + this.payloadT;
    this.m = this.massT * 1000;
    this.mEff = (spec.tare_mass_t * spec.rotating_mass_factor + this.payloadT) * 1000;
    this.weightKN = (this.m * G) / 1000;
    this.Fmax = spec.traction_force_max_kN * 1000;
    this.Pmax = spec.traction_power_max_kW * 1000;
    this.eta = spec.traction_efficiency;
    this.vMax = spec.v_max_kmh / 3.6;
    this.w = spec.resistance_w0;
    this.curveK = spec.curve_resistance_coeff;
    this.pAux = spec.aux_power_kW[season] * 1000;
    this.regen = spec.regen.available;
    this.regenEta = spec.regen.efficiency;
    this.Feb = spec.regen.force_max_kN * 1000;
    this.Peb = spec.regen.power_max_kW * 1000;
    this.bPlan = spec.brake_service_planning_mps2;
    this.bMax = spec.brake_service_max_mps2;
    this.bEmerg = spec.brake_emergency_mps2;
  }
  tractionMax(v: number) { return v >= this.vMax ? 0 : Math.min(this.Fmax, this.Pmax / Math.max(v, 0.5)); }
  resistance(v: number, radius: number) {
    const V = v * 3.6;
    let w = this.w.a + this.w.b * V + this.w.c * V * V;
    if (radius && radius < 3000) w += this.curveK / radius;
    return w * this.weightKN;
  }
  gradeForce(g: number) { return g * this.weightKN; }
  regenForce(v: number, brakeForce: number) {
    if (!this.regen || v < 2) return 0;
    return Math.min(brakeForce, this.Feb, this.Peb / v);
  }
}

export interface TrackStation extends StationDef { s: number }

export class Track {
  direction: Direction; step: number; n: number; length: number;
  km: number[]; lat: number[]; lon: number[]; grade: number[]; radius: number[];
  limitStatic: number[]; reason: string[]; elev: number[]; limit: number[]; stations: TrackStation[];

  constructor(route: RouteData, direction: Direction, trainLength: number, stations: StationDef[]) {
    const n = route.km.length;
    const order = direction === "up" ? [...Array(n).keys()] : [...Array(n).keys()].reverse();
    const sign = direction === "up" ? 1 : -1;
    this.direction = direction;
    this.step = route.step_m;
    this.n = n;
    this.km = order.map((i) => route.km[i]);
    this.lat = order.map((i) => route.lat[i]);
    this.lon = order.map((i) => route.lon[i]);
    this.grade = order.map((i) => sign * route.gradient_permille[i]);
    this.radius = order.map((i) => route.curve_radius_m[i]);
    this.limitStatic = order.map((i) => route.static_limit_kmh[i]);
    this.reason = order.map((i) => route.limit_reason[i]);
    this.elev = order.map((i) => route.elevation_m[i]);
    const nL = Math.ceil(trainLength / this.step);
    this.limit = this.limitStatic.map((_, k) => {
      let m = Infinity;
      for (let j = Math.max(0, k - nL); j <= k; j++) m = Math.min(m, this.limitStatic[j]);
      return m;
    });
    this.length = (n - 1) * this.step;
    const k0 = this.km[0];
    const sts = [...stations].sort((a, b) => a.km - b.km);
    if (direction === "down") sts.reverse();
    this.stations = sts.map((st) => ({ ...st, s: Math.abs(st.km - k0) * 1000 }));
  }
  idx(s: number) { return Math.max(0, Math.min(this.n - 1, Math.round(s / this.step))); }
}
