/**
 * Watching a trip the phone does not record (the virtual train, a replay, or a second
 * screen): state messages from ws://laptop/ws/watch?trip=…, reconnecting on loss.
 * Only while the app is open; recording never depends on this.
 */
import type { TripState } from '../native/trip';

export function watchTrip(
  wsBase: string,
  trip: string,
  onState: (s: TripState) => void,
  onFinished: () => void,
  onLink: (up: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let tries = 0;

  const open = () => {
    if (closed) return;
    ws = new WebSocket(`${wsBase}/ws/watch?trip=${encodeURIComponent(trip)}`);
    ws.onopen = () => {
      tries = 0;
      onLink(true);
    };
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data));
        if (m.type === 'state') onState(m);
        if (m.type === 'finished') onFinished();
      } catch {
        // ignore a broken message
      }
    };
    ws.onclose = () => {
      onLink(false);
      if (closed) return;
      const delay = [1000, 2000, 5000, 10000][Math.min(tries++, 3)];
      timer = setTimeout(open, delay);
    };
    ws.onerror = () => ws?.close();
  };
  open();
  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    ws?.close();
  };
}
