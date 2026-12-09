/**
 * Quick checks of the four route files in the browser, before anything is sent.
 * The server checks them again in full (and checks the lon/lat track's length
 * against the links file); these catch the wrong file in the wrong slot.
 */

export type FileKind = "nodes" | "links" | "trains" | "geo";

export interface FileCheck {
  ok: boolean;
  /** one line describing what was found, e.g. "1,500 nodes, 24 stations" */
  summary: string;
  errors: string[];
  warnings: string[];
}

const MAX_BYTES = 50 * 1024 * 1024;
const isNum = (s: string | undefined) => s !== undefined && s !== "" && Number.isFinite(Number(s));
const fmt = (n: number) => n.toLocaleString("en-US");

function dataRows(text: string): string[][] {
  return text.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
}

function checkNodes(text: string): FileCheck {
  const rows = dataRows(text);
  const errors: string[] = [], warnings: string[] = [];
  const [head, ...nodes] = rows;
  if (!head || !isNum(head[0])) errors.push("line 2 should hold the node count and the x/y scales");
  const bad = nodes.findIndex((r) => r.length < 4 || !isNum(r[0]) || !isNum(r[1]) || !isNum(r[2]));
  if (bad >= 0) errors.push(`line ${bad + 3}: expected "id x y isTerminal dwell ..."`);
  if (nodes.length < 2) errors.push("needs at least 2 nodes");
  if (head && isNum(head[0]) && Number(head[0]) !== nodes.length)
    warnings.push(`header says ${head[0]} nodes, file has ${nodes.length}`);
  const stations = nodes.filter((r) => r[3] === "1").length;
  return { ok: !errors.length, errors, warnings, summary: `${fmt(nodes.length)} nodes, ${stations} stations` };
}

function checkLinks(text: string): FileCheck {
  const rows = dataRows(text);
  const errors: string[] = [], warnings: string[] = [];
  const [head, ...links] = rows;
  if (!head || !isNum(head[0])) errors.push("line 2 should hold the link count and scales");
  const bad = links.findIndex((r) => r.length < 8 || r.slice(0, 8).some((c) => !isNum(c)));
  if (bad >= 0) errors.push(`line ${bad + 3}: expected "id from to length speed signal grade curvature ..."`);
  if (!links.length) errors.push("has no links");
  const length = links.reduce((s, r) => s + (Number(r[3]) || 0), 0) * (Number(head?.[1]) || 1);
  if (links.some((r) => Number(r[4]) <= 0)) warnings.push("some links have a speed limit of 0");
  return { ok: !errors.length, errors, warnings, summary: `${fmt(links.length)} links, ${(length / 1000).toFixed(2)} km` };
}

function checkTrains(text: string): FileCheck {
  const rows = text.split(/\r?\n/).slice(2).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
  const errors: string[] = [];
  const first = rows[0];
  if (!first || first.length < 5) errors.push('line 3 should be "id path start friction locomotives cars"');
  else if (!/^\d+(,\d+)+$/.test(first[1])) errors.push(`the path "${first[1]}" should be node ids joined by commas`);
  const path = first?.[1]?.split(",") ?? [];
  return {
    ok: !errors.length, errors, warnings: [],
    summary: path.length > 1 ? `path ${path[0]} → ${path[path.length - 1]}` : "",
  };
}

const LON = ["lon", "lng", "long", "longitude"], LAT = ["lat", "latitude"], ID = ["node_id", "node", "id", "nodeid"];

