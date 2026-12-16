import React, { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Chip, Pill, Segmented } from '../components/Controls';
import Gauge, { LimitSign } from '../components/Gauge';
import Icon from '../components/Icon';
import { duration, kwh, span } from '../lib/format';
import { stationName } from '../lib/line';
import { RUNS, runById, runLabel, runTitle } from '../lib/runs';
import { urls, useApp, useT } from '../lib/store';
import { C, NUM, ui } from '../lib/theme';
import { askPermissions, newTripId, recorder, recorderAvailable, type TripState } from '../native/trip';

export default function TripScreen() {
  const active = useApp((s) => s.status.active || s.source === 'watch');
  return active ? <DriverDisplay /> : <StartTrip />;
}

// ── a new trip ────────────────────────────────────────────────────────────────
function StartTrip() {
  const t = useT();
  const app = useApp();
  const [batteryOk, setBatteryOk] = useState(true);
  useEffect(() => {
    recorder.batteryOk().then(setBatteryOk).catch(() => {});
  }, [app.tab]);
  const runs = RUNS.filter((r) => !app.direction || r.direction === app.direction);

  async function start() {
    if (!recorderAvailable) return Alert.alert(t.noRecorder);
    const missing = await askPermissions();
    if (missing.length) return Alert.alert(t.perms);
    const tripId = newTripId(app.direction);
    await recorder.start({
      tripId,
      serverUrl: `${urls(app.host).ws}/ws/phone`,
      mode: app.mode,
      direction: app.direction,
      run: app.run,
      phoneFromFrontM: app.phoneFromFrontM,
    });
    app.set({ source: 'phone', state: null, finished: false, tripId, status: { ...app.status, active: true } });
  }

  const laptop = !app.host ? { label: t.laptopNone, tone: 'warn' as const }
    : app.online ? { label: t.laptopOk, tone: 'good' as const } : { label: t.laptopBad, tone: 'bad' as const };

  return (
    <ScrollView style={ui.page} contentContainerStyle={ui.body}>
      <View style={styles.head}>
        <Text style={ui.eyebrow}>Train DAS</Text>
        <Text style={ui.h1}>{t.newTrip}</Text>
        <Text style={ui.hint}>{t.newTripHint}</Text>
      </View>

      <Pressable style={[ui.card, ui.between]} onPress={() => app.set({ tab: 'settings' })}>
        <View style={ui.grow}>
          <Text style={ui.lbl}>{t.laptop}</Text>
          <Text style={[ui.text, styles.host]} numberOfLines={1}>{app.host || t.laptopSet}</Text>
        </View>
        <Pill label={laptop.label} tone={laptop.tone} />
      </Pressable>

      <View style={ui.card}>
        <Segmented value={app.mode} onChange={(mode) => app.setSettings({ mode })}
                   options={[{ value: 'record', label: t.modeRecord }, { value: 'real', label: t.modeAdvice }]} />
        <Text style={[ui.hint, styles.below]}>{app.mode === 'record' ? t.modeRecordHint : t.modeAdviceHint}</Text>

        <Text style={[ui.lbl, styles.section]}>{t.direction}</Text>
        <Segmented value={app.direction} onChange={(direction) => app.setSettings({ direction, run: null })}
                   options={[{ value: null, label: t.auto }, { value: 'up', label: t.toXJK }, { value: 'down', label: t.toTJN }]} />

        <Text style={[ui.lbl, styles.section]}>{t.service}</Text>
        <View style={ui.wrap}>
          <Chip label={t.serviceAuto} on={!app.run} onPress={() => app.setSettings({ run: null })} />
          {runs.map((r) => (
            <Chip key={r.id} label={runLabel(r)} on={app.run === r.id}
                  onPress={() => app.setSettings({ run: r.id, direction: r.direction })} />
          ))}
        </View>
        {app.run && <Text style={[ui.hint, styles.below]}>{runTitle(runById(app.run)!)}</Text>}
      </View>

      {!batteryOk && (
        <View style={[ui.card, styles.warnCard]}>
          <Text style={[ui.text, styles.warnText]}>{t.battery}</Text>
          <Button label={t.batteryFix} kind="secondary" onPress={() => recorder.askBattery()} />
        </View>
      )}

      <Button label={t.start} icon="play" onPress={start} disabled={!app.host} />
    </ScrollView>
  );
}

