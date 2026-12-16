import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { G, Line, Path, Text as SvgText } from 'react-native-svg';
import { C } from '../lib/theme';

export interface Series {
  values: (number | null)[];
  color: string;
  width?: number;
  dash?: string;
  step?: boolean; // a limit: steps, not slopes
}

/** A light line chart over distance, in the web report's style: soft grid, labels at
 *  the start and end, optional shaded band between two series (the excess). */
export default function LineChart({ x, series, band, height = 190, xLabels, marks = [], unit, gap = 1 }: {
  x: number[];
  series: Series[];
  band?: { upper: (number | null)[]; lower: (number | null)[]; color: string };
  height?: number;
  xLabels?: [string, string];
  marks?: number[]; // x positions of stations
  unit?: string;
  gap?: number; // no line across a jump in x larger than this (a GPS gap)
}) {
  const [w, setW] = useState(0);
  const padL = 34;
  const padR = 8;
  const padT = 8;
  const padB = xLabels ? 22 : 8;
  const all = series.flatMap((s) => s.values).concat(band ? [...band.upper, ...band.lower] : [])
    .filter((v): v is number => v != null && Number.isFinite(v));
  const x0 = Math.min(...x);
  const x1 = Math.max(...x);
  const yMax = niceMax(all.length ? Math.max(...all) : 1);
  const sx = (v: number) => padL + ((v - x0) / Math.max(1e-9, x1 - x0)) * (w - padL - padR);
  const sy = (v: number) => padT + (1 - v / yMax) * (height - padT - padB);
  const ticks = [0, yMax / 4, yMax / 2, (3 * yMax) / 4, yMax];

  const pathOf = (vals: (number | null)[], step?: boolean) => {
    let d = '';
    let pen = false;
    vals.forEach((v, i) => {
      if (v == null || !Number.isFinite(v)) {
        pen = false;
        return;
      }
      if (i > 0 && Math.abs(x[i] - x[i - 1]) > gap) pen = false;
      const X = sx(x[i]);
      const Y = sy(v);
      if (!pen) d += `M${X.toFixed(1)} ${Y.toFixed(1)}`;
      else if (step) d += `H${X.toFixed(1)}V${Y.toFixed(1)}`;
      else d += `L${X.toFixed(1)} ${Y.toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  let bandPath = '';
  if (band) {
    const idx = x.map((_, i) => i).filter((i) => band.upper[i] != null && band.lower[i] != null);
    if (idx.length > 1) {
      bandPath = `M${idx.map((i) => `${sx(x[i]).toFixed(1)} ${sy(Math.max(band.upper[i]!, band.lower[i]!)).toFixed(1)}`).join('L')}`;
      bandPath += `L${[...idx].reverse().map((i) => `${sx(x[i]).toFixed(1)} ${sy(band.lower[i]!).toFixed(1)}`).join('L')}Z`;
    }
  }

  return (
    <View style={[styles.box, { height }]} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {w > 0 && x.length > 1 && (
        <Svg width={w} height={height}>
          {ticks.map((v) => (
            <G key={v}>
              <Line x1={padL} x2={w - padR} y1={sy(v)} y2={sy(v)} stroke={C.line} strokeWidth={1} />
              <SvgText x={padL - 5} y={sy(v) + 4} fontSize={10} fill={C.muted} textAnchor="end">
                {fmt(v)}
              </SvgText>
            </G>
          ))}
          {marks.filter((m) => m >= x0 && m <= x1).map((m) => (
            <Line key={m} x1={sx(m)} x2={sx(m)} y1={padT} y2={height - padB} stroke={C.line} strokeDasharray="2 3" />
          ))}
          {bandPath ? <Path d={bandPath} fill={band!.color} /> : null}
          {series.map((s, i) => (
            <Path key={i} d={pathOf(s.values, s.step)} stroke={s.color} strokeWidth={s.width ?? 2}
                  strokeDasharray={s.dash} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {xLabels && (
            <>
              <SvgText x={padL} y={height - 6} fontSize={11} fill={C.ink} fontWeight="600">{xLabels[0]}</SvgText>
              <SvgText x={w - padR} y={height - 6} fontSize={11} fill={C.ink} fontWeight="600" textAnchor="end">
                {xLabels[1]}
              </SvgText>
            </>
          )}
          {unit && (
            <SvgText x={padL + 4} y={padT + 10} fontSize={10} fill={C.muted}>{unit}</SvgText>
          )}
        </Svg>
      )}
    </View>
  );
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(0) : v.toFixed(1));

export function Legend({ items }: { items: { label: string; color: string; dash?: boolean; band?: boolean }[] }) {
  return (
    <View style={styles.legend}>
      {items.map((it) => (
        <View key={it.label} style={styles.legendItem}>
          <View style={[
            it.band ? styles.legendBand : styles.legendLine,
            { backgroundColor: it.dash ? 'transparent' : it.color, borderColor: it.color },
            it.dash && styles.legendDash,
          ]} />
          <Text style={styles.legendText}>{it.label}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: '#f7f9f8', borderRadius: 12, overflow: 'hidden' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginBottom: 8 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendLine: { width: 16, height: 3, borderRadius: 2 },
  legendDash: { height: 0, borderTopWidth: 2.5, borderStyle: 'dashed' },
  legendBand: { width: 14, height: 10, borderRadius: 3, opacity: 0.6 },
  legendText: { fontSize: 13, color: C.ink },
});
