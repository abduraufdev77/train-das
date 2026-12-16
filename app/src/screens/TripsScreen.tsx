import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pill } from '../components/Controls';
import Icon from '../components/Icon';
import LineChart, { Legend } from '../components/LineChart';
import LineMap from '../components/LineMap';
import { api, type TripReport, type TripSummary } from '../lib/api';
import { day, hhmm, kwh, span } from '../lib/format';
import { LINE, stationName } from '../lib/line';
import { runById, runTitle } from '../lib/runs';
import { useApp, useT } from '../lib/store';
import { C, NUM, ui } from '../lib/theme';
import { recorder } from '../native/trip';

export default function TripsScreen() {
  const reportTrip = useApp((s) => s.reportTrip);
  return reportTrip ? <Report trip={reportTrip} /> : <TripList />;
}

/** "2026-12-16T22-07-up-bm2c" -> "16-dek · 22:07" when the summary has no times. */
function whenOf(x: TripSummary, lang: 'uz' | 'en') {
  if (x.started_utc) return `${day(x.started_utc, lang)} · ${hhmm(x.started_utc)}–${hhmm(x.ended_utc)}`;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})/.exec(x.trip);
  if (!m) return x.trip;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000 - 5 * 3600;
  return `${day(t, lang)} · ${m[4]}:${m[5]}`;
}

function routeOf(x: TripSummary) {
  const run = runById(x.run);
  if (run) return runTitle(run);
  const a = stationName(x.start_station);
  const b = stationName(x.end_station);
  return a || b ? `${a || '…'} → ${b || '…'}` : x.trip;
}

