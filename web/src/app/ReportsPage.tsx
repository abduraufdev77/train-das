/** The Reports tab: every recorded live trip (from the server) and every simulation run on this phone. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import ReportPage from "../pages/ReportPage";
import { simRequest, useApp } from "../store";
import { clock, fmt } from "../lib/format";
import { useT } from "../lib/i18n";
import { runSimulation } from "../lib/simClient";
import type { SimResult } from "../engine/types";
import { api } from "./api";
import { useLive } from "./live";
import LiveReport from "./LiveReport";
import { resultCache, useSimReports, type SimReport } from "./simReports";
import { useAT } from "./texts";
import type { TripSummary } from "./types";
import "./app.css";

type Filter = "all" | "live" | "sim";
type Item = { kind: "live"; at: number; t: TripSummary } | { kind: "sim"; at: number; r: SimReport };

/** "2026-12-20T07-41-up-x3f9" -> its start time (ms), when the summary has none */
const atOfId = (id: string) => {
  const m = id.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : 0;
};
/** 7:05 or 1:07:05 */
const dur = (sec: number) => {
  const x = Math.round(sec), h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60), ss = String(x % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};
const two = (n: number) => String(n).padStart(2, "0");
const day = (ms: number) => { const d = new Date(ms); return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`; };

export default function ReportsPage() {
  const { kind, id } = useParams();
  if (kind === "live" && id) return <LiveReport trip={id} back={<BackLink />} />;
  if (kind === "sim" && id) return <SimReportView id={id} />;
  return <ReportList />;
}

function BackLink() {
  const A = useAT();
  return (
    <Link className="back-link" to="/hisobot">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>{A.back}
    </Link>
  );
}

function ReportList() {
  const A = useAT();
  const T = useT();
  const nav = useNavigate();
  const host = useLive((s) => s.host);
  const sims = useSimReports((s) => s.list);
  const [filter, setFilter] = useState<Filter>("all");
  const [trips, setTrips] = useState<TripSummary[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(false);
  const names = Object.fromEntries((useApp((s) => s.timetable)?.stations ?? []).map((s) => [s.id, s.name]));

  const load = useCallback(() => {
    if (!host) return;
    setLoading(true);
    api.trips(host).then((t) => { setTrips(t); setOffline(false); }).catch(() => setOffline(true)).finally(() => setLoading(false));
  }, [host]);
  useEffect(load, [load]);

  const items = useMemo(() => {
    const out: Item[] = [];
    if (filter !== "sim") for (const t of trips ?? []) out.push({ kind: "live", at: (t.started_utc ?? 0) * 1000 || atOfId(t.trip), t });
    if (filter !== "live") for (const r of sims) out.push({ kind: "sim", at: r.at, r });
    return out.sort((a, b) => b.at - a.at);
  }, [trips, sims, filter]);

  return (
    <div className="page reports">
      <header className="page-head">
        <span className="eyebrow">Train DAS</span>
        <h1>{A.reportsTitle}</h1>
        <p className="meta">{A.reportsMeta}</p>
      </header>
      <div className="reports-bar">
        <div className="seg">
          {(["all", "live", "sim"] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {f === "all" ? A.filterAll : f === "live" ? A.filterLive : A.filterSim}
            </button>
          ))}
        </div>
        <button className="chip" onClick={load} disabled={!host || loading}>{A.refresh}</button>
      </div>
      {filter !== "sim" && (!host ? <p className="hint">{A.noHost}</p> : offline ? <p className="hint bad">{A.liveOffline}</p> : null)}
      {items.length === 0 && !loading && <div className="card empty-card"><p className="hint">{A.emptyReports}</p></div>}
      <ul className="report-list">
        {items.map((it) => {
          if (it.kind === "live") {
            const t = it.t, e = t.energy ?? null;
            const real = e?.real_kwh ?? null, ref = e?.rl_kwh ?? null;
            const extra = real !== null && ref !== null ? real - ref : null;
            const from = t.start_station ? names[t.start_station] ?? t.start_station : null;
            const to = t.end_station ? names[t.end_station] ?? t.end_station : null;
            return (
              <li key={"l" + t.trip}>
                <button className="report-item" onClick={() => nav(`/hisobot/live/${encodeURIComponent(t.trip)}`)}>
                  <span className="ri-top"><span className="badge b-live">{A.filterLive}</span><span>{it.at ? day(it.at) : t.trip}</span>
                    {!t.finished && <span className="badge b-run">{A.running}</span>}</span>
                  <span className="ri-title">{from ? `${from} → ${to ?? "…"}` : A.noPosition}</span>
                  <span className="ri-nums">
                    <span><b>{real !== null ? fmt(real, 1) : "—"}</b> {T.kwh}</span>
                    <span className="good"><b>{ref !== null ? fmt(ref, 1) : "—"}</b> {T.statRef.toLowerCase()}</span>
                    {extra !== null && <span className={extra > 0.5 ? "bad" : "good"}>{extra > 0.5 ? `+${fmt(extra, 1)} ${T.excess.toLowerCase()}` : "✓"}</span>}
                    {t.distance_m ? <span>{fmt(t.distance_m / 1000, 1)} km</span> : null}
                    {t.trip_s ? <span>{dur(t.trip_s)}</span> : null}
                  </span>
                  <svg className="ri-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                </button>
              </li>
            );
          }
          const r = it.r;
          const good = r.saving <= 0.5;
          return (
            <li key={"s" + r.id}>
              <button className="report-item" onClick={() => nav(`/hisobot/sim/${r.id}`)}>
                <span className="ri-top"><span className="badge b-sim">{A.filterSim}</span><span>{day(r.at)}</span></span>
                <span className="ri-title">{r.dep !== null ? clock(r.dep, false) + " " : ""}{r.from} → {r.to}</span>
                <span className="ri-nums">
                  <span><b>{fmt(r.energy, 0)}</b> {T.kwh}</span>
                  <span className="good"><b>{fmt(r.refEnergy, 0)}</b> {T.statRef.toLowerCase()}</span>
                  <span className={good ? "good" : "bad"}>{good ? "✓" : `${fmt(r.savingPct, 1)}%`}</span>
                  <span>{T.drivers[r.req.driver]?.title}</span>
                </span>
                <svg className="ri-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A saved simulation: calculated again (same setup and seed give the same trip) and shown as the simulator's report. */
function SimReportView({ id }: { id: string }) {
  const A = useAT();
  const data = useApp((s) => s.data);
  const r = useSimReports((s) => s.list.find((x) => x.id === id));
  const [res, setRes] = useState<SimResult | null>(() => resultCache.get(id) ?? null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (res || !r || !data) return;
    runSimulation(simRequest(data, r.req)).then((x) => { resultCache.set(id, x); setRes(x); }).catch((e) => setErr((e as Error).message));
  }, [res, r, data, id]);
  if (!r) return <div className="page"><BackLink /><p className="hint">{A.notFound}</p></div>;
  if (!res) return <div className="page"><BackLink /><p className="hint">{err ? A.failed(err) : A.calcReport}</p></div>;
  return <ReportPage res={res} top={<BackLink />} />;
}
