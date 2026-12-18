import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, type RouteGeometry, type SessionSummary } from "../live/api";
import { COLORS } from "../live/colors";
import SessionsMap, { type TrainPin } from "../live/SessionsMap";
import "../live/live.css";

const DEFAULT_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8000";
const URL_KEY = "live.apiUrl"; // shared with the Live page
const POLL_MS = 2000;
const STALE_S = 30;
/** Session identity colours, assigned in this fixed order and kept per session (never re-coloured). */
const SESSION_COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];

const kmh = (mps: number) => (mps * 3.6).toFixed(0);
const km = (m: number) => (m / 1000).toFixed(1);
const clock = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const ago = (s: number) => (s < 60 ? `${Math.round(s)} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${(s / 3600).toFixed(1)} h ago`);

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(320);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Energy consumed so far by the RL sim and the real-speed (driver) sim, over trip time, with a hover readout. */
function EnergyMini({ hist }: { hist: SessionSummary["energy_history"] }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const H = 130, pad = { l: 36, r: 8, t: 8, b: 22 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const lastT = (a: [number, number][]) => a[a.length - 1]?.[0] ?? 0;
  const lastE = (a: [number, number][]) => a[a.length - 1]?.[1] ?? 0;
  const tmax = Math.max(60, lastT(hist.rl), lastT(hist.driver));
  const emax = Math.max(5, lastE(hist.rl), lastE(hist.driver)) * 1.05;
  const X = (t: number) => pad.l + (t / tmax) * iw;
  const Y = (e: number) => pad.t + ih - (e / emax) * ih;
  const d = (a: [number, number][]) => a.map(([t, e], i) => `${i ? "L" : "M"}${X(t).toFixed(1)} ${Y(e).toFixed(1)}`).join("");
  /** value of a series at time t (last point at or before t) */
  const at = (a: [number, number][], t: number) => {
    let v: number | null = null;
    for (const [ti, e] of a) { if (ti > t) break; v = e; }
    return v;
  };
  const ht = hover === null ? null : Math.max(0, Math.min(tmax, ((hover - pad.l) / iw) * tmax));
  const hr = ht === null ? null : at(hist.rl, ht), hd = ht === null ? null : at(hist.driver, ht);
  return (
    <div ref={ref} className="sess-chart">
      <svg width={W} height={H} role="img" aria-label="Energy consumed over trip time, RL sim and real-speed sim"
        onMouseMove={(e) => setHover(e.clientX - e.currentTarget.getBoundingClientRect().left)} onMouseLeave={() => setHover(null)}>
        {[0, emax / 2, emax].map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} className="grid" />
          <text x={pad.l - 5} y={Y(v) + 4} textAnchor="end" className="tick">{Math.round(v)}</text></g>)}
        {[0, tmax / 2, tmax].map((t, i) => <text key={i} x={X(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} className="tick">{Math.round(t / 60)} min</text>)}
        <path d={d(hist.driver)} stroke={COLORS.driver} className="series" />
        <path d={d(hist.rl)} stroke={COLORS.rl} className="series" />
        {ht !== null && (
          <g pointerEvents="none">
            <line x1={X(ht)} x2={X(ht)} y1={pad.t} y2={pad.t + ih} className="crosshair" />
            {hd !== null && <circle cx={X(ht)} cy={Y(hd)} r={4} fill={COLORS.driver} stroke="#fff" strokeWidth={2} />}
            {hr !== null && <circle cx={X(ht)} cy={Y(hr)} r={4} fill={COLORS.rl} stroke="#fff" strokeWidth={2} />}
          </g>
        )}
      </svg>
      {ht !== null && (
        <div className="sess-tip" style={{ left: Math.min(W - 150, Math.max(0, X(ht) + 8)) }}>
          <b>{clock(ht)}</b>
          <span><i style={{ background: COLORS.rl }} />RL {hr?.toFixed(1) ?? "–"} kWh</span>
          <span><i style={{ background: COLORS.driver }} />Real {hd?.toFixed(1) ?? "–"} kWh</span>
        </div>
      )}
    </div>
  );
}

