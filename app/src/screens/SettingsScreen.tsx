import React, { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Chip, Pill, Segmented } from '../components/Controls';
import { api } from '../lib/api';
import { STATIONS } from '../lib/runs';
import { useApp, useT } from '../lib/store';
import { C, ui } from '../lib/theme';
import { recorder } from '../native/trip';

export default function SettingsScreen() {
  const t = useT();
  const app = useApp();
  const [host, setHost] = useState(app.host);
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [batteryOk, setBatteryOk] = useState(true);
  const [vStation, setVStation] = useState('SHB');
  const [vDir, setVDir] = useState<'up' | 'down'>('up');
  const [vSpeed, setVSpeed] = useState<number>(5);

  useEffect(() => {
    recorder.batteryOk().then(setBatteryOk).catch(() => {});
  }, []);

  async function ping() {
    const h = host.trim();
    app.setSettings({ host: h });
    setChecking(true);
    try {
      await api.health(h);
      setCheck({ ok: true, text: t.serverOk });
      app.set({ online: true });
    } catch (e) {
      setCheck({ ok: false, text: t.serverBad(e instanceof Error ? e.message : String(e)) });
      app.set({ online: false });
    } finally {
      setChecking(false);
    }
  }

  async function virtual() {
    try {
      const j = await api.virtual(app.host, { start_station: vStation, direction: vDir, speed: vSpeed });
      app.set({ source: 'watch', watchTrip: j.trip, tripId: j.trip, state: null, finished: false, tab: 'trip' });
    } catch (e) {
      Alert.alert('', t.serverBad(e instanceof Error ? e.message : String(e)));
    }
  }

  return (
    <ScrollView style={ui.page} contentContainerStyle={ui.body} keyboardShouldPersistTaps="handled">
      <View style={styles.head}>
        <Text style={ui.eyebrow}>Train DAS</Text>
        <Text style={ui.h1}>{t.settings}</Text>
      </View>

      <View style={ui.card}>
        <Text style={ui.lbl}>{t.serverAddr}</Text>
        <View style={[ui.row, styles.gapTop]}>
          <TextInput
            style={[ui.input, ui.grow]}
            value={host}
            onChangeText={setHost}
            onEndEditing={() => app.setSettings({ host: host.trim() })}
            placeholder="192.168.43.20:8000"
            placeholderTextColor={C.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Button label={checking ? t.checking : t.check} kind="secondary" onPress={ping} disabled={checking || !host.trim()} />
        </View>
        <View style={styles.gapTop}>
          {check ? <Pill label={check.text} tone={check.ok ? 'good' : 'bad'} /> : <Text style={ui.hint}>{t.serverHint}</Text>}
        </View>
      </View>

      <View style={ui.card}>
        <Text style={ui.lbl}>{t.language}</Text>
        <View style={styles.gapTop}>
          <Segmented value={app.lang} onChange={(lang) => app.setSettings({ lang })}
                     options={[{ value: 'uz', label: "O'zbekcha" }, { value: 'en', label: 'English' }]} />
        </View>
      </View>

      <View style={ui.card}>
        <Text style={ui.h2}>{t.defaults}</Text>
        <Text style={[ui.lbl, styles.section]}>{t.phonePos}</Text>
        <TextInput
          style={ui.input}
          defaultValue={String(app.phoneFromFrontM)}
          onEndEditing={(e) => app.setSettings({ phoneFromFrontM: Math.max(0, Number(e.nativeEvent.text.replace(',', '.')) || 0) })}
          keyboardType="numeric"
        />
        <Text style={[ui.hint, styles.gapTop]}>{t.phonePosHint}</Text>
        <Text style={[ui.lbl, styles.section]}>{t.battery2}</Text>
        <View style={ui.between}>
          <Pill label={batteryOk ? t.batteryOff : t.batteryOn} tone={batteryOk ? 'good' : 'warn'} />
          {!batteryOk && (
            <Pressable onPress={() => recorder.askBattery()} accessibilityRole="button">
              <Text style={styles.link}>{t.batteryFix}</Text>
            </Pressable>
          )}
        </View>
      </View>

      <View style={ui.card}>
        <Text style={ui.h2}>{t.demo}</Text>
        <Text style={[ui.hint, styles.gapTop]}>{t.demoHint}</Text>
        <Text style={[ui.lbl, styles.section]}>{t.direction}</Text>
        <Segmented value={vDir} onChange={setVDir} options={[{ value: 'up', label: t.toXJK }, { value: 'down', label: t.toTJN }]} />
        <Text style={[ui.lbl, styles.section]}>{t.demoStation}</Text>
        <View style={ui.wrap}>
          {STATIONS.filter((s) => (vDir === 'up' ? s.id !== 'XJK' : s.id !== 'TJN')).map((s) => (
            <Chip key={s.id} label={s.name} on={vStation === s.id} onPress={() => setVStation(s.id)} />
          ))}
        </View>
        <Text style={[ui.lbl, styles.section]}>{t.demoSpeed}</Text>
        <Segmented value={String(vSpeed)} onChange={(v) => setVSpeed(Number(v))}
                   options={['1', '5', '10', '20'].map((v) => ({ value: v, label: `${v}×` }))} />
        <Button label={t.demoStart} kind="secondary" icon="play" onPress={virtual}
                disabled={!app.host || app.status.active} style={styles.section} />
      </View>

      <Text style={[ui.hint, styles.version]}>{t.version} 1.0</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 4, paddingTop: 4, gap: 4 },
  gapTop: { marginTop: 8 },
  section: { marginTop: 16, marginBottom: 8 },
  link: { color: C.teal, fontWeight: '700', fontSize: 15 },
  version: { textAlign: 'center' },
});
