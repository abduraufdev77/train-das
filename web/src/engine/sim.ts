/* Trip simulation — TypeScript port of generator/sim.py (schedule, online DAS, driver models, physics loop,
 * 50 m profile, deviation sections and the Uzbek trip report). Keep in sync with the Python generator. */
import { minTime, plan, type Plan } from "./das";
import { onTimePlan } from "./ontime";
import { Track, Train } from "./physics";
import type {
  AdviceMode, Deviation, DriverKind, DriverMode, LegResult, LogRow, ProfilePoint, RlPlanDir, Run, SchedStop, SimRequest,
  SimResult, StationDef,
} from "./types";

const DT = 1, SUB = 4, TICK = 5;

// ------------------------------------------------------------------ helpers
export function toSec(h: string) {
  const p = h.split(":").map(Number);
  return p[0] * 3600 + p[1] * 60 + (p[2] || 0);
}
export function hms(sec: number, withSec = true) {
  sec = Math.round(sec);
  const s = [Math.floor(sec / 3600) % 24, Math.floor((sec % 3600) / 60), ((sec % 60) + 60) % 60].map((n) => String(n).padStart(2, "0"));
  return withSec ? s.join(":") : s.slice(0, 2).join(":");
}
function rngFrom(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    random: next,
    uniform: (lo: number, hi: number) => lo + (hi - lo) * next(),
    randint: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    gauss: (mu: number, sd: number) => mu + sd * Math.sqrt(-2 * Math.log(next() || 1e-12)) * Math.cos(2 * Math.PI * next()),
  };
}
type Rng = ReturnType<typeof rngFrom>;

// ------------------------------------------------------------------ schedule (admin timetable is authoritative)
export function buildSchedule(track: Track, run: Run): SchedStop[] {
  const stops = track.stations.filter((st) => run.times[st.id]);
  const out: SchedStop[] = [];
  let prevDep = -Infinity;
  stops.forEach((st, i) => {
    let t = toSec(run.times[st.id]);
    if (i > 0 && t < prevDep) t += 86400; // past midnight
    const last = i === stops.length - 1;
    const dwell = i === 0 || last ? 0 : st.dwell_s;
    let arr: number | null = i === 0 ? null : last ? t : t - dwell;
    if (arr !== null && arr < prevDep + 30) arr = prevDep + 30;
    const dep = last ? null : Math.max(t, arr ?? t);
    out.push({ id: st.id, name: st.name, s: st.s, km: st.km, arr, dep, dwell });
    prevDep = dep ?? prevDep;
  });
  return out;
}

/** Minimum technical running time for every leg of a run (used by Settings to flag impossible times). */
export function legMinimums(req: Pick<SimRequest, "route" | "stock" | "stations" | "run" | "passengers" | "season">) {
  const train = new Train(req.stock, req.passengers, req.season);
  const track = new Track(req.route, req.run.direction, train.length, req.stations);
  const sch = buildSchedule(track, req.run);
  return sch.slice(1).map((b, i) => {
    const a = sch[i];
    const tmin = minTime(track, train, track.idx(a.s), track.idx(b.s)).t;
    return { from: a.id, to: b.id, minRun: tmin, schedRun: (b.arr ?? 0) - (a.dep ?? 0) };
  });
}

// ------------------------------------------------------------------ online DAS
/** rl: the value is the RL model's; sys: the system's own stop control (approach, stop, dwell) in RL mode */
interface Advice { v: number; mode: AdviceMode; delay: number; rl?: boolean; sys?: boolean }

