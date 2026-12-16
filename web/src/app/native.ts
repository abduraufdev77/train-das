/**
 * The bridge to the Android app around this page (../../../app/App.tsx). Calls go out with postMessage
 * and come back through window.__native.reply; the trip service's status and the server's state messages
 * arrive through window.__native.emit.
 */
type Fn = (data: unknown) => void;

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(msg: string): void };
    __native?: { reply(id: number, ok: boolean, data: unknown): void; emit(event: string, data: unknown): void };
  }
}

let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const listeners = new Map<string, Set<Fn>>();

window.__native = {
  reply(id, ok, data) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (ok) p.resolve(data);
    else p.reject(new Error(String(data)));
  },
  emit(event, data) {
    listeners.get(event)?.forEach((fn) => fn(data));
  },
};

export const hasNative = () => !!window.ReactNativeWebView;

export function call<T>(cmd: string, args?: unknown): Promise<T> {
  if (!window.ReactNativeWebView) return Promise.reject(new Error("native"));
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    window.ReactNativeWebView!.postMessage(JSON.stringify({ id, cmd, args }));
  });
}

export function on<T>(event: string, fn: (data: T) => void): () => void {
  let set = listeners.get(event);
  if (!set) listeners.set(event, (set = new Set()));
  set.add(fn as Fn);
  return () => set!.delete(fn as Fn);
}
