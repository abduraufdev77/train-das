import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ProfilePoint, SimResult } from "../engine/types";
import { fmt } from "../lib/format";
import { useT } from "../lib/i18n";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(320);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");

/** Speed on ONE inter-station leg: what the driver did vs what the system advised, under the speed limit. */
export function LegSpeedChart({ res, legIndex, sNow, height = 190, drv, step = 50 }:
  { res: SimResult; legIndex: number; sNow?: number; height?: number; drv?: number[]; step?: number }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const T = useT();
  const a = res.schedule[legIndex], b = res.schedule[legIndex + 1];
  const pts = useMemo(() => res.profile.filter((p) => p.s >= a.s - 1 && p.s <= b.s + 1), [res, a, b]);
  const L = Math.max(1, b.s - a.s);
  const vmax = Math.max(40, Math.ceil((Math.max(...pts.map((p) => Math.max(p.limit, p.v))) + 5) / 20) * 20);
  const pad = { l: 34, r: 10, t: 10, b: 34 };
  const H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const X = (s: number) => pad.l + ((s - a.s) / L) * iw;
  const Y = (v: number) => pad.t + ih - (Math.max(0, v) / vmax) * ih;
  const upto = sNow === undefined ? Infinity : sNow;
  const shown = pts.filter((p) => p.s <= upto);
  // forbidden zone above the limit (step shape)
  const limitPts: [number, number][] = [];
  pts.forEach((p, i) => { if (i) limitPts.push([X(p.s), Y(pts[i - 1].limit)]); limitPts.push([X(p.s), Y(p.limit)]); });
  const zone = `${path(limitPts)} L${X(b.s)} ${pad.t} L${X(a.s)} ${pad.t} Z`;
  const kmStep = L > 3000 ? 1000 : 500;
  const ticks: number[] = [];
  for (let d = 0; d <= L + 1; d += kmStep) ticks.push(d);
  const cur = sNow !== undefined && sNow >= a.s && sNow <= b.s ? shown[shown.length - 1] : undefined;
  // the real trip (NeTrainSim driver) on the 50 m grid of this leg
  const drvPts: [number, number][] = [];
  if (drv) for (let k = Math.ceil(a.s / step); k * step <= b.s && k < drv.length; k++) drvPts.push([X(k * step), Y(drv[k])]);

  return (
    <div ref={ref} className="chart">
      <svg width={W} height={H} role="img" aria-label={T.speedTitle(a.name, b.name)}>
        <path d={zone} className="zone" />
        <path d={path(limitPts)} className="limit" />
        {Array.from({ length: vmax / 20 + 1 }, (_, i) => i * 20).map((v) => (
          <g key={v}><line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} className="grid" /><text x={pad.l - 6} y={Y(v) + 4} className="ylab">{v}</text></g>
        ))}
        {ticks.map((d) => <text key={d} x={X(a.s + d)} y={H - 20} className="xlab">{d === 0 ? "0" : `${fmt(d / 1000, d % 1000 ? 1 : 0)} km`}</text>)}
        <path d={path(pts.map((p) => [X(p.s), Y(p.sug)]))} className="sug" />
        {drvPts.length > 1 && <path d={path(drvPts)} className="drv" />}
        <path d={path(shown.map((p) => [X(p.s), Y(p.v)]))} className="act" />
        {cur && <><line x1={X(cur.s)} x2={X(cur.s)} y1={pad.t} y2={pad.t + ih} className="now" /><circle cx={X(cur.s)} cy={Y(cur.v)} r={5} className="dot" /></>}
        <text x={pad.l} y={H - 4} className="st">{a.name}</text>
        <text x={W - pad.r} y={H - 4} className="st end">{b.name}</text>
      </svg>
    </div>
  );
}

