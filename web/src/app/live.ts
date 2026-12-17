/**
 * The live trip: what the phone's trip service and the server say, and the trip setup (kept between visits).
 * A real trip is recorded by the native service (it outlives this page); a virtual train is watched over
 * the server's /ws/watch socket while the page is open.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api, urls } from "./api";
import { call, on } from "./native";
import { useApp } from "../store";
import type { Direction, RecorderStatus, TripConfig, TripState } from "./types";

export interface LiveSettings {
  host: string;
  phoneFromFrontM: number;
  /** a real trip (this phone records) or the server's virtual train */
  kind: "real" | "virtual";
  advice: boolean;
  direction: Direction | null;
  run: string | null;
  vDir: Direction;
  vStation: string;
  vSpeed: number;
}

interface LiveStore extends LiveSettings {
  status: RecorderStatus;
  state: TripState | null;
  /** performance.now() of the last state message (the map moves the train on between messages) */
  stateAt: number;
  source: "phone" | "watch" | null;
  tripId: string | null;
  online: boolean | null;
  /** a trip that has just finished: the app opens its report */
  finishedTrip: string | null;
  set: (p: Partial<LiveStore>) => void;
}

export const useLive = create<LiveStore>()(
  persist(
    (set) => ({
      host: "", phoneFromFrontM: 0, kind: "real", advice: true, direction: null, run: null,
      vDir: "up", vStation: "SHB", vSpeed: 5,
      status: { active: false }, state: null, stateAt: 0, source: null, tripId: null, online: null, finishedTrip: null,
      set: (p) => set(p),
    }),
    {
      name: "train-das-live",
      partialize: (s) => ({ host: s.host, phoneFromFrontM: s.phoneFromFrontM, kind: s.kind, advice: s.advice, direction: s.direction,
        run: s.run, vDir: s.vDir, vStation: s.vStation, vSpeed: s.vSpeed,
        // a watched virtual train goes on after the app is reopened (a recorded trip comes back from the service)
        ...(s.source === "watch" ? { source: s.source, tripId: s.tripId } : {}) }),
    },
  ),
);

const set = (p: Parameters<LiveStore["set"]>[0]) => useLive.setState(p);

/** A finished trip: leave the driver display and open the trip's report. */
function finished(trip: string | null) {
  set({ source: null, state: null, finishedTrip: trip });
}

/** Trip ids sort by time: 2026-12-20T07-41-up-x3f9 */
function newTripId(direction?: Direction | null) {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}`;
  return [stamp, direction ?? "auto", Math.random().toString(36).slice(2, 6)].join("-");
}

let started = false;
/** Once, when the app opens: the service's events, a trip that is already running, the server ping. */
export function initLive() {
  if (started) return;
  started = true;
  on<RecorderStatus>("status", (status) => {
    const was = useLive.getState();
    set({ status });
    // the service stopped by itself after the server closed the trip
    if (was.source === "phone" && was.status.active && !status.active && status.finished) finished(was.tripId);
  });
  on<TripState | { type: "finished"; trip?: string }>("state", (m) => {
    const s = useLive.getState();
    if (s.source !== "phone") return;
    if (m.type === "finished") finished(m.trip ?? s.tripId);
    else set({ state: m, stateAt: performance.now() });
  });
  // the service outlives the page: pick up a running trip, or restart one that was cut off
  call<{ status: RecorderStatus; state: TripState | null; config?: TripConfig }>("trip.status").then(async ({ status, state, config }) => {
    // no server IP yet (first start): take the one the running trip uses
    if (!useLive.getState().host && config?.serverUrl) set({ host: config.serverUrl.replace(/^wss?:\/\//, "").replace(/\/.*$/, "") });
    if (status.active) {
      set({ status, state, stateAt: performance.now(), source: "phone", tripId: status.trip ?? config?.tripId ?? null });
    } else if (config) {
      // set first: the server may answer "finished" before resume() returns
      set({ state: null, source: "phone", tripId: config.tripId });
      if (!(await call<boolean>("trip.resume"))) set({ source: null, tripId: null });
    }
  }).catch(() => {});
  // is the server there (for the setup card); every 15 s
  const ping = () => {
    const { host } = useLive.getState();
    if (!host) return set({ online: null });
    api.health(host).then(() => set({ online: true })).catch(() => set({ online: false }));
  };
  ping();
  setInterval(ping, 15000);
  useLive.subscribe((s, prev) => { if (s.host !== prev.host) ping(); });
}

export async function startReal() {
  const s = useLive.getState();
  const tripId = newTripId(s.direction);
  const config: TripConfig = {
    tripId, serverUrl: `${urls(s.host).ws}/ws/phone`, mode: s.advice ? "real" : "record",
    direction: s.direction, run: s.run, phoneFromFrontM: s.phoneFromFrontM, lang: useApp.getState().lang === "uz" ? "uz" : "en",
  };
  await call("trip.start", config);
  set({ source: "phone", state: null, tripId, finishedTrip: null, status: { ...s.status, active: true } });
}

export async function startVirtual() {
  const s = useLive.getState();
  const j = await api.virtual(s.host, { start_station: s.vStation, direction: s.vDir, speed: s.vSpeed });
  set({ source: "watch", tripId: j.trip, state: null, finishedTrip: null, status: { active: false, link: "connecting" } });
}

/** A recorded trip: the service sends the rest, then closes it. A virtual train: the server stops it and closes it. */
export async function finishTrip() {
  const s = useLive.getState();
  if (s.source !== "watch") return call("trip.finish");
  if (!s.tripId) return;
  try {
    await api.finish(s.host, s.tripId);
  } catch (e) {
    // the server no longer has it (deleted, or its data folder was cleared): let it go here too
    if ((e as { status?: number }).status === 404) return stopTrip();
    throw e;
  }
  finished(s.tripId);
}

export async function stopTrip() {
  const s = useLive.getState();
  if (s.source === "phone") await call("trip.stop");
  set({ source: null, state: null, tripId: null, status: { active: false } });
}

/** Watch the virtual train's state messages while it runs (reconnecting on loss); returns the stop function. */
export function watchTrip(host: string, trip: string): () => void {
  let ws: WebSocket | null = null, closed = false, tries = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const link = (l: RecorderStatus["link"]) => set({ status: { ...useLive.getState().status, link: l } });
  const open = () => {
    if (closed) return;
    ws = new WebSocket(`${urls(host).ws}/ws/watch?trip=${encodeURIComponent(trip)}`);
    ws.onopen = () => { tries = 0; link("connected"); };
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data));
        if (m.type === "state") set({ state: m, stateAt: performance.now() });
        if (m.type === "finished") finished(trip);
      } catch { /* a broken message */ }
    };
    ws.onclose = () => {
      if (closed) return;
      link("offline");
      timer = setTimeout(open, [1000, 2000, 5000, 10000][Math.min(tries++, 3)]);
    };
    ws.onerror = () => ws?.close();
  };
  open();
  return () => { closed = true; if (timer) clearTimeout(timer); ws?.close(); };
}
