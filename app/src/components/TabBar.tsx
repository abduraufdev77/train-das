import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type Tab, useApp, useT } from '../lib/store';
import { C } from '../lib/theme';
import Icon from './Icon';

/** The web app's bottom bar: Trip · Trips · Settings. */
export default function TabBar() {
  const t = useT();
  const tab = useApp((s) => s.tab);
  const recording = useApp((s) => s.status.active || s.source === 'watch');
  const set = useApp((s) => s.set);
  const insets = useSafeAreaInsets();
  const items: { key: Tab; label: string; icon: string }[] = [
    { key: 'trip', label: t.tabTrip, icon: 'trip' },
    { key: 'trips', label: t.tabTrips, icon: 'trips' },
    { key: 'settings', label: t.tabSettings, icon: 'settings' },
  ];
  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 6) }]}>
      {items.map((it) => {
        const on = tab === it.key;
        return (
          <Pressable
            key={it.key}
            style={styles.item}
            onPress={() => set(it.key === 'trips' && tab === 'trips' ? { reportTrip: null } : { tab: it.key })}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={it.label}
          >
            <View>
              <Icon name={it.icon} color={on ? C.teal : C.muted} size={24} />
              {it.key === 'trip' && recording && <View style={styles.dot} />}
            </View>
            <Text style={[styles.label, on && styles.on]}>{it.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.line },
  item: { flex: 1, alignItems: 'center', paddingTop: 8, paddingBottom: 2, gap: 2 },
  label: { fontSize: 12, fontWeight: '500', color: C.muted },
  on: { color: C.brand, fontWeight: '700' },
  dot: {
    position: 'absolute', right: -4, top: -2, width: 9, height: 9, borderRadius: 5,
    backgroundColor: C.red, borderWidth: 1.5, borderColor: C.surface,
  },
});