// ── the driver display ────────────────────────────────────────────────────────
function DriverDisplay() {
  const t = useT();
  const app = useApp();
  const s: TripState | null = app.state;
  const watch = app.source === 'watch';
  const showAdvice = watch || app.mode === 'real';
  const link = app.status.link ?? (watch ? 'connected' : 'connecting');
  const run = runById(s?.run);
  const endId = s?.end_station ?? null;
  const startId = s?.where?.start_station ?? null;
  const title = run ? runTitle(run)
    : startId ? `${stationName(startId)} → ${endId ? stationName(endId) : '…'}` : t.finding;
  const pendingS = Math.round((app.status.pending ?? 0) / 10); // 10 packets a second

  const confirm = (text: string, onYes: () => void) =>
    Alert.alert('', text, [{ text: t.no, style: 'cancel' }, { text: t.yes, onPress: onYes }]);

  return (
    <ScrollView style={ui.page} contentContainerStyle={ui.body}>
      {/* the trip and the link */}
      <View style={[ui.card, styles.tripChip]}>
        <Text style={styles.tripTitle} numberOfLines={1}>{title}</Text>
        <View style={[ui.row, styles.tripSub]}>
          <View style={[styles.recDot, { backgroundColor: watch ? C.blue : C.red }]} />
          <Text style={styles.subText}>
            {watch ? t.watching : t.recording}
            {s?.trip_s != null ? ` · ${duration(s.trip_s, app.lang)}` : ''}
            {` · ${showAdvice ? t.modeAdvice : t.modeRecord}`}
          </Text>
        </View>
        <View style={[ui.row, styles.pills]}>
          <Pill label={t.link[link] ?? link} tone={link === 'connected' ? 'good' : 'bad'} />
          <Pill label={t.gps[s?.health?.gps ?? 'finding'] ?? ''}
                tone={s?.health?.gps === 'good' ? 'good' : s?.health?.gps === 'fair' ? 'warn' : 'bad'} />
        </View>
      </View>

      {!s?.where ? (
        <View style={[ui.card, styles.finding]}>
          <Icon name="signal" color={C.teal} size={34} />
          <Text style={ui.h2}>{t.finding}</Text>
          <Text style={[ui.hint, styles.center]}>{t.findingHint}</Text>
        </View>
      ) : (
        <>
          {showAdvice && <Advice s={s} />}

          <View style={styles.instruments}>
            {/* no made-up speed after half a minute without GPS */}
            <Gauge speed={s.health?.gps === 'lost' ? null : s.speed_kmh} limit={s.limit_kmh} unit={t.kmh} />
            <View style={styles.limitBox}>
              <LimitSign value={s.limit_kmh} />
              <Text style={ui.lbl}>{t.limit}</Text>
            </View>
          </View>

          <NextStop s={s} />
          <Energy s={s} showModel={showAdvice} />
        </>
      )}

      {!watch && pendingS > 5 && (
        <Text style={[ui.hint, styles.note]}>{t.backlog(span(pendingS, app.lang))}</Text>
      )}
      {endId && s?.where && !app.status.finishing && (
        <Text style={[ui.hint, styles.note]}>{t.autoEnd(stationName(endId))}</Text>
      )}
      {app.status.finishing && <Text style={[ui.hint, styles.finishing]}>{t.finishing}</Text>}

      {watch ? (
        <Button label={t.closeWatch} kind="secondary" onPress={() => app.set({ source: null, watchTrip: null, state: null })} />
      ) : (
        !app.status.finishing && (
          <View style={styles.actions}>
            <Button label={t.finish} kind="secondary" icon="flag"
                    onPress={() => confirm(t.finishAsk, () => recorder.finish())} />
            <Pressable onPress={() => confirm(t.cancelAsk, async () => {
              await recorder.stop();
              app.set({ state: null, source: null, status: { active: false } });
            })} style={styles.cancel} accessibilityRole="button">
              <Text style={styles.cancelText}>{t.cancel}</Text>
            </Pressable>
          </View>
        )
      )}
    </ScrollView>
  );
}

