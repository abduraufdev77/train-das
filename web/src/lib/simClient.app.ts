// Phone app build (see vite.config.ts): the worker is inlined, since a separate worker file cannot be loaded
// from file://. If the WebView still refuses the worker, the simulation runs on the main thread.
import SimWorker from "../engine/sim.worker?worker&inline";
import { simulate } from "../engine/sim";
import type { SimRequest, SimResult } from "../engine/types";

let worker: Worker | null = null;
let broken = false;
let seq = 0;
const pending = new Map<number, { req: SimRequest; resolve: (r: SimResult) => void; reject: (e: Error) => void }>();

const onMain = (req: SimRequest) => new Promise<SimResult>((resolve, reject) => {
  // let the "calculating" state paint first
  setTimeout(() => { try { resolve(simulate(req)); } catch (e) { reject(e as Error); } }, 30);
});

function getWorker() {
  if (!worker && !broken) {
    try {
      worker = new SimWorker();
      worker.onmessage = (e: MessageEvent<{ id: number; result?: SimResult; error?: string }>) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        pending.delete(e.data.id);
        if (e.data.error) p.reject(new Error(e.data.error));
        else p.resolve(e.data.result!);
      };
      worker.onerror = () => {
        broken = true;
        worker?.terminate();
        worker = null;
        for (const [id, p] of pending) { pending.delete(id); onMain(p.req).then(p.resolve, p.reject); }
      };
    } catch {
      broken = true;
    }
  }
  return worker;
}

export function runSimulation(req: SimRequest): Promise<SimResult> {
  const w = getWorker();
  if (!w) return onMain(req);
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { req, resolve, reject });
    w.postMessage({ id, req });
  });
}
