import timetable from '@webdata/timetable_default.json';

export type Run = { id: string; direction: 'up' | 'down'; service: string; times: Record<string, string> };

const firstTime = (r: Run) => Object.values(r.times)[0] ?? '';

/** Services to Xo'jakent first, then to Toshkent, each by departure time. */
export const RUNS = [...(timetable as { runs: Run[] }).runs].sort((a, b) =>
  a.direction === b.direction ? firstTime(a).localeCompare(firstTime(b)) : a.direction === 'up' ? -1 : 1);

export const STATIONS = (timetable as { stations: { id: string; name: string }[] }).stations;

/** "07:46 →" (to Xo'jakent), "16:12 ←" (to Toshkent); E for the express. */
export function runLabel(r: Run): string {
  return `${firstTime(r)}${r.service === 'express' ? ' E' : ''} ${r.direction === 'up' ? '→' : '←'}`;
}

export const runById = (id: string | null | undefined) => RUNS.find((r) => r.id === id);

const stationIds = (r: Run) => Object.keys(r.times);
const nameOf = (id: string) => STATIONS.find((s) => s.id === id)?.name ?? id;

/** "07:46 Toshkent-Janubiy → Xo'jakent", as the web app's trip chip. */
export function runTitle(r: Run): string {
  const ids = stationIds(r);
  return `${firstTime(r)} ${nameOf(ids[0])} → ${nameOf(ids[ids.length - 1])}`;
}

export const isExpress = (r: Run) => r.service === 'express';