class OnlineDAS {
  plan!: Plan; tBase = 0; pk0 = 0; k1 = 0; tArr = 0; lastReplan = 0; replans = 0;
  private track: Track; private train: Train;
  /** RL mode: the advice IS the model's output; the timetable plan is kept only to measure punctuality */
  private rl: RlPlanDir | null;
  /** punctuality reference: the leg planned from its SCHEDULED departure, so a late departure stays visible */
  private tt!: Plan; private ttBase = 0;
  /** RL mode stop control: the system takes over the approach to the next stop (latched for the rest of the leg) */
  private sStop = 0; private sysV: number | null = null;
  constructor(track: Track, train: Train, rl: RlPlanDir | null = null) { this.track = track; this.train = train; this.rl = rl; }
  startLeg(k0: number, k1: number, tNow: number, tArr: number, tDepSched: number, sStop = k1 * this.track.step) {
    this.k1 = k1; this.tArr = tArr; this.sStop = sStop; this.sysV = null;
    this.tt = plan(this.track, this.train, k0, k1, 0, Math.max(1, tArr - tDepSched));
    this.ttBase = tDepSched;
    this.set(tNow <= tDepSched + 0.5 ? this.tt : plan(this.track, this.train, k0, k1, 0, Math.max(1, tArr - tNow)), tNow);
    this.lastReplan = tNow;
  }
  private set(p: Plan, tBase: number) { this.plan = p; this.tBase = tBase; this.pk0 = p.k0; }
  lookup(k: number): [number, AdviceMode, number] {
    const j = Math.max(0, Math.min(this.plan.v.length - 1, k - this.pk0));
    return [this.plan.v[j], this.plan.mode[j], this.tBase + this.plan.t[j]];
  }
  /** the model's value in force at position s (m): the 50 m row the train is on (never interpolated). The exact
   * position is used, not the 10 m track index, so the row changes exactly at its 50 m boundary. */
  private rlAt(arr: number[], s: number) {
    return arr[Math.max(0, Math.min(arr.length - 1, Math.floor(s / 50 + 1e-9)))];
  }
  tick(s: number, v: number, t: number): Advice {
    const k = this.track.idx(s);
    const delay = t - (this.ttBase + this.tt.t[Math.max(0, Math.min(this.tt.t.length - 1, k - this.tt.k0))]);
    let [vp, , tp] = this.lookup(k);
    if (!this.rl && (Math.abs(t - tp) > 20 || Math.abs(v - vp) > 8 / 3.6) && t - this.lastReplan >= 15 && k < this.k1 - 30 && v > 1) {
      const T = this.tArr - t;
      if (T > 5) {
        this.set(plan(this.track, this.train, k, this.k1, v, T, 3, true), t);
        this.replans++;
        this.lastReplan = t;
        [vp, , tp] = this.lookup(k);
      }
    }
    if (this.rl) {
      // Stops are the system's job, not the model's (stations and dwell times change; the model only drives
      // between stops). Once the train has to start braking for the next stop — braking distance at the
      // planning rate + one advice period + 50 m reaches the platform — the system's braking curve replaces
      // the model's number until the train stands; the model takes over again after departure.
      const dStop = this.sStop - s, b = this.train.bPlan;
      if (this.sysV === null && dStop <= (v * v) / (2 * b) + v * TICK + 50) this.sysV = Math.max(v, 5 / 3.6);
      if (this.sysV !== null) {
        const vCurve = Math.sqrt(2 * b * Math.max(0, dStop - v * 2));
        const vs = Math.min(this.sysV, vCurve, (this.track.limit[k] - 2) / 3.6);
        return { v: vs, mode: vs < 0.5 ? "STOP" : "BRAKE", delay, sys: true };
      }
      // between stops the advice is the model's output at this spot, unchanged: no smoothing, no caps
      const vRl = this.rlAt(this.rl.sug, s) / 3.6;
      const mode: AdviceMode = this.rlAt(this.rl.coast, s) ? "COAST" : vRl > v + 1 / 3.6 ? "ACCELERATE" : vRl < v - 1 / 3.6 ? "BRAKE" : "CRUISE";
      return { v: vRl, mode, delay, rl: true };
    }
    const ka = Math.min(this.k1, k + Math.max(1, Math.floor((v * 2) / this.track.step)));
    const lim = Math.min(this.track.limit[k], this.track.limit[Math.min(ka, this.track.n - 1)]);
    const [vPlan, ma] = this.lookup(ka);
    const va = Math.min(vPlan, (lim - 2) / 3.6);
    return { v: va, mode: ma !== "STOP" ? ma : "BRAKE", delay };
  }
}

