/* "Model, on time": the RL model's own speed profile, re-timed leg by leg so that the train reaches every stop by
 * its departure time.
 *
 * The model was trained on one deadline for the whole trip, so it is faster than the timetable needs on some legs
 * (the train then just waits at the next stop) and slower on others (late there). Here each leg gets exactly the time
 * the timetable gives it (next departure − this departure, minus a small margin): the model's speed curve is scaled
 * down on legs where it is early (less energy) and up on legs where it is late (more energy), within the speed limits.
 *
 * Everything stays anchored to the model's NeTrainSim run. Our physics is only used to measure how much the run time
 * and energy of a leg change when its speed curve is scaled; those ratios are applied to the model's own recorded
 * leg time and energy. So a leg left unchanged keeps exactly the model's numbers.
 */
import { brakingEnvelope } from "./das";
import type { Track, Train } from "./physics";
import type { RlPlanDir, SchedStop } from "./types";

/** seconds to spare before each departure */
export const ONTIME_MARGIN_S = 10;
const J = 3.6e6;

export interface OnTimeLeg {
  from: string; to: string;
  /** time the timetable gives (s), the model's own run time and energy, the on-time run time and energy */
  window: number; modelRun: number; modelE: number; run: number; e: number;
  /** speed scale applied to the model's curve on this leg; feasible = it fits the timetable within the limits */
  scale: number; feasible: boolean;
}
export interface OnTimePlan {
  /** on our 50 m grid, like the RL plan: running time (s), running motor energy (kWh), speed and advice (km/h) */
  t: number[]; e: number[]; v: number[]; sug: number[]; coast: number[];
  legs: OnTimeLeg[];
}

interface Run { t: Float64Array; e: Float64Array; v: Float64Array; coast: Uint8Array; T: number; E: number }

/** Drive one leg in our physics, following `scale` × the model's speed curve (capped by the limits and the stop). */
function follow(track: Track, train: Train, k0: number, k1: number, target: (s: number) => number, E: Float64Array, scale: number): Run {
  const n = k1 - k0, dx = track.step, m = train.mEff;
  const t = new Float64Array(n + 1), e = new Float64Array(n + 1), vv = new Float64Array(n + 1), coast = new Uint8Array(n + 1);
  let v = 0, tt = 0, ee = 0;
  for (let j = 0; j < n; j++) {
    const k = k0 + j;
    const R = train.resistance(v, track.radius[k]), Gf = train.gradeForce(track.grade[k]);
    let cap = Math.min(scale * target((k + 1) * dx), E[j + 1]);
    cap = Math.max(cap, Math.min(E[j + 1], 5 / 3.6)); // keep moving where the model's curve is near zero
    const v2c = v * v + (2 * (-R - Gf) / m) * dx;
    const Fm = train.tractionMax(v);
    const v2t = v * v + (2 * (Fm - R - Gf) / m) * dx;
    let vn: number;
    if (v2c >= cap * cap) {
      // motors off; brake if rolling alone would go above the curve
      vn = cap;
      const Fb = (m * (v * v - vn * vn)) / (2 * dx) - R - Gf;
      if (Fb > 0) ee -= train.regenForce(0.5 * (v + vn), Fb) * dx * train.regenEta;
      coast[j] = 1;
    } else if (v2t >= cap * cap) {
      vn = cap;
      ee += (((m * (vn * vn - v * v)) / (2 * dx) + R + Gf) * dx) / train.eta;
    } else {
      vn = Math.sqrt(Math.max(v2t, 0));
      ee += (Fm * dx) / train.eta;
    }
    vv[j] = v;
    t[j] = tt;
    e[j] = ee;
    tt += (2 * dx) / Math.max(v + vn, 1e-3);
    v = vn;
  }
  t[n] = tt; e[n] = ee; vv[n] = v; coast[n] = coast[Math.max(0, n - 1)];
  // e[j] is the energy up to the START of cell j, like the RL rows
  for (let j = n; j > 0; j--) e[j] = e[j - 1];
  e[0] = 0; e[n] = ee;
  return { t, e, v: vv, coast, T: tt, E: ee / J };
}

