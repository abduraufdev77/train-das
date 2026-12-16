import React from 'react';
import Svg, { Circle, Path } from 'react-native-svg';

/** Line icons in the web app's style (24 px grid, stroke 2, round joins). */
const PATHS: Record<string, string[]> = {
  trip: ['M12 3l6 9h-4v9h-4v-9H6z'],
  trips: ['M5 20V10', 'M12 20V4', 'M19 20v-7'],
  settings: ['M4 7h10', 'M18 7h2', 'M4 17h4', 'M12 17h8', 'M16 5v4', 'M10 15v4'],
  download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  back: ['M15 5l-7 7 7 7'],
  chevron: ['M9 5l7 7-7 7'],
  refresh: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'],
  flag: ['M5 21V4', 'M5 4h11l-2 4 2 4H5'],
  check: ['M5 12l5 5 9-10'],
  signal: ['M4 18h.01', 'M8 18v-4', 'M12 18v-8', 'M16 18V6', 'M20 18V3'],
  pin: ['M12 21s-6-5.5-6-11a6 6 0 1 1 12 0c0 5.5-6 11-6 11z'],
  play: ['M8 5l11 7-11 7z'],
  stop: ['M7 7h10v10H7z'],
};

export default function Icon({ name, size = 22, color, strokeWidth = 2 }: {
  name: keyof typeof PATHS | string; size?: number; color: string; strokeWidth?: number;
}) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      {(PATHS[name] ?? []).map((d) => (
        <Path key={d} d={d} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {name === 'pin' && <Circle cx={12} cy={10} r={2.2} stroke={color} strokeWidth={strokeWidth} />}
    </Svg>
  );
}