// ------------------------------------------------------------------ drivers
const DRIVER_PARAMS: Record<DriverKind, { b: number; offset: number; coastDist: number; comply: number; lag: number }> = {
  das_perfect: { b: 0.5, offset: 0, coastDist: 0, comply: 1, lag: 0 },
  das_follower: { b: 0.55, offset: 0, coastDist: 0, comply: 0.8, lag: 3 },
  experienced: { b: 0.55, offset: -4, coastDist: 900, comply: 0, lag: 0 },
  aggressive: { b: 0.62, offset: -1, coastDist: 0, comply: 0, lag: 0 },
};

class Driver {
  b: number; offset: number; coastDist: number; comply: number; lag: number;
  bias = 0; episodes: [number, number, number][] = []; hist: Advice[] = []; legCap = Infinity; stopping = false;
  overTol: number;
  kind: DriverKind; private rng: Rng; private track: Track;
  constructor(kind: DriverKind, rng: Rng, track: Track) {
    this.kind = kind; this.rng = rng; this.track = track;
    const p = DRIVER_PARAMS[kind];
    this.b = p.b; this.offset = p.offset; this.coastDist = p.coastDist; this.comply = p.comply; this.lag = p.lag;
    this.overTol = kind === "aggressive" ? 1.5 / 3.6 : 0;
  }
  planEpisodes(length: number) {
    if (this.kind !== "das_follower") return;
    const n = this.rng.randint(1, 3);
    for (let i = 0; i < n; i++) {
      const a = this.rng.uniform(2000, length - 4000);
      this.episodes.push([a, a + this.rng.uniform(1000, 3000), this.rng.random() < 0.5 ? 1 : -1]);
    }
  }
  startLeg(dist: number, runTime: number) {
    this.stopping = false;
    this.legCap = this.kind === "experienced" ? (dist / Math.max(runTime, 1)) * 1.45 : Infinity;
  }
  limitAhead(s: number, b: number) {
    const tr = this.track, k = tr.idx(s);
    const mg = this.kind === "aggressive" ? 0 : 1.5;
    const bb = mg === 0 ? b : 0.8 * b;
    let best = (tr.limit[k] - mg) / 3.6;
    for (let j = k + 1; j < Math.min(tr.n, k + 120); j++) {
      best = Math.min(best, Math.sqrt(((tr.limit[j] - mg) / 3.6) ** 2 + 2 * bb * (j - k) * tr.step));
    }
    return best;
  }
  decide(s: number, v: number, sStop: number, adv: Advice): [number, boolean, boolean] {
    this.hist.push(adv);
    const dStop = sStop - s;
    const bReq = (v * v) / (2 * Math.max(dStop, 0.5)) + Math.max(0, (-this.track.grade[this.track.idx(s)] * 9.81) / 1000);
    if (this.kind === "das_perfect" || this.kind === "das_follower") {
      const a = this.hist[this.hist.length - 1 - Math.min(this.lag, this.hist.length - 1)];
      let vt = a.v + this.bias;
      // RL advice: do what the model does. Where it coasts, motors off and no braking down to its number (while
      // coasting the model's chosen speed is not a target); only when coasting leaves the train well below that
      // number (the RL track model differs from ours, e.g. on a climb) the driver powers up to it.
      // Planner advice is unchanged so the results stay in sync with generator/sim.py.
      let coast = a.mode === "COAST" && this.rng.random() < this.comply && (!a.rl || v > a.v - 5 / 3.6);
      if (a.rl && coast) vt = Infinity;
      // not coasting in a coasting stretch: hold the current speed rather than brake down to the model's number
      else if (a.rl && a.mode === "COAST") vt = Math.max(a.v, v) + this.bias;
      if (this.kind === "das_follower") {
        if (this.rng.random() < 0.05) this.bias = Math.max(-1.1, Math.min(1.1, this.bias + this.rng.gauss(0, 0.3)));
        for (const [ea, eb, sign] of this.episodes) {
          if (ea <= s && s <= eb) {
            coast = false;
            vt = sign > 0 ? this.limitAhead(s, this.b) - 2 / 3.6 : Math.max(5 / 3.6, a.v - 12 / 3.6);
          }
        }
      }
      this.stopping ||= bReq >= this.b * 0.97 && dStop < 1500;
      return [Math.min(vt, this.limitAhead(s, this.b)), coast, this.stopping];
    }
    let vt = Math.min(this.limitAhead(s, this.b) + this.offset / 3.6, Math.max(this.legCap, 30 / 3.6));
    if (this.kind === "aggressive" && this.track.reason[this.track.idx(s)] === "line" && this.rng.random() < 0.5) vt += 1.5 / 3.6;
    const coast = this.coastDist > 0 && dStop < this.coastDist && v > 40 / 3.6;
    this.stopping ||= bReq >= this.b && dStop < 1500;
    return [vt, coast, this.stopping];
  }
}

