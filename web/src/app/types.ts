/** The trip service's status and the server's messages (server/live/trip.py, schema v1). */
export type Direction = "up" | "down";

export interface RecorderStatus {
  active: boolean;
  trip?: string | null;
  link?: "idle" | "connecting" | "handshake" | "connected" | "offline" | "server_error";
  link_detail?: string;
  seq?: number; acked?: number; pending?: number; fixes?: number;
  fix_age_s?: number | null; accuracy_m?: number | null; running_s?: number;
  /** the phone's own GPS speed (last fix), shown while the server's state is old */
  gps_speed_kmh?: number | null;
  finished?: boolean; finishing?: boolean;
}

export interface TripConfig {
  tripId: string; serverUrl: string; mode: "real" | "record";
  direction?: Direction | null; run?: string | null; phoneFromFrontM?: number;
  lang?: "en" | "uz"; // the notification's language
}

export interface StopInfo {
  station: string; arrived: string | null; departed: string | null; scheduled_dep: string | null;
  on_time: boolean | null; dwell_s: number | null;
}

export interface TripState {
  type: "state";
  t: number;
  mode: string;
  trip: string;
  service: string | null;
  run: string | null;
  trip_s?: number | null;
  end_station?: string | null;
  finished?: boolean;
  where: null | {
    chainage_m: number; lat: number; lon: number; offset_m: number | null;
    quality: "good" | "fair" | "gap" | "lost" | "finding";
    at_station: string | null; prev_station: string | null; next_station: string | null;
    direction: Direction | null; start_station: string | null;
  };
  speed_kmh: number | null;
  accel_mps2: number | null;
  limit_kmh: number | null;
  next_stop: null | {
    id: string; name: string; dist_m: number; dep: string | null; time_to_dep_s: number | null;
    status: "on_time" | "late" | null; delay_s: number;
  };
  advice: null | {
    target_kmh: number; mode: "power" | "coast" | "brake" | "approach"; held_s: number; ok: boolean;
    /** the system's braking curve to the next stop (the model knows no stations) */
    sys?: boolean; stop?: string | null;
  };
  energy: { real_kwh: number | null; regen_kwh: number | null; rl_kwh: number | null };
  stops: StopInfo[];
  health: { gps: string; model: string; model_error: string | null; fixes_used: number; fixes_rejected: number; acked_seq: number };
}

export interface TripSummary {
  trip: string;
  direction?: Direction | null;
  run?: string | null;
  start_station?: string | null;
  end_station?: string | null;
  distance_m?: number;
  trip_s?: number | null;
  energy?: { real_kwh: number | null; regen_kwh: number | null; rl_kwh: number | null };
  stops?: number;
  finished?: boolean;
  finished_by?: "driver" | "arrival" | null;
  started_utc?: number | null;
  ended_utc?: number | null;
  mode?: string;
}

export interface ReportStop {
  station: string; name: string; arrived: string | null; departed: string | null;
  scheduled_dep: string | null; on_time: boolean | null; dwell_s: number | null;
}

export interface TripReport {
  trip: string;
  summary: TripSummary;
  stops: ReportStop[];
  series: {
    t_s: number[]; km: number[]; speed_kmh: (number | null)[]; limit_kmh: (number | null)[];
    advice_kmh: (number | null)[]; real_kwh: (number | null)[]; rl_kwh: (number | null)[];
  };
  path: [number, number][];
  station_names: Record<string, string>;
  files: string[];
}
