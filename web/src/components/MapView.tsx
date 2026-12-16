import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import { useApp } from "../store";
import { clock, sampleAt } from "../lib/format";
import { dict, useT } from "../lib/i18n";
import type { Direction, RouteData, SimResult } from "../engine/types";

/** A station card's timetable: the scheduled time (arrival at the last stop), and when the train left it. */
export interface CardStop { time: string | null; departed: string | null; last: boolean }
/** Where the train is, in route kilometres (from Toshkent-Janubiy), and the trip's stops. */
export interface FeedTrain {
  /** changes when the trip changes */
  key: unknown;
  kmRoute: number;
  dir: Direction;
  /** null: no timetable (the cards show distances only) */
  stops: Map<string, CardStop> | null;
  /** route km of the trip's ends; stations outside get no card (null: the whole line) */
  range: [number, number] | null;
}
/** A train that is not the simulator's (the phone app's live trip). get() is called every frame while active. */
export interface TrainFeed {
  get(): FeedTrain | null;
  subscribe(cb: () => void): () => void;
  active(): boolean;
}

const STYLE = "https://tiles.openfreemap.org/styles/liberty";
const C_AHEAD = "#0f7a6c";
const C_DONE = "#9aa7a2";
/** Camera tilt while following: high enough to see the line ahead, not a flat "horizon" view. */
const FOLLOW_PITCH = 38;
const FOLLOW_ZOOM = 15.4;
const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// Top-down modern EMU (nose up): aerodynamic cab, tinted windscreen, teal/amber livery, roof equipment.
const TRAIN_SVG = `<svg viewBox="0 0 34 104" width="34" height="104" aria-hidden="true">
  <defs>
    <linearGradient id="tr-body" x1="0" x2="1">
      <stop offset="0" stop-color="#c9d3cf"/><stop offset=".18" stop-color="#f4f7f6"/>
      <stop offset=".82" stop-color="#f4f7f6"/><stop offset="1" stop-color="#c3cdc9"/>
    </linearGradient>
    <linearGradient id="tr-glass" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#5d7c8a"/><stop offset="1" stop-color="#16262d"/>
    </linearGradient>
  </defs>
  <ellipse cx="17" cy="56" rx="15" ry="47" fill="rgba(10,25,20,.18)"/>
  <path d="M5 34 C5 14 10 4 17 2 C24 4 29 14 29 34 V96 Q29 101 24 101 H10 Q5 101 5 96 Z" fill="url(#tr-body)" stroke="#0f3b34" stroke-width="1.4"/>
  <path d="M5.6 30 C6.5 15 11 6.5 17 4.6 C23 6.5 27.5 15 28.4 30 C24 27.6 10 27.6 5.6 30 Z" fill="#0f3b34"/>
  <path d="M9 22.5 C10.5 14 13.5 9.6 17 8.6 C20.5 9.6 23.5 14 25 22.5 C21 21 13 21 9 22.5 Z" fill="url(#tr-glass)"/>
  <path d="M11.5 14.5 Q14 11 17 10.6" stroke="#ffffff" stroke-opacity=".55" stroke-width="1" fill="none"/>
  <circle cx="9.6" cy="27.4" r="1.1" fill="#fff6d6"/><circle cx="24.4" cy="27.4" r="1.1" fill="#fff6d6"/>
  <rect x="5" y="31" width="2.4" height="66" rx="1" fill="#f2a516"/>
  <rect x="26.6" y="31" width="2.4" height="66" rx="1" fill="#f2a516"/>
  <rect x="11" y="38" width="12" height="9" rx="2.5" fill="#dfe6e3" stroke="#a9b6b1" stroke-width=".8"/>
  <path d="M12 56 L17 51.5 L22 56 L17 60.5 Z" fill="none" stroke="#33443e" stroke-width="1.2"/>
  <path d="M17 51.5 V47" stroke="#33443e" stroke-width="1"/>
  <rect x="11" y="68" width="12" height="7" rx="2.5" fill="#dfe6e3" stroke="#a9b6b1" stroke-width=".8"/>
  <rect x="11" y="82" width="12" height="7" rx="2.5" fill="#dfe6e3" stroke="#a9b6b1" stroke-width=".8"/>
  <path d="M8 63 H26" stroke="#a9b6b1" stroke-width=".8"/>
</svg>`;