// ------------------------------------------------------------------ physics loop
interface TripRun { log: LogRow[]; legs: Omit<LegResult, "refEnergy" | "refMotor" | "refArrDelay" | "minRun" | "schedRun" | "feasible">[]; eTr: number; eAux: number; eReg: number; replans: number }

function runTrip(track: Track, train: Train, sched: SchedStop[], driver: Driver, rl: RlPlanDir | null): TripRun {
  const das = new OnlineDAS(track, train, rl);
  driver.planEpisodes(track.length);
  const m = train.mEff;
  let s = sched[0].s, v = 0, t = sched[0].dep!;
  let eTr = 0, eAux = 0, eReg = 0;
  const log: LogRow[] = [];
  const legs: TripRun["legs"] = [];
  let advice: Advice = { v: 0, mode: "STOP", delay: 0 };
  for (let li = 0; li < sched.length - 1; li++) {
    const a = sched[li], b = sched[li + 1];
    const sStop = b.s;
    das.startLeg(track.idx(a.s), track.idx(sStop), t, b.arr!, a.dep!, sStop);
    driver.startLeg(sStop - a.s, b.arr! - t);
    const tDep = t, e0 = eTr + eAux - eReg, m0 = eTr - eReg;
    let nextTick = t;
    for (;;) {
      if (t >= nextTick) { advice = das.tick(s, v, t); nextTick = t + TICK; }
      let [vt, coast] = driver.decide(s, v, sStop, advice);
      const brakeStop = driver.stopping;
      vt = Math.max(vt, Math.min(15 / 3.6, Math.sqrt(2 * 0.3 * Math.max(sStop - s - 1, 0))));
      if (v < 1) coast = false;
      let mode: DriverMode = "TRACTION", Flast = 0;
      for (let q = 0; q < SUB; q++) {
        const h = DT / SUB, k = track.idx(s);
        const R = train.resistance(v, track.radius[k]), Gf = train.gradeForce(track.grade[k]);
        const dStop = sStop - s, Fm = train.tractionMax(v);
        let F: number;
        if (brakeStop || dStop < 3) {
          const bNeed = (v * v) / (2 * Math.max(dStop, 0.3)) - (R + Gf) / m;
          if (dStop < 0.3 || (v < 0.05 && dStop < 2)) { F = 0; mode = "STOP"; v = 0; }
          else if (v < 1 && dStop > 2) { F = Math.min(Fm, m * 0.3 + R + Gf); mode = "TRACTION"; }
          else { F = -Math.max(0, Math.min(train.bEmerg, bNeed)) * m; mode = "BRAKE"; }
        } else {
          const vCap = Math.min(vt, track.limit[k] / 3.6 + driver.overTol);
          if (coast && v <= vCap + 0.3) { F = 0; mode = "COAST"; }
          else {
            const tau = vCap >= v ? 2 : 1.2;
            F = (m * (vCap - v)) / tau + R + Gf;
            if (F > 0) { F = Math.min(Fm, F); mode = F > R + Gf + 0.05 * m ? "TRACTION" : "CRUISE"; }
            else if (v > vCap + 0.05) { F = Math.max(F, -train.bMax * m); mode = "BRAKE"; }
            else { F = 0; mode = "COAST"; }
          }
        }
        const acc = mode === "STOP" ? 0 : (F - R - Gf) / m;
        let vn = Math.max(0, v + acc * h);
        let ds = 0.5 * (v + vn) * h;
        if (s + ds > sStop) { ds = Math.max(0, sStop - s); if (dStop < 0.5) vn = 0; }
        if (F > 0) eTr += (F * ds) / train.eta;
        else if (F < 0) eReg += train.regenForce(0.5 * (v + vn), -F) * ds * train.regenEta;
        eAux += train.pAux * h;
        Flast = F; s += ds; v = vn;
        if (mode === "STOP") break;
      }
      t += DT;
      log.push({ t, s, v, F: Flast, mode, sugV: advice.v, sugMode: advice.mode, sugSys: !!advice.sys, delay: advice.delay, k: track.idx(s),
        eTr, eAux, eReg, from: a.id, to: b.id, sTo: b.s, phase: "RUN" });
      if (mode === "STOP" || (s >= sStop - 0.3 && v < 0.05)) { s = sStop; v = 0; break; }
      if (t - tDep > 4 * 3600) throw new Error("trip did not converge");
    }
    const arr = t;
    if (b.dep !== null) {
      const tGo = Math.max(arr + b.dwell, b.dep);
      const nxt = sched[li + 2];
      while (t < tGo) {
        t += DT; eAux += train.pAux * DT;
        log.push({ t, s, v: 0, F: 0, mode: "DWELL", sugV: 0, sugMode: "STOP", sugSys: !!rl, delay: t - b.dep, k: track.idx(s),
          eTr, eAux, eReg, from: b.id, to: nxt.id, sTo: nxt.s, phase: "DWELL" });
      }
    }
    legs.push({ from: a.id, to: b.id, depActual: tDep, arrActual: arr, arrSched: b.arr!, arrDelay: Math.round(arr - b.arr!),
      energy: (eTr + eAux - eReg - e0) / 3.6e6, motor: (eTr - eReg - m0) / 3.6e6 });
  }
  return { log, legs, eTr, eAux, eReg, replans: das.replans };
}

