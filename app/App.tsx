/**
 * Train DAS phone app. The screens are the web app itself (../web, built with `npm run build:app` into
 * android/app/src/main/assets/web/index.html, copied into the iOS bundle by the "Bundle web UI" phase):
 * Live · Simulator · Reports · Settings, the same UI as train-das.vercel.app. This shell opens it in a WebView and lends it what a page cannot do: the trip
 * recorder (a native foreground service), HTTP to the server, file downloads.
 *
 * Page -> app: postMessage {id, cmd, args}; app -> page: window.__native.reply(id, ok, data)
 * and window.__native.emit("status" | "state", data) (web/src/app/native.ts).
 */
import React, { useCallback, useEffect, useRef } from 'react';
import { BackHandler, NativeModules, Platform, StatusBar, StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { askPermissions, onState, onStatus, recorder, recorderAvailable, type TripConfig } from './src/native/trip';

const IOS_WEB: { webIndex?: string; webDir?: string } = Platform.OS === 'ios' ? NativeModules.TripRecorder ?? {} : {};
const PAGE = { uri: Platform.OS === 'ios' ? IOS_WEB.webIndex ?? '' : 'file:///android_asset/web/index.html' };

/** JSON as a JS expression (U+2028/2029 are fine in JSON but not in older JS parsers). */
const LS = new RegExp(String.fromCharCode(0x2028), 'g');
const PS = new RegExp(String.fromCharCode(0x2029), 'g');
const js = (v: unknown) => (JSON.stringify(v) ?? 'null').replace(LS, '\\u2028').replace(PS, '\\u2029');

async function http(a: { url: string; method?: string; body?: unknown; timeoutMs?: number }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), a.timeoutMs ?? 8000);
  try {
    const r = await fetch(a.url, {
      method: a.method ?? 'GET',
      headers: a.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: a.body !== undefined ? JSON.stringify(a.body) : undefined,
      signal: ctl.signal,
    });
    return { status: r.status, body: await r.text() };
  } catch (e) {
    throw new Error(ctl.signal.aborted ? 'timeout' : e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
}

/** What the page may ask for. */
async function handle(cmd: string, a: any): Promise<unknown> {
  switch (cmd) {
    case 'http':
      return http(a);
    case 'trip.start': {
      if (!recorderAvailable) throw new Error('norecorder');
      if ((await askPermissions()).length) throw new Error('perms');
      return recorder.start(a as TripConfig);
    }
    case 'trip.resume':
      return recorder.resume();
    case 'trip.finish':
      return recorder.finish();
    case 'trip.stop':
      return recorder.stop();
    case 'trip.status':
      return recorder.status();
    case 'battery.ok':
      return recorder.batteryOk();
    case 'battery.ask':
      return recorder.askBattery();
    case 'download':
      return recorder.download(a.url, a.name);
    default:
      throw new Error(`unknown command ${cmd}`);
  }
}

export default function App() {
  const web = useRef<React.ComponentRef<typeof WebView>>(null);
  const canBack = useRef(false);
  const run = useCallback((code: string) => web.current?.injectJavaScript(`${code};true;`), []);

  // the trip service's events go to the page
  useEffect(() => {
    const emit = (event: string, data: unknown) => run(`window.__native&&window.__native.emit(${js(event)},${js(data)})`);
    const offStatus = onStatus((s) => emit('status', s));
    const offState = onState((m) => emit('state', m));
    // Android back: back in the page (a report -> the list), else leave the app
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!canBack.current) return false;
      web.current?.goBack();
      return true;
    });
    return () => {
      offStatus();
      offState();
      back.remove();
    };
  }, [run]);

  const onMessage = useCallback(async (e: WebViewMessageEvent) => {
    let msg: { id: number; cmd: string; args?: unknown };
    try {
      msg = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    let ok = true;
    let data: unknown;
    try {
      data = await handle(msg.cmd, msg.args);
    } catch (err) {
      ok = false;
      data = err instanceof Error ? err.message : String(err);
    }
    run(`window.__native&&window.__native.reply(${msg.id},${ok},${js(data ?? null)})`);
  }, [run]);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" />
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <WebView
          ref={web}
          source={PAGE}
          style={styles.web}
          originWhitelist={['*']}
          allowFileAccess
          allowFileAccessFromFileURLs
          allowUniversalAccessFromFileURLs
          domStorageEnabled
          javaScriptEnabled
          mixedContentMode="always"
          allowingReadAccessToURL={IOS_WEB.webDir}
          allowsBackForwardNavigationGestures
          bounces={false}
          contentInsetAdjustmentBehavior="never"
          setSupportMultipleWindows={false}
          overScrollMode="never"
          textZoom={100}
          onMessage={onMessage}
          onNavigationStateChange={(n) => {
            canBack.current = n.canGoBack;
          }}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#ffffff' },
  web: { flex: 1, backgroundColor: '#f2f5f4' },
});
