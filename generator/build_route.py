"""Build the static route model (geometry, stations, infrastructure, gradient, speed limits).

Inputs  : data/raw/osm_railway_corridor.json   (Overpass extract, see overpass_query.txt)
          data/raw/elevation_srtm30m.json      (fetched once from api.opentopodata.org, cached)
          data/rl/original/result_50m.csv      (RL dataset: station distances and speed limits)

Distances and speed limits are the RL dataset's (speed_plan_50m / result_50m): the user confirmed they are the
real ones. OSM gives the geometry for the map, SRTM the elevation; both are stretched onto the RL distances
piecewise-linearly between stations, so every station sits at exactly its RL distance.
Outputs : data/route/*.csv, *.geojson, route.json

Run:  python3 -I generator/build_route.py <project_root>
"""
import csv
import heapq
import json
import math
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from geo import haversine, moving_average, project_point, resample, sample_polyline, to_latlon, to_xy  # noqa: E402
from import_rl import rl_stops  # noqa: E402
from stations import SCOPE_FIRST, STATIONS  # noqa: E402

STEP = 10.0  # internal geometry resolution, m
PROFILE_STEP = 50.0  # published profile resolution, m


# ----------------------------------------------------------------------------- OSM graph
def load_osm(path):
    els = json.load(open(path))["elements"]
    nodes = {e["id"]: e for e in els if e["type"] == "node"}
    ways = [e for e in els if e["type"] == "way" and e.get("tags", {}).get("railway") == "rail"]
    return nodes, ways


def edge_weight(tags, length):
    w = length
    if tags.get("electrified") != "contact_line":
        w *= 4.0  # the passenger line is electrified 25 kV; avoid unelectrified spurs
    if tags.get("service") in ("yard", "spur"):
        w *= 3.0
    elif tags.get("service") == "siding":
        w *= 1.6
    return w


def build_graph(ways):
    adj, coord, edge_way = {}, {}, {}
    for w in ways:
        ids, geom = w["nodes"], w["geometry"]
        for (a, ga), (b, gb) in zip(zip(ids, geom), zip(ids[1:], geom[1:])):
            coord[a] = (ga["lat"], ga["lon"])
            coord[b] = (gb["lat"], gb["lon"])
            L = haversine(ga["lat"], ga["lon"], gb["lat"], gb["lon"])
            wt = edge_weight(w["tags"], L)
            adj.setdefault(a, []).append((b, wt))
            adj.setdefault(b, []).append((a, wt))
            edge_way[(a, b)] = edge_way[(b, a)] = w
    return adj, coord, edge_way