// ------------------------------------------------------------------ RL replay
/** A run recorded in NeTrainSim on our 50 m grid: time (s) and running motor energy (kWh) at each grid point, speed (km/h). */
interface Recorded { t: number[]; e: number[]; v: (number | null)[] }

/**
 * RL mode replays recorded runs instead of simulating them, so the totals are exactly the model's (or the real trip's):
 * between stops the train is where the recording says at that running time, with its speed and energy. The timetable
 * rule is the operator's: a stop is on time if the train gets there by its DEPARTURE time; arriving early it waits
 * (standing costs no motor energy), arriving late it leaves at once.
 */
function replayTrip(track: Track, sched: SchedStop[], rec: Recorded, rl: RlPlanDir, step: number): TripRun {
  const n = rec.t.length;
  const gs = (k: number) => Math.min(k * step, track.length);
  const cell = (s: number) => Math.max(0, Math.min(n - 2, Math.floor(s / step)));
  const at = (arr: (number | null)[], s: number) => {
    const k = cell(s), s0 = gs(k), s1 = gs(k + 1);
    const w = s1 > s0 ? Math.max(0, Math.min(1, (s - s0) / (s1 - s0))) : 0;
    const a = arr[k] ?? 0, b = arr[k + 1] ?? a;
    return a + (b - a) * w;
  };
  // position at running time tm (recordings never go backwards in time)
  const sAt = (tm: number) => {
    let lo = 0, hi = n - 1;
    if (tm <= rec.t[0]) return 0;
    if (tm >= rec.t[hi]) return gs(hi);
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (rec.t[mid] <= tm) lo = mid; else hi = mid; }
    const dt = rec.t[hi] - rec.t[lo];
    return gs(lo) + (dt > 0 ? (tm - rec.t[lo]) / dt : 0) * (gs(hi) - gs(lo));
  };
  const held = (arr: number[], s: number) => arr[Math.max(0, Math.min(arr.length - 1, Math.floor(s / step)))];
  const J = 3.6e6;
  const log: LogRow[] = [];
  const legs: TripRun["legs"] = [];
  let t = sched[0].dep!;
  for (let li = 0; li < sched.length - 1; li++) {
    const a = sched[li], b = sched[li + 1];
    const tDep = t, tm0 = at(rec.t, a.s), arr = tDep + Math.max(1, at(rec.t, b.s) - tm0);
    const due = b.dep ?? b.arr!;
    const row = (tt: number, s: number): LogRow => {
      const coast = held(rl.coast, s) === 1;
      return { t: tt, s, v: at(rec.v, s) / 3.6, F: 0, mode: coast ? "COAST" : "TRACTION", sugV: held(rl.sug, s) / 3.6,
        sugMode: coast ? "COAST" : "CRUISE", sugSys: false, delay: arr - due, k: track.idx(s),
        eTr: at(rec.e, s) * J, eAux: 0, eReg: 0, from: a.id, to: b.id, sTo: b.s, phase: "RUN" };
    };
    for (let tt = tDep + 1; tt < arr; tt += 1) log.push(row(tt, Math.min(b.s, sAt(tm0 + tt - tDep))));
    log.push(row(arr, b.s));
    const e0 = at(rec.e, a.s), e1 = at(rec.e, b.s);
    legs.push({ from: a.id, to: b.id, depActual: tDep, arrActual: arr, arrSched: due, arrDelay: Math.round(arr - due),
      energy: e1 - e0, motor: e1 - e0 });
    t = arr;
    if (b.dep !== null) {
      const nxt = sched[li + 2];
      for (let tt = Math.floor(arr) + 1; tt <= b.dep; tt++) {
        log.push({ t: tt, s: b.s, v: 0, F: 0, mode: "DWELL", sugV: 0, sugMode: "STOP", sugSys: true, delay: tt - b.dep, k: track.idx(b.s),
          eTr: e1 * J, eAux: 0, eReg: 0, from: b.id, to: nxt.id, sTo: nxt.s, phase: "DWELL" });
      }
      t = Math.max(arr, b.dep);
    }
  }
  return { log, legs, eTr: at(rec.e, sched[sched.length - 1].s) * J - at(rec.e, sched[0].s) * J, eAux: 0, eReg: 0, replans: 0 };
}

