import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import type { Direction, RecorderStatus, TripState } from '../native/trip';
import { DICT, type Lang } from './i18n';

export type Tab = 'trip' | 'trips' | 'settings';

interface Settings {
  lang: Lang;
  host: string; // 192.168.43.20:8000
  mode: 'real' | 'record';
  direction: Direction | null;
  run: string | null;
  phoneFromFrontM: number;
}

interface AppState extends Settings {
  tab: Tab;
  /** The trip open in the Trips tab (its report), or null for the list. */
  reportTrip: string | null;
  /** phone: this phone records; watch: a trip on the laptop (the virtual train). */
  source: 'phone' | 'watch' | null;
  watchTrip: string | null;
  status: RecorderStatus;
  state: TripState | null;
  /** The trip the driver display shows; kept after it finishes, to open its report. */
  tripId: string | null;
  finished: boolean;
  online: boolean | null;
  set: (p: Partial<AppState>) => void;
  setSettings: (p: Partial<Settings>) => void;
}

const KEY = 'settings.v1';
const DEFAULTS: Settings = { lang: 'uz', host: '', mode: 'record', direction: null, run: null, phoneFromFrontM: 0 };

export const useApp = create<AppState>((set, get) => ({
  ...DEFAULTS,
  tab: 'trip',
  reportTrip: null,
  source: null,
  watchTrip: null,
  status: { active: false },
  state: null,
  tripId: null,
  finished: false,
  online: null,
  set: (p) => set(p),
  setSettings: (p) => {
    set(p);
    const s = get();
    const keep: Settings = {
      lang: s.lang, host: s.host, mode: s.mode, direction: s.direction, run: s.run, phoneFromFrontM: s.phoneFromFrontM,
    };
    AsyncStorage.setItem(KEY, JSON.stringify(keep)).catch(() => {});
  },
}));

export async function loadSettings() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) useApp.setState({ ...DEFAULTS, ...JSON.parse(raw) });
  } catch {
    // first start
  }
}

export const useT = () => DICT[useApp((s) => s.lang)];

/** "192.168.43.20:8000" -> http and ws base URLs. */
export function urls(host: string) {
  const h = host.trim().replace(/^(https?|wss?):\/\//, '').replace(/\/.*$/, '');
  const withPort = /:\d+$/.test(h) ? h : `${h}:8000`;
  return { http: `http://${withPort}`, ws: `ws://${withPort}` };
}