function geometry(route: RouteData) {
  const L = route.length_m;
  const at = (kmRoute: number): [number, number] => {
    const f = Math.max(0, Math.min(route.km.length - 1.0001, (kmRoute * 1000) / route.step_m));
    const i = Math.floor(f), u = f - i;
    return [route.lon[i] + (route.lon[i + 1] - route.lon[i]) * u, route.lat[i] + (route.lat[i + 1] - route.lat[i]) * u];
  };
  const bearing = (a: [number, number], b: [number, number]) => {
    const r = Math.PI / 180;
    const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
    const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
    return ((Math.atan2(y, x) / r) + 360) % 360;
  };
  return { L, at, bearing };
}

/** The simulator's train at the playback time, as a FeedTrain. */
const simStops = new WeakMap<SimResult, Pick<FeedTrain, "stops" | "range">>();
function simTrain(L: number): FeedTrain | null {
  const st = useApp.getState();
  const res = st.result;
  if (!res) return null;
  const sm = sampleAt(res, st.t);
  const dir = res.req.run.direction;
  const toKm = (s: number) => (dir === "up" ? s : L - s) / 1000;
  let fixed = simStops.get(res);
  if (!fixed) {
    const lastId = res.schedule[res.schedule.length - 1].id;
    const depActual = new Map(res.legs.map((l) => [l.from, l.depActual]));
    const stops = new Map(res.schedule.map((x) => {
      const t = x.id === lastId ? x.arr : x.dep;
      const d = depActual.get(x.id);
      return [x.id, { time: t !== null ? clock(t, false) : null, departed: d !== undefined ? clock(d, false) : null, last: x.id === lastId }];
    }));
    const a = toKm(res.schedule[0].s), b = toKm(res.schedule[res.schedule.length - 1].s);
    fixed = { stops, range: [Math.min(a, b), Math.max(a, b)] };
    simStops.set(res, fixed);
  }
  return { key: res, kmRoute: toKm(sm.s), dir, ...fixed };
}