// ------------------------------------------------------------------ profile + report
function byDistance(log: LogRow[], grid: number[]) {
  const run = log.filter((r) => r.phase === "RUN");
  const out: LogRow[] = [];
  let j = 0;
  for (const g of grid) {
    while (j < run.length - 1 && run[j].s < g) j++;
    out.push(run[j]);
  }
  return out;
}
const kwh = (r: LogRow) => (r.eTr + r.eAux - r.eReg) / 3.6e6;
const mot = (r: LogRow) => (r.eTr - r.eReg) / 3.6e6;

function buildProfile(track: Track, log: LogRow[], ref: LogRow[]): ProfilePoint[] {
  const grid: number[] = [];
  for (let g = 0; g <= track.length; g += 50) grid.push(g);
  const A = byDistance(log, grid), B = byDistance(ref, grid);
  const t0 = log[0].t - DT, t0r = ref[0].t - DT;
  return grid.map((g, i) => {
    const a = A[i], b = B[i], k = track.idx(g);
    return {
      s: g, km: track.km[k], leg: `${a.from}-${a.to}`, v: a.v * 3.6, sug: a.sugV * 3.6, ref: b.v * 3.6,
      // Following the advice changes only what the motors use. Auxiliary power (heating, light, compressor) runs
      // on the timetable's time either way, so the reference carries the same auxiliary energy as the actual run.
      limit: track.limit[k], grade: track.grade[k], t: a.t - t0, tRef: b.t - t0r, e: kwh(a), eRef: mot(b) + a.eAux / 3.6e6,
      distToStop: Math.max(0, a.sTo - g), mode: a.mode, mot: mot(a), motRef: mot(b), sugMode: a.sugMode, sugSys: a.sugSys,
    };
  });
}