// ── the list ──────────────────────────────────────────────────────────────────
function TripList() {
  const t = useT();
  const { host, lang, set } = useApp();
  const [trips, setTrips] = useState<TripSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!host) return;
    setBusy(true);
    try {
      setTrips(await api.trips(host));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [host]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <ScrollView style={ui.page} contentContainerStyle={ui.body}
                refreshControl={<RefreshControl refreshing={busy} onRefresh={load} colors={[C.teal]} />}>
      <View style={styles.head}>
        <Text style={ui.eyebrow}>{t.tabTrips}</Text>
        <Text style={ui.h1}>{t.trips}</Text>
        <Text style={ui.hint}>{t.tripsHint}</Text>
      </View>
      {!host && <Text style={[ui.card, ui.text]}>{t.laptopSet}</Text>}
      {error && (
        <View style={[ui.card, styles.errorCard]}>
          <Text style={[ui.text, styles.errorText]}>{t.tripsOffline}</Text>
          <Text style={ui.hint}>{error}</Text>
        </View>
      )}
      {trips && trips.length === 0 && <Text style={[ui.card, ui.hint]}>{t.tripsEmpty}</Text>}
      {trips?.map((x) => (
        <Pressable key={x.trip} style={({ pressed }) => [ui.card, styles.item, pressed && ui.pressed]}
                   onPress={() => set({ reportTrip: x.trip })} accessibilityRole="button">
          <View style={ui.grow}>
            <View style={ui.between}>
              <Text style={styles.itemDate}>
                {whenOf(x, lang)}
              </Text>
              <Pill label={x.finished ? t.done : t.running} tone={x.finished ? 'muted' : 'good'} />
            </View>
            <Text style={styles.itemTitle} numberOfLines={1}>{routeOf(x)}</Text>
            <View style={[ui.row, styles.itemStats]}>
              <Stat value={x.distance_m != null ? (x.distance_m / 1000).toFixed(1) : '–'} unit={t.km} />
              <Stat value={x.trip_s != null ? span(x.trip_s, lang) : '–'} />
              <Stat value={kwh(x.energy?.real_kwh)} unit={t.kwh} />
            </View>
          </View>
          <Icon name="chevron" color={C.muted} size={20} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

function Stat({ value, unit }: { value: string; unit?: string }) {
  return (
    <Text style={styles.stat}>
      <Text style={styles.statNum}>{value}</Text>
      {unit ? ` ${unit}` : ''}
    </Text>
  );
}

// ── one trip ──────────────────────────────────────────────────────────────────
function Report({ trip }: { trip: string }) {
  const t = useT();
  const { host, lang, set } = useApp();
  const [rep, setRep] = useState<TripReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setRep(null);
    api.report(host, trip).then((r) => live && setRep(r)).catch((e) => live && setError(String(e?.message ?? e)));
    return () => {
      live = false;
    };
  }, [host, trip]);

  async function save(name: string) {
    setSaving(name);
    try {
      const where = await recorder.download(api.fileUrl(host, trip, name), `${trip}_${name}`);
      Alert.alert('', t.saved(where));
    } catch (e) {
      Alert.alert('', t.saveFailed(e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(null);
    }
  }

  const back = (
    <Pressable style={[ui.row, styles.back]} onPress={() => set({ reportTrip: null })} accessibilityRole="button">
      <Icon name="back" color={C.brand} size={20} />
      <Text style={styles.backText}>{t.back}</Text>
    </Pressable>
  );
  if (!rep) {
    return (
      <View style={[ui.page, ui.body]}>
        {back}
        {error ? <Text style={[ui.card, ui.text]}>{t.tripsOffline}: {error}</Text>
          : <ActivityIndicator color={C.teal} size="large" style={styles.spinner} />}
      </View>
    );
  }

  const sm = rep.summary;
  const real = sm.energy?.real_kwh ?? null;
  const rl = sm.energy?.rl_kwh ?? null;
  const dist = sm.distance_m ?? 0;
  const saving_ = real != null && rl != null && real > 0 ? (real - rl) / real : null;
  const sr = rep.series;
  // the trip's start on the left: to Toshkent the chainage falls, so flip it
  const flip = sm.direction === 'down' ? -1 : 1;
  const xs = sr.km.map((k) => flip * k);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const marks = LINE.stations.map((s) => flip * s.km).filter((k) => k >= x0 && k <= x1);
  const ends: [string, string] = [stationName(rep.stops[0]?.station ?? sm.start_station),
    stationName(rep.stops[rep.stops.length - 1]?.station ?? sm.end_station)];
  const files = [
    { name: 'live_feed.csv', label: t.fileFeed, hint: t.fileFeedHint },
    { name: 'result_50m.csv', label: t.fileResult, hint: t.fileResultHint },
    { name: 'rows_1s.csv', label: t.fileRows, hint: t.fileRowsHint },
    { name: 'raw.jsonl', label: t.fileRaw, hint: t.fileRawHint },
  ].filter((f) => rep.files.includes(f.name));

  return (
    <ScrollView style={ui.page} contentContainerStyle={ui.body}>
      {back}
      <View style={styles.head}>
        <Text style={ui.eyebrow}>{t.report}</Text>
        <Text style={ui.h1}>{routeOf(sm)}</Text>
        <Text style={ui.hint}>
          {[whenOf(sm, lang),
            sm.mode === 'record' ? t.modeRecord : t.modeAdvice,
            sm.finished ? (sm.finished_by === 'arrival' ? t.byArrival : t.byDriver) : t.running]
            .filter(Boolean).join(' · ')}
        </Text>
      </View>

      <View style={styles.grid}>
        <Big label={t.used} value={kwh(real)} sub={dist > 0 && real != null ? `${t.kwh} · ${(real / (dist / 1000)).toFixed(1)} ${t.perKm}` : t.kwh} />
        <Big label={t.model} value={kwh(rl)} sub={rl != null ? t.kwh : t.noModel} />
        <Big label={t.saving} value={saving_ == null ? '–' : `${(Math.max(0, saving_) * 100).toFixed(1)}%`}
             sub={saving_ == null || real == null || rl == null ? ''
               : saving_ > 0 ? t.savingSub(kwh(real - rl)) : t.savingNone(kwh(rl - real))} warm />
        <Big label={`${t.distance} · ${t.time}`} value={`${(dist / 1000).toFixed(1)} ${t.km}`}
             sub={sm.trip_s != null ? span(sm.trip_s, lang) : ''} />
      </View>

      <View style={ui.card}>
        <Text style={[ui.h2, styles.cardTitle]}>{t.map}</Text>
        <LineMap path={rep.path} highlight={rep.stops.map((s) => s.station)} />
      </View>

      {sr.km.length > 1 && (
        <View style={ui.card}>
          <Text style={[ui.h2, styles.cardTitle]}>{t.speedChart}</Text>
          <Legend items={[
            { label: t.legendSpeed, color: C.ink },
            { label: t.legendLimit, color: C.red },
            { label: t.legendAdvice, color: C.amber, dash: true },
          ]} />
          <LineChart x={xs} xLabels={ends} marks={marks} unit={t.kmh} series={[
            { values: sr.limit_kmh, color: C.red, width: 1.5, step: true },
            { values: sr.advice_kmh, color: C.amber, width: 2, dash: '5 4' },
            { values: sr.speed_kmh, color: C.ink, width: 2 },
          ]} />
        </View>
      )}

      {sr.km.length > 1 && sr.rl_kwh.some((v) => v != null) && (
        <View style={ui.card}>
          <Text style={[ui.h2, styles.cardTitle]}>{t.energyChart}</Text>
          <Legend items={[
            { label: t.legendReal, color: C.ink },
            { label: t.legendModel, color: C.green, dash: true },
            { label: t.difference, color: '#f3b9b3', band: true },
          ]} />
          <LineChart x={xs} xLabels={ends} marks={marks} unit={t.kwh}
                     band={{ upper: sr.real_kwh, lower: sr.rl_kwh, color: 'rgba(210,58,48,0.22)' }}
                     series={[
                       { values: sr.rl_kwh, color: C.green, width: 2, dash: '6 4' },
                       { values: sr.real_kwh, color: C.ink, width: 2 },
                     ]} />
        </View>
      )}

      {rep.stops.length > 0 && (
        <View style={ui.card}>
          <Text style={[ui.h2, styles.cardTitle]}>{t.stops}</Text>
          <View style={[styles.stopRow, styles.stopHead]}>
            <Text style={[ui.lbl, styles.stopName]} />
            <Text style={[ui.lbl, styles.stopCell]}>{t.arrived}</Text>
            <Text style={[ui.lbl, styles.stopCell]}>{t.left}</Text>
            <Text style={[ui.lbl, styles.stopCell]}>{t.scheduled}</Text>
          </View>
          {rep.stops.map((st, i) => (
            <View key={`${st.station}${i}`} style={styles.stopRow}>
              <View style={[ui.row, styles.stopName]}>
                <View style={[styles.stopDot, {
                  backgroundColor: st.on_time === false ? C.red : st.on_time ? C.green : C.line,
                }]} />
                <Text style={styles.stopText} numberOfLines={1}>{st.name}</Text>
              </View>
              <Text style={[styles.stopCell, styles.stopNum]}>{st.arrived ?? '–'}</Text>
              <Text style={[styles.stopCell, styles.stopNum]}>{st.departed ?? '–'}</Text>
              <Text style={[styles.stopCell, styles.stopNum, st.on_time === false && { color: C.red }]}>
                {st.scheduled_dep ?? '–'}
              </Text>
            </View>
          ))}
        </View>
      )}

      <View style={ui.card}>
        <Text style={[ui.h2, styles.cardTitle]}>{t.files}</Text>
        <Text style={[ui.hint, styles.filesHint]}>{t.filesHint}</Text>
        {files.map((f, i) => (
          <Pressable key={f.name} onPress={() => save(f.name)} disabled={!!saving}
                     style={({ pressed }) => [styles.file, i > 0 && styles.fileLine, pressed && ui.pressed]}>
            <View style={ui.grow}>
              <Text style={styles.fileName}>{f.label}</Text>
              <Text style={ui.hint}>{f.hint}</Text>
            </View>
            {saving === f.name ? <ActivityIndicator color={C.teal} />
              : <View style={styles.fileIcon}><Icon name="download" color={C.brand} size={20} /></View>}
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

function Big({ label, value, sub, warm }: { label: string; value: string; sub: string; warm?: boolean }) {
  return (
    <View style={[ui.card, styles.big, warm && styles.warm]}>
      <Text style={[styles.bigLbl, warm && { color: C.amberInk }]}>{label}</Text>
      <Text style={[styles.bigNum, warm && { color: '#b5620f' }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={[styles.bigSub, warm && { color: C.amberInk }]}>{sub}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 4, paddingTop: 4, gap: 4 },
  errorCard: { backgroundColor: C.redSoft },
  errorText: { color: C.red, fontWeight: '600' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  itemDate: { fontSize: 13, color: C.muted, fontWeight: '500' },
  itemTitle: { fontSize: 16.5, fontWeight: '700', color: C.ink, marginTop: 4 },
  itemStats: { marginTop: 6, gap: 16 },
  stat: { fontSize: 13, color: C.muted },
  statNum: { fontFamily: NUM, fontWeight: '700', fontSize: 17, color: C.ink },
  back: { paddingVertical: 4, paddingHorizontal: 2, alignSelf: 'flex-start' },
  backText: { color: C.brand, fontSize: 15, fontWeight: '700' },
  spinner: { marginTop: 60 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  big: { width: '48%', flexGrow: 1, gap: 2 },
  warm: { backgroundColor: C.amberSoft },
  bigLbl: { fontSize: 14, color: C.ink, fontWeight: '500' },
  bigNum: { fontFamily: NUM, fontWeight: '700', fontSize: 34, color: C.ink, fontVariant: ['tabular-nums'] },
  bigSub: { fontSize: 12.5, color: C.muted },
  cardTitle: { marginBottom: 10 },
  stopHead: { paddingBottom: 6 },
  stopRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: C.line },
  stopName: { flex: 1.6 },
  stopCell: { flex: 1, textAlign: 'right' },
  stopDot: { width: 9, height: 9, borderRadius: 5 },
  stopText: { fontSize: 14.5, color: C.ink, fontWeight: '600', flexShrink: 1 },
  stopNum: { fontFamily: NUM, fontSize: 17, fontWeight: '700', color: C.ink },
  filesHint: { marginTop: -4, marginBottom: 6 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11 },
  fileLine: { borderTopWidth: 1, borderTopColor: C.line },
  fileName: { fontSize: 15, fontWeight: '700', color: C.ink },
  fileIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: C.soft, alignItems: 'center', justifyContent: 'center' },
});