export default function MapView({ feed }: { feed?: TrainFeed }) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const data = useApp((s) => s.data);
  const T = useT();

  useEffect(() => {
    if (!box.current || !data || mapRef.current) return;
    const { route, geo } = data;
    const G = geometry(route);
    const train = () => (feed ? feed.get() : simTrain(G.L));
    const lons = route.lon, lats = route.lat;
    const map = new maplibregl.Map({
      container: box.current, style: STYLE, attributionControl: { compact: true }, maxPitch: 70, trackResize: false,
      bounds: [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
      fitBoundsOptions: { padding: 40 },
    });
    mapRef.current = map;
    if (import.meta.env.DEV) (window as unknown as { __map: maplibregl.Map }).__map = map;
    const ro = new ResizeObserver(() => requestAnimationFrame(() => map.resize()));
    ro.observe(box.current);
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true, showCompass: true }), "bottom-right");

    const marker = new maplibregl.Marker({ element: Object.assign(document.createElement("div"), { className: "train-icon", innerHTML: TRAIN_SVG }),
      rotationAlignment: "map", pitchAlignment: "map" }).setLngLat([route.lon[0], route.lat[0]]);
    let trainBearing = 0, camBearing = 0, lastP = -1, ready = false, easingUntil = 0, lastFrame = 0;
    // The train sits in the horizontal middle of the screen, a little below the middle of the free map area so more
    // of the line ahead is visible. The free area is found from the overlay cards ([data-hud]) that cover the
    // central strip of the screen: on wide screens the cards sit in side columns and the whole height is free;
    // on phones and narrow tablets the cards above and below the centre limit it.
    let padS: { top: number; bottom: number } | null = null;
    const followPad = (dt?: number) => {
      const host = box.current!.getBoundingClientRect();
      const W = host.width, H = host.height, cx = W / 2;
      let top = 0, bottom = 0;
      document.querySelectorAll(".sim [data-hud]").forEach((el) => {
        const r = el.getBoundingClientRect();
        const l = r.left - host.left, rt = r.right - host.left, t = r.top - host.top, b = r.bottom - host.top;
        if (r.width === 0 || rt < cx - 70 || l > cx + 70) return;
        if (t + b < H) top = Math.max(top, b + 8);
        else bottom = Math.max(bottom, H - t + 8);
      });
      const free = Math.max(80, H - top - bottom);
      const want = { top: top + free * 0.2, bottom };
      // glide when a panel appears or disappears (e.g. the section report) instead of jumping
      if (dt === undefined || !padS) padS = want;
      else {
        const k = 1 - Math.exp(-dt / 0.35);
        padS = { top: padS.top + (want.top - padS.top) * k, bottom: padS.bottom + (want.bottom - padS.bottom) * k };
      }
      return { top: Math.round(padS.top), bottom: Math.round(padS.bottom), left: 0, right: 0 };
    };
    function overview(duration: number) {
      const wide = window.innerWidth >= 760;
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
        { padding: wide ? { top: 40, bottom: 80, left: Math.min(400, window.innerWidth * 0.3), right: Math.min(380, window.innerWidth * 0.28) } : { top: 300, bottom: 300, left: 30, right: 30 }, pitch: 0, bearing: 0, duration });
    }

    map.on("load", () => {
      const routeLine = geo.features.find((f) => f.properties?.kind === "route")!;
      map.addSource("route", { type: "geojson", data: routeLine, lineMetrics: true });
      map.addSource("rt", { type: "geojson", data: geo });
      map.addLayer({ id: "route-casing", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 6, 14, 12, 17, 20] } });
      map.addLayer({ id: "route-line", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3.5, 14, 7, 17, 13], "line-gradient": ["interpolate", ["linear"], ["line-progress"], 0, C_AHEAD, 1, C_AHEAD] } });
      map.addLayer({ id: "limits", type: "line", source: "rt", filter: ["==", ["get", "kind"], "speed_limit"], layout: { visibility: "none", "line-cap": "butt" },
        paint: { "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 14, 6, 17, 10], "line-offset": ["interpolate", ["linear"], ["zoom"], 9, 4, 17, 14],
          "line-color": ["step", ["get", "limit_kmh"], "#c8322b", 45, "#e07a1f", 65, "#e8b417", 75, "#7fb34a", 90, "#2f9a5c"] } });
      map.addLayer({ id: "crossings", type: "circle", source: "rt", minzoom: 13, filter: ["==", ["get", "kind"], "level_crossing"],
        paint: { "circle-radius": 4, "circle-color": "#fff", "circle-stroke-color": "#c8322b", "circle-stroke-width": 2 } });
      map.addLayer({ id: "stations", type: "circle", source: "rt", filter: ["==", ["get", "kind"], "station"],
        paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 4, 15, 8], "circle-color": "#fff",
          "circle-stroke-color": "#14201c", "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 15, 3] } });
      map.addLayer({ id: "station-labels", type: "symbol", source: "rt", filter: ["==", ["get", "kind"], "station"],
        layout: { "text-field": ["get", "name_uz"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 9, 11, 15, 14],
          "text-offset": [0, 1.1], "text-anchor": "top", "text-optional": true },
        paint: { "text-color": "#14201c", "text-halo-color": "#ffffff", "text-halo-width": 2 } });
      ready = true;
      // start with the attribution collapsed to its (i) button so it does not cover the instruments
      box.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      map.resize();
      applyLimits();
      update(true);
      if (useApp.getState().follow && train()) map.jumpTo({ zoom: FOLLOW_ZOOM, pitch: FOLLOW_PITCH });
      else overview(0);
    });

    // Any camera gesture by the user (pan, pinch, wheel, zoom/compass buttons) pauses following;
    // it resumes automatically 3 s after the last gesture while the trip is playing.
    const cv = map.getCanvasContainer();
    let down: { x: number; y: number } | null = null;
    const moved = () => useApp.getState().userMovedCamera();
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onMove = (e: PointerEvent) => {
      if (!down) return;
      if (e.pointerType === "mouse" && e.buttons === 0) { down = null; return; }
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) moved();
    };
    const onUp = () => { if (down && useApp.getState().resumeAt) moved(); down = null; };
    cv.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    const byUser = (e: { originalEvent?: unknown }) => { if (e.originalEvent) moved(); };
    map.on("zoomstart", byUser);
    map.on("rotatestart", byUser);
    map.on("pitchstart", byUser);
    const resumeTimer = window.setInterval(() => {
      const st = useApp.getState();
      if (!st.follow && st.resumeAt && (feed ? feed.active() : st.playing) && !down && performance.now() > st.resumeAt) st.setFollow(true);
    }, 250);
    // keep the train icon readable at every zoom level
    const scaleIcon = () => marker.getElement().style.setProperty("--s", String(Math.max(0.45, Math.min(1.15, (map.getZoom() - 8) / 7))));
    map.on("zoom", scaleIcon);
    scaleIcon();

    // ---- station cards: departure time from the station and distance to it, above every station point
    const cards = route.stations.map((st) => {
      // the marker owns the outer element (maplibre puts its own classes on it); the card is the inner one
      const pin = Object.assign(document.createElement("div"), { className: "st-pin" });
      const el = pin.appendChild(Object.assign(document.createElement("div"), { className: "st-card" }));
      const m = new maplibregl.Marker({ element: pin, anchor: "bottom", offset: [0, -12], pitchAlignment: "viewport", rotationAlignment: "viewport" })
        .setLngLat([st.lon, st.lat]);
      return { st, el, m, side: "" as "" | "l" | "r" };
    });
    const cardText = new Map<string, string>();
    const showCards = () => box.current?.classList.toggle("cards-off", map.getZoom() < 11.3);
    map.on("zoom", showCards);
    map.on("move", () => layoutCards());

    // A card that would sit on top of the train (train at or next to the station) is moved beside the train,
    // with its pointer turned towards it. Overlap is tested against the card's normal place above the station,
    // so the card goes back as soon as the train has moved clear.
    type Card = (typeof cards)[number];
    const setSide = (c: Card, side: "" | "l" | "r", off: [number, number] = [0, -12]) => {
      c.m.setOffset(off);
      if (c.side === side) return;
      c.side = side;
      c.el.classList.toggle("aside-r", side === "r");
      c.el.classList.toggle("aside-l", side === "l");
    };
    function layoutCards() {
      if (!ready || !marker.getElement().isConnected) return;
      const W = map.getCanvas().clientWidth;
      const pT = map.project(marker.getLngLat());
      // screen-space half extents of the (rotated, tilted) train icon, plus a small margin
      const sc = Math.max(0.45, Math.min(1.15, (map.getZoom() - 8) / 7));
      const a = ((trainBearing - map.getBearing()) * Math.PI) / 180;
      const hw = 17 * sc + 6, hh = 52 * sc * Math.cos((map.getPitch() * Math.PI) / 180) + 6;
      const bx = Math.abs(hw * Math.cos(a)) + Math.abs(hh * Math.sin(a));
      const by = Math.abs(hw * Math.sin(a)) + Math.abs(hh * Math.cos(a));
      for (const c of cards) {
        if (!c.m.getElement().isConnected) continue;
        const pS = map.project(c.m.getLngLat());
        if (Math.abs(pS.x - pT.x) > 300 || Math.abs(pS.y - pT.y) > 300) { setSide(c, ""); continue; }
        const w = c.el.offsetWidth, h = c.el.offsetHeight;
        const bottom = pS.y - 12, top = bottom - h;
        const hit = pS.x - w / 2 < pT.x + bx && pS.x + w / 2 > pT.x - bx && top < pT.y + by && bottom > pT.y - by;
        if (!hit) { setSide(c, ""); continue; }
        const right = pT.x + bx + 12 + w <= W - 56; // keep clear of the map buttons on the right edge
        const cx = right ? pT.x + bx + 12 + w / 2 : pT.x - bx - 12 - w / 2;
        setSide(c, right ? "r" : "l", [cx - pS.x, pT.y + h / 2 - pS.y]);
      }
    }
    showCards();
    function updateCards(tr: FeedTrain) {
      const T = dict(useApp.getState().lang);
      for (const c of cards) {
        if (tr.range && (c.st.km < tr.range[0] - 0.005 || c.st.km > tr.range[1] + 0.005)) { if (c.m.getElement().isConnected) c.m.remove(); continue; }
        const stop = tr.stops?.get(c.st.id);
        // metres still to go to the station (negative: behind the train)
        const d = (tr.dir === "up" ? 1 : -1) * (c.st.km - tr.kmRoute) * 1000;
        const passed = d < -30;
        // line 1: "07:45 da jo'naydi" (time + action, in the language's word order); line 2: distance still to go
        let time = "", verb = "", cls = "st-card";
        if (stop) {
          if (passed && stop.departed) { time = stop.departed; verb = T.cardDeparted; cls += " passed"; }
          else { time = stop.time ?? ""; verb = stop.last ? T.arrives : T.departs; }
          if (stop.last) cls += " last";
        } else if (tr.stops) { verb = passed ? T.cardPassed : T.cardNoStop; cls += passed ? " passed nostop" : " nostop"; }
        else if (passed) { verb = T.cardPassed; cls += " passed nostop"; }
        // no distance once the train is at the station (the train itself is right there) or after it
        const dist = passed || Math.abs(d) < 30 ? "" : d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d / 10) * 10} m`;
        if (!verb && !dist) { if (c.m.getElement().isConnected) c.m.remove(); continue; }
        const tb = time ? `<b>${time}</b>` : "";
        const line1 = !tb ? esc(verb || c.st.name) : T.timeFirst ? `${tb} ${esc(verb)}` : `${esc(verb)} ${tb}`;
        const html = `<div class="l1">${line1}</div>${dist ? `<div class="l2">${dist} ${esc(T.distLeft)}</div>` : ""}`;
        const key = cls + html;
        if (cardText.get(c.st.id) !== key) {
          cardText.set(c.st.id, key);
          c.el.className = cls + (c.side ? ` aside-${c.side}` : "");
          c.el.innerHTML = html;
          c.el.title = c.st.name;
        }
        if (!c.m.getElement().isConnected) c.m.addTo(map);
      }
    }

    function update(force = false) {
      const st = useApp.getState();
      const tr = train();
      if (!ready || !tr) return;
      const { dir, kmRoute } = tr;
      const pos = G.at(kmRoute);
      // the icon follows the exact local direction of the track (tangent over ±30 m) ...
      const step = 0.03 * (dir === "up" ? 1 : -1);
      trainBearing = G.bearing(G.at(kmRoute - step), G.at(kmRoute + step));
      // ... while the camera turns smoothly towards it (time-based, independent of the playback rate)
      const now = performance.now(), dt = lastFrame ? Math.min(0.5, (now - lastFrame) / 1000) : 0;
      lastFrame = now;
      const turn = ((((trainBearing - camBearing) % 360) + 540) % 360) - 180;
      camBearing = force ? trainBearing : camBearing + turn * (1 - Math.exp(-dt / 0.45));
      marker.setLngLat(pos).setRotation(trainBearing);
      updateCards(tr);
      if (!marker.getElement().isConnected) marker.addTo(map);
      layoutCards();
      // traveled / remaining colouring along the line
      const p = Math.max(1e-5, Math.min(1 - 2e-5, (kmRoute * 1000) / G.L));
      if (Math.abs(p - lastP) > 2e-5 || force) {
        lastP = p;
        const [a, b] = dir === "up" ? [C_DONE, C_AHEAD] : [C_AHEAD, C_DONE];
        map.setPaintProperty("route-line", "line-gradient", ["interpolate", ["linear"], ["line-progress"], 0, a, p, a, p + 1e-5, b, 1, b]);
      }
      const easing = map.isEasing() && performance.now() < easingUntil + 1500;
      if (st.follow && !down && !easing && performance.now() > easingUntil) map.jumpTo({ center: pos, bearing: camBearing, padding: followPad(force ? undefined : dt) });
    }

    /** fly to the train and follow it (zoomed in, tilted) */
    function followTrain() {
      update(true);
      if (!train()) return;
      const z = map.getZoom();
      easingUntil = performance.now() + 950;
      map.easeTo({ center: marker.getLngLat(), bearing: camBearing, zoom: z < 11 ? FOLLOW_ZOOM : z, pitch: FOLLOW_PITCH, padding: followPad(), duration: 900 });
    }

    let prevT = -1, prevRes: unknown = useApp.getState().result, prevFollow = useApp.getState().follow, prevLang = useApp.getState().lang;
    const unsub = useApp.subscribe((s) => {
      if (!feed && s.result !== prevRes) { prevRes = s.result; prevT = s.t; prevFollow = s.follow; update(true); if (!s.follow) overview(800); return; }
      if (s.follow !== prevFollow) {
        prevFollow = s.follow;
        if (s.follow) followTrain();
      }
      if (!feed && s.t !== prevT) { prevT = s.t; update(); }
      if (s.lang !== prevLang) { prevLang = s.lang; cardText.clear(); update(true); }
    });
    let wantLimits = false;
    const applyLimits = () => { if (ready && map.getLayer("limits")) map.setLayoutProperty("limits", "visibility", wantLimits ? "visible" : "none"); };
    const onLimits = (e: Event) => { wantLimits = (e as CustomEvent<boolean>).detail; applyLimits(); };
    const onOverview = () => { useApp.getState().setFollow(false); overview(900); };  // no auto-resume after an explicit overview
    // a live train: a new trip re-fits the map; between the (1 s) messages the train is moved on every frame
    let prevKey: unknown = feed?.get()?.key ?? null, raf = 0;
    const unsubFeed = feed?.subscribe(() => {
      const k = feed.get()?.key ?? null;
      if (k !== prevKey) {
        prevKey = k;
        if (!ready) return;
        if (useApp.getState().follow && k !== null) followTrain();
        else { update(true); overview(800); }
      }
    });
    const frame = () => { if (feed?.active()) update(); raf = requestAnimationFrame(frame); };
    if (feed) raf = requestAnimationFrame(frame);
    window.addEventListener("map:limits", onLimits);
    window.addEventListener("map:overview", onOverview);
    return () => { cancelAnimationFrame(raf); unsubFeed?.(); window.clearInterval(resumeTimer); window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); window.removeEventListener("pointercancel", onUp); ro.disconnect(); unsub(); window.removeEventListener("map:limits", onLimits); window.removeEventListener("map:overview", onOverview); map.remove(); mapRef.current = null; };
  }, [data, feed]);

  return <div ref={box} className="map" aria-label={T.mapLabel} />;
}