function SessionCard({ s, color, selected, onSelect }: { s: SessionSummary; color: string; selected: boolean; onSelect: () => void }) {
  const c = s.current;
  const stale = s.last_seen_s > STALE_S;
  const diff = s.driver.energy_kwh - s.rl.energy_kwh;
  const pct = s.driver.energy_kwh > 0 ? (diff / s.driver.energy_kwh) * 100 : 0;
  const over = c && c.recommended_speed_mps !== null && c.speed_mps > c.recommended_speed_mps + 0.5;
  const progress = c ? Math.min(1, c.distance_m / s.route_length_m) : 0;
  return (
    <article className={`card sess-card${selected ? " on" : ""}`} onClick={onSelect}>
      <header className="sess-card-head">
        <span className="sess-swatch" style={{ background: color }} />
        <div className="sess-title">
          <b>{s.label}</b>
          <span className="muted small">{s.trip} · {s.session_id}</span>
        </div>
        <span className={`live-pill ${stale ? "off" : "ok"}`} title={`${s.predictions} calls`}>
          {c ? (stale ? `no data ${ago(s.last_seen_s)}` : "live") : "waiting for data"}
        </span>
      </header>

      <div className="sess-pair">
        <div>
          <span className="lbl">Current speed</span>
          <div className="sess-big">{c ? kmh(c.speed_mps) : "–"}<small> km/h</small></div>
        </div>
        <div>
          <span className="lbl">Recommended</span>
          <div className="sess-big" style={{ color: COLORS.rl }}>
            {!c ? "–" : c.coast ? "coast" : kmh(c.recommended_speed_mps!)}{c && !c.coast && <small> km/h</small>}
          </div>
        </div>
      </div>
      {c && (
        <p className={`small ${over ? "warn" : "muted"}`}>
          Limit {kmh(c.speed_limit_mps)} km/h{over ? " · driving faster than recommended" : ""}
        </p>
      )}

      <div className="sess-pair">
        <div>
          <span className="lbl"><i className="sess-key" style={{ background: COLORS.rl }} />RL energy</span>
          <div className="sess-mid">{s.rl.energy_kwh.toFixed(1)}<small> kWh</small></div>
        </div>
        <div>
          <span className="lbl"><i className="sess-key" style={{ background: COLORS.driver }} />Real energy</span>
          <div className="sess-mid">{s.driver.energy_kwh.toFixed(1)}<small> kWh</small></div>
        </div>
      </div>
      {s.driver.energy_kwh > 0 && (
        <p className="small">RL uses <b>{Math.abs(diff).toFixed(1)} kWh ({Math.abs(pct).toFixed(0)} %) {diff >= 0 ? "less" : "more"}</b> so far.</p>
      )}
      <EnergyMini hist={s.energy_history} />

      <div className="sess-progress" aria-label={`Route progress ${Math.round(progress * 100)} %`}>
        <div style={{ width: `${progress * 100}%`, background: color }} />
      </div>
      <p className="muted small">
        {c ? `${km(c.distance_m)} / ${km(s.route_length_m)} km · trip time ${clock(c.time_s)}` : `route ${km(s.route_length_m)} km`}
        {s.rl.arrived ? " · RL sim arrived" : ""}
      </p>
    </article>
  );
}

