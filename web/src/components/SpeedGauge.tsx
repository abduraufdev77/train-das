import { useT } from "../lib/i18n";

const VMAX = 120;
const CX = 60, CY = 60;
const ang = (v: number) => ((150 + (Math.max(0, Math.min(VMAX, v)) / VMAX) * 240) * Math.PI) / 180;
const pt = (v: number, r: number) => [CX + r * Math.cos(ang(v)), CY + r * Math.sin(ang(v))];
function arc(v0: number, v1: number, r: number) {
  if (v1 - v0 < 0.2) return "";
  const [x0, y0] = pt(v0, r), [x1, y1] = pt(v1, r);
  return `M${x0} ${y0} A${r} ${r} 0 ${((v1 - v0) / VMAX) * 240 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}

/** Compact speedometer: needle = actual, amber notch = suggested, red arc = above the limit. */
export default function SpeedGauge({ v, sug, limit }: { v: number; sug: number | null; limit: number }) {
  const T = useT();
  const [nx, ny] = pt(v, 40);
  const over = v > limit + 0.5;
  return (
    <svg className={`gauge${over ? " over" : ""}`} viewBox="0 0 120 120" role="img" aria-label={T.speedAria(Math.round(v))}>
      <circle cx={CX} cy={CY} r={57} className="gauge-face" />
      <path d={arc(0, VMAX, 48)} className="gauge-track" />
      <path d={arc(0, Math.min(v, VMAX), 48)} className="gauge-fill" />
      <path d={arc(Math.min(limit, VMAX), VMAX, 48)} className="gauge-limit" />
      {sug !== null && sug > 0.5 && (() => {
        const [a, b] = pt(sug, 38), [c, d] = pt(sug, 56);
        return <line x1={a} y1={b} x2={c} y2={d} className="gauge-sug" />;
      })()}
      <line x1={CX} y1={CY} x2={nx} y2={ny} className="gauge-needle" />
      <circle cx={CX} cy={CY} r={4} className="gauge-hub" />
      <text x={CX} y={CY + 26} className="gauge-num">{Math.round(v)}</text>
      <text x={CX} y={CY + 38} className="gauge-unit">{T.kmh}</text>
    </svg>
  );
}
