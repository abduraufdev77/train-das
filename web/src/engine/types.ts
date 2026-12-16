import type { OnTimeLeg } from "./ontime";
export type Direction = "up" | "down";
export type Season = "winter" | "spring" | "summer" | "autumn";
export type DriverKind = "das_perfect" | "das_follower" | "experienced" | "aggressive";
export type AdviceMode = "ACCELERATE" | "CRUISE" | "COAST" | "BRAKE" | "STOP";
export type DriverMode = "TRACTION" | "CRUISE" | "COAST" | "BRAKE" | "STOP" | "DWELL";

export interface RouteStation {
  id: string; name: string; km: number; kind: string; dwell_s: number; express: number; lat: number; lon: number;
}
export interface RouteData {
  name: string; step_m: number; length_m: number;
  lat: number[]; lon: number[]; km: number[]; elevation_m: number[]; gradient_permille: number[];
  curve_radius_m: number[]; line_speed_kmh: number[]; static_limit_kmh: number[]; limit_reason: string[];
  stations: RouteStation[];
}
export interface StockSpec {
  label: string; cars: number; length_m: number; tare_mass_t: number; rotating_mass_factor: number;
  seats: number; max_passengers: number; passenger_mass_kg: number; v_max_kmh: number;
  traction_force_max_kN: number; traction_power_max_kW: number; traction_efficiency: number;
  resistance_w0: { a: number; b: number; c: number }; curve_resistance_coeff: number;
  aux_power_kW: Record<Season, number>;
  brake_service_planning_mps2: number; brake_service_max_mps2: number; brake_emergency_mps2: number;
  regen: { available: boolean; efficiency: number; force_max_kN: number; power_max_kW: number };
}
export type StockCatalog = Record<string, StockSpec>;

export interface StationDef { id: string; name: string; name_ru: string; kind: string; km: number; dwell_s: number; express: boolean }
export interface Run { id: string; direction: Direction; service: "regular" | "express"; times: Record<string, string> }
export interface Timetable { version: number; source?: string; stations: StationDef[]; runs: Run[] }

/** Where the advised speed comes from: the RL model's plan, the same plan re-timed to reach every stop on time, or the built-in planner. */
export type Advisor = "rl" | "rl_ontime" | "planner";
/** RL speed plan for one direction on our 50 m grid (s = that direction's own distance from its first station). */
export interface RlPlanDir {
  sug: number[]; v: (number | null)[]; coast: number[]; t: number[]; e: number[]; limit: number[];
  /** NeTrainSim driver: the real trip's recorded speeds run through NeTrainSim (speed km/h, time s, running kWh) */
  driver?: { v: number[]; t: number[]; e: number[] };
}
export interface RlPlan {
  source: string; step_m: number; rl_track_m: number; stations_matched?: number; stations_not_in_rl: string[];
  rl_totals: Record<Direction, { time_s: number; energy_kwh: number }>;
  driver_source?: string;
  driver_totals?: Record<Direction, { time_s: number; energy_kwh: number; track_m: number }>;
  up: RlPlanDir; down: RlPlanDir;
}

export interface SimRequest {
  route: RouteData; stock: StockSpec; stockId: string; stations: StationDef[]; run: Run;
  driver: DriverKind; passengers: number; season: Season; seed: number;
  advisor: Advisor; rl: RlPlanDir | null;
}

export interface SchedStop {
  id: string; name: string; s: number; km: number; arr: number | null; dep: number | null; dwell: number;
}

/** One logged second of the trip. */
export interface LogRow {
  t: number; s: number; v: number; F: number; mode: DriverMode;
  sugV: number; sugMode: AdviceMode; delay: number; k: number;
  /** RL mode: the advice came from the system's stop control (approach, stop, dwell), not from the model */
  sugSys: boolean;
  eTr: number; eAux: number; eReg: number;
  from: string; to: string; sTo: number; phase: "RUN" | "DWELL";
}

export interface LegResult {
  from: string; to: string; depActual: number; arrActual: number; arrSched: number; arrDelay: number;
  /** catenary energy of the leg incl. the dwell at its end (kWh); motor = traction minus regen part of it */
  energy: number; motor: number;
  /** following the advice: the reference motor energy + the same auxiliary energy (aux is not driving waste) */
  refEnergy: number; refMotor: number; minRun: number; schedRun: number; feasible: boolean;
  /** delay of the advice run at this stop, s */
  refArrDelay: number;
}
export interface ProfilePoint {
  s: number; km: number; leg: string; v: number; sug: number; ref: number; limit: number; grade: number;
  t: number; tRef: number; e: number; eRef: number; distToStop: number; mode: DriverMode;
  /** motor (traction − regen) energy so far, actual and reference, kWh */
  mot: number; motRef: number;
  /** the advice mode at this point (COAST = the advice says motors off) */
  sugMode: AdviceMode;
  /** RL mode: the system's stop control was advising here (approach to a stop) */
  sugSys: boolean;
}
export interface Deviation {
  leg: string; from: string; to: string; kmStart: number; kmEnd: number; length: number;
  direction: "faster" | "slower"; meanDelta: number; maxDelta: number; extraEnergy: number;
}
export interface TripSummary {
  energy: number; refEnergy: number; traction: number; aux: number; regen: number;
  saving: number; savingPct: number; arrivalDelay: number; distanceKm: number; maxSpeed: number;
  overspeedSeconds: number; replans: number; massT: number; kwhPerKm: number; reportUz: string;
  /** stops reached late (actual / with advice) and the advice run's delay at the final stop, s */
  lateStops: number; refLateStops: number; refArrivalDelay: number;
  /** RL mode: both runs are replays of NeTrainSim recordings (model / real trip), motor energy only */
  replay: boolean;
  /** "model, on time": the model's own run as trained (energy kWh, delay at the last stop s, late stops) */
  model?: { energy: number; arrivalDelay: number; lateStops: number };
}
export interface SimResult {
  req: Omit<SimRequest, "route" | "stock" | "stations" | "rl">;
  schedule: SchedStop[]; log: LogRow[]; legs: LegResult[]; profile: ProfilePoint[];
  deviations: Deviation[]; summary: TripSummary; trackLength: number; computeMs: number;
  /** "model, on time": its speed on the 50 m grid (km/h) and how each leg was re-timed */
  onTime?: { v: number[]; legs: OnTimeLeg[] };
}