function deviations(prof: ProfilePoint[], names: Record<string, string>, rl = false, thr = 5, minLen = 300): Deviation[] {
  type Cur = { sign: number; s0: number; s1: number; rows: ProfilePoint[] };
  const secs: Cur[] = [];
  let cur: Cur | null = null;
  for (const r of prof) {
    const d = r.v - r.sug;
    let sign = d >= thr ? 1 : d <= -thr ? -1 : 0;
    if (r.distToStop < 150 || r.sug < 1) sign = 0;
    // RL coasting stretch: the model's number is not a target there, rolling faster with motors off is not a deviation
    if (rl && sign > 0 && r.sugMode === "COAST" && r.mode !== "TRACTION" && r.mode !== "CRUISE") sign = 0;
    // the model's number above our speed limit cannot be followed: being slower there is not a deviation
    if (rl && sign < 0 && r.sug > r.limit - 3) sign = 0;
    if (sign && cur && cur.sign === sign && r.s - cur.s1 <= 100) { cur.s1 = r.s; cur.rows.push(r); }
    else {
      if (cur) secs.push(cur);
      cur = sign ? { sign, s0: r.s, s1: r.s, rows: [r] } : null;
    }
  }
  if (cur) secs.push(cur);
  return secs.filter((c) => c.s1 - c.s0 >= minLen).map((c) => {
    const a = c.rows[0], b = c.rows[c.rows.length - 1];
    const [from, to] = a.leg.split("-");
    const deltas = c.rows.map((r) => r.v - r.sug);
    return {
      leg: `${names[from]} – ${names[to]}`, from, to, kmStart: a.km, kmEnd: b.km, length: c.s1 - c.s0,
      direction: c.sign > 0 ? "faster" : "slower",
      meanDelta: deltas.reduce((x, y) => x + y, 0) / deltas.length,
      maxDelta: deltas.reduce((x, y) => (Math.abs(y) > Math.abs(x) ? y : x), 0),
      extraEnergy: b.e - a.e - (b.eRef - a.eRef),
    } as Deviation;
  });
}

function reportUz(energy: number, ref: number, delay: number, secs: Deviation[]) {
  const lines = [`Elektrichka safar davomida ${energy.toFixed(1)} kVt·soat energiya sarfladi.`];
  for (const x of [...secs].sort((p, q) => Math.abs(q.extraEnergy) - Math.abs(p.extraEnergy)).slice(0, 4)) {
    const word = x.direction === "faster" ? "tezroq" : "sekinroq";
    const lo = Math.min(x.kmStart, x.kmEnd), hi = Math.max(x.kmStart, x.kmEnd);
    lines.push(`${x.leg} oralig'ida (km ${lo.toFixed(1)}–${hi.toFixed(1)}) tizim taklif qilgan tezlikdan o'rtacha ` +
      `${Math.abs(x.meanDelta).toFixed(0)} km/soat ${word} yurdi (${x.extraEnergy >= 0 ? "+" : ""}${x.extraEnergy.toFixed(1)} kVt·soat` +
      (x.direction === "slower" && x.extraEnergy > 1 ? "; orqada qolgani uchun keyin kuchliroq tezlanishga to'g'ri keldi" : "") + ").");
  }
  if (energy - ref > 0.5) {
    lines.push(`Agar taklif qilingan tezlikda yurganda ${ref.toFixed(1)} kVt·soat sarflagan bo'lar edi ` +
      `(tejash imkoniyati ${(energy - ref).toFixed(1)} kVt·soat, ${((100 * (energy - ref)) / energy).toFixed(1)}%).`);
  } else lines.push(`Tavsiya rejimida sarf ${ref.toFixed(1)} kVt·soat — haydovchi tavsiyaga deyarli to'liq amal qildi.`);
  lines.push(delay > 30 ? `Yakuniy bekatga ${delay} s kechikib yetib keldi.` : delay < -30 ? `Yakuniy bekatga ${-delay} s erta yetib keldi.` : "Yakuniy bekatga o'z vaqtida yetib keldi.");
  return lines.join(" ");
}