def dijkstra(adj, src, dst):
    dist, prev, pq = {src: 0.0}, {}, [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == dst:
            break
        if d > dist.get(u, 1e18):
            continue
        for v, w in adj.get(u, ()):
            nd = d + w
            if nd < dist.get(v, 1e18):
                dist[v], prev[v] = nd, u
                heapq.heappush(pq, (nd, v))
    path, u = [dst], dst
    while u != src:
        u = prev[u]
        path.append(u)
    return path[::-1]


def nearest_node(coord, adj, lat, lon, electrified_nodes):
    best, bid = 1e18, None
    for nid in electrified_nodes:
        la, lo = coord[nid]
        d = haversine(lat, lon, la, lo)
        if d < best:
            best, bid = d, nid
    return bid, best


# ----------------------------------------------------------------------------- elevation
def fetch_elevation(latlons, cache_path):
    if os.path.exists(cache_path):
        cached = json.load(open(cache_path))
        if len(cached["points"]) == len(latlons):
            return [p["elevation"] for p in cached["points"]]
    out = []
    for i in range(0, len(latlons), 100):
        chunk = latlons[i : i + 100]
        locs = "|".join(f"{la:.6f},{lo:.6f}" for la, lo in chunk)
        url = "https://api.opentopodata.org/v1/srtm30m?locations=" + locs
        req = urllib.request.Request(url, headers={"User-Agent": "rail-dataset-generator/0.1"})
        res = json.load(urllib.request.urlopen(req, timeout=60))
        out.extend(r["elevation"] for r in res["results"])
        time.sleep(1.1)  # public API limit: 1 request / second
    json.dump(
        {
            "source": "OpenTopoData srtm30m (NASA SRTM GL1, 30 m)",
            "points": [{"lat": la, "lon": lo, "elevation": e} for (la, lo), e in zip(latlons, out)],
        },
        open(cache_path, "w"),
    )
    return out


# ----------------------------------------------------------------------------- RL distances and limits
RL_LIMIT_REASON = "RL dataset (speed_plan_50m)"


def load_rl_frame(root):
    """Stop positions (m from Toshkent-Janubiy) and the 50 m speed-limit rows of the RL dataset."""
    rows = list(csv.DictReader(open(os.path.join(root, "data", "rl", "original", "result_50m.csv"))))
    up = sorted((r for r in rows if r["direction"] == "up"), key=lambda r: float(r["s_m"]))
    return {"stops": rl_stops(rows), "limits": [(float(r["s_m"]), float(r["limit_kmh"])) for r in up]}


def interp_ext(x, xs, ys):
    """Piecewise-linear map through the knots, slope 1 outside them."""
    if x <= xs[0]:
        return ys[0] + (x - xs[0])
    if x >= xs[-1]:
        return ys[-1] + (x - xs[-1])
    for k in range(1, len(xs)):
        if x <= xs[k]:
            return ys[k - 1] + (x - xs[k - 1]) * (ys[k] - ys[k - 1]) / (xs[k] - xs[k - 1])
    return ys[-1]


# ----------------------------------------------------------------------------- main build
def main(root):
    raw = os.path.join(root, "data", "raw")
    outdir = os.path.join(root, "data", "route")
    nodes, ways = load_osm(os.path.join(raw, "osm_railway_corridor.json"))
    osm_ts = json.load(open(os.path.join(raw, "osm_railway_corridor.json")))["osm3s"]["timestamp_osm_base"]
    adj, coord, edge_way = build_graph(ways)
    electrified = {
        n for w in ways if w["tags"].get("electrified") == "contact_line" for n in w["nodes"]
    }

    # waypoints: every station with an OSM node (snapped onto the electrified track)
    wps = []
    for sid, osm_id, *_ in STATIONS:
        if osm_id is None:
            continue
        n = nodes[osm_id]
        nid, d = nearest_node(coord, adj, n["lat"], n["lon"], electrified)
        wps.append((sid, nid, d))
        if d > 150:
            print(f"WARN {sid}: station node {d:.0f} m from track", file=sys.stderr)

    path = [wps[0][1]]
    for (_, a, _), (_, b, _) in zip(wps, wps[1:]):
        path += dijkstra(adj, a, b)[1:]
    # remove immediate back-tracking (A-B-A) produced by snapping
    clean = []
    for nid in path:
        if len(clean) >= 2 and clean[-2] == nid:
            clean.pop()
            continue
        if not clean or clean[-1] != nid:
            clean.append(nid)
    path = clean

    xy = [to_xy(*coord[n]) for n in path]
    # cumulative chainage of every OSM node on the path
    node_ch = [0.0]
    for (x1, y1), (x2, y2) in zip(xy, xy[1:]):
        node_ch.append(node_ch[-1] + math.hypot(x2 - x1, y2 - y1))
    pts, ch = resample(xy, STEP)  # first pass: OSM distances

    # ---- stations
    st_rows = []
    for sid, osm_id, name, ru, kind, dwell, express in STATIONS:
        if osm_id is None:
            st_rows.append({"id": sid, "osm": None})
            continue
        n = nodes[osm_id]
        c, off = project_point(pts, ch, *to_xy(n["lat"], n["lon"]))
        st_rows.append({"id": sid, "osm": osm_id, "ch": c, "offset": off})
    by_id = {r["id"]: r for r in st_rows}
    zero = by_id[SCOPE_FIRST]["ch"]

    # ---- RL distances: station i sits at zero + RL stop i; the OSM line is stretched in between
    rl = load_rl_frame(root)
    if len(rl["stops"]) != len(STATIONS):
        raise SystemExit(f"RL dataset has {len(rl['stops'])} stops, the station list {len(STATIONS)}")
    k_osm = [by_id[s[0]]["ch"] for s in STATIONS]
    k_new = [zero + p for p in rl["stops"]]
    for sid, a, b in zip([s[0] for s in STATIONS], k_osm, k_new):
        by_id[sid]["osm_km"] = (a - zero) / 1000.0
    f = lambda c: interp_ext(c, k_osm, k_new)  # noqa: E731  OSM distance -> real (RL) distance
    finv = lambda c: interp_ext(c, k_new, k_osm)  # noqa: E731
    pts0, ch0 = pts, ch
    i_first = -int(zero // STEP)
    i_last = int(math.ceil((max(f(ch0[-1]), k_new[-1]) - zero) / STEP)) + 1
    ch = [zero + i * STEP for i in range(i_first, i_last + 1)]
    pts = sample_polyline(xy, [finv(c) for c in ch])
    node_ch = [f(c) for c in node_ch]
    for r in st_rows:
        r["ch"] = f(r["ch"])

    def km(c):
        return (c - zero) / 1000.0

    # ---- infrastructure on the path
    path_set = {n: i for i, n in enumerate(path)}
    crossings, switches = [], []
    for nid, i in path_set.items():
        t = nodes.get(nid, {}).get("tags", {})
        if t.get("railway") == "level_crossing":
            crossings.append((node_ch[i], nid, t))
        elif t.get("railway") == "switch":
            switches.append((node_ch[i], nid, t))
    bridges, cur = [], None
    for i, (a, b) in enumerate(zip(path, path[1:])):
        w = edge_way.get((a, b))
        isb = w is not None and w["tags"].get("bridge") in ("yes", "viaduct")
        if isb:
            if cur and abs(cur[1] - node_ch[i]) < 1:
                cur[1] = node_ch[i + 1]
            else:
                cur = [node_ch[i], node_ch[i + 1], w["tags"].get("bridge:name") or w["tags"].get("name")]
                bridges.append(cur)
    # ---- elevation (SRTM every 100 m) -> smoothed -> 500 m design-profile elements
    # (sampled on the first-pass OSM points, which the cache was made for, then moved onto the real distances)
    sample_idx = list(range(0, len(pts0), 10))
    if sample_idx[-1] != len(pts0) - 1:
        sample_idx.append(len(pts0) - 1)
    ll = [to_latlon(*pts0[i]) for i in sample_idx]
    elev_raw = fetch_elevation(ll, os.path.join(raw, "elevation_srtm30m.json"))
    elev_s = moving_average(elev_raw, 5)  # +-500 m window removes SRTM noise, cuts and fills

    def interp(xs, ys, x):
        if x <= xs[0]:
            return ys[0]
        for k in range(1, len(xs)):
            if x <= xs[k]:
                t = (x - xs[k - 1]) / (xs[k] - xs[k - 1])
                return ys[k - 1] + t * (ys[k] - ys[k - 1])
        return ys[-1]

    xs_e = [f(ch0[i]) for i in sample_idx]
    ELEM = 500.0
    bounds = [ch[0] + b * ELEM for b in range(int((ch[-1] - ch[0]) // ELEM) + 1)] + [ch[-1]]
    bz = [interp(xs_e, elev_s, c) for c in bounds]
    # clamp grades to +-15 permille (ruling grade of a 1520 mm suburban line) and re-integrate
    for k in range(1, len(bounds)):
        g = (bz[k] - bz[k - 1]) / (bounds[k] - bounds[k - 1])
        g = max(-0.015, min(0.015, g))
        bz[k] = bz[k - 1] + g * (bounds[k] - bounds[k - 1])
    elev = [interp(bounds, bz, c) for c in ch]
    grade = []  # permille, positive = uphill in chainage direction (towards Xo'jakent)
    for c in ch:
        k = min(len(bounds) - 2, int((c - ch[0]) // ELEM))
        grade.append(1000.0 * (bz[k + 1] - bz[k]) / (bounds[k + 1] - bounds[k]))

    # ---- curvature: heading change over a 200 m base
    n, H = len(pts), 10
    hd = [math.atan2(pts[min(i + 1, n - 1)][1] - pts[max(i - 1, 0)][1],
                     pts[min(i + 1, n - 1)][0] - pts[max(i - 1, 0)][0]) for i in range(n)]
    radius = []
    for i in range(n):
        a, c = max(0, i - H), min(n - 1, i + H)
        d = (hd[c] - hd[a] + math.pi) % (2 * math.pi) - math.pi
        radius.append(min(1e4, abs((ch[c] - ch[a]) / d)) if abs(d) > 1e-6 else 1e4)
    radius = [min(radius[max(0, i - 2): i + 3]) if radius[i] < 1e4 else 1e4 for i in range(n)]

    # ---- infrastructure kept for the data files (not used for limits any more)
    crossings.sort(key=lambda q: q[0])
    dedup = []
    for q in crossings:  # double-track crossings appear as two OSM nodes ~10 m apart
        if dedup and q[0] - dedup[-1][0] < 30:
            continue
        dedup.append(q)
    crossings = dedup

    # ---- speed limits: the RL dataset's 50 m rows (row at d holds for [d, d + 50 m)), Toshkent-Janubiy = 0
    lim_rows = rl["limits"]

    def rl_limit(c):
        d = c - zero
        i = max(0, min(len(lim_rows) - 1, int(math.floor(d / 50.0 + 1e-9))))
        return lim_rows[i][1]

    static_limit = [rl_limit(c) for c in ch]
    static_limit = [int(v) if float(v).is_integer() else v for v in static_limit]
    line_speed = static_limit[:]
    limit_reason = [RL_LIMIT_REASON] * n
    zones, i = [], 0
    while i < n:
        j = i
        while j + 1 < n and static_limit[j + 1] == static_limit[i]:
            j += 1
        zones.append((ch[i], ch[min(j + 1, n - 1)], static_limit[i], RL_LIMIT_REASON, "rl_dataset"))
        i = j + 1

    stats = {
        "path_nodes": len(path),
        "length_m": ch[-1],
        "crossings": len(crossings),
        "switches": len(switches),
        "bridges": [(round(km(a), 3), round(b - a), n) for a, b, n in bridges],
        "stations": [(r["id"], round(km(r["ch"]), 3), None if r["offset"] is None else round(r["offset"]))
                     for r in st_rows],
    }
    return locals()


TRAIN_LENGTH_DEFAULT = 121.0  # 6-car ER9E, m (for the published effective-limit columns)


def write_outputs(L, root):
    out = os.path.join(root, "data", "route")
    os.makedirs(out, exist_ok=True)
    pts, ch, zero = L["pts"], L["ch"], L["zero"]
    by_id, n = L["by_id"], len(L["pts"])
    meta = {s[0]: s for s in STATIONS}
    ll = [to_latlon(*p) for p in pts]

    # restrict everything to the simulation scope (Toshkent-Janubiy .. Xo'jakent)
    i0 = min(range(n), key=lambda i: abs(ch[i] - zero))
    i1 = min(range(n), key=lambda i: abs(ch[i] - by_id["XJK"]["ch"]))
    idx = list(range(i0, i1 + 1))
    km = [(ch[i] - zero) / 1000.0 for i in idx]
    length_m = ch[i1] - ch[i0]

    def kmc(c):
        return round((c - zero) / 1000.0, 3)

    # ---------------- stations.csv
    st_sorted = sorted(L["st_rows"], key=lambda r: r["ch"])
    rows, prev = [], None
    for r in st_sorted:
        sid, osm, name, ru, kind, dwell, express = meta[r["id"]]
        k = min(range(n), key=lambda i: abs(ch[i] - r["ch"]))
        in_scope = r["ch"] >= zero - 1
        rows.append({
            "station_id": sid, "name_uz": name, "name_ru": ru,
            "kind": kind, "lat": round(ll[k][0], 6), "lon": round(ll[k][1], 6),
            "km": kmc(r["ch"]),
            "dist_from_prev_km": "" if prev is None or not in_scope or prev < zero - 1 else round((r["ch"] - prev) / 1000, 3),
            "elevation_m": round(L["elev"][k], 1), "planned_dwell_s": dwell,
            "express_stop": int(express), "in_scope": int(in_scope),
            "osm_km": round(r["osm_km"], 3),
            "position_source": "km: RL dataset; map: osm:%d" % osm,
        })
        prev = r["ch"]
    write_csv(os.path.join(out, "stations.csv"), rows)

    # ---------------- infrastructure.csv
    infra = []
    for c, nid, t in L["crossings"]:
        if zero <= c <= ch[i1]:
            infra.append({"type": "level_crossing", "km_start": kmc(c), "km_end": kmc(c), "length_m": 0,
                          "detail": "barrier=" + t.get("crossing:barrier", "unknown"), "osm_id": nid})
    for c, nid, t in L["switches"]:
        if zero <= c <= ch[i1]:
            infra.append({"type": "switch", "km_start": kmc(c), "km_end": kmc(c), "length_m": 0,
                          "detail": t.get("railway:switch", ""), "osm_id": nid})
    for a, b, nm in L["bridges"]:
        if zero <= a <= ch[i1]:
            infra.append({"type": "bridge", "km_start": kmc(a), "km_end": kmc(b), "length_m": round(b - a),
                          "detail": nm or "", "osm_id": ""})
    infra.sort(key=lambda r: r["km_start"])
    write_csv(os.path.join(out, "infrastructure.csv"), infra)

    # ---------------- speed_limits.csv  (zones as defined + resulting piecewise static limit)
    zrows = []
    for a, b, v, r, src in sorted(L["zones"], key=lambda z: z[0]):
        a2, b2 = max(a, zero), min(b, ch[i1])
        if b2 <= a2:
            continue
        zrows.append({"km_start": kmc(a2), "km_end": kmc(b2), "limit_kmh": v, "reason": r, "source": src})
    write_csv(os.path.join(out, "speed_restriction_zones.csv"), zrows)

    seg, cur = [], None
    for i in idx:
        key = (L["static_limit"][i], L["limit_reason"][i])
        if cur and cur[2] == key[0] and cur[3] == key[1]:
            cur[1] = ch[i]
        else:
            if cur:
                seg.append(cur)
            cur = [ch[i], ch[i], key[0], key[1]]
    seg.append(cur)
    for k in range(len(seg) - 1):
        seg[k][1] = seg[k + 1][0]
    write_csv(os.path.join(out, "speed_limits_static.csv"),
              [{"km_start": kmc(a), "km_end": kmc(b), "limit_kmh": v, "reason": r} for a, b, v, r in seg])

    # ---------------- route.json (10 m arrays used by the simulator and the map app)
    lim = [L["static_limit"][i] for i in idx]
    nL = int(TRAIN_LENGTH_DEFAULT // STEP)
    eff_up = [min(lim[max(0, k - nL): k + 1]) for k in range(len(idx))]
    eff_dn = [min(lim[k: k + nL + 1]) for k in range(len(idx))]
    route = {
        "name": "Toshkent-Janubiy - Xo'jakent",
        "step_m": STEP, "length_m": round(length_m, 1),
        "chainage_origin": "Toshkent-Janubiy (km 0.000), increasing towards Xo'jakent",
        "lat": [round(ll[i][0], 6) for i in idx], "lon": [round(ll[i][1], 6) for i in idx],
        "km": [round(k, 3) for k in km],
        "elevation_m": [round(L["elev"][i], 2) for i in idx],
        "gradient_permille": [round(L["grade"][i], 2) for i in idx],
        "curve_radius_m": [round(L["radius"][i]) for i in idx],
        "line_speed_kmh": [L["line_speed"][i] for i in idx],
        "static_limit_kmh": lim,
        "limit_reason": [L["limit_reason"][i] for i in idx],
        "stations": [{"id": r["station_id"], "name": r["name_uz"], "km": r["km"], "kind": r["kind"],
                      "dwell_s": r["planned_dwell_s"], "express": r["express_stop"],
                      "lat": r["lat"], "lon": r["lon"]} for r in rows if r["in_scope"]],
        "sources": {
            "geometry": "OpenStreetMap contributors (ODbL), Overpass extract " + L["osm_ts"],
            "elevation": "SRTM GL1 30 m via OpenTopoData, smoothed, 500 m profile elements",
            "distances_and_speed_limits": "RL dataset (ERL speed_plan_50m / result_50m); OSM geometry stretched onto it",
            "timetable": "tashtrans.uz, 11.2026",
        },
    }
    json.dump(route, open(os.path.join(out, "route.json"), "w"), ensure_ascii=False, separators=(",", ":"))

    # ---------------- route_profile_50m.csv
    stations_in = [r for r in rows if r["in_scope"]]
    prof = []
    k_step = int(PROFILE_STEP // STEP)
    for k in range(0, len(idx), k_step):
        i = idx[k]
        x = km[k]
        nxt_up = next((s for s in stations_in if s["km"] > x + 1e-6), None)
        nxt_dn = next((s for s in reversed(stations_in) if s["km"] < x - 1e-6), None)
        prof.append({
            "km": round(x, 3), "lat": route["lat"][k], "lon": route["lon"][k],
            "elevation_m": route["elevation_m"][k], "gradient_permille": route["gradient_permille"][k],
            "curve_radius_m": route["curve_radius_m"][k] if route["curve_radius_m"][k] < 10000 else "",
            "line_speed_kmh": route["line_speed_kmh"][k], "static_limit_kmh": lim[k],
            "limit_reason": route["limit_reason"][k],
            "effective_limit_up_kmh": eff_up[k], "effective_limit_down_kmh": eff_dn[k],
            "next_station_up": nxt_up["station_id"] if nxt_up else "",
            "dist_to_next_up_m": round((nxt_up["km"] - x) * 1000) if nxt_up else "",
            "next_station_down": nxt_dn["station_id"] if nxt_dn else "",
            "dist_to_next_down_m": round((x - nxt_dn["km"]) * 1000) if nxt_dn else "",
        })
    write_csv(os.path.join(out, "route_profile_50m.csv"), prof)

    # ---------------- route.geojson (for the map)
    feats = [{"type": "Feature", "properties": {"kind": "route", "name": route["name"], "length_m": route["length_m"]},
              "geometry": {"type": "LineString", "coordinates": [[route["lon"][k], route["lat"][k]] for k in range(0, len(idx), 2)]}}]
    for s in rows:
        feats.append({"type": "Feature", "properties": {"kind": "station", "station_type": s["kind"], **{k: s[k] for k in ("station_id", "name_uz", "name_ru", "km", "planned_dwell_s", "express_stop", "in_scope")}},
                      "geometry": {"type": "Point", "coordinates": [s["lon"], s["lat"]]}})
    for a, b, v, r in seg:
        ka, kb = idx.index(min(idx, key=lambda i: abs(ch[i] - a))), idx.index(min(idx, key=lambda i: abs(ch[i] - b)))
        coords = [[route["lon"][k], route["lat"][k]] for k in range(ka, kb + 1)]
        if len(coords) >= 2:
            feats.append({"type": "Feature", "properties": {"kind": "speed_limit", "limit_kmh": v, "reason": r, "km_start": kmc(a), "km_end": kmc(b)},
                          "geometry": {"type": "LineString", "coordinates": coords}})
    for f in infra:
        if f["type"] == "level_crossing":
            k = min(range(len(idx)), key=lambda q: abs(km[q] - f["km_start"]))
            feats.append({"type": "Feature", "properties": {"kind": "level_crossing", **f},
                          "geometry": {"type": "Point", "coordinates": [route["lon"][k], route["lat"][k]]}})
    json.dump({"type": "FeatureCollection", "features": feats}, open(os.path.join(out, "route.geojson"), "w"),
              ensure_ascii=False)

    return {"length_km": round(length_m / 1000, 3), "stations": len(stations_in), "crossings": sum(f["type"] == "level_crossing" for f in infra),
            "bridges": sum(f["type"] == "bridge" for f in infra), "limit_segments": len(seg),
            "elev_start": route["elevation_m"][0], "elev_end": route["elevation_m"][-1],
            "max_grade": max(route["gradient_permille"]), "min_grade": min(route["gradient_permille"])}


def write_csv(path, rows):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    root = sys.argv[1]
    L = main(root)
    print(json.dumps(write_outputs(L, root), ensure_ascii=False))
