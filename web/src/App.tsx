import { useEffect } from "react";
import { HashRouter, NavLink, Route, Routes } from "react-router-dom";
import { useApp } from "./store";
import SimulatorPage from "./pages/SimulatorPage";
import ReportPage from "./pages/ReportPage";
import SettingsPage from "./pages/SettingsPage";
import { useT } from "./lib/i18n";

const base = import.meta.env.BASE_URL + "data/";
const load = (f: string) => fetch(base + f).then((r) => { if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.json(); });

/** Advances the playback clock; runs app-wide so the trip keeps moving while other tabs are open. */
function usePlayback() {
  useEffect(() => {
    let raf = 0, last = 0;
    const loop = (ts: number) => {
      const dt = last ? Math.min(1, (ts - last) / 1000) : 0; // tolerate throttled background frames
      last = ts;
      const s = useApp.getState();
      if (s.playing && s.result) {
        const end = s.result.log[s.result.log.length - 1].t;
        const t = Math.min(end, s.t + dt * s.rate);
        s.setT(t);
        if (t >= end) s.setPlaying(false);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
}

const TABS = [
  { to: "/", label: "tabSim", icon: "M4 15l8-11 8 11M7 20h10M12 4v16" },
  { to: "/hisobot", label: "tabReport", icon: "M5 20V10M12 20V4M19 20v-7" },
  { to: "/sozlamalar", label: "tabSettings", icon: "M4 7h10M18 7h2M4 17h4M12 17h8M14 4v6M8 14v6" },
] as const;

export default function App() {
  const { data, setData, result, simulate, simError, lang } = useApp();
  const T = useT();
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  usePlayback();
  useEffect(() => {
    Promise.all([load("route.json"), load("route.geojson"), load("rolling_stock.json"), load("timetable_default.json"),
      load("rl_plan.json").catch(() => null)])
      .then(([route, geo, stock, defaults, rl]) => setData({ route, geo, stock, defaults, rl }))
      .catch((e) => useApp.setState({ simStatus: "error", simError: e.message }));
  }, [setData]);
  useEffect(() => { if (data && !result) simulate(); }, [data, result, simulate]);

  return (
    <HashRouter>
      <div className="app">
        <main className="screen">
          {!data ? <div className="page empty"><p>{simError ? T.loadError(simError) : T.loading}</p></div> : (
            <Routes>
              <Route path="/" element={<SimulatorPage />} />
              <Route path="/hisobot" element={<ReportPage />} />
              <Route path="/sozlamalar" element={<SettingsPage />} />
            </Routes>
          )}
        </main>
        <nav className="tabbar" aria-label={T.sections}>
          {TABS.map((t) => (
            <NavLink key={t.to} to={t.to} end className={({ isActive }) => (isActive ? "on" : "")}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={t.icon} /></svg>
              <span>{T[t.label]}</span>
            </NavLink>
          ))}
        </nav>
      </div>
    </HashRouter>
  );
}
