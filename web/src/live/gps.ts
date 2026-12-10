/** Position sources: the device's GPS, or a test feed that drives along the route. */

import type { RouteGeometry } from "./api";

export interface Fix {
  lon: number;
  lat: number;
  /** m/s from the GPS, or null when the device does not report it */
  speed_mps: number | null;
  /** horizontal accuracy (m), null when unknown */
  accuracy_m: number | null;
  /** when the fix was taken (ms since epoch; the test feed runs on its own clock) */
  t_ms: number;
}

export type StopFn = () => void;

/** Rejects fixes a moving train cannot produce. Returns the reason, or null if usable. */
export const MAX_ACCURACY_M = 100;
export const MAX_SPEED_MPS = 45; // 162 km/h: far above any limit on the line
export function fixProblem(fix: Fix, prev: Fix | null): string | null {
  if (!Number.isFinite(fix.lon) || !Number.isFinite(fix.lat) || Math.abs(fix.lon) > 180 || Math.abs(fix.lat) > 90)
    return "invalid coordinates";
  if (fix.accuracy_m !== null && fix.accuracy_m > MAX_ACCURACY_M)
    return `GPS accuracy ${Math.round(fix.accuracy_m)} m (worse than ${MAX_ACCURACY_M} m)`;
  if (fix.speed_mps !== null && (fix.speed_mps < 0 || fix.speed_mps > MAX_SPEED_MPS))
    return `implausible speed ${fix.speed_mps.toFixed(1)} m/s`;
  if (prev && fix.t_ms <= prev.t_ms) return "fix is not newer than the last one";
  return null;
}

/** Ground distance between two fixes (m), for a speed when the GPS gives none. */
export function distanceM(a: Fix, b: Fix): number {
  const r = Math.PI / 180, R = 6371008.8;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function startDeviceGps(onFix: (f: Fix) => void, onError: (msg: string) => void): StopFn {
  if (!("geolocation" in navigator)) {
    onError("This browser has no GPS access (navigator.geolocation).");
    return () => {};
  }
  if (!window.isSecureContext) onError("GPS needs a secure page (https or localhost).");
  const id = navigator.geolocation.watchPosition(
    (p) => onFix({
      lon: p.coords.longitude, lat: p.coords.latitude,
      speed_mps: p.coords.speed ?? null, accuracy_m: p.coords.accuracy ?? null, t_ms: p.timestamp,
    }),
    (e) => onError(e.code === e.PERMISSION_DENIED ? "GPS permission denied." : `GPS error: ${e.message}`),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}

/**
 * Test feed: a train that drives the route at `share` (default 0.95) of the speed limit, stops
 * at every station for `dwellS`, and reports a fix every simulated second.
 * `rate` simulated seconds pass per real second.
 */
export function startTestFeed(route: RouteGeometry, onFix: (f: Fix) => void,
  opts: { rate: number; share?: number; dwellS?: number; onEnd?: () => void }): StopFn {
  const share = opts.share ?? 0.95, dwell = opts.dwellS ?? 30, accel = 0.5, brake = 0.6;
  const L = route.route_length_m;
  const stops = route.stations.map((s) => s.distance_m).filter((d) => d > 1).sort((a, b) => a - b);
  const limitAt = (d: number) => route.profile.find((p) => d < p.end_m)?.speed_limit_mps ?? route.profile[route.profile.length - 1].speed_limit_mps;
  const line = route.line;
  const lonlatAt = (d: number): [number, number] => {
    let lo = 0, hi = line.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (line[m].distance_m <= d) lo = m; else hi = m; }
    const a = line[lo], b = line[hi], u = b.distance_m > a.distance_m ? (d - a.distance_m) / (b.distance_m - a.distance_m) : 0;
    return [a.lon + (b.lon - a.lon) * u, a.lat + (b.lat - a.lat) * u];
  };
  let d = 0, v = 0, wait = 0, t = Date.now(), stop = 0;
  const tick = () => {
    t += 1000;
    if (wait > 0) wait -= 1;
    else {
      while (stop < stops.length && stops[stop] <= d + 0.5) stop++;
      const toStop = stop < stops.length ? stops[stop] - d : L - d;
      const vStop = Math.sqrt(2 * brake * Math.max(0, toStop - 2));
      const target = Math.min(share * limitAt(d), vStop);
      v = target > v ? Math.min(target, v + accel) : Math.max(target, v - brake * 1.5);
      if (toStop < 3 && v < 1.5) { d += toStop; v = 0; wait = dwell; stop++; }
      else d = Math.min(L, d + v);
    }
    const [lon, lat] = lonlatAt(d);
    onFix({ lon, lat, speed_mps: v, accuracy_m: 5, t_ms: t });
    if (d >= L) { clearInterval(timer); opts.onEnd?.(); }
  };
  const timer = setInterval(tick, 1000 / Math.max(0.1, opts.rate));
  return () => clearInterval(timer);
}
