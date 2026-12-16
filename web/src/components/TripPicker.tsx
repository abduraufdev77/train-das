import { useState } from "react";
import { useApp } from "../store";
import { runLabel } from "../lib/format";
import { useT } from "../lib/i18n";
import type { Advisor, Direction, DriverKind, Season } from "../engine/types";
import Sheet from "./Sheet";

/** Explicit, step-by-step trip setup: direction → departure → driver style → train & conditions. */
export default function TripPicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { timetable, trip, setTrip, simulate, simStatus, data } = useApp();
  const T = useT();
  const current = timetable?.runs.find((r) => r.id === trip.runId);
  const [dir, setDir] = useState<Direction>(current?.direction ?? "up");
  if (!timetable) return null;
  const runs = timetable.runs.filter((r) => r.direction === dir).sort((a, b) => Object.values(a.times)[0].localeCompare(Object.values(b.times)[0]));
  const start = async () => { await simulate(); onClose(); };
  // "on time" re-times the model's all-stops plan: regular services only
  const express = current?.service === "express";

  return (
    <Sheet open={open} onClose={onClose} title={T.tripSetup}
      footer={<button className="btn-primary wide" onClick={start} disabled={simStatus === "running"}>
        {simStatus === "running" ? T.calculating : T.runSim}</button>}>
      <fieldset className="pick">
        <legend>{T.direction}</legend>
        <div className="seg">
          {(["up", "down"] as Direction[]).map((d) => (
            <button key={d} className={dir === d ? "on" : ""} onClick={() => setDir(d)}>
              {d === "up" ? T.dirUp : T.dirDown}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="pick">
        <legend>{T.runLegend}</legend>
        <div className="runs">
          {runs.map((r) => {
            const l = runLabel(r, timetable);
            return (
              <button key={r.id} className={`run${trip.runId === r.id ? " on" : ""}`}
                onClick={() => setTrip({ runId: r.id, stockId: r.service === "express" ? "EMU_REGEN" : "ER9E" })}>
                <span className="run-time">{l.dep} → {l.arr}</span>
                <span className="run-sub">{r.service === "express" ? T.express : T.regular} · {T.stopsAt(l.stops)}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="pick">
        <legend>{T.advisorLegend}</legend>
        <div className="seg">
          {(["rl", "rl_ontime", "planner"] as Advisor[]).map((a) => (
            <button key={a} className={trip.advisor === a ? "on" : ""} disabled={(a !== "planner" && !data?.rl) || (a === "rl_ontime" && express)} onClick={() => setTrip({ advisor: a })}>
              {a === "rl" ? T.advisorRl : a === "rl_ontime" ? T.advisorRlOnTime : T.advisorPlanner}
            </button>
          ))}
        </div>
        <p className="hint">{T.advisorHint}{express ? ` ${T.onTimeRegularOnly}` : ""}</p>
      </fieldset>

      {trip.advisor !== "planner" && data?.rl?.driver_totals ? (
      <fieldset className="pick">
        <legend>{T.driverLegend}</legend>
        <p className="hint">{T.rtDriverHint}</p>
      </fieldset>
      ) : (
      <fieldset className="pick">
        <legend>{T.driverLegend}</legend>
        <div className="drivers">
          {(Object.keys(T.drivers) as DriverKind[]).map((k) => (
            <label key={k} className={`driver${trip.driver === k ? " on" : ""}`}>
              <input type="radio" name="driver" checked={trip.driver === k} onChange={() => setTrip({ driver: k })} />
              <span><b>{T.drivers[k].title}</b><small>{T.drivers[k].desc}</small></span>
            </label>
          ))}
        </div>
      </fieldset>
      )}

      <fieldset className="pick">
        <legend>{T.trainLegend}</legend>
        <div className="seg">
          {Object.keys(T.stock).map((k) => (
            <button key={k} className={trip.stockId === k ? "on" : ""} onClick={() => setTrip({ stockId: k })}>{T.stock[k]}</button>
          ))}
        </div>
        <label className="slider">
          <span>{T.passengers}: <b>{trip.passengers}</b></span>
          <input type="range" min={0} max={1300} step={50} value={trip.passengers} onChange={(e) => setTrip({ passengers: +e.target.value })} />
        </label>
        <div className="seg four">
          {(Object.keys(T.season) as Season[]).map((k) => (
            <button key={k} className={trip.season === k ? "on" : ""} onClick={() => setTrip({ season: k })}>{T.season[k]}</button>
          ))}
        </div>
        <p className="hint">{T.seasonHint}</p>
      </fieldset>
    </Sheet>
  );
}
