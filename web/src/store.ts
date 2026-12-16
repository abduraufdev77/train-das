import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Advisor, DriverKind, RlPlan, RouteData, Run, Season, SimRequest, SimResult, StockCatalog, Timetable } from "./engine/types";
import { runSimulation } from "./lib/simClient";
import type { Lang } from "./lib/i18n";

export interface TripConfig {
  runId: string; driver: DriverKind; stockId: string; passengers: number; season: Season; seed: number;
  /** where the advised speed comes from */
  advisor: Advisor;
}

export interface StaticData {
  route: RouteData; geo: GeoJSON.FeatureCollection; stock: StockCatalog; defaults: Timetable;
  /** the RL model's speed plan mapped onto our track (null if the file is missing) */
  rl: RlPlan | null;
}

interface AppState {
  data: StaticData | null;
  timetable: Timetable | null;          // admin-edited, persisted
  trip: TripConfig;                      // persisted
  result: SimResult | null;
  simStatus: "idle" | "running" | "error";
  simError: string | null;
  // playback
  t: number; playing: boolean; rate: number; follow: boolean;
  /** when the user moves the camera, following pauses and resumes at this time (performance.now ms) */
  resumeAt: number | null;
  lang: Lang;
  setLang: (l: Lang) => void;
  userMovedCamera: () => void;
  setData: (d: StaticData) => void;
  setTimetable: (t: Timetable) => void;
  resetTimetable: () => void;
  setTrip: (p: Partial<TripConfig>) => void;
  simulate: () => Promise<void>;
  setT: (t: number) => void;
  setPlaying: (p: boolean) => void;
  setRate: (r: number) => void;
  setFollow: (f: boolean) => void;
}

export const useApp = create<AppState>()(
  persist(
    (set, get) => ({
      data: null, timetable: null, result: null, simStatus: "idle", simError: null,
      trip: { runId: "up_0746", driver: "das_follower", stockId: "ER9E", passengers: 400, season: "autumn", seed: 42, advisor: "rl" },
      t: 0, playing: false, rate: 10, follow: false, resumeAt: null, lang: "en",
      setLang: (lang) => set({ lang }),
      userMovedCamera: () => set({ follow: false, resumeAt: performance.now() + 3000 }),
      setData: (d) => set((s) => ({ data: d, timetable: s.timetable && s.timetable.version === d.defaults.version ? s.timetable : structuredClone(d.defaults) })),
      setTimetable: (t) => set({ timetable: t }),
      resetTimetable: () => set((s) => ({ timetable: s.data ? structuredClone(s.data.defaults) : null })),
      setTrip: (p) => set((s) => ({ trip: { ...s.trip, ...p } })),
      simulate: async () => {
        const { data, timetable, trip } = get();
        if (!data || !timetable) return;
        const run = timetable.runs.find((r) => r.id === trip.runId) ?? timetable.runs[0];
        set({ simStatus: "running", simError: null, playing: false });
        try {
          const result = await runSimulation(simRequest(data, {
            stockId: trip.stockId, stations: timetable.stations, run, driver: trip.driver, passengers: trip.passengers,
            season: trip.season, seed: trip.seed, advisor: trip.advisor,
          }));
          set({ result, simStatus: "idle", t: result.schedule[0].dep ?? 0, follow: false });
        } catch (e) {
          set({ simStatus: "error", simError: (e as Error).message });
        }
      },
      setT: (t) => set({ t }),
      setPlaying: (playing) => set({ playing }),
      setRate: (rate) => set({ rate }),
      setFollow: (follow) => set({ follow, resumeAt: null }),
    }),
    {
      name: "elektrichka-das",
      // v2 (RL advice): English becomes the default language and trips use the RL advice
      // v3 (11.2026 timetable, RL distances): the old run ids are gone (the timetable itself resets by its version)
      version: 3,
      migrate: (old, version) => {
        const o = (old ?? {}) as { trip?: Partial<TripConfig>; lang?: Lang };
        if (version < 2) { o.lang = "en"; o.trip = { ...o.trip, advisor: "rl" } as TripConfig; }
        if (version < 3) o.trip = { ...o.trip, runId: "up_0746" } as TripConfig;
        return o as AppState;
      },
      partialize: (s) => ({ timetable: s.timetable, trip: s.trip, rate: s.rate, lang: s.lang }),
    },
  ),
);

/** The full simulation request: the trip setup plus the line, the train and the RL plan. */
export function simRequest(data: StaticData, r: Omit<SimRequest, "route" | "stock" | "rl">): SimRequest {
  return {
    ...r, route: data.route, stock: data.stock[r.stockId],
    // "on time" re-times the model's all-stops plan, so it is for regular (all-stops) services only
    advisor: !data.rl ? "planner" : r.advisor === "rl_ontime" && r.run.service === "express" ? "rl" : r.advisor,
    rl: data.rl ? data.rl[r.run.direction] : null,
  };
}

export const runById = (tt: Timetable | null, id: string): Run | undefined => tt?.runs.find((r) => r.id === id);

if (import.meta.env.DEV) (window as unknown as { __app: typeof useApp }).__app = useApp;