function Advice({ s }: { s: TripState }) {
  const t = useT();
  const a = s.advice;
  const modeColor = a?.mode === 'brake' ? C.red : a?.mode === 'coast' ? C.blue : C.green;
  return (
    <View style={[ui.card, styles.advice]}>
      <View style={styles.adviceBlock}>
        <Text style={[ui.lbl, styles.adviceLbl]}>{t.advised}</Text>
        <Text style={styles.adviceNum}>{a ? Math.round(a.target_kmh) : '–'}</Text>
        <Text style={styles.adviceUnit}>{t.kmh}</Text>
      </View>
      <View style={styles.adviceSide}>
        {a ? (
          <>
            <View style={[styles.modeBar, { backgroundColor: modeColor }]} />
            <Text style={styles.modeText}>{t[a.mode]}</Text>
          </>
        ) : (
          <Text style={ui.hint}>{s.health?.model_error ? t.modelOff : t.modelWait}</Text>
        )}
      </View>
    </View>
  );
}

function NextStop({ s }: { s: TripState }) {
  const t = useT();
  const lang = useApp((x) => x.lang);
  const ns = s.next_stop;
  if (!ns) return null;
  const here = ns.dist_m < 150;
  const last = ns.id === s.end_station;
  const nowText = new Date((s.t + 5 * 3600) * 1000).toISOString().slice(11, 19);
  return (
    <View style={ui.card}>
      <View style={ui.between}>
        <Text style={ui.lbl}>{last ? t.lastStop : t.nextStop}</Text>
        {ns.status && (
          <Pill label={ns.status === 'late' ? `${t.late} ${duration(ns.delay_s, lang)}` : t.onTime}
                tone={ns.status === 'late' ? 'bad' : 'good'} />
        )}
      </View>
      <View style={[ui.between, styles.stopRow]}>
        <Text style={styles.stopName} numberOfLines={2}>{ns.name}</Text>
        <Text style={styles.stopDist}>
          {here ? '' : (ns.dist_m / 1000).toFixed(1)}
          <Text style={styles.stopDistUnit}>{here ? t.atStation : ` ${t.km} ${t.toGo}`}</Text>
        </Text>
      </View>
      <View style={ui.divider} />
      {ns.dep ? (
        <View style={styles.cols}>
          <Col label={t.now} value={nowText} />
          <Col label={t.departure} value={ns.dep} />
          <Col label={t.toDeparture}
               value={ns.time_to_dep_s != null && ns.time_to_dep_s >= 0 ? duration(ns.time_to_dep_s, lang) : '0:00'}
               tone={ns.status === 'late' ? C.red : undefined} />
        </View>
      ) : (
        <Text style={[ui.hint, styles.below]}>{t.noService}</Text>
      )}
    </View>
  );
}

function Col({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={styles.col}>
      <Text style={ui.lbl}>{label}</Text>
      <Text style={[styles.colNum, tone ? { color: tone } : null]}>{value}</Text>
    </View>
  );
}

function Energy({ s, showModel }: { s: TripState; showModel: boolean }) {
  const t = useT();
  const real = s.energy?.real_kwh ?? null;
  const rl = s.energy?.rl_kwh ?? null;
  const diff = real != null && rl != null ? real - rl : null;
  return (
    <View style={ui.card}>
      <Text style={ui.lbl}>{t.energy}</Text>
      <View style={styles.tiles}>
        <Tile label={t.used} value={kwh(real)} unit={t.kwh} />
        {showModel && <Tile label={t.withAdvice} value={kwh(rl)} unit={t.kwh} color={C.green} />}
        {showModel && <Tile label={t.difference} value={diff == null ? '–' : kwh(Math.abs(diff))} unit={t.kwh}
                            color={diff != null && diff > 0.5 ? C.red : undefined} />}
      </View>
    </View>
  );
}

