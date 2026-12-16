import type { RlPlan, RouteData, StockCatalog, Timetable } from "../engine/types";
import { IS_APP } from "./env";

export interface StaticFiles {
  route: RouteData; geo: GeoJSON.FeatureCollection; stock: StockCatalog; defaults: Timetable; rl: RlPlan | null;
}

/** The line, trains, timetable and RL plan: fetched on the web, built into the page in the phone app. */
export async function loadStatic(): Promise<StaticFiles> {
  if (IS_APP) {
    const [route, geo, stock, defaults, rl] = await Promise.all([
      import("../../public/data/route.json"), import("../../public/data/route.geojson?raw"),
      import("../../public/data/rolling_stock.json"), import("../../public/data/timetable_default.json"),
      import("../../public/data/rl_plan.json"),
    ]);
    return {
      route: route.default as unknown as RouteData, geo: JSON.parse(geo.default), stock: stock.default as unknown as StockCatalog,
      defaults: defaults.default as unknown as Timetable, rl: rl.default as unknown as RlPlan,
    };
  }
  const base = import.meta.env.BASE_URL + "data/";
  const load = (f: string) => fetch(base + f).then((r) => { if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.json(); });
  const [route, geo, stock, defaults, rl] = await Promise.all([load("route.json"), load("route.geojson"), load("rolling_stock.json"),
    load("timetable_default.json"), load("rl_plan.json").catch(() => null)]);
  return { route, geo, stock, defaults, rl };
}
