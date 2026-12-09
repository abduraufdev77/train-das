import { useCallback, useRef, useState } from "react";
import { api, ApiError, type PredictResponse, type RouteGeometry } from "./api";
import { distanceM, fixProblem, startDeviceGps, startTestFeed, MAX_SPEED_MPS, type Fix, type StopFn } from "./gps";

/** One /predict round trip: what was sent and what came back. */
export interface FeedEntry {
  fix: Fix;
  speed_mps: number;
  res: PredictResponse;
}

export type Source = "device" | "test";

export interface FeedStatus {
  running: boolean;
  source: Source | null;
  sent: number;
  rejected: number;
  lastProblem: string | null;
  error: string | null;
  lastLatencyMs: number | null;
}

const KEEP = 20_000;

/**
 * Turns position fixes into /predict calls, one at a time: while a call is in
 * flight only the newest fix is kept, so a slow server never builds a backlog.
 */
export function useLiveFeed(baseUrl: string, sessionId: string | null) {
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [status, setStatus] = useState<FeedStatus>({
    running: false, source: null, sent: 0, rejected: 0, lastProblem: null, error: null, lastLatencyMs: null,
  });
  const stopRef = useRef<StopFn | null>(null);
  const st = useRef({ lastFix: null as Fix | null, lastSent: null as { fix: Fix; speed: number } | null,
    t0: 0, inFlight: false, pending: null as { fix: Fix; speed: number } | null });

  const patch = (p: Partial<FeedStatus>) => setStatus((s) => ({ ...s, ...p }));

  const stop = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    patch({ running: false });
  }, []);

  const pump = useCallback(async () => {
    const s = st.current;
    if (s.inFlight || !s.pending || !sessionId) return;
    const { fix, speed } = s.pending;
    s.pending = null;
    s.inFlight = true;
    const prev = s.lastSent;
    const started = performance.now();
    try {
      const res = await api.predict(baseUrl, {
        speed_mps: speed,
        prev_speed_mps: prev ? prev.speed : 0,
        dt_s: prev ? Math.max(0.1, (fix.t_ms - prev.fix.t_ms) / 1000) : 1,
        longitude: fix.lon,
        latitude: fix.lat,
        time_s: Math.max(0, (fix.t_ms - s.t0) / 1000),
        session_id: sessionId,
      });
      s.lastSent = { fix, speed };
      setFeed((f) => (f.length >= KEEP ? [...f.slice(-KEEP + 1), { fix, speed_mps: speed, res }] : [...f, { fix, speed_mps: speed, res }]));
      setStatus((x) => ({ ...x, sent: x.sent + 1, error: null, lastLatencyMs: Math.round(performance.now() - started) }));
    } catch (e) {
      const msg = (e as Error).message;
      patch({ error: msg });
      // the session is gone or was replaced: further calls cannot succeed
      if (e instanceof ApiError && e.status === 409) stop();
    } finally {
      s.inFlight = false;
      if (s.pending) void pump();
    }
  }, [baseUrl, sessionId, stop]);

  const onFix = useCallback((fix: Fix) => {
    const s = st.current;
    const problem = fixProblem(fix, s.lastFix);
    if (problem) {
      setStatus((x) => ({ ...x, rejected: x.rejected + 1, lastProblem: problem }));
      return;
    }
    let speed = fix.speed_mps;
    if (speed === null) {
      // no speed from the GPS: distance over time since the previous fix
      speed = s.lastFix ? distanceM(s.lastFix, fix) / ((fix.t_ms - s.lastFix.t_ms) / 1000) : 0;
      if (!(speed <= MAX_SPEED_MPS)) {
        setStatus((x) => ({ ...x, rejected: x.rejected + 1, lastProblem: "position jumped (speed from two fixes too high)" }));
        return;
      }
    }
    if (!s.lastFix) s.t0 = fix.t_ms;
    s.lastFix = fix;
    s.pending = { fix, speed };
    void pump();
  }, [pump]);

  const start = useCallback((source: Source, route: RouteGeometry | null, rate = 1) => {
    stop();
    st.current = { lastFix: null, lastSent: null, t0: 0, inFlight: false, pending: null };
    setFeed([]);
    setStatus({ running: true, source, sent: 0, rejected: 0, lastProblem: null, error: null, lastLatencyMs: null });
    const onErr = (msg: string) => patch({ error: msg });
    stopRef.current = source === "device"
      ? startDeviceGps(onFix, onErr)
      : startTestFeed(route!, onFix, { rate });
  }, [onFix, stop]);

  return { feed, status, start, stop };
}