/** The whole route in NeTrainSim: the RL model's own run vs the real trip (recorded speeds), speed along the distance. */
export function RouteCompareChart({ model, driver, stops, length, step = 50, height = 200 }:
  { model: (number | null)[]; driver: number[]; stops: { s: number; name: string }[]; length: number; step?: number; height?: number }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const T = useT();
  const vmax = Math.max(40, Math.ceil((Math.max(...driver, ...model.map((v) => v ?? 0)) + 5) / 20) * 20);
  const pad = { l: 34, r: 10, t: 10, b: 22 };
  const H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const X = (s: number) => pad.l + (Math.min(s, length) / length) * iw;
  const Y = (v: number) => pad.t + ih - (Math.max(0, v) / vmax) * ih;
  const line = (arr: (number | null)[]) => path(arr.flatMap((v, k) => (v == null ? [] : [[X(k * step), Y(v)] as [number, number]])));
  const majors = stops.filter((_, i) => i === 0 || i === stops.length - 1);
  return (
    <div ref={ref} className="chart">
      <svg width={W} height={H} role="img" aria-label={T.realTrip}>
        {Array.from({ length: vmax / 20 + 1 }, (_, i) => i * 20).map((v) => (
          <g key={v}><line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} className="grid" /><text x={pad.l - 6} y={Y(v) + 4} className="ylab">{v}</text></g>
        ))}
        {stops.map((s) => <line key={s.s} x1={X(s.s)} x2={X(s.s)} y1={pad.t} y2={pad.t + ih} className="stop" />)}
        <path d={line(driver)} className="drv" />
        <path d={line(model)} className="mdl" />
        {majors.map((s, i) => <text key={s.s} x={X(s.s)} y={H - 6} className={`st ${i ? "end" : "start"}`}>{s.name}</text>)}
      </svg>
    </div>
  );
}

/** Cumulative catenary energy along the trip: actual vs following the advice. The gap is the waste. */
export function EnergyChart({ res, sNow, height = 170 }: { res: SimResult; sNow?: number; height?: number }) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const T = useT();
  const P: ProfilePoint[] = res.profile;
  const upto = sNow === undefined ? Infinity : sNow;
  const shown = P.filter((p) => p.s <= upto);
  const emax = Math.max(P[P.length - 1].e, P[P.length - 1].eRef) * 1.05;
  const step = emax > 800 ? 200 : emax > 400 ? 100 : 50;
  const pad = { l: 40, r: 10, t: 10, b: 22 };
  const H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const X = (s: number) => pad.l + (s / res.trackLength) * iw;
  const Y = (e: number) => pad.t + ih - (e / emax) * ih;
  const gap = shown.length > 1 ? `${path(shown.map((p) => [X(p.s), Y(p.e)]))} ${shown.slice().reverse().map((p) => `L${X(p.s).toFixed(1)} ${Y(p.eRef).toFixed(1)}`).join("")} Z` : "";
  const last = shown[shown.length - 1];
  const majors = res.schedule.filter((s, i) => i === 0 || i === res.schedule.length - 1 || s.id === "CHR");
  return (
    <div ref={ref} className="chart">
      <svg width={W} height={H} role="img" aria-label={T.energyAlong}>
        {Array.from({ length: Math.floor(emax / step) + 1 }, (_, i) => i * step).map((e) => (
          <g key={e}><line x1={pad.l} x2={W - pad.r} y1={Y(e)} y2={Y(e)} className="grid" /><text x={pad.l - 6} y={Y(e) + 4} className="ylab">{e}</text></g>
        ))}
        {majors.map((s) => <text key={s.id} x={X(s.s)} y={H - 6} className={`xlab${s.s > res.trackLength * 0.9 ? " end" : s.s < res.trackLength * 0.05 ? " start" : ""}`}>{s.id === "TJN" ? "Toshkent" : s.name.split(" ")[0]}</text>)}
        <path d={gap} className="waste" />
        <path d={path(P.map((p) => [X(p.s), Y(p.eRef)]))} className="ref" />
        <path d={path(shown.map((p) => [X(p.s), Y(p.e)]))} className="act" />
        {last && sNow !== undefined && <circle cx={X(last.s)} cy={Y(last.e)} r={4.5} className="dot" />}
      </svg>
    </div>
  );
}
