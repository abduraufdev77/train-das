/* DAS speed planner — TypeScript port of generator/das.py.
 * Strategy per leg: MAX TRACTION -> CRUISE at vc -> COAST -> BRAKE; (vc, coast point) chosen to meet the
 * scheduled running time with minimum catenary energy. */
import type { AdviceMode } from "./types";
import type { Track, Train } from "./physics";

export interface Plan {
  feasible: boolean; vcKmh: number; coastIndex: number; time: number; energy: number;
  k0: number; k1: number; v: number[]; mode: AdviceMode[]; t: number[]; e: number[];
}

export function brakingEnvelope(track: Track, train: Train, k0: number, k1: number, marginKmh: number, b: number) {
  const dx = track.step, n = k1 - k0 + 1;
  const E = new Float64Array(n);
  const cap = new Float64Array(n);
  for (let j = 0; j < n; j++) cap[j] = Math.min(train.vMax, (track.limit[k0 + j] - marginKmh) / 3.6);
  E[n - 1] = 0;
  for (let j = n - 2; j >= 0; j--) E[j] = Math.min(cap[j], Math.sqrt(E[j + 1] ** 2 + 2 * b * dx));
  return E;
}

interface SimOut { t: number; e: number; prof?: { v: number[]; mode: AdviceMode[]; t: number[]; e: number[] } }

export function simulateStrategy(track: Track, train: Train, k0: number, k1: number, v0: number, E: Float64Array,
  vc: number, kc: number, tLimit = Infinity, record = false): SimOut {
  const dx = track.step, m = train.mEff;
  let v = v0, t = 0, e = 0;
  const prof = record ? { v: [] as number[], mode: [] as AdviceMode[], t: [] as number[], e: [] as number[] } : undefined;
  for (let j = 0, k = k0; k < k1; j++, k++) {
    const R = train.resistance(v, track.radius[k]);
    const Gf = train.gradeForce(track.grade[k]);
    const nxt = E[j + 1];
    let vn: number, F: number, mode: AdviceMode;
    if (k < kc) {
      const cap = Math.min(nxt, vc);
      const Fm = train.tractionMax(v);
      const v2 = v * v + (2 * (Fm - R - Gf) / m) * dx;
      if (v2 >= cap * cap) {
        vn = cap;
        F = (m * (vn * vn - v * v)) / (2 * dx) + R + Gf;
        if (F > Fm) F = Fm;
        mode = Math.abs(vn - v) < 0.05 && vn > 0 ? "CRUISE" : vn > v ? "ACCELERATE" : "BRAKE";
        if (F < 0) { F = 0; mode = vn < v - 0.01 || nxt < vc ? "BRAKE" : "CRUISE"; }
      } else { vn = Math.sqrt(Math.max(v2, 0)); F = Fm; mode = "ACCELERATE"; }
    } else {
      F = 0;
      const v2 = v * v + (2 * (-R - Gf) / m) * dx;
      if (v2 >= nxt * nxt) { vn = nxt; mode = vn < Math.sqrt(Math.max(v2, 0)) - 0.01 ? "BRAKE" : "COAST"; }
      else if (v2 <= 0.04 && j < k1 - k0 - 3) return { t: Infinity, e: Infinity };
      else { vn = Math.sqrt(Math.max(v2, 0)); mode = "COAST"; }
    }
    const vs = v + vn;
    if (vs <= 1e-6) return { t: Infinity, e: Infinity };
    const dt = (2 * dx) / vs;
    t += dt;
    if (F > 0) e += (F * dx) / train.eta;
    else {
      const Fb = (m * (v * v - vn * vn)) / (2 * dx) - R - Gf;
      if (Fb > 0) e -= train.regenForce(0.5 * vs, Fb) * dx * train.regenEta;
    }
    if (prof) { prof.v.push(v); prof.mode.push(mode); prof.t.push(t - dt); prof.e.push(e); }
    if (t > tLimit) return { t: Infinity, e: Infinity };
    v = vn;
  }
  if (prof) { prof.v.push(v); prof.mode.push("STOP"); prof.t.push(t); prof.e.push(e); }
  return { t, e, prof };
}

export function plan(track: Track, train: Train, k0: number, k1: number, v0: number, T: number, marginKmh = 3, coarse = false): Plan {
  const E = brakingEnvelope(track, train, k0, k1, marginKmh, train.bPlan);
  let vtop = 0;
  for (const x of E) vtop = Math.max(vtop, x);
  const step = coarse ? 2 : 1;
  const cands: number[] = [];
  for (let vk = 20; vk / 3.6 <= vtop + 1e-6; vk += step) cands.push(vk / 3.6);
  cands.push(vtop);
  let best: [number, number, number, number] | null = null;
  for (const vc of cands) {
    const full = simulateStrategy(track, train, k0, k1, v0, E, vc, k1, T + 1e-6);
    if (full.t > T) continue;
    let lo = k0, hi = k1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (simulateStrategy(track, train, k0, k1, v0, E, vc, mid, T + 1e-6).t <= T) hi = mid; else lo = mid;
    }
    const r = simulateStrategy(track, train, k0, k1, v0, E, vc, hi);
    if (!best || r.e < best[0] - 1) best = [r.e, vc, hi, r.t];
  }
  const feasible = best !== null;
  if (!best) {
    const r = simulateStrategy(track, train, k0, k1, v0, E, vtop, k1);
    best = [r.e, vtop, k1, r.t];
  }
  const [energy, vc, kc, time] = best;
  const p = simulateStrategy(track, train, k0, k1, v0, E, vc, kc, Infinity, true).prof!;
  return { feasible, vcKmh: vc * 3.6, coastIndex: kc, time, energy, k0, k1, ...p };
}

export function minTime(track: Track, train: Train, k0: number, k1: number, marginKmh = 3) {
  const E = brakingEnvelope(track, train, k0, k1, marginKmh, train.bPlan);
  let vtop = 0;
  for (const x of E) vtop = Math.max(vtop, x);
  return simulateStrategy(track, train, k0, k1, 0, E, vtop, k1);
}
