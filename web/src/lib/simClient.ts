import type { SimRequest, SimResult } from "../engine/types";

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (r: SimResult) => void; reject: (e: Error) => void }>();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL("../engine/sim.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: SimResult; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result!);
    };
  }
  return worker;
}

/** Runs the physics + DAS simulation off the main thread. */
export function runSimulation(req: SimRequest): Promise<SimResult> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, req });
  });
}
