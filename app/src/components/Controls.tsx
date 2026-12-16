import React from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { C, ui } from '../lib/theme';
import Icon from './Icon';

/** A row of choices, one picked (mode, direction, language). */
export function Segmented<V extends string | null>({ value, options, onChange }: {
  value: V; options: { value: V; label: string }[]; onChange: (v: V) => void;
}) {
  return (
    <View style={styles.seg}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={String(o.value)} style={[styles.segItem, on && styles.segOn]} onPress={() => onChange(o.value)}
                     accessibilityRole="button" accessibilityState={{ selected: on }}>
            <Text style={[styles.segText, on && styles.segTextOn]} numberOfLines={1}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Chip({ label, on, onPress }: { label: string; on?: boolean; onPress?: () => void }) {
  return (
    <Pressable style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityRole="button"
               accessibilityState={{ selected: !!on }}>
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

/** A small coloured state: "o‘z vaqtida", "Aloqa bor". */
export function Pill({ label, tone = 'muted' }: { label: string; tone?: 'good' | 'bad' | 'warn' | 'muted' }) {
  const bg = { good: C.greenSoft, bad: C.redSoft, warn: C.amberSoft, muted: C.soft }[tone];
  const fg = { good: C.green, bad: C.red, warn: C.amberInk, muted: C.muted }[tone];
  return (
    <View style={[styles.pill, { backgroundColor: bg }]}>
      <View style={[styles.pillDot, { backgroundColor: fg }]} />
      <Text style={[styles.pillText, { color: fg }]}>{label}</Text>
    </View>
  );
}

export function Button({ label, onPress, kind = 'primary', icon, disabled, style }: {
  label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; icon?: string; disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const base = kind === 'primary' ? ui.primary : ui.secondary;
  const color = kind === 'primary' ? '#fff' : kind === 'danger' ? C.red : C.brand;
  return (
    <Pressable
      style={({ pressed }) => [base, kind === 'danger' && styles.danger, pressed && ui.pressed, disabled && ui.disabled, style]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
    >
      {icon && <Icon name={icon} color={color} size={20} />}
      <Text style={[kind === 'primary' ? ui.primaryText : ui.secondaryText, { color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  seg: { flexDirection: 'row', backgroundColor: C.soft, borderRadius: 12, padding: 3 },
  segItem: { flex: 1, paddingVertical: 10, paddingHorizontal: 6, borderRadius: 10, alignItems: 'center' },
  segOn: { backgroundColor: C.surface, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 4, elevation: 2 },
  segText: { fontSize: 14, fontWeight: '600', color: C.muted },
  segTextOn: { color: C.brand },
  chip: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.line, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 13 },
  chipOn: { backgroundColor: C.brand, borderColor: C.brand },
  chipText: { fontSize: 14, fontWeight: '600', color: C.ink },
  chipTextOn: { color: '#fff' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, paddingVertical: 5, paddingHorizontal: 10 },
  pillDot: { width: 7, height: 7, borderRadius: 4 },
  pillText: { fontSize: 12.5, fontWeight: '700' },
  danger: { backgroundColor: C.redSoft },
});
