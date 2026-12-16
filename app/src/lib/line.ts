/** The line (every 100 m) and its stations, from web/public/data/route.json
 *  (scripts/make-line.py). */
import line from '../data/line.json';

export interface Station { id: string; name: string; km: number; lat: number; lon: number }

export const LINE = line as { length_km: number; km: number[]; lat: number[]; lon: number[]; stations: Station[] };
export const STATION = Object.fromEntries(LINE.stations.map((s) => [s.id, s])) as Record<string, Station>;
export const stationName = (id: string | null | undefined) => (id ? STATION[id]?.name ?? id : '');