// ------------------------------------------------------------------ public entry
export function simulate(req: SimRequest): SimResult {
  const t0 = performance.now();
  const train = new Train(req.stock, req.passengers, req.season);
  const track = new Track(req.route, req.run.direction, train.length, req.stations);
  const sched = buildSchedule(track, req.run);
  if (sched.length < 2) throw new Error("A service needs times at two stations at least");
  const names: Record<string, string> = Object.fromEntries(req.stations.map((s: StationDef) => [s.id, s.name]));

  const rl = req.advisor !== "planner" ? req.rl : null;
  if (req.advisor !== "planner" && (!rl || rl.sug.length < Math.floor(track.length / 50))) throw new Error("RL plan is missing or does not cover the route");
  // RL mode: "with advice" is the model's own run and "actual" is the real trip, both replayed from NeTrainSim.
  // "Model, on time": "with advice" is the model's run re-timed leg by leg to reach every stop by its departure.
  const ot = rl && req.advisor === "rl_ontime" ? onTimePlan(track, train, sched, rl) : null;
  const model = rl ? replayTrip(track, sched, rl, rl, 50) : null;
  const ref = ot ? replayTrip(track, sched, ot, { ...rl!, sug: ot.sug, coast: ot.coast }, 50)
    : model ?? runTrip(track, train, sched, new Driver("das_perfect", rngFrom(1), track), rl);
  const act = rl ? (rl.driver ? replayTrip(track, sched, rl.driver, rl, 50) : ref)
    : req.driver === "das_perfect" ? ref : runTrip(track, train, sched, new Driver(req.driver, rngFrom(req.seed), track), rl);

  const legs: LegResult[] = act.legs.map((l, i) => {
    const a = sched[i], b = sched[i + 1];
    const mt = minTime(track, train, track.idx(a.s), track.idx(b.s)).t;
    const schedRun = b.arr! - a.dep!;
    // reference = its motor energy + this run's own auxiliary energy, so standing time never counts as waste
    return { ...l, refEnergy: ref.legs[i].motor + (l.energy - l.motor), refMotor: ref.legs[i].motor, refArrDelay: ref.legs[i].arrDelay,
      minRun: mt, schedRun, feasible: schedRun >= mt };
  });
  const profile = buildProfile(track, act.log, ref.log);
  const devs = deviations(profile, names, !!rl);
  const energy = (act.eTr + act.eAux - act.eReg) / 3.6e6;
  const refEnergy = (ref.eTr - ref.eReg + act.eAux) / 3.6e6;  // same auxiliary energy as the actual run
  const delay = act.legs[act.legs.length - 1].arrDelay;
  const dist = Math.abs(sched[sched.length - 1].km - sched[0].km);
  const summary = {
    energy, refEnergy, traction: act.eTr / 3.6e6, aux: act.eAux / 3.6e6, regen: act.eReg / 3.6e6,
    saving: energy - refEnergy, savingPct: (100 * (energy - refEnergy)) / energy, arrivalDelay: delay,
    distanceKm: dist, maxSpeed: Math.max(...act.log.map((r) => r.v)) * 3.6,
    overspeedSeconds: act.log.filter((r) => r.v * 3.6 > track.limit[r.k] + 0.5).length,
    replans: act.replans, massT: train.massT, kwhPerKm: energy / dist,
    // a stop is late when the train gets there after its departure time (RL mode) or its arrival time (planner)
    lateStops: act.legs.filter((l) => l.arrDelay > 0).length, refLateStops: ref.legs.filter((l) => l.arrDelay > 0).length,
    refArrivalDelay: ref.legs[ref.legs.length - 1].arrDelay, replay: !!rl,
    model: ot && model ? { energy: model.eTr / 3.6e6, arrivalDelay: model.legs[model.legs.length - 1].arrDelay,
      lateStops: model.legs.filter((l) => l.arrDelay > 0).length } : undefined,
    reportUz: reportUz(energy, refEnergy, delay, devs),
  };
  const { route: _r, stock: _s, stations: _st, rl: _rl, ...meta } = req;
  void _r; void _s; void _st; void _rl;
  return { req: meta, schedule: sched, log: act.log, legs, profile, deviations: devs, summary,
    trackLength: track.length, computeMs: performance.now() - t0, onTime: ot ? { v: ot.v, legs: ot.legs } : undefined };
}