/** lon/lat points of the geo table (same rules as the server's geo.parse_geo_table). */
export function parseGeo(text: string): { ids: (number | null)[]; points: [number, number][] } {
  const t = text.trim();
  if (t.startsWith("{")) {
    const queue: unknown[] = [JSON.parse(t)];
    while (queue.length) {
      const o = queue.shift() as { type?: string; coordinates?: number[][]; geometry?: unknown; features?: unknown[] } | null;
      if (!o || typeof o !== "object") continue;
      if (o.type === "LineString") {
        const pts = (o.coordinates ?? []).map((c) => [Number(c[0]), Number(c[1])] as [number, number]);
        return { ids: pts.map(() => null), points: pts };
      }
      if (o.type === "Feature") queue.push(o.geometry);
      if (o.type === "FeatureCollection") queue.push(...(o.features ?? []));
    }
    throw new Error("GeoJSON has no LineString");
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
  const delim = [",", "\t", ";"].find((d) => lines.slice(0, 20).join("\n").includes(d));
  let rows = lines.map((l) => (delim ? l.split(delim) : l.trim().split(/\s+/)).map((c) => c.trim()));
  const head = rows[0]?.map((c) => c.toLowerCase()) ?? [];
  let lonI: number, latI: number, idI: number;
  if (head.some((c) => !isNum(c))) {
    lonI = head.findIndex((h) => LON.includes(h));
    latI = head.findIndex((h) => LAT.includes(h));
    idI = head.findIndex((h) => ID.includes(h));
    if (lonI < 0 || latI < 0) throw new Error(`header ${rows[0].join(",")} needs a lon and a lat column`);
    rows = rows.slice(1);
  } else if (head.length === 2) [idI, lonI, latI] = [-1, 0, 1];
  else [idI, lonI, latI] = [0, 1, 2];
  const ids: (number | null)[] = [], points: [number, number][] = [];
  rows.forEach((r, i) => {
    const lon = Number(r[lonI]), lat = Number(r[latI]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error(`row ${i + 2}: cannot read ${r.join(",")}`);
    ids.push(idI >= 0 && isNum(r[idI]) ? Number(r[idI]) : null);
    points.push([lon, lat]);
  });
  return { ids, points };
}

/** Length of a lon/lat polyline on the WGS84 ellipsoid (as the server measures it). */
export function polylineLength(points: [number, number][]): number {
  const a = 6378137, e2 = 6.69437999014e-3, r = Math.PI / 180;
  let L = 0;
  for (let i = 1; i < points.length; i++) {
    const mid = ((points[i][1] + points[i - 1][1]) / 2) * r;
    const w = Math.sqrt(1 - e2 * Math.sin(mid) ** 2);
    const m = (a * (1 - e2)) / w ** 3, n = a / w;
    L += Math.hypot(m * (points[i][1] - points[i - 1][1]) * r, n * Math.cos(mid) * (points[i][0] - points[i - 1][0]) * r);
  }
  return L;
}

function checkGeo(text: string): FileCheck {
  const errors: string[] = [], warnings: string[] = [];
  let parsed: ReturnType<typeof parseGeo>;
  try {
    parsed = parseGeo(text);
  } catch (e) {
    return { ok: false, errors: [(e as Error).message], warnings, summary: "" };
  }
  const { ids, points } = parsed;
  if (points.length < 2) errors.push("needs at least 2 points");
  if (points.some(([lo, la]) => Math.abs(lo) > 180 || Math.abs(la) > 90))
    errors.push("values outside ±180 / ±90: swapped columns, or projected (x/y) coordinates instead of lon/lat?");
  const withIds = ids.filter((i) => i !== null).length;
  const L = errors.length ? 0 : polylineLength(points);
  return {
    ok: !errors.length, errors, warnings,
    summary: `${fmt(points.length)} points${withIds ? ` (${fmt(withIds)} with node ids)` : ""}, ${(L / 1000).toFixed(3)} km`,
  };
}

const CHECKS: Record<FileKind, (t: string) => FileCheck> = {
  nodes: checkNodes, links: checkLinks, trains: checkTrains, geo: checkGeo,
};

export async function checkFile(kind: FileKind, file: File): Promise<FileCheck> {
  if (file.size === 0) return { ok: false, errors: ["the file is empty"], warnings: [], summary: "" };
  if (file.size > MAX_BYTES) return { ok: false, errors: ["the file is larger than 50 MB"], warnings: [], summary: "" };
  const text = await file.text();
  if (text.includes("\u0000")) return { ok: false, errors: ["not a text file"], warnings: [], summary: "" };
  try {
    return CHECKS[kind](text);
  } catch (e) {
    return { ok: false, errors: [(e as Error).message], warnings: [], summary: "" };
  }
}
