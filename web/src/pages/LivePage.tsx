import { useEffect, useMemo, useState } from "react";
import { api, type RouteFiles, type RouteGeometry, type SessionInfo, type SimOutput } from "../live/api";
import { checkFile, type FileCheck, type FileKind } from "../live/validate";
import { useLiveFeed, type FeedEntry } from "../live/useLiveFeed";
import LiveMap from "../live/LiveMap";
import { COLORS } from "../live/colors";
import { EnergyChart, SpeedChart } from "../live/LiveCharts";
import "../live/live.css";

const DEFAULT_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8000";
const URL_KEY = "live.apiUrl";
const LABEL_KEY = "live.label";
const FILES: { kind: FileKind; label: string; hint: string; accept: string }[] = [
  { kind: "nodes", label: "Nodes file", hint: "NeTrainSim -n", accept: ".dat,.txt" },
  { kind: "links", label: "Links file", hint: "NeTrainSim -l", accept: ".dat,.txt" },
  { kind: "trains", label: "Trains file", hint: "NeTrainSim -t", accept: ".dat,.txt" },
  { kind: "geo", label: "Node lon/lat table", hint: "CSV lon,lat (node_id optional) or GeoJSON line", accept: ".csv,.tsv,.txt,.json,.geojson" },
];

const kmh = (mps: number) => (mps * 3.6).toFixed(0);
const km = (m: number) => (m / 1000).toFixed(2);
const clock = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const cmdText = (c: SimOutput["command"]) => ("coast" in c ? "coast" : `${(c.target_frac * 100).toFixed(1)} % of limit`);

