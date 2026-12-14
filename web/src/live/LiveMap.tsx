import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { LonLat, RouteGeometry } from "./api";
import { COLORS } from "./colors";

const STYLE = "https://tiles.openfreemap.org/styles/liberty";

function dot(color: string, label: string) {
  const el = document.createElement("div");
  el.className = "live-dot";
  el.style.setProperty("--c", color);
  el.title = label;
  return el;
}

/** "You are here" pin with a pulsing ring, for the latest position fix as it came from the GPS. */
function herePin() {
  const el = document.createElement("div");
  el.className = "live-here";
  el.title = "Current position (latest GPS fix)";
  el.innerHTML = '<span class="live-here-ring"></span><span class="live-here-dot"></span><span class="live-here-label">Now</span>';
  return el;
}

/**
 * The route from the files, its stations, where the real train and the two simulated trains are,
 * and the current position: the latest GPS fix as received, before it is matched to the route.
 */
export default function LiveMap({ route, here, real, rl, driver, follow }: {
  route: RouteGeometry | null; here: LonLat | null; real: LonLat | null; rl: LonLat | null; driver: LonLat | null; follow: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markers = useRef<Record<"here" | "real" | "rl" | "driver", maplibregl.Marker> | null>(null);
  const loaded = useRef(false);

  useEffect(() => {
    if (!box.current) return;
    const map = new maplibregl.Map({ container: box.current, style: STYLE, center: [69.4, 41.4], zoom: 8, attributionControl: { compact: true } });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    mapRef.current = map;
    markers.current = {
      here: new maplibregl.Marker({ element: herePin() }),
      real: new maplibregl.Marker({ element: dot(COLORS.real, "Real train (GPS)") }),
      rl: new maplibregl.Marker({ element: dot(COLORS.rl, "RL simulation") }),
      driver: new maplibregl.Marker({ element: dot(COLORS.driver, "Driver simulation") }),
    };
    map.on("load", () => { loaded.current = true; map.fire("live:route"); });
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(box.current);
    return () => { ro.disconnect(); map.remove(); mapRef.current = null; loaded.current = false; };
  }, []);

  // draw the route once it is known (files chosen and checked by the server)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const draw = () => {
      for (const id of ["route-line", "route-casing", "route-stations"]) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of ["route", "stations"]) if (map.getSource(id)) map.removeSource(id);
      if (!route) return;
      const coords = route.line.map((p) => [p.lon, p.lat]);
      map.addSource("route", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } } });
      map.addSource("stations", { type: "geojson", data: { type: "FeatureCollection", features: route.stations.map((s) => ({
        type: "Feature", properties: { km: (s.distance_m / 1000).toFixed(2) }, geometry: { type: "Point", coordinates: s.lonlat } })) } });
      map.addLayer({ id: "route-casing", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fff", "line-width": 8 } });
      map.addLayer({ id: "route-line", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLORS.route, "line-width": 4 } });
      map.addLayer({ id: "route-stations", type: "circle", source: "stations",
        paint: { "circle-radius": 5, "circle-color": "#fff", "circle-stroke-color": COLORS.route, "circle-stroke-width": 2.5 } });
      const lons = coords.map((c) => c[0]), lats = coords.map((c) => c[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 40, duration: 0 });
    };
    if (loaded.current) draw();
    map.on("live:route", draw);
    return () => { map.off("live:route", draw); };
  }, [route]);

  useEffect(() => {
    const map = mapRef.current, m = markers.current;
    if (!map || !m) return;
    const place = (mk: maplibregl.Marker, p: LonLat | null) => (p ? mk.setLngLat(p).addTo(map) : mk.remove());
    place(m.driver, driver);
    place(m.rl, rl);
    place(m.real, real);
    place(m.here, here); // added last: drawn on top
    const focus = here ?? real;
    if (follow && focus) map.easeTo({ center: focus, zoom: Math.max(map.getZoom(), 13), duration: 400 });
  }, [here, real, rl, driver, follow]);

  return <div ref={box} className="live-map" />;
}
