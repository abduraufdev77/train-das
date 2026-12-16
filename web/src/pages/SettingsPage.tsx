import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { IS_APP } from "../lib/env";
import { useApp } from "../store";
import { legMinimums } from "../engine/sim";
import { clock, mmss, toSec } from "../lib/format";
import { LANGS, useT } from "../lib/i18n";
import type { Direction, Run, Timetable } from "../engine/types";

type Tab = "timetable" | "dwell";

/** the phone app's own settings (server IP, phone), above the timetable */
const AppSettings = IS_APP ? lazy(() => import("../app/AppSettings")) : null;

export default function SettingsPage() {
  const { timetable, data, setTimetable, resetTimetable, simulate, trip, lang, setLang } = useApp();
  const T = useT();
  const [tab, setTab] = useState<Tab>("timetable");
  const [dir, setDir] = useState<Direction>("up");
  const [saved, setSaved] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const stations = useMemo(() => {
    const s = [...(timetable?.stations ?? [])].sort((a, b) => a.km - b.km);
    return dir === "down" ? s.reverse() : s;
  }, [timetable, dir]);
  const runs = useMemo(() => (timetable?.runs ?? []).filter((r) => r.direction === dir)
    .sort((a, b) => (Object.values(a.times)[0] ?? "").localeCompare(Object.values(b.times)[0] ?? "")), [timetable, dir]);

  // physical check of every leg: is the scheduled running time >= the technical minimum?
  const issues = useMemo(() => {
    const out: Record<string, Record<string, string>> = {};
    if (!timetable || !data) return out;
    for (const run of runs) {
      const bad: Record<string, string> = {};
      const st = stations.filter((s) => run.times[s.id]);
      st.forEach((s, i) => { if (i && toSec(run.times[s.id]) <= toSec(run.times[st[i - 1].id])) bad[s.id] = T.errOrder; });
      if (st.length >= 2 && !Object.keys(bad).length) {
        try {
          const stockId = run.service === "express" ? "EMU_REGEN" : "ER9E";
          for (const l of legMinimums({ route: data.route, stock: data.stock[stockId], stations: timetable.stations, run, passengers: 500, season: "autumn" })) {
            if (l.schedRun < l.minRun) bad[l.to] = T.errMin(mmss(l.schedRun), mmss(l.minRun));
          }
        } catch { /* incomplete run while editing */ }
      }
      out[run.id] = bad;
    }
    return out;
  }, [runs, stations, timetable, data, T]);

  if (!timetable) return <div className="page"><p>{T.loading}</p></div>;

  const commit = (tt: Timetable, msg = T.saved) => { setTimetable(tt); setSaved(msg); window.setTimeout(() => setSaved(null), 1800); };
  const editTime = (run: Run, sid: string, v: string) => {
    const runs2 = timetable.runs.map((r) => {
      if (r.id !== run.id) return r;
      const times = { ...r.times };
      if (v) times[sid] = v; else delete times[sid];
      return { ...r, times };
    });
    commit({ ...timetable, runs: runs2 });
  };
  const addRun = () => {
    const base = runs[runs.length - 1];
    if (!base) return;
    const times = Object.fromEntries(Object.entries(base.times).map(([k, v]) => [k, clock(toSec(v) + 3600, false)]));
    const dep = Object.values(times)[0].replace(":", "");
    commit({ ...timetable, runs: [...timetable.runs, { id: `${dir}_${dep}_${Date.now() % 1000}`, direction: dir, service: base.service, times }] }, T.runAdded);
  };
  const delRun = (run: Run) => {
    if (!window.confirm(T.deleteConfirm(Object.values(run.times)[0]))) return;
    commit({ ...timetable, runs: timetable.runs.filter((r) => r.id !== run.id) }, T.runDeleted);
  };
  const editDwell = (sid: string, v: number) =>
    commit({ ...timetable, stations: timetable.stations.map((s) => (s.id === sid ? { ...s, dwell_s: Math.max(0, Math.round(v)) } : s)) });
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(timetable, null, 1)], { type: "application/json" }));
    a.download = "jadval.json";
    a.click();
  };
  const upload = async (f: File) => {
    try {
      const tt = JSON.parse(await f.text()) as Timetable;
      if (!Array.isArray(tt.runs) || !Array.isArray(tt.stations)) throw new Error();
      commit(tt, T.ttLoaded);
    } catch { window.alert(T.badFile); }
  };
  const terminals = new Set([stations[0]?.id, stations[stations.length - 1]?.id]);

  return (
    <div className="page settings">
      <header className="page-head">
        <div className="lang-row">
          <span className="lbl" lang="uz">Til · <span lang="en">Language</span></span>
          <div className="seg lang">
            {LANGS.map((l) => <button key={l.id} className={lang === l.id ? "on" : ""} onClick={() => setLang(l.id)} lang={l.id}>{l.label}</button>)}
          </div>
        </div>
        <span className="eyebrow">{T.admin}</span>
        <h1>{T.settingsTitle}</h1>
        <p className="meta">{T.settingsMeta}</p>
      </header>

      {AppSettings && <Suspense fallback={null}><AppSettings /></Suspense>}

      <div className="seg tabs">
        <button className={tab === "timetable" ? "on" : ""} onClick={() => setTab("timetable")}>{T.tabTimetable}</button>
        <button className={tab === "dwell" ? "on" : ""} onClick={() => setTab("dwell")}>{T.tabDwell}</button>
      </div>

      {tab === "timetable" && (
        <section className="card">
          <div className="tt-toolbar">
            <div className="seg">
              <button className={dir === "up" ? "on" : ""} onClick={() => setDir("up")}>{T.dirUp}</button>
              <button className={dir === "down" ? "on" : ""} onClick={() => setDir("down")}>{T.dirDown}</button>
            </div>
            <button className="chip" onClick={addRun}>{T.addRun}</button>
          </div>
          <p className="hint">{T.ttHint}</p>
          <div className="tt-scroll">
            <table className="tt">
              <thead>
                <tr>
                  <th className="sticky">{T.station}</th>
                  {runs.map((r) => (
                    <th key={r.id}>
                      <div className="tt-run">
                        <span>{Object.values(r.times)[0]}{r.service === "express" && <em>{T.express.toLowerCase()}</em>}</span>
                        <button className="btn-icon sm" onClick={() => delRun(r)} aria-label={T.deleteRunAria}>✕</button>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stations.map((s) => (
                  <tr key={s.id}>
                    <th className="sticky"><span className="st-name">{s.name}</span><small>{s.kind === "halt" ? T.haltShort : T.stationKind} · km {s.km.toFixed(1)}</small></th>
                    {runs.map((r) => {
                      const err = issues[r.id]?.[s.id];
                      return (
                        <td key={r.id} className={err ? "err" : ""} title={err}>
                          <input type="time" value={r.times[s.id] ?? ""} aria-label={T.cellAria(s.name, Object.values(r.times)[0])}
                            onChange={(e) => editTime(r, s.id, e.target.value)} />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(() => {
            const list = runs.flatMap((r) => Object.entries(issues[r.id] ?? {}).map(([sid, msg]) => ({ r, sid, msg })));
            if (!list.length) return <p className="tt-ok">{T.allFeasible}</p>;
            const nm = Object.fromEntries(timetable.stations.map((s) => [s.id, s.name]));
            return (
              <ul className="tt-issues">
                {list.map(({ r, sid, msg }) => <li key={r.id + sid}><b>{T.issueRun(Object.values(r.times)[0], nm[sid])}</b> {msg}</li>)}
              </ul>
            );
          })()}
        </section>
      )}

      {tab === "dwell" && (
        <section className="card">
          <p className="hint">{T.dwellHint}</p>
          <ul className="dwell">
            {stations.map((s) => (
              <li key={s.id}>
                <span><b>{s.name}</b><small>{s.kind === "halt" ? T.haltKind : T.stationKindCap} · km {s.km.toFixed(1)}</small></span>
                {terminals.has(s.id) ? <span className="muted">{T.terminal}</span> : (
                  <label className="num">
                    <input type="number" min={0} max={900} step={5} value={s.dwell_s} onChange={(e) => editDwell(s.id, +e.target.value)} />
                    <span>{T.seconds}</span>
                  </label>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="settings-actions">
        <button className="btn-primary" onClick={() => simulate().then(() => setSaved(T.resimDone))}>{T.resim(trip.runId)}</button>
        <button className="chip" onClick={download}>{T.exportJson}</button>
        <button className="chip" onClick={() => fileRef.current?.click()}>{T.importJson}</button>
        <input ref={fileRef} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        <button className="chip danger" onClick={() => window.confirm(T.resetConfirm) && resetTimetable()}>{T.reset}</button>
      </div>
      {saved && <div className="saved" role="status">{saved}</div>}
    </div>
  );
}
