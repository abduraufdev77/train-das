/** The server's HTTP endpoints (server/main.py), called through the app (the page itself is on file://). */
import { call } from "./native";
import type { Direction, TripReport, TripSummary } from "./types";

/** "192.168.43.20" or "192.168.43.20:8000" -> http and ws base URLs */
export function urls(host: string) {
  const h = host.trim().replace(/^(https?|wss?):\/\//, "").replace(/\/.*$/, "");
  const withPort = /:\d+$/.test(h) ? h : `${h}:8000`;
  return { http: `http://${withPort}`, ws: `ws://${withPort}` };
}

async function http<T>(url: string, opts: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const r = await call<{ status: number; body: string }>("http", { url, ...opts });
  let j: unknown = null;
  try { j = JSON.parse(r.body); } catch { /* not JSON */ }
  if (r.status >= 400) {
    const d = (j as { detail?: unknown } | null)?.detail;
    throw Object.assign(new Error(typeof d === "string" ? d : `${r.status}`), { status: r.status });
  }
  return j as T;
}

export const api = {
  health: (host: string) => http<{ status: string }>(`${urls(host).http}/health`, { timeoutMs: 4000 }),
  trips: (host: string) => http<TripSummary[]>(`${urls(host).http}/live/trips`),
  report: (host: string, trip: string) =>
    http<TripReport>(`${urls(host).http}/live/trip/${encodeURIComponent(trip)}/report`, { timeoutMs: 15000 }),
  fileUrl: (host: string, trip: string, name: string) => `${urls(host).http}/live/trip/${encodeURIComponent(trip)}/file/${name}`,
  finish: (host: string, trip: string) =>
    http<unknown>(`${urls(host).http}/live/trip/${encodeURIComponent(trip)}/finish`, { method: "POST", timeoutMs: 20000 }),
  remove: (host: string, trip: string) =>
    http<{ deleted: string }>(`${urls(host).http}/live/trip/${encodeURIComponent(trip)}`, { method: "DELETE", timeoutMs: 15000 }),
  virtual: (host: string, body: { start_station: string; direction: Direction; speed: number }) =>
    http<{ trip: string; stops: string[] }>(`${urls(host).http}/live/virtual`, { method: "POST", body }),
};
