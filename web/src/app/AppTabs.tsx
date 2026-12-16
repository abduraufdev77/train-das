/** The phone app's tab bar: Live · Simulator · Reports · Settings (the web app's bar, one tab more). */
import { NavLink } from "react-router-dom";
import { TAB_ICONS } from "../lib/tabs";
import { SIM_PATH } from "../lib/env";
import { useT } from "../lib/i18n";
import { useLive } from "./live";
import { useAT } from "./texts";

const LIVE_ICON = "M12 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.3 5.3a9.5 9.5 0 0 0 0 13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4";

export default function AppTabs() {
  const T = useT();
  const A = useAT();
  const running = useLive((s) => !!s.source);
  const tabs = [
    { to: "/", label: A.tabLive, icon: LIVE_ICON, end: true },
    { to: SIM_PATH, label: T.tabSim, icon: TAB_ICONS.sim, end: true },
    { to: "/hisobot", label: A.tabReports, icon: TAB_ICONS.report, end: false },
    { to: "/sozlamalar", label: T.tabSettings, icon: TAB_ICONS.settings, end: true },
  ];
  return (
    <nav className="tabbar" aria-label={T.sections}>
      {tabs.map((t, i) => (
        <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => (isActive ? "on" : "")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={t.icon} /></svg>
          <span>{t.label}{i === 0 && running && <i className="tab-dot" aria-hidden="true" />}</span>
        </NavLink>
      ))}
    </nav>
  );
}
