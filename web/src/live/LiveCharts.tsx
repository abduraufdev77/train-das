import { useLayoutEffect, useRef, useState } from "react";
import type { RouteGeometry } from "./api";
import { COLORS } from "./colors";
import type { FeedEntry } from "./useLiveFeed";

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
const kmh = (mps: number) => mps * 3.6;

/** Speed along the route: the limit (from the links file), the real train, and both simulated trains. */
export function SpeedChart({ route, feed }: { route: RouteGeometry; feed: FeedEntry[] }) {
  const [ref, W] = useWidth();
  const H = 220, pad = { l: 40, r: 10, t: 12, b: 30 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b, L = route.route_length_m;
  const vmax = Math.max(40, Math.ceil((kmh(Math.max(...route.profile.map((p) => p.speed_limit_mps))) + 10) / 20) * 20);
  const X = (d: number) => pad.l + (Math.max(0, Math.min(L, d)) / L) * iw;
  const Y = (v: number) => pad.t + ih - (Math.min(vmax, Math.max(0, v)) / vmax) * ih;
  const limit: [number, number][] = [];
  route.profile.forEach((p) => { limit.push([X(p.start_m), Y(kmh(p.speed_limit_mps))]); limit.push([X(p.end_m), Y(kmh(p.speed_limit_mps))]); });
  const real = feed.map((e) => [X(e.res.distance_m), Y(kmh(e.speed_mps))] as [number, number]);
  const sim = (k: "rl" | "driver") => feed.filter((e) => e.res[k].state).map((e) =>
    [X(e.res[k].state!.position_m), Y(kmh(e.res[k].state!.speed_mps))] as [number, number]);
  const ticksKm = Array.from({ length: Math.floor(L / 10000) + 1 }, (_, i) => i * 10);
  return (
    <div ref={ref} className="live-chart">
      <div className="live-chart-title">Speed along the route (km/h)</div>
      <svg width={W} height={H} role="img" aria-label="Speed along the route">
        {[0, vmax / 2, vmax].map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} className="grid" />
          <text x={pad.l - 6} y={Y(v) + 4} textAnchor="end" className="tick">{v}</text></g>)}
        {ticksKm.map((k) => <text key={k} x={X(k * 1000)} y={H - 10} textAnchor="middle" className="tick">{k} km</text>)}
        {route.stations.map((s) => <line key={s.node_id} x1={X(s.distance_m)} x2={X(s.distance_m)} y1={pad.t} y2={pad.t + ih} className="station" />)}
        <path d={path(limit)} className="limit" />
        <path d={path(sim("driver"))} stroke={COLORS.driver} className="series" />
        <path d={path(sim("rl"))} stroke={COLORS.rl} className="series" />
        <path d={path(real)} stroke={COLORS.real} className="series real" />
      </svg>
    </div>
  );
}

/** Energy consumed so far by each simulation, over trip time. */
export function EnergyChart({ feed }: { feed: FeedEntry[] }) {
  const [ref, W] = useWidth();
  const H = 180, pad = { l: 44, r: 10, t: 12, b: 30 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const pts = feed.filter((e) => e.res.rl.state && e.res.driver.state);
  const tmax = Math.max(60, ...pts.map((e) => e.res.time_s));
  const emax = Math.max(10, ...pts.map((e) => Math.max(e.res.rl.state!.energy_consumed_kwh_cum, e.res.driver.state!.energy_consumed_kwh_cum)));
  const X = (t: number) => pad.l + (t / tmax) * iw;
  const Y = (e: number) => pad.t + ih - (e / emax) * ih;
  const series = (k: "rl" | "driver") => pts.map((e) => [X(e.res.time_s), Y(e.res[k].state!.energy_consumed_kwh_cum)] as [number, number]);
  return (
    <div ref={ref} className="live-chart">
      <div className="live-chart-title">Energy consumed (kWh) over trip time</div>
      <svg width={W} height={H} role="img" aria-label="Energy consumed">
        {[0, emax / 2, emax].map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} className="grid" />
          <text x={pad.l - 6} y={Y(v) + 4} textAnchor="end" className="tick">{Math.round(v)}</text></g>)}
        {[0, tmax / 2, tmax].map((t) => <text key={t} x={X(t)} y={H - 10} textAnchor="middle" className="tick">{Math.round(t / 60)} min</text>)}
        <path d={path(series("driver"))} stroke={COLORS.driver} className="series" />
        <path d={path(series("rl"))} stroke={COLORS.rl} className="series" />
      </svg>
    </div>
  );
}
