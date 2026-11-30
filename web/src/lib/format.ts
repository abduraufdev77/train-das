import type { LogRow, Run, SimResult, Timetable } from "../engine/types";

export function toSec(h: string) {
  const p = h.split(":").map(Number);
  return p[0] * 3600 + p[1] * 60 + (p[2] || 0);
}
export function clock(sec: number, withSec = true) {
  sec = Math.round(sec);
  const p = [Math.floor(sec / 3600) % 24, Math.floor((sec % 3600) / 60), ((sec % 60) + 60) % 60].map((n) => String(n).padStart(2, "0"));
  return withSec ? p.join(":") : `${p[0]}:${p[1]}`;
}
export function mmss(sec: number) {
  const s = Math.round(Math.abs(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
/** 1 233.5 — thin-space thousands, dot decimals (matches the report texts). */
export const fmt = (x: number, d = 0) => {
  const [i, f] = Math.abs(x).toFixed(d).split(".");
  return (x < 0 && Number(x.toFixed(d)) !== 0 ? "−" : "") + i.replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f") + (f ? "." + f : "");
};

export function runStops(run: Run, tt: Timetable) {
  const order = [...tt.stations].sort((a, b) => a.km - b.km);
  if (run.direction === "down") order.reverse();
  return order.filter((s) => run.times[s.id]);
}
export function runLabel(run: Run, tt: Timetable) {
  const st = runStops(run, tt);
  const a = st[0], b = st[st.length - 1];
  return { dep: run.times[a.id], arr: run.times[b.id], from: a.name, to: b.name, stops: st.length - 2 };
}

/** Playback sample at absolute time t (seconds of day), interpolated between 1 s log rows. */
/** e = total catenary energy, mot = motors only (traction − regen), kWh */
export interface Sample { row: LogRow; s: number; v: number; e: number; mot: number; idx: number; done: boolean; started: boolean }
export function sampleAt(res: SimResult, t: number): Sample {
  const log = res.log;
  const t0 = res.schedule[0].dep ?? log[0].t - 1;
  const E = (r: LogRow) => (r.eTr + r.eAux - r.eReg) / 3.6e6, M = (r: LogRow) => (r.eTr - r.eReg) / 3.6e6;
  if (t <= t0) return { row: log[0], s: res.schedule[0].s, v: 0, e: 0, mot: 0, idx: -1, done: false, started: false };
  const j = Math.min(log.length - 1, Math.floor(t - t0) - 1);
  if (j >= log.length - 1) {
    const r = log[log.length - 1];
    return { row: r, s: r.s, v: 0, e: E(r), mot: M(r), idx: log.length - 1, done: true, started: true };
  }
  const a = j < 0 ? null : log[j], b = log[j + 1];
  const ta = a ? a.t : t0, u = Math.max(0, Math.min(1, t - ta));
  const sa = a ? a.s : res.schedule[0].s, va = a ? a.v : 0, ea = a ? E(a) : 0, ma = a ? M(a) : 0;
  return { row: b, s: sa + (b.s - sa) * u, v: (va + (b.v - va) * u) * 3.6, e: ea + (E(b) - ea) * u, mot: ma + (M(b) - ma) * u,
    idx: j + 1, done: false, started: true };
}

/**
 * Reference (advice) motor energy in kWh at the sample's position. At a platform it is exactly the reference's
 * motor energy up to that station (so it matches the section report); while running it is interpolated on the
 * 50 m profile and kept inside the current section's bounds.
 */
export function motRefAt(res: SimResult, sm: Sample): number {
  const L = res.legs;
  const start: number[] = [];
  L.reduce((acc, l, i) => { start[i] = acc; return acc + l.refMotor; }, 0);
  const i = L.findIndex((l) => l.from === sm.row.from && l.to === sm.row.to);
  if (sm.done) return start[L.length - 1] + L[L.length - 1].refMotor;
  if (sm.row.phase === "DWELL" || i < 0) {
    const k = L.findIndex((l) => l.from === sm.row.from);
    return k < 0 ? 0 : start[k];
  }
  const P = res.profile, f = Math.max(0, Math.min(P.length - 1, sm.s / 50)), a = Math.floor(f), b = Math.min(P.length - 1, a + 1);
  const v = P[a].motRef + (P[b].motRef - P[a].motRef) * (f - a);
  return Math.max(start[i], Math.min(start[i] + L[i].refMotor, v));
}
