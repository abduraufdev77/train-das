/**
 * The Live tab: the same driver display as the simulator (map with the train, advice, gauge, limit, next stop,
 * energy), fed by the server's state messages for a trip this phone records or for the server's virtual train.
 */
import { useEffect, useMemo, useState } from "react";
import MapView, { type CardStop, type FeedTrain, type TrainFeed } from "../components/MapView";
import SpeedGauge from "../components/SpeedGauge";
import Sheet from "../components/Sheet";
import InfoTip from "../components/InfoTip";
import { useApp } from "../store";
import { clock, fmt, mmss, runLabel, runStops } from "../lib/format";
import { useT } from "../lib/i18n";
import type { Run, Timetable } from "../engine/types";
import { finishTrip, stopTrip, useLive, watchTrip } from "./live";
import StartSheet from "./StartSheet";
import { useAT } from "./texts";
import "./app.css";

/** 7:05 or 1:07:05 */
const dur = (sec: number) => {
  const s = Math.max(0, Math.floor(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};
/** seconds of the day in Tashkent (UTC+5) */
const tashkent = (epoch: number) => (((epoch + 5 * 3600) % 86400) + 86400) % 86400;

/** The run's stops for the station cards on the map, and the run's ends in route km. */
const runCache = new Map<string, Pick<FeedTrain, "stops" | "range">>();
function runView(run: Run | undefined, tt: Timetable | null, departed: Record<string, string | null>): Pick<FeedTrain, "stops" | "range"> {
  if (!run || !tt) return { stops: null, range: null };
  const key = run.id + JSON.stringify(departed);
  const hit = runCache.get(key);
  if (hit) return hit;
  const st = runStops(run, tt);
  const lastId = st[st.length - 1]?.id;
  const stops = new Map<string, CardStop>(st.map((s) => [s.id, { time: run.times[s.id] ?? null, departed: departed[s.id] ?? null, last: s.id === lastId }]));
  const kms = st.map((s) => s.km);
  const out = { stops, range: kms.length ? [Math.min(...kms), Math.max(...kms)] as [number, number] : null };
  runCache.clear();
  runCache.set(key, out);
  return out;
}

/** The live train for the map: the last reported position, moved on at the reported speed until the next message. */
const liveFeed: TrainFeed = (() => {
  let shown: number | null = null, lastKey: unknown = null, lastT = 0;
  return {
    get() {
      const L = useLive.getState();
      const s = L.state, w = s?.where;
      if (!L.source || !s || !w) { shown = null; return null; }
      const tt = useApp.getState().timetable;
      const run = tt?.runs.find((r) => r.id === s.run);
      const dir = w.direction ?? run?.direction ?? "up";
      const v = s.health?.gps === "lost" ? 0 : Math.max(0, s.speed_kmh ?? 0) / 3.6;
      const age = Math.min(1.5, Math.max(0, (performance.now() - L.stateAt) / 1000));
      const target = w.chainage_m / 1000 + (dir === "up" ? 1 : -1) * (v * age) / 1000;
      const now = performance.now(), dt = lastT ? Math.min(0.5, (now - lastT) / 1000) : 0;
      lastT = now;
      if (shown === null || L.tripId !== lastKey || Math.abs(target - shown) > 0.5) shown = target;
      else shown += (target - shown) * (1 - Math.exp(-dt / 0.3));
      lastKey = L.tripId;
      const departed = Object.fromEntries((s.stops ?? []).map((x) => [x.station, x.departed]));
      return { key: L.tripId, kmRoute: shown, dir, ...runView(run, tt, departed) };
    },
    subscribe: (cb) => useLive.subscribe(cb),
    active: () => !!useLive.getState().source,
  };
})();

/** seconds without a fresh state before the advice is shown as paused */
const STALE_S = 3;

export default function LivePage() {
  const T = useT();
  const A = useAT();
  const { timetable, follow, resumeAt, setFollow } = useApp();
  const live = useLive();
  const { state: s, source, status, host, tripId, stateAt } = live;
  const [setup, setSetup] = useState(false);
  const [info, setInfo] = useState(false);
  const [ask, setAsk] = useState<null | "finish" | "stop">(null);
  const names = useMemo(() => Object.fromEntries((timetable?.stations ?? []).map((x) => [x.id, x.name])), [timetable]);

  // the virtual train: its state messages come over the watch socket while this page is open
  useEffect(() => {
    if (source !== "watch" || !tripId || !host) return;
    return watchTrip(host, tripId);
  }, [source, tripId, host]);
  // a trip that starts (or is picked up) follows the train
  useEffect(() => { if (source) setFollow(true); }, [source, setFollow]);
  // the clock ticks while no message comes (idle, or the link is down)
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(id); }, []);

  const active = !!source;
  const watch = source === "watch";
  const w = s?.where ?? null;
  const link = status.link ?? "connecting";
  const linkOk = link === "connected";
  // the advice is only as fresh as the server's last state: with the link down, no state for
  // a while (a socket can stay "open" to a server that stopped) or the phone still resending
  // what it kept meanwhile, it is paused, not shown frozen. The phone's own clock stamps the
  // samples, so their age needs no clock sync; the virtual train runs on its own clock.
  const quiet = (performance.now() - stateAt) / 1000 > STALE_S;
  const stale = active && !status.finishing && !!s
    && (!linkOk || quiet || (!watch && Date.now() / 1000 - s.t > STALE_S));
  // an open socket with nothing coming for a while is no link either
  const linkView = linkOk && quiet ? "offline" : link;
  const run = timetable?.runs.find((r) => r.id === s?.run);
  const ns = s?.next_stop ?? null;
  const advice = s?.mode !== "record";
  const gpsLost = s?.health?.gps === "lost";
  // while paused the gauge shows the phone's own GPS speed (no server needed)
  const ownGps = !watch && status.gps_speed_kmh != null && (status.fix_age_s ?? 99) < 3 ? status.gps_speed_kmh : null;
  const v = stale ? Math.max(0, ownGps ?? 0) : w && !gpsLost ? Math.max(0, s?.speed_kmh ?? 0) : 0;
  const limit = s?.limit_kmh ?? 40;
  const adv = s?.advice ?? null;

  // ---------------------------------------------------------------- the advice block (as the simulator's)
  let tone = "idle", sugTxt = "—", verb = A.pressStart, hint = "", sub = "";
  if (active && status.finishing) { tone = "stop"; verb = A.finishing; hint = A.finishingHint; }
  else if (stale) { tone = "idle"; verb = A.noLink; hint = A.noLinkHint; }
  else if (active && !w) { tone = "idle"; verb = A.finding; hint = A.findingHint; }
  else if (active && w) {
    const atSt = w.at_station && v < 1 ? w.at_station : null;
    if (atSt) {
      tone = "stop"; verb = T.atStation(names[atSt] ?? atSt);
      const left = ns?.id === atSt ? ns.time_to_dep_s : null;
      if (left !== null && left !== undefined) sub = left > 0 ? T.departsIn(mmss(left)) : T.departNow;
    } else if (v > limit + 0.5) {
      tone = "alarm"; sugTxt = adv && advice ? String(Math.round(adv.target_kmh)) : "—"; verb = T.overLimit(Math.round(v - limit)); hint = T.limitIs(limit);
    } else if (!advice) {
      tone = "idle"; verb = A.recordOnly; hint = A.recordOnlyHint;
    } else if (adv) {
      // no instructions: the driver sees the advised and the current speed and decides; the card states the gap
      sugTxt = String(Math.round(adv.target_kmh));
      const d = Math.round(v - adv.target_kmh);
      verb = Math.abs(d) <= 3 ? T.atAdvice : d > 0 ? T.aboveAdvice(d) : T.belowAdvice(-d);
      const coast = adv.mode === "coast";
      // in a coasting stretch rolling faster with the motors off is fine: only speeding up above it is marked
      const motorsOn = (s?.accel_mps2 ?? 0) > 0.05;
      tone = coast ? (d > 3 && motorsOn ? "fast" : d < -6 ? "slow" : "ok") : d > 3 ? "fast" : d < -3 ? "slow" : "ok";
      if (adv.sys) hint = T.sysStop;
      else if (coast) hint = T.coastSection;
    } else { tone = "idle"; verb = A.waitingAdvice; }
  }

  // ---------------------------------------------------------------- next stop, time, energy
  const nowSec = tashkent(s && active ? s.t : Date.now() / 1000);
  const runEnd = run && timetable ? runStops(run, timetable) : [];
  const nextIsLast = !!ns && (ns.id === s?.end_station || ns.id === runEnd[runEnd.length - 1]?.id);
  const left = active && ns && ns.time_to_dep_s !== null ? ns.time_to_dep_s : null;
  const punct = !active || !w || !ns?.status ? "sched" : ns.status === "late" ? "late" : "ok";
  const punctTxt = punct === "late" ? T.lateBy(mmss(ns!.delay_s)) : punct === "ok" ? T.onTime : T.scheduled;
  const dist = ns?.dist_m ?? 0;
  const eNow = s?.energy?.real_kwh ?? 0;
  const eRef = s?.energy?.rl_kwh ?? null;
  const eDiff = eRef === null ? 0 : eNow - eRef;
  const elapsed = s?.trip_s ?? 0;

  const first = run ? runLabel(run, timetable!) : null;
  const startId = w?.start_station ?? null, endId = s?.end_station ?? null;
  const title = !active ? A.noTrip : first ? `${first.dep} ${first.from} → ${first.to}`
    : startId ? `${names[startId] ?? startId} → ${endId ? names[endId] ?? endId : "…"}` : A.finding;
  const subTxt = !active ? A.setupTrip
    : [watch ? A.virtualTrain : A.recording, s?.trip_s != null ? dur(s.trip_s) : null, advice ? A.withAdvice : A.recordOnly].filter(Boolean).join(" · ");
  const gps = s?.health?.gps ?? "finding";
  const pendingS = Math.round((status.pending ?? 0) / 10); // 10 packets a second

  const yes = async () => {
    const what = ask;
    setAsk(null);
    if (what === "finish") await finishTrip().catch(() => {});
    if (what === "stop") await stopTrip().catch(() => {});
  };

  return (
    <div className="sim live">
      <MapView feed={liveFeed} />

      <div className="hud">
        <div className="hud-drive">
          <button className="trip-chip" data-hud onClick={() => (active ? setInfo(true) : setSetup(true))} aria-label={A.newTrip}>
            <span className="trip-main">
              {active && <i className={`rec-dot${watch ? " watch" : ""}`} aria-hidden="true" />}{title}
            </span>
            <span className="trip-sub">{subTxt}</span>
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
            <SpeedGauge v={v} sug={active && advice && adv && !stale && !w?.at_station ? adv.target_kmh : null} limit={limit} />
            <div className="limit-sign" aria-label={T.limitAria(limit)}><b>{limit}</b></div>
            <InfoTip k="limit" light />
          </div>
        </div>

        <div className="hud-trip">
          <section className={`panel next-card${stale ? " stale" : ""}`} data-hud aria-label={T.nextStop}>
            <div className="nc-head">
              <span className="lbl with-info">{T.nextStop}<InfoTip k="nextStop" /></span>
              <span className="punct-wrap"><span className={`punct ${punct}`}>{punctTxt}</span><InfoTip k="punct" /></span>
            </div>
            <div className="nc-main">
              <div className="next-name">{active && ns ? ns.name : "—"}</div>
              {active && ns && <div className="nc-dist"><b>{dist >= 1000 ? `${fmt(dist / 1000, 1)} km` : `${Math.round(dist)} m`}</b><small>{T.distLeft}</small></div>}
            </div>
            <div className="timeline">
              <div><span className="lbl">{T.now}</span><b>{clock(nowSec)}</b></div>
              <div><span className="lbl">{nextIsLast ? T.tlArrive : T.tlDepart}</span><b>{active && ns?.dep ? ns.dep : "—"}</b></div>
              <div className={left !== null && left < 0 ? "over" : ""}>
                <span className="lbl">{left !== null && left < 0 ? T.overdue : nextIsLast ? T.toArrive : T.tlLeft}</span>
                <b>{left === null ? "—" : `${left < 0 ? "+" : ""}${mmss(left)}`}</b>
              </div>
            </div>
          </section>

          <section className="panel energy-card" data-hud aria-label={T.energyHead}>
            <div className="ec-head">
              <span className="lbl with-info">{T.energyHead}<InfoTip k="energy" /></span>
              <span className="ec-elapsed">{T.statElapsed} <b>{dur(active ? elapsed : 0)}</b></span>
            </div>
            <div className="ec-row">
              <div className="ec-val"><span className="lbl">{T.statEnergy}</span><b className={eDiff > 0.5 ? "bad" : ""}>{fmt(active ? eNow : 0, 1)}</b><small>{T.kwh}</small></div>
              <div className="ec-val"><span className="lbl">{T.statRef}</span><b className="good">{active && eRef !== null ? fmt(eRef, 1) : "—"}</b><small>{T.kwh}</small></div>
              {(() => {
                const shown = active && eRef !== null && Math.abs(eDiff) >= 0.05;
                const cls = !shown ? "" : eDiff > 0 ? "over" : "under";
                return (
                  <div className={`ec-val ec-diff2 ${cls}`}>
                    <span className="lbl">{!shown ? T.difference : eDiff > 0 ? T.excess : T.savedLbl}</span>
                    <b>{!shown ? "0.0" : `${eDiff > 0 ? "+" : ""}${fmt(Math.abs(eDiff), 1)}`}</b><small>{T.kwh}</small>
                  </div>
                );
              })()}
            </div>
          </section>
        </div>

        <div className="hud-report" />

        {/* trip controls (in the simulator's playback bar place) */}
        <div className="hud-sim">
          {!follow && active && (
            <button className="recenter" onClick={() => setFollow(true)} aria-label={T.backToTrain}>
              <svg viewBox="0 0 24 24"><path d="M12 2l7 19-7-4-7 4z" /></svg>{T.backToTrain}
              {resumeAt && <small>{Math.max(1, Math.ceil((resumeAt - performance.now()) / 1000))} s</small>}
            </button>
          )}
          <div className="playbar" data-hud>
            {!active ? (
              <>
                <button className="btn-play" onClick={() => setSetup(true)} aria-label={A.startTrip}>
                  <svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z" /></svg>
                </button>
                <button className="chip" onClick={() => setSetup(true)}>{A.startTrip}</button>
              </>
            ) : (
              <>
                <button className="btn-play stop" onClick={() => setAsk("finish")} disabled={status.finishing}
                  aria-label={A.finish}>
                  <svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                </button>
                <span className={`link-pill ${linkView === "connected" ? "ok" : "bad"}`}><i />{A.link[linkView] ?? linkView}</span>
                {!watch && <span className={`link-pill ${gps === "good" ? "ok" : gps === "fair" ? "warn" : "bad"}`}><i />GPS</span>}
                <button className="chip ghost" onClick={() => setInfo(true)}>{T.details}</button>
              </>
            )}
          </div>
        </div>
      </div>

      <StartSheet open={setup} onClose={() => setSetup(false)} />

      <Sheet open={info} onClose={() => setInfo(false)} title={A.statusTitle}
        footer={active && !status.finishing ? (
          <div className="sheet-actions">
            <button className="btn-primary" onClick={() => { setInfo(false); setAsk("finish"); }}>{A.finish}</button>
            <button className="chip danger" onClick={() => { setInfo(false); setAsk("stop"); }}>{watch ? A.closeWatch : A.stopTrip}</button>
          </div>
        ) : undefined}>
        <div className="metrics">
          <div><span className="lbl">{A.linkLbl}</span><b className={`small ${linkView === "connected" ? "good" : "bad"}`}>{A.link[linkView] ?? linkView}</b><small>{status.link_detail ?? ""}</small></div>
          <div><span className="lbl">{A.gpsLbl}</span><b className="small">{A.gps[gps] ?? gps}</b><small>{status.accuracy_m != null ? `±${Math.round(status.accuracy_m)} m` : ""}</small></div>
          <div><span className="lbl">{A.unsent}</span><b>{watch ? "—" : dur(pendingS)}</b><small>{!watch ? `${status.pending ?? 0}` : ""}</small></div>
        </div>
        {active && w && <p className="facts">km <b>{fmt(w.chainage_m / 1000, 2)}</b> · {T.kmh} <b>{fmt(v, 0)}</b>{s?.health?.model ? <> · RL <b>{s.health.model}</b></> : null}</p>}
        {endId && <p className="hint">{A.autoEnd(names[endId] ?? endId)}</p>}
        {s?.health?.model_error && <p className="hint bad">{s.health.model_error}</p>}
      </Sheet>

      <Sheet open={!!ask} onClose={() => setAsk(null)} title={ask === "finish" ? A.finish : watch ? A.closeWatch : A.stopTrip}
        footer={<div className="sheet-actions">
          <button className="btn-primary" onClick={yes}>{A.yes}</button>
          <button className="chip" onClick={() => setAsk(null)}>{A.no}</button>
        </div>}>
        <p className="report-text">{ask === "finish" ? A.finishAsk : watch ? A.closeWatchAsk : A.stopAsk}</p>
      </Sheet>
    </div>
  );
}
