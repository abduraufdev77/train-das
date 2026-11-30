/// <reference lib="webworker" />
import { simulate } from "./sim";
import type { SimRequest } from "./types";

self.onmessage = (e: MessageEvent<{ id: number; req: SimRequest }>) => {
  try {
    const result = simulate(e.data.req);
    (self as DedicatedWorkerGlobalScope).postMessage({ id: e.data.id, result });
  } catch (err) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id: e.data.id, error: (err as Error).message });
  }
};
