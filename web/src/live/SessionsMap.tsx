import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { LonLat, RouteGeometry } from "./api";
import { COLORS } from "./colors";

const STYLE = "https://tiles.openfreemap.org/styles/liberty";

export interface TrainPin {
  id: string;
  label: string;
  color: string;
  /** null until the session's first /predict */
  lonlat: LonLat | null;
  stale: boolean;
}

function pinElement(label: string, color: string) {
  const el = document.createElement("div");
  el.className = "sess-pin";
  el.style.setProperty("--c", color);
  el.innerHTML = '<span class="sess-pin-dot"></span><span class="sess-pin-label"></span>';
  (el.querySelector(".sess-pin-label") as HTMLElement).textContent = label;
  return el;
}

/** One map with every distinct route and a labelled pin per session at its real (GPS, snapped) position. */
export default function SessionsMap({ routes, pins, onPick }: {
  routes: RouteGeometry[]; pins: TrainPin[]; onPick?: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markers = useRef(new Map<string, { m: maplibregl.Marker; el: HTMLElement }>());
  const loaded = useRef(false);
  const fitted = useRef(false);

  useEffect(() => {
    if (!box.current) return;
    const map = new maplibregl.Map({ container: box.current, style: STYLE, center: [69.4, 41.4], zoom: 8, attributionControl: { compact: true } });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    mapRef.current = map;
    map.on("load", () => { loaded.current = true; map.fire("sess:routes"); });
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(box.current);
    const mk = markers.current;
    return () => { ro.disconnect(); mk.forEach(({ m }) => m.remove()); mk.clear(); map.remove(); mapRef.current = null; loaded.current = false; };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const draw = () => {
      const style = map.getStyle();
      for (const l of style?.layers ?? []) if (l.id.startsWith("sess-route")) map.removeLayer(l.id);
      for (const id of Object.keys(style?.sources ?? {})) if (id.startsWith("sess-route")) map.removeSource(id);
      const all: number[][] = [];
      routes.forEach((r, i) => {
        const coords = r.line.map((p) => [p.lon, p.lat]);
        all.push(...coords);
        map.addSource(`sess-route-${i}`, { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } } });
        map.addSource(`sess-route-st-${i}`, { type: "geojson", data: { type: "FeatureCollection", features: r.stations.map((s) => ({
          type: "Feature", properties: {}, geometry: { type: "Point", coordinates: s.lonlat } })) } });
        map.addLayer({ id: `sess-route-casing-${i}`, type: "line", source: `sess-route-${i}`, layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#fff", "line-width": 7 } });
        map.addLayer({ id: `sess-route-line-${i}`, type: "line", source: `sess-route-${i}`, layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": COLORS.route, "line-width": 3 } });
        map.addLayer({ id: `sess-route-stations-${i}`, type: "circle", source: `sess-route-st-${i}`,
          paint: { "circle-radius": 4, "circle-color": "#fff", "circle-stroke-color": COLORS.route, "circle-stroke-width": 2 } });
      });
      if (all.length && !fitted.current) {
        fitted.current = true;
        const lons = all.map((c) => c[0]), lats = all.map((c) => c[1]);
        map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 40, duration: 0 });
      }
    };
    if (loaded.current) draw();
    map.on("sess:routes", draw);
    return () => { map.off("sess:routes", draw); };
  }, [routes]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<string>();
    for (const p of pins) {
      if (!p.lonlat) continue;
      seen.add(p.id);
      let entry = markers.current.get(p.id);
      if (!entry) {
        const el = pinElement(p.label, p.color);
        el.addEventListener("click", () => onPick?.(p.id));
        entry = { m: new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat(p.lonlat).addTo(map), el };
        markers.current.set(p.id, entry);
      }
      entry.m.setLngLat(p.lonlat);
      entry.el.classList.toggle("stale", p.stale);
      entry.el.title = `${p.label}${p.stale ? " (no data recently)" : ""}`;
    }
    for (const [id, { m }] of markers.current) if (!seen.has(id)) { m.remove(); markers.current.delete(id); }
  }, [pins, onPick]);

  return <div ref={box} className="live-map" />;
}
