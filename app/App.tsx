/**
 * Train DAS phone app: records a real trip in a native foreground service and shows
 * the laptop's advice; lists recorded trips with their report and files; or watches
 * the server's virtual train. Three tabs, as the web app: Trip · Trips · Settings.
 */
import React, { useEffect } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import TabBar from './src/components/TabBar';
import { api } from './src/lib/api';
import { loadSettings, urls, useApp } from './src/lib/store';
import { C } from './src/lib/theme';
import { watchTrip } from './src/lib/watch';
import { onState, onStatus, recorder } from './src/native/trip';
import SettingsScreen from './src/screens/SettingsScreen';
import TripScreen from './src/screens/TripScreen';
import TripsScreen from './src/screens/TripsScreen';

/** A finished trip: leave the driver display and open the trip's report. */
function showReport(trip: string | null) {
  useApp.setState({
    finished: true,
    source: null,
    watchTrip: null,
    state: null,
    tab: trip ? 'trips' : 'trip',
    reportTrip: trip,
  });
}

export default function App() {
  const tab = useApp((s) => s.tab);
  const source = useApp((s) => s.source);
  const watch = useApp((s) => s.watchTrip);
  const host = useApp((s) => s.host);

  // settings, and a trip that was already running (the service outlives the UI)
  useEffect(() => {
    loadSettings().then(async () => {
      const { status, state, config } = await recorder.status();
      if (status.active) {
        useApp.setState({ status, state, source: 'phone', tripId: status.trip ?? config?.tripId ?? null, tab: 'trip' });
      } else if (config) {
        // the service was gone (phone restart, app update): the same trip goes on. Set
        // first: the laptop may answer "finished" before resume() returns.
        useApp.setState({ state: null, source: 'phone', finished: false, tripId: config.tripId, tab: 'trip' });
        if (!(await recorder.resume())) useApp.setState({ source: null, tripId: null });
      }
    });
    const offStatus = onStatus((status) => {
      const was = useApp.getState();
      useApp.setState({ status });
      // the service stopped by itself after the laptop closed the trip
      if (was.source === 'phone' && was.status.active && !status.active && status.finished) {
        showReport(was.tripId);
      }
    });
    const offState = onState((m) => {
      const s = useApp.getState();
      if (s.source !== 'phone') return;
      if (m.type === 'finished') showReport((m as { trip?: string }).trip ?? s.tripId);
      else useApp.setState({ state: m });
    });
    return () => {
      offStatus();
      offState();
    };
  }, []);

  // is the laptop there (for the start card); every 15 s while the app is open
  useEffect(() => {
    if (!host) return;
    let live = true;
    const ping = () =>
      api.health(host).then(() => live && useApp.setState({ online: true }))
        .catch(() => live && useApp.setState({ online: false }));
    ping();
    const id = setInterval(ping, 15000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [host]);

  // watching a trip from the laptop (virtual train)
  useEffect(() => {
    if (source !== 'watch' || !watch) return;
    return watchTrip(
      urls(host).ws,
      watch,
      (state) => useApp.setState({ state }),
      () => showReport(watch),
      (up) => useApp.setState((s) => ({ status: { ...s.status, link: up ? 'connected' : 'offline' } })),
    );
  }, [source, watch, host]);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
        <View style={styles.root}>
          {tab === 'trip' && <TripScreen />}
          {tab === 'trips' && <TripsScreen />}
          {tab === 'settings' && <SettingsScreen />}
        </View>
        <TabBar />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: C.bg } });
