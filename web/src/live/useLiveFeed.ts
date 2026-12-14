import { useCallback, useRef, useState } from "react";
import { api, ApiError, type PredictResponse, type RouteGeometry, type SimStep } from "./api";
import { distanceM, fixProblem, startDeviceGps, startTestFeed, MAX_SPEED_MPS, type Fix, type StopFn } from "./gps";

/** One /predict round trip: what was sent and what came back. */
export interface FeedEntry {
  fix: Fix;
  speed_mps: number;
  res: PredictResponse;
}

/** Every simulated second of both simulators since the session started. */
export interface Tracks {
  rl: SimStep[];
  driver: SimStep[];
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
  /** RL sim run to the end after the real train arrived */
  finishing: boolean;
  finished: { arrived: boolean; sim_time_s: number } | null;
}

const KEEP = 20_000;
const EMPTY: Tracks = { rl: [], driver: [] };

/**
 * Turns position fixes into /predict calls, one at a time: while a call is in
 * flight only the newest fix is kept, so a slow server never builds a backlog.
 * The simulators still advance through every second (the server steps them up
 * to the fix's time), and every simulated second comes back in `steps`, so the
 * tracks hold the full path of both simulated trains.
 */
export function useLiveFeed(baseUrl: string, sessionId: string | null) {
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [tracks, setTracks] = useState<Tracks>(EMPTY);
  /** latest accepted position fix, shown at once, before /predict answers */
  const [here, setHere] = useState<Fix | null>(null);
  const [status, setStatus] = useState<FeedStatus>({
    running: false, source: null, sent: 0, rejected: 0, lastProblem: null, error: null, lastLatencyMs: null,
    finishing: false, finished: null,
  });
  const stopRef = useRef<StopFn | null>(null);
  const st = useRef({ lastFix: null as Fix | null, lastSent: null as { fix: Fix; speed: number } | null,
    t0: 0, inFlight: null as Promise<void> | null, pending: null as { fix: Fix; speed: number } | null });

  const patch = (p: Partial<FeedStatus>) => setStatus((s) => ({ ...s, ...p }));

  const stop = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    patch({ running: false });
  }, []);

  const pump = useCallback(async (): Promise<void> => {
    const s = st.current;
    if (s.inFlight || !s.pending || !sessionId) return;
    const { fix, speed } = s.pending;
    s.pending = null;
    const prev = s.lastSent;
    const started = performance.now();
    s.inFlight = (async () => {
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
        const entry = { fix, speed_mps: speed, res };
        setFeed((f) => (f.length >= KEEP ? [...f.slice(-KEEP + 1), entry] : [...f, entry]));
        setTracks((t) => ({ rl: t.rl.concat(res.rl.steps ?? []), driver: t.driver.concat(res.driver.steps ?? []) }));
        setStatus((x) => ({ ...x, sent: x.sent + 1, error: null, lastLatencyMs: Math.round(performance.now() - started) }));
      } catch (e) {
        patch({ error: (e as Error).message });
        // the session is gone or was replaced: further calls cannot succeed
        if (e instanceof ApiError && e.status === 409) stop();
      }
    })();
    await s.inFlight;
    s.inFlight = null;
    if (s.pending) await pump();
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
    setHere(fix);
    s.pending = { fix, speed };
    void pump();
  }, [pump]);

  /** The real train has arrived: send the last fix, then let the policy drive the RL sim to the end. */
  const finish = useCallback(async () => {
    if (!sessionId) return;
    stop();
    const s = st.current;
    while (s.inFlight || s.pending) {
      await (s.inFlight ?? pump());
    }
    patch({ finishing: true, error: null });
    try {
      const res = await api.finish(baseUrl, sessionId);
      setTracks((t) => ({ ...t, rl: t.rl.concat(res.rl.steps) }));
      patch({ finishing: false, finished: { arrived: res.arrived, sim_time_s: res.sim_time_s } });
    } catch (e) {
      patch({ finishing: false, error: (e as Error).message });
    }
  }, [baseUrl, sessionId, stop, pump]);

  const start = useCallback((source: Source, route: RouteGeometry | null, rate = 1) => {
    stop();
    st.current = { lastFix: null, lastSent: null, t0: 0, inFlight: null, pending: null };
    setFeed([]);
    setTracks(EMPTY);
    setHere(null);
    setStatus({ running: true, source, sent: 0, rejected: 0, lastProblem: null, error: null, lastLatencyMs: null,
      finishing: false, finished: null });
    const onErr = (msg: string) => patch({ error: msg });
    stopRef.current = source === "device"
      ? startDeviceGps(onFix, onErr)
      : startTestFeed(route!, onFix, { rate, onEnd: () => void finish() });
  }, [onFix, stop, finish]);

  return { feed, tracks, here, status, start, stop, finish };
}