function downloadCsv(feed: FeedEntry[]) {
  const head = ["time_s", "lon", "lat", "gps_offset_m", "distance_m", "speed_kmh", "limit_kmh", "rl_output", "rl_command",
    "rl_pos_m", "rl_speed_kmh", "rl_energy_kwh", "driver_ratio", "driver_command", "driver_pos_m", "driver_speed_kmh", "driver_energy_kwh"];
  const rows = feed.map(({ fix, speed_mps, res }) => [res.time_s.toFixed(0), fix.lon, fix.lat, res.gps_offset_m.toFixed(1),
    res.distance_m.toFixed(1), kmh(speed_mps), kmh(res.speed_limit_mps), res.rl.output.toFixed(4), cmdText(res.rl.command),
    res.rl.state?.position_m.toFixed(1), res.rl.state ? kmh(res.rl.state.speed_mps) : "", res.rl.state?.energy_consumed_kwh_cum.toFixed(2),
    res.driver.ratio.toFixed(4), cmdText(res.driver.command), res.driver.state?.position_m.toFixed(1),
    res.driver.state ? kmh(res.driver.state.speed_mps) : "", res.driver.state?.energy_consumed_kwh_cum.toFixed(2)].join(","));
  const blob = new Blob([[head.join(","), ...rows].join("\n")], { type: "text/csv" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `live_feed_${Date.now()}.csv` });
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function LivePage() {
  const [url, setUrl] = useState(() => localStorage.getItem(URL_KEY) ?? DEFAULT_URL);
  const [online, setOnline] = useState<boolean | null>(null);
  const [files, setFiles] = useState<Partial<RouteFiles>>({});
  const [checks, setChecks] = useState<Partial<Record<FileKind, FileCheck>>>({});
  const [trip, setTrip] = useState<"forward" | "return">("forward");
  const [label, setLabel] = useState(() => localStorage.getItem(LABEL_KEY) ?? "");
  const [route, setRoute] = useState<RouteGeometry | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rate, setRate] = useState(10);
  const [follow, setFollow] = useState(true);
  const { feed, tracks, here, status, start, stop, finish } = useLiveFeed(url, session?.session_id ?? null);
  const last = feed[feed.length - 1];

  useEffect(() => { localStorage.setItem(URL_KEY, url); }, [url]);
  useEffect(() => { localStorage.setItem(LABEL_KEY, label); }, [label]);
  useEffect(() => {
    let live = true;
    const ping = () => api.health(url).then(() => live && setOnline(true)).catch(() => live && setOnline(false));
    ping();
    const id = setInterval(ping, 10_000);
    return () => { live = false; clearInterval(id); };
  }, [url]);

  const allOk = FILES.every((f) => checks[f.kind]?.ok);
  // as soon as all four files pass the local checks, let the server check them together and draw the route
  useEffect(() => {
    if (!allOk) { setRoute(null); setRouteError(null); return; }
    let live = true;
    setBusy("Checking the files on the server…");
    api.previewRoute(url, files as RouteFiles)
      .then((g) => { if (live) { setRoute(g); setRouteError(null); } })
      .catch((e) => { if (live) { setRoute(null); setRouteError(e.message); } })
      .finally(() => live && setBusy(null));
    return () => { live = false; };
  }, [allOk, files, url]);

  const pick = async (kind: FileKind, file: File | undefined) => {
    setSession(null);
    stop();
    setFiles((f) => ({ ...f, [kind]: file }));
    setChecks((c) => ({ ...c, [kind]: undefined }));
    if (file) {
      const res = await checkFile(kind, file);
      setChecks((c) => ({ ...c, [kind]: res }));
    }
  };

  const startSession = async () => {
    stop();
    setBusy("Starting the simulators…");
    try {
      // restarting: stop this page's old session first (other trains' sessions keep running)
      if (session) await api.stopSession(url, session.session_id).catch(() => null);
      const s = await api.startSession(url, files as RouteFiles, trip, label);
      setSession(s);
      setRoute(s.route);
    } catch (e) {
      setRouteError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const stopSession = async () => {
    stop();
    if (session) await api.stopSession(url, session.session_id).catch(() => null);
    setSession(null);
  };

  // latest simulated second of each train (the RL sim keeps going after the real train arrives)
  const rlNow = tracks.rl[tracks.rl.length - 1], drNow = tracks.driver[tracks.driver.length - 1];
  const energy = useMemo(() => (rlNow && drNow ? { r: rlNow.energy_kwh, d: drNow.energy_kwh, diff: drNow.energy_kwh - rlNow.energy_kwh } : null),
    [rlNow, drNow]);

  return (
    <div className="live">
      <div className="live-side">
        <header className="live-head">
          <div>
            <span className="lbl">Live</span>
            <h1>Inference server client</h1>
          </div>
          <span className={`live-pill ${online ? "ok" : online === false ? "off" : ""}`}>
            {online ? "server online" : online === false ? "server offline" : "…"}
          </span>
        </header>

        <section className="card live-card">
          <label className="lbl" htmlFor="api-url">Server URL</label>
          <input id="api-url" className="live-input" value={url} onChange={(e) => setUrl(e.target.value.trim())} spellCheck={false} />
          {FILES.map((f) => {
            const c = checks[f.kind];
            return (
              <div key={f.kind} className="live-file">
                <label className="lbl" htmlFor={`file-${f.kind}`}>{f.label} <span className="muted">({f.hint})</span></label>
                <input id={`file-${f.kind}`} type="file" accept={f.accept} onChange={(e) => pick(f.kind, e.target.files?.[0])} />
                {c && <div className={c.ok ? "good small" : "bad small"}>{c.ok ? `✓ ${c.summary}` : `✗ ${c.errors.join("; ")}`}</div>}
                {c?.warnings.map((w) => <div key={w} className="warn small">! {w}</div>)}
              </div>
            );
          })}
          {route && !routeError && (
            <p className="good small">
              ✓ Route {km(route.route_length_m)} km, lon/lat track {route.length_difference_m >= 0 ? "+" : ""}
              {route.length_difference_m.toFixed(0)} m, {route.stations.length} stops, mapped by {route.mapping}
            </p>
          )}
          {routeError && <p className="bad small">✗ {routeError}</p>}
          <label className="lbl" htmlFor="train-label">Train name <span className="muted">(shown on the Sessions page)</span></label>
          <input id="train-label" className="live-input" value={label} maxLength={60} placeholder="e.g. 7012 Tashkent–Khodjikent"
            onChange={(e) => setLabel(e.target.value)} />
          <div className="live-row">
            <label className="lbl" htmlFor="trip">Trip</label>
            <select id="trip" value={trip} onChange={(e) => setTrip(e.target.value as "forward" | "return")}>
              <option value="forward">forward</option>
              <option value="return">return</option>
            </select>
            <button className="btn-primary" disabled={!route || !!busy || !online} onClick={startSession}>
              {session ? "Restart session" : "Start session"}
            </button>
            {session && <button className="chip danger" onClick={stopSession}>Stop</button>}
          </div>
          {busy && <p className="muted">{busy}</p>}
          {session && <p className="muted small">Session {session.label} ({session.session_id}): deadline {clock(session.deadline_s)}, train {session.train_length_m} m</p>}
        </section>

        <section className="card live-card">
          <span className="lbl">Position feed</span>
          <div className="live-row">
            <button className="btn-primary" disabled={!session || status.running} onClick={() => start("device", route)}>Device GPS</button>
            <button className="chip" disabled={!session || status.running || !route} onClick={() => start("test", route, rate)}>Test drive</button>
            <select aria-label="Test drive speed" value={rate} onChange={(e) => setRate(Number(e.target.value))}>
              {[1, 5, 10, 30].map((r) => <option key={r} value={r}>{r}× time</option>)}
            </select>
            {status.running && <button className="chip danger" onClick={stop}>Stop feed</button>}
            {session && feed.length > 0 && !status.finished && (
              <button className="chip" disabled={status.finishing} onClick={() => void finish()}
                title="The real train has arrived: the model drives its own simulated train to the end of the route">
                {status.finishing ? "Finishing RL trip…" : "Arrived: finish RL trip"}
              </button>
            )}
          </div>
          <p className="muted small">
            {status.running ? `Running (${status.source === "device" ? "device GPS" : "test drive"}). ` : ""}
            {status.sent} calls sent, {status.rejected} fixes rejected
            {status.lastLatencyMs !== null ? `, last answer in ${status.lastLatencyMs} ms` : ""}.
          </p>
          {status.lastProblem && <p className="warn small">Last rejected fix: {status.lastProblem}</p>}
          {status.error && <p className="bad small">✗ {status.error}</p>}
          {status.finished && (
            <p className={status.finished.arrived ? "good small" : "warn small"}>
              {status.finished.arrived ? "✓ RL sim arrived" : "RL sim stopped at 2 × deadline without arriving"} at {clock(status.finished.sim_time_s)}
              {session ? ` (deadline ${clock(session.deadline_s)})` : ""}.
            </p>
          )}
        </section>

        {last && (
          <section className="card live-card live-now">
            <div className="live-advice">
              <div>
                <span className="lbl">Model advises</span>
                <div className="live-big" style={{ color: COLORS.rl }}>
                  {last.res.rl.effective_target === 0 ? "coast" : `${kmh(last.res.rl.output * last.res.speed_limit_mps)}`}
                  {last.res.rl.effective_target > 0 && <small> km/h</small>}
                </div>
                <span className="muted small">output {last.res.rl.output.toFixed(3)} × limit</span>
              </div>
              <div>
                <span className="lbl">Real speed</span>
                <div className="live-big" style={{ color: COLORS.real }}>{kmh(last.speed_mps)}<small> km/h</small></div>
                <span className="muted small">limit {kmh(last.res.speed_limit_mps)} km/h, ratio {last.res.driver.ratio.toFixed(2)}</span>
              </div>
            </div>
            <dl className="live-facts">
              <dt>Trip time</dt><dd>{clock(last.res.time_s)}</dd>
              <dt>Position</dt><dd>{km(last.res.distance_m)} / {km(session?.route_length_m ?? route?.route_length_m ?? 0)} km</dd>
              <dt>GPS off track</dt><dd className={last.res.gps_offset_m > 30 ? "warn" : ""}>{last.res.gps_offset_m.toFixed(1)} m</dd>
            </dl>
            <table className="live-table">
              <thead><tr><th /><th style={{ color: COLORS.rl }}>RL sim</th><th style={{ color: COLORS.driver }}>Driver sim</th></tr></thead>
              <tbody>
                <tr><th>Command</th><td>{cmdText(last.res.rl.command)}</td><td>{cmdText(last.res.driver.command)}</td></tr>
                <tr><th>Sim time</th><td>{clock(rlNow?.t ?? 0)}</td><td>{clock(drNow?.t ?? 0)}</td></tr>
                <tr><th>Position</th><td>{km(rlNow?.position_m ?? 0)} km</td><td>{km(drNow?.position_m ?? 0)} km</td></tr>
                <tr><th>Speed</th><td>{kmh(rlNow?.speed_mps ?? 0)} km/h</td><td>{kmh(drNow?.speed_mps ?? 0)} km/h</td></tr>
                <tr><th>Energy</th><td>{energy?.r.toFixed(1)} kWh</td><td>{energy?.d.toFixed(1)} kWh</td></tr>
                <tr><th>Notch</th><td>{last.res.rl.state?.notch}</td><td>{last.res.driver.state?.notch}</td></tr>
                <tr><th>Arrived</th><td>{status.finished?.arrived || last.res.rl.state?.terminated ? "yes" : "no"}</td><td>{last.res.driver.state?.terminated ? "yes" : "no"}</td></tr>
              </tbody>
            </table>
            {energy && <p className="small">RL sim uses <b>{Math.abs(energy.diff).toFixed(1)} kWh {energy.diff >= 0 ? "less" : "more"}</b> than the driver sim so far.</p>}
          </section>
        )}
      </div>

      <div className="live-main">
        <div className="live-map-wrap">
          <LiveMap route={route} here={here ? [here.lon, here.lat] : null} real={last?.res.lonlat ?? null} rl={rlNow ? [rlNow.lon, rlNow.lat] : null}
            driver={drNow ? [drNow.lon, drNow.lat] : null} follow={follow && status.running} />
          <div className="live-legend">
            <span><i className="here" />Current position</span>
            <span><i style={{ background: COLORS.real }} />Real train (on track)</span>
            <span><i style={{ background: COLORS.rl }} />RL sim</span>
            <span><i style={{ background: COLORS.driver }} />Driver sim</span>
            <label><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow</label>
          </div>
        </div>
        {route && (
          <div className="live-charts">
            <SpeedChart route={route} feed={feed} tracks={tracks} />
            <EnergyChart tracks={tracks} />
            <div className="live-chart">
              <div className="live-chart-title">
                Latest responses <button className="chip ghost" disabled={!feed.length} onClick={() => downloadCsv(feed)}>Download CSV</button>
              </div>
              <div className="live-log">
                <table className="live-table">
                  <thead><tr><th>time</th><th>km</th><th>real km/h</th><th>output</th><th>RL cmd</th><th>RL kWh</th><th>driver cmd</th><th>driver kWh</th></tr></thead>
                  <tbody>
                    {feed.slice(-30).reverse().map((e) => (
                      <tr key={e.res.prediction_id}>
                        <td>{clock(e.res.time_s)}</td><td>{km(e.res.distance_m)}</td><td>{kmh(e.speed_mps)}</td>
                        <td>{e.res.rl.output.toFixed(3)}</td><td>{cmdText(e.res.rl.command)}</td>
                        <td>{e.res.rl.state?.energy_consumed_kwh_cum.toFixed(1)}</td><td>{cmdText(e.res.driver.command)}</td>
                        <td>{e.res.driver.state?.energy_consumed_kwh_cum.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