export function onTimePlan(track: Track, train: Train, sched: SchedStop[], rl: RlPlanDir, step = 50): OnTimePlan {
  const N = rl.t.length;
  const at = (arr: (number | null)[], s: number) => {
    const k = Math.max(0, Math.min(N - 2, Math.floor(s / step)));
    const w = Math.max(0, Math.min(1, s / step - k));
    const a = arr[k] ?? 0, b = arr[k + 1] ?? a;
    return a + (b - a) * w;
  };
  const target = (s: number) => at(rl.v, s) / 3.6;
  const out: OnTimePlan = { t: new Array(N).fill(0), e: new Array(N).fill(0), v: new Array(N).fill(0), sug: new Array(N).fill(0), coast: new Array(N).fill(0), legs: [] };
  const filled = new Array(N).fill(false);
  let tBase = 0, eBase = 0;
  for (let li = 0; li < sched.length - 1; li++) {
    const a = sched[li], b = sched[li + 1];
    const k0 = track.idx(a.s), k1 = track.idx(b.s);
    const env = brakingEnvelope(track, train, k0, k1, 1, train.bPlan);
    const modelRun = Math.max(1, at(rl.t, b.s) - at(rl.t, a.s));
    const modelE = at(rl.e, b.s) - at(rl.e, a.s);
    const window = (b.dep ?? b.arr!) - a.dep!;
    const want = Math.max(1, window - ONTIME_MARGIN_S);
    // our physics on the model's own curve, then the scale that changes its run time by want / modelRun
    const base = follow(track, train, k0, k1, target, env, 1);
    const goal = base.T * (want / modelRun);
    let lo = 0.2, hi = 4, run = base;
    const fast = follow(track, train, k0, k1, target, env, hi);
    let feasible = true;
    if (fast.T > goal) { run = fast; feasible = false; }
    else {
      for (let it = 0; it < 30; it++) {
        const mid = 0.5 * (lo + hi), r = follow(track, train, k0, k1, target, env, mid);
        if (r.T > goal) lo = mid; else { hi = mid; run = r; }
      }
    }
    const scale = feasible ? hi : 4;
    const fT = modelRun / base.T;                         // our time → the model's time
    const fE = base.E > 0.01 ? modelE / base.E : 1;       // our energy → the model's energy
    const legT = run.T * fT, legE = run.E * fE;
    out.legs.push({ from: a.id, to: b.id, window, modelRun, modelE, run: legT, e: legE, scale, feasible });
    // write the leg onto the 50 m grid
    const i0 = Math.ceil(a.s / step - 1e-9), i1 = Math.min(N - 1, Math.floor(b.s / step + 1e-9));
    for (let i = i0; i <= i1; i++) {
      const x = Math.max(0, Math.min(run.t.length - 1, (i * step - a.s) / track.step));
      const j = Math.min(run.t.length - 2, Math.floor(x)), w = x - j;
      const lerp = (arr: Float64Array) => arr[j] + (arr[j + 1] - arr[j]) * w;
      out.t[i] = tBase + lerp(run.t) * fT;
      out.e[i] = eBase + (lerp(run.e) / J) * fE;
      out.v[i] = (lerp(run.v) * 3.6) / fT;
      out.sug[i] = Math.round(out.v[i] * 10) / 10;
      out.coast[i] = run.coast[Math.min(run.coast.length - 1, Math.round(x))];
      filled[i] = true;
    }
    tBase += legT;
    eBase += legE;
  }
  // grid points outside the stops (before the first / after the last) hold the nearest value
  let last = -1;
  for (let i = 0; i < N; i++) {
    if (filled[i]) { last = i; continue; }
    const src = last >= 0 ? last : filled.indexOf(true);
    out.t[i] = out.t[src]; out.e[i] = out.e[src]; out.v[i] = 0; out.sug[i] = 0; out.coast[i] = 0;
  }
  return out;
}
