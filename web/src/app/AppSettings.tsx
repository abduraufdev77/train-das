/** The phone app's own settings, above the timetable admin: the server IP, the phone's place, battery saving. */
import { useEffect, useState } from "react";
import { api } from "./api";
import { useLive } from "./live";
import { call } from "./native";
import { useAT } from "./texts";
import "./app.css";

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

export default function AppSettings() {
  const A = useAT();
  const L = useLive();
  const [host, setHost] = useState(L.host);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [batteryOk, setBatteryOk] = useState<boolean | null>(null);
  useEffect(() => {
    const look = () => call<boolean>("battery.ok").then(setBatteryOk).catch(() => {});
    look();
    // after the system dialog, the page becomes visible again
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);

  const save = () => { const h = host.trim(); if (h !== L.host) L.set({ host: h }); return h; };
  const ping = async () => {
    const h = save();
    setBusy(true);
    try {
      await api.health(h);
      setCheck({ ok: true, text: A.serverOk });
      L.set({ online: true });
    } catch (e) {
      setCheck({ ok: false, text: `${A.serverBad} (${(e as Error).message})` });
      L.set({ online: false });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="card">
        <h2>{A.serverTitle}</h2>
        <label className="field">
          <span className="lbl">{A.serverIp}</span>
          <span className="field-row">
            <input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="192.168.43.20:8000"
              value={host} onChange={(e) => { setHost(e.target.value); setCheck(null); }} onBlur={save}
              onKeyDown={(e) => e.key === "Enter" && ping()} />
            <button className="chip" onClick={ping} disabled={busy || !host.trim()}>{busy ? A.checking : A.check}</button>
          </span>
        </label>
        {check ? <p className={`hint ${check.ok ? "good" : "bad"}`}>{check.text}</p>
          : L.host && L.online !== null ? <p className={`hint ${L.online ? "good" : "bad"}`}>{L.online ? A.serverOk : A.serverBad}</p> : null}
        <p className="hint">{A.serverHint}</p>
      </section>

      <section className="card">
        <h2>{A.phoneTitle}</h2>
        <label className="field">
          <span className="lbl">{A.phonePos}</span>
          <input type="number" min={0} max={200} step={1} defaultValue={L.phoneFromFrontM}
            onBlur={(e) => L.set({ phoneFromFrontM: Math.max(0, Number(e.target.value.replace(",", ".")) || 0) })} />
        </label>
        <p className="hint">{A.phonePosHint}</p>
        {/* Android only: iOS has no per-app battery saving to turn off */}
        {!IOS && <div className="field-line">
          <span className="lbl">{A.batteryLbl}</span>
          <span className={`punct ${batteryOk === false ? "late" : "ok"}`}>{batteryOk === false ? A.batteryOn : A.batteryOff}</span>
          {batteryOk === false && <button className="chip" onClick={() => call("battery.ask").catch(() => {})}>{A.batteryFix}</button>}
        </div>}
      </section>
    </>
  );
}
