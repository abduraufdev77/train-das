import { useEffect, useMemo, useRef, useState } from "react";
import MapView from "../components/MapView";
import SpeedGauge from "../components/SpeedGauge";
import { EnergyChart, LegSpeedChart } from "../components/Charts";
import Sheet from "../components/Sheet";
import TripPicker from "../components/TripPicker";
import InfoTip from "../components/InfoTip";
import { useApp } from "../store";
import { clock, fmt, mmss, motRefAt, sampleAt } from "../lib/format";
import { useT } from "../lib/i18n";
import type { LegResult } from "../engine/types";
import { IS_APP } from "../lib/env";

const RATES = [1, 5, 10, 30, 60];
/** how long the per-station energy card stays on screen (real time) */
const TOAST_MS = 25000;
/** 7:05 or 1:07:05 */
const dur = (sec: number) => {
  const s = Math.floor(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

export default function SimulatorPage() {
  const { result: res, data, t, playing, rate, follow, resumeAt, setPlaying, setRate, setFollow, setT, timetable, simStatus } = useApp();
  const T = useT();
  const [picker, setPicker] = useState(false);
  const [details, setDetails] = useState(false);
  const [limits, setLimits] = useState(false);
  const [toast, setToast] = useState<LegResult | null>(null);
  const sm = useMemo(() => (res ? sampleAt(res, t) : null), [res, t]);
  const names = useMemo(() => Object.fromEntries((timetable?.stations ?? []).map((s) => [s.id, s.name])), [timetable]);

  // arrival reports
  const lastIdx = useRef(-1);
  const toastTimer = useRef<number>(0);
  useEffect(() => { lastIdx.current = -1; setToast(null); }, [res]);
  useEffect(() => {
    if (!res || !sm) return;
    const from = lastIdx.current, to = sm.idx;
    lastIdx.current = to;
    if (!playing || from < 0 || to <= from || to - from > 600) return;
    for (let k = from + 1; k <= to; k++) {
      const r = res.log[k];
      if (r.mode === "STOP" && r.phase === "RUN") {
        const leg = res.legs.find((l) => l.to === r.to && Math.abs(l.arrActual - r.t) < 2);
        if (leg) {
          setToast(leg);
          window.clearTimeout(toastTimer.current);
          toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
        }
      }
    }
  }, [sm, res, playing]);

  useEffect(() => { window.dispatchEvent(new CustomEvent("map:limits", { detail: limits })); }, [limits]);

  const run = res?.req.run;
  const first = res?.schedule[0], last = res?.schedule[res.schedule.length - 1];
  const tEnd = res ? res.log[res.log.length - 1].t : 0;
  const t0 = first?.dep ?? 0;

  // ---------------------------------------------------------------- derived view state
  let tone = "idle", sugTxt = "—", verb = T.pressPlay, hint = "", sub = "";
  let limit = 40, nextId = "", dist = 0, eRef = 0;
  if (res && sm) {
    const r = sm.row;
    const p = res.profile[Math.min(res.profile.length - 1, Math.max(0, Math.round(sm.s / 50)))];
    limit = p.limit;
    nextId = r.to;
    dist = Math.max(0, r.sTo - sm.s);
    // "with advice" = the reference run's motor energy at this point + the auxiliary energy this run has used:
    // standing and auxiliary systems are never counted as excess, only what the motors use differently
    eRef = sm.started ? motRefAt(res, sm) + (sm.e - sm.mot) : 0;
    const sug = r.sugV * 3.6;
    if (sm.done) { tone = "stop"; verb = T.tripDone; sub = T.seeReport; }
    else if (!sm.started) { tone = "idle"; }
    else if (r.phase === "DWELL") {
      tone = "stop"; verb = T.atStation(names[r.from] ?? "");
      sub = r.delay < 0 ? T.departsIn(mmss(-r.delay)) : T.departNow;
      if (r.sugSys) hint = T.sysDwell;
    } else if (sm.v > limit + 0.5) {
      tone = "alarm"; sugTxt = String(Math.round(sug)); verb = T.overLimit(Math.round(sm.v - limit)); hint = T.limitIs(limit);
    } else {
      // No instructions: the driver sees the advised and the current speed and decides. The card only states the gap.
      sugTxt = String(Math.round(sug));
      const d = Math.round(sm.v - sug);
      const coastSec = r.sugMode === "COAST";
      verb = Math.abs(d) <= 3 ? T.atAdvice : d > 0 ? T.aboveAdvice(d) : T.belowAdvice(-d);
      // in a coasting stretch the model's number is not a target: rolling faster with the motors off is fine,
      // only motors on above it (or falling far below it) is marked
      const motorsOn = r.mode === "TRACTION" || r.mode === "CRUISE";
      tone = coastSec ? (d > 3 && motorsOn ? "fast" : d < -6 ? "slow" : "ok") : d > 3 ? "fast" : d < -3 ? "slow" : "ok";
      if (r.sugSys) hint = T.sysStop;
      else if (coastSec) hint = T.coastSection;
    }
  }
  const nextSched = res?.schedule.find((s) => s.id === nextId);
  const nextIsLast = !!nextSched && nextSched === last;
  const nextTime = nextSched ? (nextIsLast ? nextSched.arr : nextSched.dep ?? nextSched.arr) : null;
  // countdown to the next stop's departure (arrival at the terminal); negative = that time has already passed
  const left = res && nextTime !== null && sm && !sm.done ? nextTime - t : null;
  // punctuality: behind (+) or ahead (−) of the planned position; at a platform only lateness counts
  const pDelay = !sm || !sm.started || sm.done ? 0 : sm.row.phase === "DWELL" ? Math.max(0, sm.row.delay) : sm.row.delay;
  const punct = !sm?.started ? "sched" : pDelay > 15 ? "late" : pDelay < -15 ? "early" : "ok";
  const punctTxt = punct === "sched" ? T.scheduled : punct === "late" ? T.lateBy(mmss(pDelay)) : punct === "early" ? T.earlyBy(mmss(pDelay)) : T.onTime;
  const elapsed = sm && sm.started ? Math.max(0, Math.min(t, tEnd) - t0) : 0;
  const eNow = sm?.e ?? 0;
  const eDiff = eNow - eRef;
  // standing at a platform or stopped: the motors are off, only the auxiliary systems draw power
  const standing = !!sm && sm.started && !sm.done && (sm.row.phase === "DWELL" || sm.v < 0.5);
  const auxKw = res && data ? data.stock[res.req.stockId]?.aux_power_kW[res.req.season] ?? 0 : 0;

  const togglePlay = () => {
    if (!res) return;
    // the phone app keeps every simulated trip that was played as a report
    if (IS_APP && !playing && timetable) import("../app/simReports").then((m) => m.saveSim(res, timetable.stations));
    if (sm?.done) { setT(t0); setFollow(true); setPlaying(true); return; }
    if (!playing) setFollow(true);
    setPlaying(!playing);
  };

  return (
    <div className="sim">
      <MapView />

      {/* Driver display. Left: everything about HOW to drive (advice, speed, limit) in one cluster.
          Right: WHERE and WHEN (next stop, clock, timetable) and the energy so far. Centre: the map with the train.
          On phones the drive cluster is on top and the trip cards at the bottom. */}
      <div className="hud">
        <div className="hud-drive">
          <button className="trip-chip" data-hud onClick={() => setPicker(true)} aria-label={T.chooseTripAria}>
            {run && first && last ? (
              <>
                <span className="trip-main">{clock(first.dep ?? 0, false)} {first.name} → {last.name}</span>
                <span className="trip-sub">{run.service === "express" ? `${T.express} · ` : ""}{T.stock[res!.req.stockId]} · {res!.summary.replay ? T.rtDriver : T.drivers[res!.req.driver].title} · {res!.req.advisor === "rl" ? T.advisorRl : res!.req.advisor === "rl_ontime" ? T.advisorRlOnTime : T.advisorPlanner}</span>
              </>
            ) : <span className="trip-main">{simStatus === "running" ? T.calculating : T.chooseTrip}</span>}
            <span className="chev" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" /></svg></span>
          </button>
          <div className={`advice tone-${tone}`} aria-live="polite" data-hud>
            <div className="advice-sug">
              <span>{T.advised}</span>
              <b>{sugTxt}</b>
              <small>{T.kmh}</small>
            </div>
            <div className="advice-body">
              <span className="advice-info"><InfoTip k="advice" /></span>
              <div className="advice-verb">{verb}</div>
              {hint && <div className="advice-hint">{hint}</div>}
              {sub && <div className="advice-sub">{sub}</div>}
            </div>
          </div>
          <div className="instruments" data-hud>
            <SpeedGauge v={sm?.v ?? 0} sug={sm && sm.started && !sm.done && sm.row.phase === "RUN" ? sm.row.sugV * 3.6 : null} limit={limit} />
            <div className="limit-sign" aria-label={T.limitAria(limit)}><b>{limit}</b></div>
            <InfoTip k="limit" light />
          </div>
        </div>

        <div className="hud-trip">
          <section className="panel next-card" data-hud aria-label={T.nextStop}>
            <div className="nc-head">
              <span className="lbl with-info">{T.nextStop}<InfoTip k="nextStop" /></span>
              <span className="punct-wrap"><span className={`punct ${punct}`}>{punctTxt}</span><InfoTip k="punct" /></span>
            </div>
            <div className="nc-main">
              <div className="next-name">{names[nextId] ?? "—"}</div>
              <div className="nc-dist"><b>{dist >= 1000 ? `${fmt(dist / 1000, 1)} km` : `${Math.round(dist)} m`}</b><small>{T.distLeft}</small></div>
            </div>
            <div className="timeline">
              <div><span className="lbl">{T.now}</span><b>{res ? clock(Math.min(t, tEnd)) : "--:--"}</b></div>
              <div><span className="lbl">{nextIsLast ? T.tlArrive : T.tlDepart}</span><b>{nextTime !== null ? clock(nextTime, false) : "—"}</b></div>
              <div className={left !== null && left < 0 ? "over" : ""}>
                <span className="lbl">{left !== null && left < 0 ? T.overdue : nextIsLast ? T.toArrive : T.tlLeft}</span>
                <b>{left === null ? "—" : `${left < 0 ? "+" : ""}${mmss(left)}`}</b>
              </div>
            </div>
          </section>

          <section className="panel energy-card" data-hud aria-label={T.energyHead}>
            <div className="ec-head">
              <span className="lbl with-info">{T.energyHead}<InfoTip k="energy" /></span>
              <span className="ec-elapsed">{T.statElapsed} <b>{dur(elapsed)}</b></span>
            </div>
            {standing && <p className="ec-note">{T.standingNote(auxKw)}</p>}
            <div className="ec-row">
              <div className="ec-val"><span className="lbl">{T.statEnergy}</span><b className={eDiff > 0.5 ? "bad" : ""}>{fmt(eNow, 1)}</b><small>{T.kwh}</small></div>
              <div className="ec-val"><span className="lbl">{T.statRef}</span><b className="good">{fmt(eRef, 1)}</b><small>{T.kwh}</small></div>
              {(() => {
                const shown = !!sm?.started && Math.abs(eDiff) >= 0.05;
                const cls = !shown ? "" : eDiff > 0 ? "over" : "under";
                return (
                  <div className={`ec-val ec-diff2 ${cls}`}>
                    <span className="lbl">{!shown ? T.difference : eDiff > 0 ? T.excess : T.savedLbl}</span>
                    {/* the label already says excess / saved, so a saving is shown without a minus sign */}
                    <b>{!shown ? "0.0" : `${eDiff > 0 ? "+" : ""}${fmt(Math.abs(eDiff), 1)}`}</b><small>{T.kwh}</small>
                  </div>
                );
              })()}
            </div>
          </section>
        </div>

        {/* section report after each stop: bottom-left corner (above the trip cards on phones) */}
        <div className="hud-report">
          {toast && (
            <div className="stop-toast" role="status" data-hud>
              <button className="btn-icon sm toast-x" onClick={() => setToast(null)} aria-label={T.close}>✕</button>
              <span className="st-eyebrow">{T.legEyebrow(names[toast.from], names[toast.to])} <InfoTip k="section" /></span>
              <span className="st-title">{names[toast.to]}</span>
              <span className="st-row">
                <span>{T.sectionUsed} <b>{fmt(toast.energy, 1)}</b> {T.kwh}</span>
                <span>{T.withAdvice} <b>{fmt(toast.refEnergy, 1)}</b> {T.kwh}</span>
                <span className={toast.energy - toast.refEnergy > 0.5 ? "bad" : "good"}>
                  {toast.energy - toast.refEnergy > 0.5 ? T.wastedKwh(fmt(toast.energy - toast.refEnergy, 1)) : T.onTarget}
                </span>
              </span>
              <span className="st-foot">
                {T.legFacts(fmt(Math.abs((res?.schedule.find((x) => x.id === toast.to)?.s ?? 0) - (res?.schedule.find((x) => x.id === toast.from)?.s ?? 0)) / 1000, 1), mmss(toast.arrActual - toast.depActual))}
                {" · "}{toast.arrDelay > 15 ? T.lateS(toast.arrDelay) : toast.arrDelay < -15 ? T.earlyS(-toast.arrDelay) : T.onTime}
              </span>
            </div>
          )}
        </div>

        {/* simulator playback: not part of the driver display */}
        <div className="hud-sim">
          {!follow && res && (
            <button className="recenter" onClick={() => setFollow(true)} aria-label={T.backToTrain}>
              <svg viewBox="0 0 24 24"><path d="M12 2l7 19-7-4-7 4z" /></svg>{T.backToTrain}
              {resumeAt && playing && <small>{Math.max(1, Math.ceil((resumeAt - performance.now()) / 1000))} s</small>}
            </button>
          )}
          <div className="playbar" data-hud>
            <button className="btn-play" onClick={togglePlay} disabled={!res} aria-label={playing ? T.pause : T.play}>
              {playing ? <svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg> : <svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" /></svg>}
            </button>
            <button className="chip" onClick={() => setRate(RATES[(RATES.indexOf(rate) + 1) % RATES.length])} aria-label={T.playbackRate}>{rate}×</button>
            <span className="spacer">{T.simLabel}</span>
            <button className="chip ghost" onClick={() => setDetails(true)} disabled={!res}>{T.details}</button>
          </div>
        </div>
      </div>

      <TripPicker open={picker} onClose={() => setPicker(false)} />

      <Sheet open={details} onClose={() => setDetails(false)} title={T.detailsTitle}>
        {res && sm && (() => {
          const li = Math.max(0, res.schedule.findIndex((st) => st.id === (sm.row.phase === "DWELL" ? sm.row.to : sm.row.to)) - 1);
          const leg = res.schedule[li], nxt = res.schedule[li + 1];
          const diff = sm.e - eRef;
          return (
          <>
            <div className="metrics">
              <div><span className="lbl">{T.used}</span><b>{fmt(sm.e, 1)}</b><small>{T.kwh}</small></div>
              <div><span className="lbl">{T.withAdvice}</span><b>{fmt(eRef, 1)}</b><small>{T.wouldBe}</small></div>
              <div className={diff > 0.5 ? "warn" : "fine"}><span className="lbl">{diff > 0.5 ? T.excess : T.difference}</span><b>{diff >= 0 ? "+" : ""}{fmt(diff, 1)}</b><small>{T.kwh}</small></div>
            </div>
            <p className="facts">{T.grade} <b>{fmt(res.profile[Math.min(res.profile.length - 1, Math.round(sm.s / 50))].grade, 1)}‰</b> · {T.motorPower} <b>{fmt((Math.max(0, sm.row.F) * sm.row.v) / 1000, 0)} kW</b> · {T.modeLbl} <b>{T.mode[sm.row.mode]}</b></p>

            <h3 className="chart-title with-info">{T.speedTitle(leg.name, nxt.name)}<InfoTip k="speedChart" /></h3>
            <div className="legend">
              <span className="k act">{T.actualSpeed}</span><span className="k sug">{T.systemAdvice}</span><span className="k zone">{T.forbidden}</span>
            </div>
            <LegSpeedChart res={res} legIndex={li} sNow={sm.s} />
            <p className="chart-note">{T.speedNote}</p>

            <h3 className="chart-title with-info">{T.energyTitle}<InfoTip k="energyChart" /></h3>
            <div className="legend">
              <span className="k act">{T.actualUse}</span><span className="k ref">{T.followingAdvice}</span><span className="k waste">{T.wasteUse}</span>
            </div>
            <EnergyChart res={res} sNow={sm.s} />
            <label className="scrub">
              <span>{clock(t)} · {fmt(sm.s / 1000, 2)} / {fmt(res.trackLength / 1000, 2)} km</span>
              <input type="range" min={t0} max={tEnd} step={1} value={t} onChange={(e) => setT(+e.target.value)} />
            </label>
            <div className="toggles">
              <label><input type="checkbox" checked={limits} onChange={(e) => setLimits(e.target.checked)} /> {T.showLimits}</label>
              <button className="chip ghost" onClick={() => { window.dispatchEvent(new Event("map:overview")); setDetails(false); }}>{T.wholeRoute}</button>
            </div>
          </>
          );
        })()}
      </Sheet>
    </div>
  );
}
