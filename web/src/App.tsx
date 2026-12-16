import { lazy, Suspense, useEffect } from "react";
import { HashRouter, NavLink, Route, Routes } from "react-router-dom";
import { useApp } from "./store";
import SimulatorPage from "./pages/SimulatorPage";
import ReportPage from "./pages/ReportPage";
import SettingsPage from "./pages/SettingsPage";
import { useT } from "./lib/i18n";
import { IS_APP, SIM_PATH } from "./lib/env";
import { loadStatic } from "./lib/loadData";
import { TAB_ICONS } from "./lib/tabs";

// the phone app's own tabs (left out of the web build)
const LivePage = IS_APP ? lazy(() => import("./app/LivePage")) : null;
const ReportsPage = IS_APP ? lazy(() => import("./app/ReportsPage")) : null;
const AppRuntime = IS_APP ? lazy(() => import("./app/AppRuntime")) : null;
const AppTabs = IS_APP ? lazy(() => import("./app/AppTabs")) : null;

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
  { to: "/", label: "tabSim", icon: TAB_ICONS.sim },
  { to: "/hisobot", label: "tabReport", icon: TAB_ICONS.report },
  { to: "/sozlamalar", label: "tabSettings", icon: TAB_ICONS.settings },
] as const;

export default function App() {
  const { data, setData, result, simulate, simError, lang } = useApp();
  const T = useT();
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  usePlayback();
  useEffect(() => {
    loadStatic().then(setData).catch((e) => useApp.setState({ simStatus: "error", simError: e.message }));
  }, [setData]);
  useEffect(() => { if (data && !result) simulate(); }, [data, result, simulate]);

  return (
    <HashRouter>
      <div className="app">
        <main className="screen">
          {!data ? <div className="page empty"><p>{simError ? T.loadError(simError) : T.loading}</p></div> : (
            IS_APP && LivePage && ReportsPage ? (
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/" element={<LivePage />} />
                  <Route path={SIM_PATH} element={<SimulatorPage />} />
                  <Route path="/hisobot" element={<ReportsPage />} />
                  <Route path="/hisobot/:kind/:id" element={<ReportsPage />} />
                  <Route path="/sozlamalar" element={<SettingsPage />} />
                </Routes>
              </Suspense>
            ) : (
              <Routes>
                <Route path="/" element={<SimulatorPage />} />
                <Route path="/hisobot" element={<ReportPage />} />
                <Route path="/sozlamalar" element={<SettingsPage />} />
              </Routes>
            )
          )}
        </main>
        {IS_APP && AppTabs && AppRuntime ? (
          <Suspense fallback={null}><AppTabs /><AppRuntime /></Suspense>
        ) : (
          <nav className="tabbar" aria-label={T.sections}>
            {TABS.map((t) => (
              <NavLink key={t.to} to={t.to} end className={({ isActive }) => (isActive ? "on" : "")}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={t.icon} /></svg>
                <span>{T[t.label]}</span>
              </NavLink>
            ))}
          </nav>
        )}
      </div>
    </HashRouter>
  );
}
