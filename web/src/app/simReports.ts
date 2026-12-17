/**
 * Simulation reports kept on the phone. Only the trip setup is stored (a few kB): the simulation is
 * deterministic (fixed seed), so a report is calculated again when it is opened.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { SimRequest, SimResult, StationDef } from "../engine/types";

export type SavedRequest = Omit<SimRequest, "route" | "stock" | "rl">;

export interface SimReport {
  id: string;
  /** when it was simulated (ms) */
  at: number;
  key: string;
  req: SavedRequest;
  from: string; to: string; dep: number | null; arr: number | null;
  energy: number; refEnergy: number; saving: number; savingPct: number; arrivalDelay: number;
}

const MAX = 60;

export const useSimReports = create<{ list: SimReport[] }>()(persist(() => ({ list: [] as SimReport[] }), { name: "train-das-sim-reports" }));

/** the stations (with the dwell times) are the timetable's at the time of the simulation */
export const reqOf = (res: SimResult, stations: StationDef[]): SavedRequest => ({ ...res.req, stations });
export const keyOf = (req: SavedRequest) => JSON.stringify(req);

/** results opened in this session, by report id */
export const resultCache = new Map<string, SimResult>();

/** Keep the simulated trip as a report (the same setup again moves it to the top). */
export function saveSim(res: SimResult, stations: StationDef[]) {
  const req = reqOf(res, stations);
  const key = keyOf(req);
  const { list } = useSimReports.getState();
  const old = list.find((r) => r.key === key);
  const first = res.schedule[0], last = res.schedule[res.schedule.length - 1], S = res.summary;
  const item: SimReport = {
    id: old?.id ?? Date.now().toString(36), at: Date.now(), key, req,
    from: first.name, to: last.name, dep: first.dep, arr: last.arr,
    energy: S.energy, refEnergy: S.refEnergy, saving: S.saving, savingPct: S.savingPct, arrivalDelay: S.arrivalDelay,
  };
  resultCache.set(item.id, res);
  useSimReports.setState({ list: [item, ...list.filter((r) => r.key !== key)].slice(0, MAX) });
}

export const removeSim = (id: string) => {
  resultCache.delete(id);
  useSimReports.setState((s) => ({ list: s.list.filter((r) => r.id !== id) }));
};
