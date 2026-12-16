import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { C, NUM, shadow } from '../lib/theme';

const MAX = 80; // km/h, the line's top speed band
const A0 = 135; // degrees, start of the dial (bottom left)
const SWEEP = 270;

function polar(cx: number, cy: number, r: number, deg: number) {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function arc(cx: number, cy: number, r: number, from: number, to: number) {
  const [x0, y0] = polar(cx, cy, r, from);
  const [x1, y1] = polar(cx, cy, r, to);
  return `M${x0} ${y0} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}

/** The speed dial of the web driver display: grey track, red band above the limit,
 *  the number with its unit in the middle. */
export default function Gauge({ speed, limit, unit, size = 150 }: {
  speed: number | null; limit: number | null; unit: string; size?: number;
}) {
  const c = size / 2;
  const r = c - 12;
  const deg = (v: number) => A0 + (Math.min(Math.max(v, 0), MAX) / MAX) * SWEEP;
  const over = speed != null && limit != null && speed > limit + 1;
  return (
    <View style={[styles.wrap, { width: size, height: size, borderRadius: size / 2 }]}>
      <Svg width={size} height={size}>
        <Path d={arc(c, c, r, A0, A0 + SWEEP)} stroke={C.line} strokeWidth={9} strokeLinecap="round" fill="none" />
        {limit != null && (
          <Path d={arc(c, c, r, deg(limit), A0 + SWEEP)} stroke="#f3c2bc" strokeWidth={9} strokeLinecap="round" fill="none" />
        )}
        {speed != null && speed >= 1 && (
          <Path d={arc(c, c, r, A0, Math.max(A0 + 0.5, deg(speed)))} stroke={over ? C.red : C.teal}
                strokeWidth={9} strokeLinecap="round" fill="none" />
        )}
      </Svg>
      <View style={styles.center} pointerEvents="none">
        <Text style={[styles.num, { fontSize: size * 0.27 }, over && { color: C.red }]}>
          {speed != null ? Math.round(speed) : '–'}
        </Text>
        <Text style={styles.unit}>{unit}</Text>
      </View>
    </View>
  );
}

/** The red-ring limit sign. */
export function LimitSign({ value, size = 84 }: { value: number | null; size?: number }) {
  return (
    <View style={[styles.sign, { width: size, height: size, borderRadius: size / 2, borderWidth: size * 0.11 }]}>
      <Text style={[styles.signNum, { fontSize: size * 0.36 }]}>{value ?? '–'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { backgroundColor: C.surface, ...shadow },
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  num: { fontFamily: NUM, fontWeight: '700', color: C.ink, fontVariant: ['tabular-nums'], lineHeight: undefined },
  unit: { fontSize: 13, color: C.muted, marginTop: -6 },
  sign: { backgroundColor: '#fff', borderColor: C.red, alignItems: 'center', justifyContent: 'center', ...shadow },
  signNum: { fontFamily: NUM, fontWeight: '700', color: C.ink, fontVariant: ['tabular-nums'] },
});
