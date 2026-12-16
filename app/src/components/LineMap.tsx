import React, { useState } from 'react';
import { View } from 'react-native';
import Svg, { Circle, G, Path, Rect, Text as SvgText } from 'react-native-svg';
import { LINE } from '../lib/line';
import { C } from '../lib/theme';

/** The line drawn from its own coordinates (no map tiles, so it works offline on the
 *  train): the whole line in grey, the recorded path in teal, stations as rings. The
 *  view fits the recorded part with some of the line around it. */
export default function LineMap({ path, here, height = 230, highlight = [] }: {
  path: [number, number][]; here?: [number, number] | null; height?: number; highlight?: string[];
}) {
  const [w, setW] = useState(0);
  const pts = path.length ? path : LINE.lat.map((la, i) => [la, LINE.lon[i]] as [number, number]);
  let la0 = Math.min(...pts.map((p) => p[0]));
  let la1 = Math.max(...pts.map((p) => p[0]));
  let lo0 = Math.min(...pts.map((p) => p[1]));
  let lo1 = Math.max(...pts.map((p) => p[1]));
  // at least ~3 km across, and a margin
  const k = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
  const minSpan = 0.03;
  if (la1 - la0 < minSpan) { const m = (la0 + la1) / 2; la0 = m - minSpan / 2; la1 = m + minSpan / 2; }
  if ((lo1 - lo0) * k < minSpan) { const m = (lo0 + lo1) / 2; lo0 = m - minSpan / k / 2; lo1 = m + minSpan / k / 2; }
  const pad = 22;
  const spanX = (lo1 - lo0) * k;
  const spanY = la1 - la0;
  const scale = Math.min((w - 2 * pad) / spanX, (height - 2 * pad) / spanY);
  const ox = (w - spanX * scale) / 2;
  const oy = (height - spanY * scale) / 2;
  const X = (lon: number) => ox + (lon - lo0) * k * scale;
  const Y = (lat: number) => oy + (la1 - lat) * scale;
  const d = (ps: [number, number][]) => ps.map((p, i) => `${i ? 'L' : 'M'}${X(p[1]).toFixed(1)} ${Y(p[0]).toFixed(1)}`).join('');
  const lineD = d(LINE.lat.map((la, i) => [la, LINE.lon[i]] as [number, number]));
  const inView = (s: { lat: number; lon: number }) => X(s.lon) > -10 && X(s.lon) < w + 10 && Y(s.lat) > -10 && Y(s.lat) < height + 10;

  return (
    <View style={{ height, borderRadius: 12, overflow: 'hidden', backgroundColor: '#eef2ef' }}
          onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {w > 0 && (
        <Svg width={w} height={height}>
          <Rect x={0} y={0} width={w} height={height} fill="#eef2ef" />
          <Path d={lineD} stroke="#c9d3cf" strokeWidth={5} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          {path.length > 1 && (
            <Path d={d(path)} stroke={C.teal} strokeWidth={5} fill="none" strokeLinejoin="round" strokeLinecap="round" />
          )}
          {LINE.stations.filter(inView).map((s) => {
            const on = highlight.includes(s.id);
            return (
              <G key={s.id}>
                <Circle cx={X(s.lon)} cy={Y(s.lat)} r={on ? 6 : 4.5} fill="#fff" stroke={on ? C.brand : '#7f8f89'}
                        strokeWidth={on ? 3 : 2} />

              </G>
            );
          })}
          {/* names on top of everything, with a halo so lines do not cut them */}
          {LINE.stations.filter((s) => inView(s) && highlight.includes(s.id)).map((s) => {
            const right = X(s.lon) > w * 0.55; // label to the left near the right edge
            const tx = X(s.lon) + (right ? -10 : 10);
            const anchor = right ? 'end' : 'start';
            return (
              <G key={`n${s.id}`}>
                <SvgText x={tx} y={Y(s.lat) - 8} fontSize={12} fontWeight="700" fill="#eef2ef" textAnchor={anchor}
                         stroke="#eef2ef" strokeWidth={4} strokeLinejoin="round">{s.name}</SvgText>
                <SvgText x={tx} y={Y(s.lat) - 8} fontSize={12} fontWeight="700" fill={C.ink} textAnchor={anchor}>
                  {s.name}
                </SvgText>
              </G>
            );
          })}
          {here && <Circle cx={X(here[1])} cy={Y(here[0])} r={7} fill={C.amber} stroke="#fff" strokeWidth={3} />}
        </Svg>
      )}
    </View>
  );
}
