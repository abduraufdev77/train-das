/**
 * The trip recorder is native: an Android foreground service (Kotlin,
 * android/app/src/main/java/uz/traindas/app/live) and, on iOS, a background-location
 * engine (Swift, ios/TrainDas/Live). Both are NativeModules.TripRecorder; this file is
 * their JS face.
 */
import { NativeEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';

export type Direction = 'up' | 'down';

export interface TripConfig {
  tripId: string;
  serverUrl: string; // ws://host:8000/ws/phone
  mode: 'real' | 'record';
  direction?: Direction | null;
  run?: string | null;
  phoneFromFrontM?: number;
  lang?: 'en' | 'uz'; // the notification's language
}

/** The service's own status, once a second. */
export interface RecorderStatus {
  active: boolean;
  trip?: string | null;
  server?: string | null;
  link?: 'idle' | 'connecting' | 'handshake' | 'connected' | 'offline' | 'server_error';
  link_detail?: string;
  seq?: number;
  acked?: number;
  pending?: number;
  bytes?: number;
  fixes?: number;
  fix_age_s?: number | null;
  accuracy_m?: number | null;
  running_s?: number;
  finished?: boolean;
  finishing?: boolean;
}

/** The laptop's state message (schema v1, docs/live-app-plan.md §5). */
export interface StopInfo {
  station: string;
  arrived: string | null;
  departed: string | null;
  scheduled_dep: string | null;
  on_time: boolean | null;
  dwell_s: number | null;
}

export interface TripState {
  type: 'state';
  t: number;
  mode: string;
  trip: string;
  service: string | null;
  run: string | null;
  trip_s?: number | null;
  end_station?: string | null;
  finished?: boolean;
  where: null | {
    chainage_m: number;
    bin: number;
    lat: number;
    lon: number;
    offset_m: number | null;
    quality: 'good' | 'fair' | 'gap' | 'lost' | 'finding';
    at_station: string | null;
    prev_station: string | null;
    next_station: string | null;
    direction: Direction | null;
    direction_source: string | null;
    start_station: string | null;
  };
  speed_kmh: number | null;
  accel_mps2: number | null;
  limit_kmh: number | null;
  next_stop: null | {
    id: string;
    name: string;
    dist_m: number;
    dep: string | null;
    time_to_dep_s: number | null;
    status: 'on_time' | 'late' | null;
    delay_s: number;
  };
  advice: null | { target_kmh: number; mode: 'power' | 'coast' | 'brake'; held_s: number; ok: boolean };
  energy: { real_kwh: number | null; regen_kwh: number | null; rl_kwh: number | null };
  stops: StopInfo[];
  health: {
    gps: string;
    model: string;
    model_error: string | null;
    fixes_used: number;
    fixes_rejected: number;
    imu_calibrated: boolean;
    acked_seq: number;
  };
}

const Native = NativeModules.TripRecorder as
  | {
      start(c: TripConfig): Promise<string>;
      resume(): Promise<boolean>;
      stop(): Promise<void>;
      finish(): Promise<void>;
      markStation(id: string): Promise<void>;
      status(): Promise<string>;
      batteryOptimizationIgnored(): Promise<boolean>;
      requestIgnoreBatteryOptimization(): Promise<void>;
      download(url: string, name: string): Promise<string>;
    }
  | undefined;

export const recorderAvailable = !!Native;
const emitter = Native ? new NativeEventEmitter(NativeModules.TripRecorder) : null;

export function onStatus(fn: (s: RecorderStatus) => void) {
  const sub = emitter?.addListener('TripStatus', (j) => fn(JSON.parse(String(j))));
  return () => sub?.remove();
}

export function onState(fn: (s: TripState | { type: 'finished'; summary?: unknown }) => void) {
  const sub = emitter?.addListener('TripState', (j) => fn(JSON.parse(String(j))));
  return () => sub?.remove();
}

/** Location and notifications; returns what is still missing (iOS asks in the native start). */
export async function askPermissions(): Promise<string[]> {
  if (Platform.OS !== 'android') return [];
  const P = PermissionsAndroid.PERMISSIONS;
  const want: (typeof P)[keyof typeof P][] = [P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION];
  if (Number(Platform.Version) >= 33) want.push(P.POST_NOTIFICATIONS);
  const res = await PermissionsAndroid.requestMultiple(want);
  return Object.entries(res)
    .filter(([k, v]) => v !== PermissionsAndroid.RESULTS.GRANTED && k !== P.ACCESS_COARSE_LOCATION)
    .map(([k]) => k);
}

export const recorder = {
  start: (c: TripConfig) => Native!.start(c),
  /** Restart the service for a saved, unfinished trip; false if there is none. */
  resume: () => (Native ? Native.resume() : Promise.resolve(false)),
  stop: () => Native!.stop(),
  finish: () => Native!.finish(),
  markStation: (id: string) => Native!.markStation(id),
  async status(): Promise<{ status: RecorderStatus; state: TripState | null; config?: TripConfig }> {
    if (!Native) return { status: { active: false }, state: null };
    return JSON.parse(await Native.status());
  },
  batteryOk: () => (Native ? Native.batteryOptimizationIgnored() : Promise.resolve(true)),
  askBattery: () => Native?.requestIgnoreBatteryOptimization(),
  /** Fetch a trip file from the server into Download/TrainDAS (iOS: Files › Train DAS); returns where it went. */
  download: (url: string, name: string) =>
    Native ? Native.download(url, name) : Promise.reject(new Error('no recorder')),
};

/** A trip id that sorts by time: 2026-12-20T07-41-up-x3f9 */
export function newTripId(direction?: Direction | null): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}`;
  const rnd = Math.random().toString(36).slice(2, 6);
  return [stamp, direction ?? 'auto', rnd].join('-');
}