function Tile({ label, value, unit, color }: { label: string; value: string; unit: string; color?: string }) {
  return (
    <View style={styles.tile}>
      <Text style={styles.tileLbl}>{label}</Text>
      <Text style={[styles.tileNum, color ? { color } : null]}>{value}</Text>
      <Text style={styles.tileUnit}>{unit}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 4, paddingTop: 6, gap: 4 },
  host: { marginTop: 2, fontWeight: '600' },
  below: { marginTop: 8 },
  section: { marginTop: 16, marginBottom: 8 },
  warnCard: { backgroundColor: C.amberSoft, gap: 10 },
  warnText: { color: C.amberInk },
  tripChip: { paddingVertical: 11, gap: 3 },
  tripTitle: { fontSize: 16.5, fontWeight: '700', color: C.ink },
  tripSub: { gap: 6 },
  recDot: { width: 8, height: 8, borderRadius: 4 },
  subText: { fontSize: 13, color: C.muted },
  pills: { marginTop: 6 },
  finding: { alignItems: 'center', paddingVertical: 34, gap: 8 },
  center: { textAlign: 'center' },
  advice: { flexDirection: 'row', padding: 0, overflow: 'hidden', minHeight: 120 },
  adviceBlock: { backgroundColor: C.amber, paddingVertical: 12, paddingHorizontal: 18, alignItems: 'center', minWidth: 128 },
  adviceLbl: { color: C.amberInk },
  adviceNum: { fontFamily: NUM, fontWeight: '700', fontSize: 56, color: C.ink, lineHeight: 64, fontVariant: ['tabular-nums'] },
  adviceUnit: { fontSize: 13, color: C.amberInk, fontWeight: '600' },
  adviceSide: { flex: 1, padding: 16, justifyContent: 'center', gap: 8 },
  modeBar: { width: 34, height: 5, borderRadius: 3 },
  modeText: { fontSize: 21, fontWeight: '700', color: C.ink },
  instruments: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 4 },
  limitBox: { alignItems: 'center', gap: 6 },
  stopRow: { marginTop: 6, marginBottom: 12, alignItems: 'flex-end', gap: 10 },
  stopName: { flex: 1, fontSize: 21, fontWeight: '700', color: C.ink },
  stopDist: { fontFamily: NUM, fontWeight: '700', fontSize: 30, color: C.ink },
  stopDistUnit: { fontFamily: undefined, fontSize: 13, fontWeight: '400', color: C.muted },
  cols: { flexDirection: 'row', marginTop: 10 },
  col: { flex: 1, gap: 2 },
  colNum: { fontFamily: NUM, fontWeight: '700', fontSize: 23, color: C.ink, fontVariant: ['tabular-nums'] },
  tiles: { flexDirection: 'row', gap: 8, marginTop: 10 },
  tile: { flex: 1, backgroundColor: C.bg, borderRadius: 12, padding: 10 },
  tileLbl: { fontSize: 13, color: C.muted, fontWeight: '500' },
  tileNum: { fontFamily: NUM, fontWeight: '700', fontSize: 27, color: C.ink, fontVariant: ['tabular-nums'] },
  tileUnit: { fontSize: 12, color: C.muted },
  note: { paddingHorizontal: 6 },
  finishing: { paddingHorizontal: 6, color: C.amberInk, fontWeight: '600' },
  actions: { gap: 6, marginTop: 4 },
  cancel: { alignSelf: 'center', paddingVertical: 10, paddingHorizontal: 16 },
  cancelText: { color: C.red, fontSize: 14, fontWeight: '600' },
});
