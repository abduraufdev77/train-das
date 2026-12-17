/** A recorded live trip's report, in the simulator report's layout: tiles, energy and speed along the line, stops, files. */
import { useEffect, useState, type ReactNode } from "react";
import InfoTip from "../components/InfoTip";
import { path, useWidth } from "../lib/chartUtil";
import { fmt } from "../lib/format";
import { useT } from "../lib/i18n";
import { api } from "./api";
import Sheet from "../components/Sheet";
import { useLive } from "./live";
import { call } from "./native";
import { useAT } from "./texts";
import type { TripReport } from "./types";

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

const dur = (sec: number) => {
  const s = Math.max(0, Math.round(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};
const two = (n: number) => String(n).padStart(2, "0");
/** epoch seconds -> "20.12.2026" and "07:41" in Tashkent (UTC+5) */
const tkt = (epoch: number) => { const d = new Date((epoch + 5 * 3600) * 1000); return { day: `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`, hm: `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}` }; };

/** Lines broken where a value is missing (a GPS gap). */
function lines(xs: number[], ys: (number | null)[], X: (x: number) => number, Y: (y: number) => number) {
  const out: [number, number][][] = [];
  let cur: [number, number][] = [];
  xs.forEach((x, i) => {
    const y = ys[i];
    if (y === null || y === undefined) { if (cur.length > 1) out.push(cur); cur = []; return; }
    cur.push([X(x), Y(y)]);
  });
  if (cur.length > 1) out.push(cur);
  return out.map(path).join(" ");
}

/** the trip's one combined file (server/live/trip.py write_dataset) */
const DATASET = "dataset_50m.csv";

export default function LiveReport({ trip, back }: { trip: string; back: ReactNode }) {
  const T = useT();
  const A = useAT();
  const host = useLive((s) => s.host);
  const [rep, setRep] = useState<TripReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const mine = useLive((s) => s.tripId);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!host) return;
    setErr(null);
    api.report(host, trip).then(setRep).catch((e) => setErr((e as Error).message));
  }, [host, trip, reload]);
  /** a trip left open (the phone or the server stopped) is closed here, from what was recorded */
  const finishOld = async () => {
    setBusy(true);
    try {
      await api.finish(host, trip);
      setAsk(false);
      setReload((n) => n + 1);
    } catch (e) {
      setToast(A.failed((e as Error).message));
      window.setTimeout(() => setToast(null), 4000);
    }
    setBusy(false);
  };

  if (!rep) {
    const msg = !host ? A.noHost : err ? `${A.reportFail}: ${err}` : T.loading;
    return <div className="page report">{back}<p className={`hint${err || !host ? " bad" : ""}`}>{msg}</p></div>;
  }

  const S = rep.summary, E = S.energy ?? { real_kwh: null, regen_kwh: null, rl_kwh: null };
  const ser = rep.series;
  const km0 = ser.km[0] ?? 0;
  const xs = ser.km.map((k) => Math.abs(k - km0));
  const L = Math.max(0.1, ...xs);
  const names = rep.station_names;
  const from = S.start_station ? names[S.start_station] ?? S.start_station : rep.stops[0]?.name ?? "…";
  const to = S.end_station ? names[S.end_station] ?? S.end_station : rep.stops[rep.stops.length - 1]?.name ?? "…";
  const real = E.real_kwh, ref = E.rl_kwh;
  const extra = real !== null && ref !== null ? real - ref : null;
  const good = extra === null || extra <= 0.5;
  const km = (S.distance_m ?? 0) / 1000;
  const t0 = S.started_utc ? tkt(S.started_utc) : null, t1 = S.ended_utc ? tkt(S.ended_utc) : null;

  const download = async (name: string) => {
    try {
      const where = await call<string>("download", { url: api.fileUrl(host, trip, name), name: `${trip}_${name}` });
      setToast(A.savedTo(where));
    } catch (e) {
      setToast(A.failed((e as Error).message));
    }
    window.setTimeout(() => setToast(null), 4000);
  };

  return (
    <div className="page report">
      {back}
      <header className="page-head">
        <span className="eyebrow">{A.liveReport}</span>
        <h1>{from} → {to}</h1>
        <p className="meta">
          {t0 ? `${t0.day} · ${t0.hm}${t1 ? `–${t1.hm}` : ""}` : rep.trip}
          {km ? ` · ${fmt(km, 1)} km` : ""}
          {S.mode ? ` · ${S.mode === "record" ? A.adviceOff : A.adviceOn}` : ""}
          {S.finished_by ? ` · ${A.finishedBy[S.finished_by] ?? S.finished_by}` : !S.finished ? ` · ${A.running}` : ""}
        </p>
        {!S.finished && (trip === mine
          ? <p className="hint">{A.finishHere}</p>
          : <button className="chip finish-old" onClick={() => setAsk(true)}>{A.finishOld}</button>)}
      </header>
      <Sheet open={ask} onClose={() => setAsk(false)} title={A.finishOld}
        footer={<div className="sheet-actions">
          <button className="btn-primary" onClick={finishOld} disabled={busy}>{A.yes}</button>
          <button className="chip" onClick={() => setAsk(false)}>{A.no}</button>
        </div>}>
        <p className="report-text">{A.finishOldAsk}</p>
      </Sheet>

      <section className="kpis">
        <div className="kpi"><span className="with-info">{T.kpiUsed}<InfoTip k="kpiUsed" /></span><b>{real !== null ? fmt(real, 1) : "—"}</b>
          <small>{T.kwh}{real !== null && km > 0.5 ? ` · ${fmt(real / km, 1)} ${T.kwh}/km` : ""}</small></div>
        <div className="kpi"><span className="with-info">{T.kpiWithAdvice}<InfoTip k="kpiRef" /></span><b>{ref !== null ? fmt(ref, 1) : "—"}</b><small>{T.kpiWouldBe}</small></div>
        <div className={`kpi ${extra === null ? "" : good ? "pos" : "neg"}`}>
          <span className="with-info">{good ? T.kpiEfficient : T.kpiSaving}<InfoTip k="kpiSaving" /></span>
          <b>{extra === null ? "—" : good ? "✓" : `${fmt((100 * extra) / Math.max(real!, 0.1), 1)}%`}</b>
          <small>{extra === null ? A.noData : good ? T.kpiFollowed : T.kpiExtra(fmt(extra, 1))}</small>
        </div>
        <div className="kpi"><span>{A.kpiDuration}</span><b>{S.trip_s ? dur(S.trip_s) : "—"}</b><small>{km ? `${fmt(km, 1)} km` : ""}</small></div>
      </section>

      <section className="card">
        <h2 className="with-info">{T.energyAlong}<InfoTip k="energyChart" /></h2>
        <div className="legend"><span className="k act">{T.actualUse}</span><span className="k ref">{T.followingAdvice}</span><span className="k waste">{T.wasteUse}</span></div>
        <EnergyLine xs={xs} L={L} real={ser.real_kwh} ref={ser.rl_kwh} from={from} to={to} />
      </section>

      <section className="card">
        <h2 className="with-info">{A.speedAlong}<InfoTip k="speedChart" /></h2>
        <div className="legend"><span className="k act">{T.actualSpeed}</span><span className="k sug">{T.systemAdvice}</span><span className="k zone">{T.forbidden}</span></div>
        <SpeedLine xs={xs} L={L} v={ser.speed_kmh} sug={ser.advice_kmh} limit={ser.limit_kmh} from={from} to={to} />
      </section>

      <section className="card">
        <h2>{A.stopsTitle}</h2>
        {rep.stops.length === 0 ? <p className="hint">{A.noStops}</p> : (
          <ol className="legs live-stops">
            {rep.stops.map((s, i) => (
              <li key={s.station + i}>
                <div className="leg-head">
                  <span className="leg-name">{s.name}</span>
                  <span className={`leg-diff ${s.on_time === false ? "bad" : "good"}`}>{s.on_time === null ? "" : s.on_time ? "✓" : "!"}</span>
                </div>
                <div className="leg-meta">
                  {A.arrived} <b>{s.arrived ?? "—"}</b> · {A.departed} <b>{s.departed ?? "—"}</b>
                  {s.scheduled_dep && <> · {A.sched} <b>{s.scheduled_dep}</b></>}
                  {s.dwell_s != null && <> · {A.dwell} <b>{dur(s.dwell_s)}</b></>}
                  {s.on_time !== null && <> · <span className={s.on_time ? "good" : "bad"}>{s.on_time ? T.onTime : T.late}</span></>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="card">
        <h2>{A.filesTitle}</h2>
        <p className="hint">{IOS ? A.filesHintIos : A.filesHint}</p>
        <button className="btn-primary wide data-all" onClick={() => download(DATASET)} disabled={!S.finished}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>{A.dataAll}
        </button>
        <p className="hint data-all-sub">{S.finished ? A.dataAllSub : A.dataAfterFinish}</p>
        <span className="lbl files-lbl">{A.filesSeparate}</span>
        <div className="files">
          {rep.files.filter((f) => f !== DATASET).map((f) => (
            <button key={f} className="file-chip" onClick={() => download(f)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>{f}
            </button>
          ))}
        </div>
      </section>
      {toast && <div className="saved" role="status">{toast}</div>}
    </div>
  );
}

function EnergyLine({ xs, L, real, ref, from, to, height = 200 }:
  { xs: number[]; L: number; real: (number | null)[]; ref: (number | null)[]; from: string; to: string; height?: number }) {
  const [box, W] = useWidth<HTMLDivElement>();
  const T = useT();
  const emax = Math.max(1, ...real.map((x) => x ?? 0), ...ref.map((x) => x ?? 0)) * 1.08;
  const step = emax > 400 ? 100 : emax > 160 ? 50 : emax > 60 ? 20 : emax > 25 ? 10 : 5;
  const pad = { l: 40, r: 10, t: 10, b: 22 };
  const H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const X = (x: number) => pad.l + (x / L) * iw, Y = (e: number) => pad.t + ih - (e / emax) * ih;
  // the waste: where the trip used more than the advice would have
  const both = xs.map((x, i) => [x, real[i], ref[i]] as const).filter(([, a, b]) => a !== null && b !== null) as [number, number, number][];
  const waste = both.length > 1 ? `${path(both.map(([x, a]) => [X(x), Y(a)]))} ${both.slice().reverse().map(([x, , b]) => `L${X(x).toFixed(1)} ${Y(b).toFixed(1)}`).join("")} Z` : "";
  return (
    <div ref={box} className="chart">
      <svg width={W} height={H} role="img" aria-label={T.energyAlong}>
        {Array.from({ length: Math.floor(emax / step) + 1 }, (_, i) => i * step).map((e) => (
          <g key={e}><line x1={pad.l} x2={W - pad.r} y1={Y(e)} y2={Y(e)} className="grid" /><text x={pad.l - 6} y={Y(e) + 4} className="ylab">{e}</text></g>
        ))}
        <path d={waste} className="waste" />
        <path d={lines(xs, ref, X, Y)} className="ref" />
        <path d={lines(xs, real, X, Y)} className="act" />
        <text x={pad.l} y={H - 6} className="xlab start">{from}</text>
        <text x={W - pad.r} y={H - 6} className="xlab end">{to} · {fmt(L, 1)} km</text>
      </svg>
    </div>
  );
}

function SpeedLine({ xs, L, v, sug, limit, from, to, height = 220 }:
  { xs: number[]; L: number; v: (number | null)[]; sug: (number | null)[]; limit: (number | null)[]; from: string; to: string; height?: number }) {
  const [box, W] = useWidth<HTMLDivElement>();
  const T = useT();
  const vmax = Math.max(40, Math.ceil((Math.max(0, ...v.map((x) => x ?? 0), ...limit.map((x) => x ?? 0)) + 5) / 20) * 20);
  const pad = { l: 34, r: 10, t: 10, b: 22 };
  const H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const X = (x: number) => pad.l + (x / L) * iw, Y = (s: number) => pad.t + ih - (Math.max(0, s) / vmax) * ih;
  // the forbidden zone above the limit (a step line)
  const lim: [number, number][] = [];
  xs.forEach((x, i) => {
    const l = limit[i];
    if (l === null || l === undefined) return;
    if (lim.length) lim.push([X(x), lim[lim.length - 1][1]]);
    lim.push([X(x), Y(l)]);
  });
  const zone = lim.length > 1 ? `${path(lim)} L${lim[lim.length - 1][0]} ${pad.t} L${lim[0][0]} ${pad.t} Z` : "";
  return (
    <div ref={box} className="chart">
      <svg width={W} height={H} role="img" aria-label={T.actualSpeed}>
        <path d={zone} className="zone" />
        {lim.length > 1 && <path d={path(lim)} className="limit" />}
        {Array.from({ length: vmax / 20 + 1 }, (_, i) => i * 20).map((s) => (
          <g key={s}><line x1={pad.l} x2={W - pad.r} y1={Y(s)} y2={Y(s)} className="grid" /><text x={pad.l - 6} y={Y(s) + 4} className="ylab">{s}</text></g>
        ))}
        <path d={lines(xs, sug, X, Y)} className="sug" />
        <path d={lines(xs, v, X, Y)} className="act" />
        <text x={pad.l} y={H - 6} className="xlab start">{from}</text>
        <text x={W - pad.r} y={H - 6} className="xlab end">{to} · {fmt(L, 1)} km</text>
      </svg>
    </div>
  );
}
