/** The laptop's HTTP endpoints (server/main.py). */
import { urls } from './store';

export interface TripSummary {
  trip: string;
  direction?: 'up' | 'down' | null;
  run?: string | null;
  start_station?: string | null;
  end_station?: string | null;
  distance_m?: number;
  trip_s?: number | null;
  energy?: { real_kwh: number | null; regen_kwh: number | null; rl_kwh: number | null };
  stops?: number;
  finished?: boolean;
  finished_by?: 'driver' | 'arrival' | null;
  started_utc?: number | null;
  ended_utc?: number | null;
  mode?: string;
  in_memory?: boolean;
}

export interface ReportStop {
  station: string;
  name: string;
  arrived: string | null;
  departed: string | null;
  scheduled_dep: string | null;
  on_time: boolean | null;
  dwell_s: number | null;
}

export interface TripReport {
  trip: string;
  summary: TripSummary;
  stops: ReportStop[];
  series: {
    t_s: number[];
    km: number[];
    speed_kmh: (number | null)[];
    limit_kmh: (number | null)[];
    advice_kmh: (number | null)[];
    real_kwh: (number | null)[];
    rl_kwh: (number | null)[];
  };
  path: [number, number][];
  station_names: Record<string, string>;
  files: string[];
}

async function get<T>(host: string, path: string, timeoutMs = 8000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(urls(host).http + path, { signal: ctl.signal });
    if (!r.ok) throw new Error(`${r.status}`);
    return (await r.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  health: (host: string) => get<{ status: string }>(host, '/health', 4000),
  trips: (host: string) => get<TripSummary[]>(host, '/live/trips'),
  report: (host: string, trip: string) => get<TripReport>(host, `/live/trip/${encodeURIComponent(trip)}/report`, 15000),
  fileUrl: (host: string, trip: string, name: string) =>
    `${urls(host).http}/live/trip/${encodeURIComponent(trip)}/file/${name}`,
  async virtual(host: string, body: { start_station: string; direction: 'up' | 'down'; speed: number }) {
    const r = await fetch(`${urls(host).http}/live/virtual`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail ?? r.status));
    return j as { trip: string; stops: string[] };
  },
};