/** Every session running on the inference server: speeds, energy and one map with all trains. */
export default function SessionsPage() {
  const [url, setUrl] = useState(() => localStorage.getItem(URL_KEY) ?? DEFAULT_URL);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [routes, setRoutes] = useState<Record<string, RouteGeometry>>({});
  const colorOf = useRef(new Map<string, string>());

  useEffect(() => { localStorage.setItem(URL_KEY, url); }, [url]);

  useEffect(() => {
    let live = true, timer = 0;
    const poll = async () => {
      try {
        const list = await api.sessions(url);
        if (!live) return;
        setSessions(list);
        setError(null);
        setUpdated(Date.now());
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      if (live) timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [url]);

  // stable colour per session: a new session takes the first slot no running session uses
  for (const s of sessions) {
    if (colorOf.current.has(s.session_id)) continue;
    const used = new Set(sessions.map((x) => colorOf.current.get(x.session_id)).filter(Boolean));
    colorOf.current.set(s.session_id, SESSION_COLORS.find((c) => !used.has(c)) ?? "#66756f");
  }
  const color = (id: string) => colorOf.current.get(id) ?? "#66756f";

  // route geometry: fetched once per session
  const ids = sessions.map((s) => s.session_id).join(",");
  useEffect(() => {
    for (const id of ids ? ids.split(",") : []) {
      if (routes[id]) continue;
      api.sessionRoute(url, id).then((g) => setRoutes((r) => ({ ...r, [id]: g }))).catch(() => null);
    }
  }, [ids, url, routes]);
  // draw each distinct route once (all sessions on the same line share it)
  const distinctRoutes = useMemo(() => {
    const seen = new Map<string, RouteGeometry>();
    for (const s of sessions) {
      const g = routes[s.session_id];
      if (!g) continue;
      const a = g.line[0], b = g.line[g.line.length - 1];
      const key = [a.lon, a.lat, b.lon, b.lat].map((v) => v.toFixed(4)).sort().join(",");
      if (!seen.has(key)) seen.set(key, g);
    }
    return [...seen.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, routes]);

  const pins: TrainPin[] = sessions.map((s) => ({
    id: s.session_id, label: s.label, color: color(s.session_id),
    lonlat: s.current?.lonlat ?? null, stale: s.last_seen_s > STALE_S,
  }));
  const pick = useCallback((id: string) => {
    setSelected(id);
    document.getElementById(`sess-${id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);

  const totals = sessions.reduce((t, s) => ({ rl: t.rl + s.rl.energy_kwh, d: t.d + s.driver.energy_kwh }), { rl: 0, d: 0 });

  return (
    <div className="sess">
      <div className="sess-map-wrap">
        <SessionsMap routes={distinctRoutes} pins={pins} onPick={pick} />
        <div className="live-legend">
          {sessions.length === 0 && <span>No trains connected</span>}
          {sessions.map((s) => (
            <button key={s.session_id} className="sess-legend-item" onClick={() => pick(s.session_id)}>
              <i style={{ background: color(s.session_id) }} />{s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="sess-side">
        <header className="live-head">
          <div>
            <span className="lbl">Sessions</span>
            <h1>{sessions.length} connected {sessions.length === 1 ? "train" : "trains"}</h1>
          </div>
          <span className={`live-pill ${error ? "off" : updated ? "ok" : ""}`}>{error ? "server offline" : updated ? "live" : "…"}</span>
        </header>
        <details className="sess-url">
          <summary className="muted small">Server: {url}</summary>
          <input className="live-input" value={url} onChange={(e) => setUrl(e.target.value.trim())} spellCheck={false} aria-label="Server URL" />
        </details>
        {error && <p className="bad small">✗ {error}</p>}
        {sessions.length > 1 && (
          <p className="small">
            All trains together: RL <b>{totals.rl.toFixed(1)} kWh</b>, real <b>{totals.d.toFixed(1)} kWh</b>
            {totals.d > 0 ? ` (${(((totals.d - totals.rl) / totals.d) * 100).toFixed(0)} % ${totals.d >= totals.rl ? "less" : "more"} with RL)` : ""}.
          </p>
        )}
        {!error && sessions.length === 0 && (
          <p className="muted">No sessions are running. Start one from the Live page (or POST /session); it shows up here within a few seconds.</p>
        )}
        <div className="sess-list">
          {sessions.map((s) => (
            <div key={s.session_id} id={`sess-${s.session_id}`}>
              <SessionCard s={s} color={color(s.session_id)} selected={selected === s.session_id}
                onSelect={() => setSelected(s.session_id === selected ? null : s.session_id)} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
