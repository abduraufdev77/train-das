/** Client for the ERL inference server (dockerize/main.py). */

export type LonLat = [number, number];

export interface RouteGeometry {
  route_length_m: number;
  geo_length_m: number;
  length_difference_m: number;
  /** "node ids" | "scaled" | "scaled, reversed" */
  mapping: string;
  matched_nodes: number;
  line: { distance_m: number; lon: number; lat: number }[];
  stations: { node_id: number; distance_m: number; lonlat: LonLat }[];
  profile: { start_m: number; end_m: number; speed_limit_mps: number; grade_perc: number }[];
}

/** The simulator's state JSON (NeTrainSim -I). Only the fields the client reads are typed. */
export interface SimState {
  timestep: number;
  speed_mps: number;
  position_m: number;
  acceleration_mps2: number;
  speed_limit_mps: number;
  energy_consumed_kwh_cum: number;
  energy_regenerated_kwh_cum: number;
  next_stop_m: number;
  notch: number;
  notch_max: number;
  coasting: boolean;
  terminated: boolean;
  [key: string]: unknown;
}

export type SimCommand = { coast: true } | { target_frac: number };

/** One simulated second (every second a call simulated is in `steps`). */
export interface SimStep {
  t: number;
  position_m: number;
  speed_mps: number;
  energy_kwh: number;
  lon: number;
  lat: number;
  /** target fraction of the limit; null = coast */
  command: number | null;
}

export interface SimOutput {
  command: SimCommand;
  state: SimState | null;
  lonlat: LonLat | null;
  steps: SimStep[];
}

export interface FinishResponse {
  session_id: string;
  sim_time_s: number;
  sim_steps: number;
  arrived: boolean;
  rl: SimOutput;
}

export interface PredictResponse {
  session_id: string;
  prediction_id: number;
  time_s: number;
  sim_time_s: number;
  sim_steps: number;
  distance_m: number;
  gps_offset_m: number;
  lonlat: LonLat;
  speed_limit_mps: number;
  acceleration_mps2: number;
  observation: Record<string, number>;
  rl: SimOutput & { output: number; raw_action: number; effective_target: number };
  driver: SimOutput & { ratio: number };
}

export interface PredictRequest {
  speed_mps: number;
  prev_speed_mps: number;
  dt_s: number;
  longitude: number;
  latitude: number;
  time_s?: number;
  session_id?: string;
}

export interface SessionInfo {
  session_id: string;
  trip: "forward" | "return";
  deadline_s: number;
  route_length_m: number;
  train_length_m: number;
  geo: { mapping: string; matched_nodes: number; geo_length_m: number; length_difference_m: number };
  route: RouteGeometry;
  rl_sim_state: SimState;
  driver_sim_state: SimState;
}

export interface RouteFiles {
  nodes: File;
  links: File;
  trains: File;
  geo: File;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** FastAPI errors: {"detail": "text"} or {"detail": [{"loc": [...], "msg": "..."}]} */
function errorText(body: unknown, fallback: string): string {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d: { loc?: unknown[]; msg?: string }) => `${(d.loc ?? []).slice(1).join(".")}: ${d.msg ?? ""}`)
      .join("; ");
  }
  return fallback;
}

async function call<T>(base: string, path: string, init?: RequestInit, timeoutMs = 120_000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(base.replace(/\/+$/, "") + path, { ...init, signal: ctl.signal });
  } catch (e) {
    throw new ApiError(0, ctl.signal.aborted
      ? `No answer from ${base} in ${timeoutMs / 1000} s`
      : `Cannot reach the server at ${base} (${(e as Error).message}). Is it running, and does it allow this origin (CORS_ORIGINS)?`);
  } finally {
    clearTimeout(timer);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, errorText(body, `${res.status} ${res.statusText}`));
  return body as T;
}

function form(files: RouteFiles, extra: Record<string, string> = {}): FormData {
  const f = new FormData();
  f.append("nodes_file", files.nodes);
  f.append("links_file", files.links);
  f.append("trains_file", files.trains);
  f.append("geo_file", files.geo);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
}

export const api = {
  health: (base: string) => call<{ status: string; session_id: string | null }>(base, "/health", undefined, 5_000),
  previewRoute: (base: string, files: RouteFiles) =>
    call<RouteGeometry>(base, "/route", { method: "POST", body: form(files) }),
  startSession: (base: string, files: RouteFiles, trip: "forward" | "return") =>
    call<SessionInfo>(base, "/session", { method: "POST", body: form(files, { trip }) }),
  /** after the real train has arrived: the policy drives the RL sim to the end of the route */
  finish: (base: string, sessionId: string) =>
    call<FinishResponse>(base, `/session/finish?session_id=${encodeURIComponent(sessionId)}`, { method: "POST" }, 300_000),
  stopSession: (base: string) => call<{ stopped: string }>(base, "/session", { method: "DELETE" }),
  predict: (base: string, body: PredictRequest) =>
    call<PredictResponse>(base, "/predict", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }, 30_000),
};
