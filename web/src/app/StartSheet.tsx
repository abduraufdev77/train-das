/** Setting up a live trip, in the simulator's trip sheet style: real trip or the server's virtual train. */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Sheet from "../components/Sheet";
import { useApp } from "../store";
import { runLabel } from "../lib/format";
import { useT } from "../lib/i18n";
import type { Direction } from "../engine/types";
import { startReal, startVirtual, useLive } from "./live";
import { call } from "./native";
import { useAT } from "./texts";

export default function StartSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const T = useT();
  const A = useAT();
  const timetable = useApp((s) => s.timetable);
  const L = useLive();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [batteryOk, setBatteryOk] = useState(true);
  useEffect(() => {
    if (!open) return;
    setErr(null);
    call<boolean>("battery.ok").then(setBatteryOk).catch(() => {});
  }, [open]);
  if (!timetable) return null;

  const runs = timetable.runs.filter((r) => !L.direction || r.direction === L.direction)
    .sort((a, b) => (a.direction === b.direction ? Object.values(a.times)[0].localeCompare(Object.values(b.times)[0]) : a.direction === "up" ? -1 : 1));
  const stations = [...timetable.stations].sort((a, b) => a.km - b.km);
  const vStations = (L.vDir === "up" ? stations.slice(0, -1) : stations.slice(1).reverse());
  const server = !L.host ? { cls: "late", txt: A.serverNone } : L.online ? { cls: "ok", txt: A.serverOk } : { cls: "late", txt: A.serverBad };

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (L.kind === "real") await startReal();
      else await startVirtual();
      onClose();
    } catch (e) {
      const m = (e as Error).message;
      setErr(m === "perms" ? A.perms : m === "norecorder" ? A.noRecorder : A.failed(m));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title={A.newTrip}
      footer={<>
        {err && <p className="hint bad sheet-err">{err}</p>}
        <button className="btn-primary wide" onClick={start} disabled={busy || !L.host}>{busy ? A.starting : A.startTrip}</button>
      </>}>
      <div className="server-line">
        <span className="lbl">Server</span>
        <span className="server-host">{L.host || "—"}</span>
        <span className={`punct ${server.cls}`}>{server.txt}</span>
        {!L.online && <Link className="chip ghost" to="/sozlamalar" onClick={onClose}>{A.toSettings}</Link>}
      </div>

      <fieldset className="pick">
        <legend>{A.kindLegend}</legend>
        <div className="seg">
          <button className={L.kind === "real" ? "on" : ""} onClick={() => L.set({ kind: "real" })}>{A.kindReal}</button>
          <button className={L.kind === "virtual" ? "on" : ""} onClick={() => L.set({ kind: "virtual" })}>{A.kindVirtual}</button>
        </div>
        <p className="hint">{L.kind === "real" ? A.kindRealHint : A.kindVirtualHint}</p>
      </fieldset>

      {L.kind === "real" ? (
        <>
          <fieldset className="pick">
            <legend>{A.adviceLegend}</legend>
            <div className="seg">
              <button className={L.advice ? "on" : ""} onClick={() => L.set({ advice: true })}>{A.adviceOn}</button>
              <button className={!L.advice ? "on" : ""} onClick={() => L.set({ advice: false })}>{A.adviceOff}</button>
            </div>
          </fieldset>
          <fieldset className="pick">
            <legend>{T.direction}</legend>
            <div className="seg">
              {([null, "up", "down"] as (Direction | null)[]).map((d) => (
                <button key={String(d)} className={L.direction === d ? "on" : ""} onClick={() => L.set({ direction: d, run: null })}>
                  {d === null ? A.auto : d === "up" ? T.dirUp : T.dirDown}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="pick">
            <legend>{T.runLegend}</legend>
            <div className="runs">
              <button className={`run${!L.run ? " on" : ""}`} onClick={() => L.set({ run: null })}>
                <span className="run-time">{A.auto}</span>
                <span className="run-sub">{A.runAutoSub}</span>
              </button>
              {runs.map((r) => {
                const l = runLabel(r, timetable);
                return (
                  <button key={r.id} className={`run${L.run === r.id ? " on" : ""}`} onClick={() => L.set({ run: r.id, direction: r.direction })}>
                    <span className="run-time">{l.dep} → {l.arr}</span>
                    <span className="run-sub">{r.direction === "up" ? "→ " : "← "}{r.service === "express" ? T.express : T.regular} · {T.stopsAt(l.stops)}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
          {!batteryOk && (
            <div className="warn-box">
              <span>{A.battery}</span>
              <button className="chip" onClick={() => call("battery.ask").catch(() => {})}>{A.batteryFix}</button>
            </div>
          )}
        </>
      ) : (
        <>
          <fieldset className="pick">
            <legend>{T.direction}</legend>
            <div className="seg">
              {(["up", "down"] as Direction[]).map((d) => (
                <button key={d} className={L.vDir === d ? "on" : ""}
                  onClick={() => L.set({ vDir: d, vStation: d === "up" ? stations[0].id : stations[stations.length - 1].id })}>
                  {d === "up" ? T.dirUp : T.dirDown}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="pick">
            <legend>{A.startStation}</legend>
            <div className="runs">
              {vStations.map((st) => (
                <button key={st.id} className={`run${L.vStation === st.id ? " on" : ""}`} onClick={() => L.set({ vStation: st.id })}>
                  <span className="run-name">{st.name}</span>
                  <span className="run-sub">km {st.km.toFixed(1)}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="pick">
            <legend>{A.speedUp}</legend>
            <div className="seg">
              {[1, 5, 10, 20].map((x) => (
                <button key={x} className={L.vSpeed === x ? "on" : ""} onClick={() => L.set({ vSpeed: x })}>{x}×</button>
              ))}
            </div>
          </fieldset>
        </>
      )}
    </Sheet>
  );
}
