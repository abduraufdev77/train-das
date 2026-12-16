import { Link } from "react-router-dom";
import { useState, type ReactNode } from "react";
import type { SimResult } from "../engine/types";
import { SIM_PATH } from "../lib/env";
import { EnergyChart, LegSpeedChart, RouteCompareChart } from "../components/Charts";
import { useApp } from "../store";
import { clock, fmt, mmss } from "../lib/format";
import { useT } from "../lib/i18n";
import InfoTip from "../components/InfoTip";

/** The simulated trip's report: the simulator's current trip, or a saved one (`res`) in the phone app's Reports. */
export default function ReportPage({ res: given, top }: { res?: SimResult; top?: ReactNode }) {
  const { result: current, timetable, data } = useApp();
  const res = given ?? current;
  const [leg, setLeg] = useState(0);
  const T = useT();
  if (!res || !timetable) {
    return (
      <div className="page empty">
        <h1>{T.reportTitle}</h1>
        <p>{T.reportEmpty}</p>
        <Link className="btn-primary" to={SIM_PATH}>{T.toSimulator}</Link>
      </div>
    );
  }
  const S = res.summary;
  const names = Object.fromEntries(res.schedule.map((s) => [s.id, s.name]));
  const first = res.schedule[0], last = res.schedule[res.schedule.length - 1];
  const maxLeg = Math.max(...res.legs.map((l) => Math.max(l.energy, l.refEnergy)));
  const good = S.saving <= 0.5;
  // RL mode: the model's own NeTrainSim run vs the real trip (recorded speeds run through NeTrainSim)
  const dir = res.req.run.direction;
  const plan = res.req.advisor !== "planner" ? data?.rl?.[dir] : undefined;
  // "model, on time": the advice is the model's plan re-timed per section; the model as trained is shown beside it
  const M = S.model;
  const refName = M ? T.rtOnTime : T.rtModel;
  const replay = S.replay && !!plan?.driver;
  const nStops = res.legs.length;
  const punct = (d: number, n: number) => `${d > 0 ? `+${mmss(d)}` : T.onTime} · ${T.rtLateStops(n, nStops)}`;
  const status = (d: number) => (d > 0 ? T.sLate(d) : T.onTime);
  // replay: a stop is late as soon as the train gets there after its departure time
  const tol = S.replay ? 0 : 30;

  return (
    <div className="page report">
      {top}
      <header className="page-head">
        <span className="eyebrow">{T.energyReport}</span>
        <h1>{first.name} → {last.name}</h1>
        <p className="meta">
          {clock(first.dep ?? 0, false)}–{clock(last.arr ?? 0, false)} · {res.req.run.service === "express" ? T.express : T.regularRun} ·{" "}
          {T.stock[res.req.stockId]} · {replay ? T.rtDriver : T.drivers[res.req.driver].title} · {T.passengersN(res.req.passengers)} · {T.season[res.req.season]}
        </p>
      </header>

      <section className="kpis">
        <div className="kpi"><span className="with-info">{T.kpiUsed}<InfoTip k="kpiUsed" /></span><b>{fmt(S.energy, 0)}</b><small>{T.kwh} · {fmt(S.kwhPerKm, 1)} {T.kwh}/km</small></div>
        <div className="kpi"><span className="with-info">{T.kpiWithAdvice}<InfoTip k="kpiRef" /></span><b>{fmt(S.refEnergy, 0)}</b><small>{T.kpiWouldBe}</small></div>
        <div className={`kpi ${good ? "pos" : "neg"}`}>
          <span className="with-info">{good ? T.kpiEfficient : T.kpiSaving}<InfoTip k="kpiSaving" /></span>
          <b>{good ? "✓" : `${fmt(S.savingPct, 1)}%`}</b>
          <small>{good ? T.kpiFollowed : T.kpiExtra(fmt(S.saving, 0))}</small>
        </div>
        <div className="kpi"><span className="with-info">{T.kpiFinal}<InfoTip k="kpiFinal" /></span><b>{S.arrivalDelay > tol ? `+${mmss(S.arrivalDelay)}` : S.arrivalDelay < -30 ? `−${mmss(S.arrivalDelay)}` : "0:00"}</b>
          <small>{S.arrivalDelay > tol ? T.late : S.arrivalDelay < -30 ? T.early : T.onTime}</small></div>
      </section>

      <section className="card">
        <h2 className="with-info">{T.summary}<InfoTip k="breakdown" /></h2>
        <p className="report-text">{T.reportText(S, res.deviations)}</p>
        <div className="breakdown" aria-label={T.breakdown}>
          <div className="bd-bar">
            <i className="bd-tr" style={{ flex: S.traction }} />
            <i className="bd-aux" style={{ flex: S.aux }} />
          </div>
          <div className="bd-legend">
            <span><i className="bd-tr" />{T.motors} {fmt(S.traction, 0)}</span>
            <span><i className="bd-aux" />{T.aux} {fmt(S.aux, 0)}</span>
            {S.regen > 0.5 && <span><i className="bd-reg" />{T.regen} −{fmt(S.regen, 0)}</span>}
            <span>{T.kwh}</span>
          </div>
        </div>
      </section>

      <section className="card">
        <h2 className="with-info">{T.energyAlong}<InfoTip k="energyChart" /></h2>
        <div className="legend"><span className="k act">{T.actualUse}</span><span className="k ref">{T.followingAdvice}</span><span className="k waste">{T.wasteUse}</span></div>
        <EnergyChart res={res} height={200} />
        <p className="chart-note">{T.wasteNote}</p>
      </section>

      {replay && plan?.driver && (
        <section className="card">
          <h2 className="with-info">{T.realTrip}<InfoTip k="realTrip" /></h2>
          <div className="rt-nums">
            {M && <div className={M.arrivalDelay > 0 ? "neg" : "pos"}><span>{T.rtModel}</span><b>{fmt(M.energy, 1)}</b>
              <small>{T.kwh}</small><small>{punct(M.arrivalDelay, M.lateStops)}</small></div>}
            <div className={S.refArrivalDelay > 0 ? "neg" : "pos"}><span>{refName}</span><b>{fmt(S.refEnergy, 1)}</b>
              <small>{T.kwh}</small><small>{punct(S.refArrivalDelay, S.refLateStops)}</small></div>
            <div className={S.arrivalDelay > 0 ? "neg" : "pos"}><span>{T.rtDriver}</span><b>{fmt(S.energy, 1)}</b>
              <small>{T.kwh}</small><small>{punct(S.arrivalDelay, S.lateStops)}</small></div>
          </div>
          <div className="legend"><span className="k mdl">{M ? T.rtOnTimeLine : T.rtModelLine}</span><span className="k drv">{T.rtDriverLine}</span></div>
          <RouteCompareChart model={res.onTime?.v ?? plan.v} driver={plan.driver.v} length={res.trackLength}
            stops={res.schedule.map((s) => ({ s: s.s, name: s.name }))} />
          <p className="chart-note">{T.rtNote}</p>
          {M && <p className="chart-note">{T.rtOnTimeNote(`${S.refEnergy - M.energy >= 0 ? "+" : "−"}${fmt(Math.abs(S.refEnergy - M.energy), 1)}`)}</p>}
        </section>
      )}

      <section className="card">
        <h2 className="with-info">{T.speedByLeg}<InfoTip k="speedChart" /></h2>
        <label className="leg-select">
          <span>{T.pickLeg}</span>
          <select value={Math.min(leg, res.legs.length - 1)} onChange={(e) => setLeg(+e.target.value)}>
            {res.legs.map((l, i) => <option key={i} value={i}>{names[l.from]} → {names[l.to]}</option>)}
          </select>
        </label>
        <div className="legend"><span className="k act">{T.actualSpeed}</span><span className="k sug">{T.systemAdvice}</span>
          {plan?.driver && <span className="k drv">{T.rtDriverLine}</span>}<span className="k zone">{T.forbidden}</span></div>
        <LegSpeedChart res={res} legIndex={Math.min(leg, res.legs.length - 1)} height={220} drv={plan?.driver?.v} step={data?.rl?.step_m} />
      </section>

      <section className="card">
        <h2 className="with-info">{T.byStation}<InfoTip k="byStation" /></h2>
        <p className="hint">{T.byStationHint}</p>
        <ol className="legs">
          {res.legs.map((l) => {
            const extra = l.energy - l.refEnergy;
            return (
              <li key={l.from + l.to}>
                <div className="leg-head">
                  <span className="leg-name">{names[l.from]} → {names[l.to]}</span>
                  <span className={`leg-diff ${extra > 0.5 ? "bad" : "good"}`}>{extra > 0.5 ? `+${fmt(extra, 1)}` : "✓"}</span>
                </div>
                <div className="leg-bars">
                  <i className="act" style={{ width: `${(100 * l.energy) / maxLeg}%` }}><span>{fmt(l.energy, 1)}</span></i>
                  <i className="ref" style={{ width: `${(100 * l.refEnergy) / maxLeg}%` }}><span>{fmt(l.refEnergy, 1)}</span></i>
                </div>
                <div className="leg-meta">
                  {clock(l.depActual, false)} → {clock(l.arrActual)} · {l.arrDelay > (replay ? 0 : 15) ? T.sLate(l.arrDelay) : l.arrDelay < -15 ? T.sEarly(-l.arrDelay) : T.onTime}
                  {replay && <> · {refName}: {status(l.refArrDelay)}</>}
                  {!l.feasible && !replay && <span className="warn"> · {T.infeasible(mmss(l.schedRun), mmss(l.minRun))}</span>}
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      <section className="card">
        <h2 className="with-info">{T.deviationsTitle}<InfoTip k="deviations" /></h2>
        {res.deviations.length === 0 ? <p className="hint">{T.noDeviations}</p> : (
          <ul className="devs">
            {[...res.deviations].sort((a, b) => Math.abs(b.extraEnergy) - Math.abs(a.extraEnergy)).map((d, i) => (
              <li key={i} className={d.direction}>
                <b>{d.direction === "faster" ? T.faster : T.slower} {fmt(Math.abs(d.meanDelta), 0)} {T.kmh}</b>
                <span>{d.leg} · km {fmt(Math.min(d.kmStart, d.kmEnd), 1)}–{fmt(Math.max(d.kmStart, d.kmEnd), 1)} · {fmt(d.length, 0)} m</span>
                <em>{d.extraEnergy >= 0 ? "+" : ""}{fmt(d.extraEnergy, 1)} {T.kwh}</em>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="foot-note">{T.footNote(fmt(S.maxSpeed, 0), S.overspeedSeconds, S.replans, fmt(S.massT, 0))}</p>
    </div>
  );
}
