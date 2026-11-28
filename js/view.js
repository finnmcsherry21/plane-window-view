/** MapLibre window camera, route/river lines, and screen-space labels. */

import { bearingDeg, haversineM, norm180 } from "./geo.js";

const PITCH = { left: 83, right: 83, cockpit: 78, map: 0 };
const EMPTY = { type: "FeatureCollection", features: [] };

function demSource() {
  return {
    type: "raster-dem",
    tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
    encoding: "terrarium",
    tileSize: 256,
    maxzoom: 12,
    attribution: "Elevation © AWS Terrain Tiles",
  };
}

async function buildStyle() {
  try {
    const res = await fetch("https://tiles.openfreemap.org/styles/liberty");
    if (!res.ok) throw new Error(String(res.status));
    const style = await res.json();
    style.layers = (style.layers || []).filter((layer) => layer.type !== "symbol");
    delete style.sprite;
    delete style.glyphs;
    style.sources.dem = demSource();
    style.metadata = { ...(style.metadata || {}), planeSource: "openfreemap" };
    return style;
  } catch {
    return {
      version: 8,
      sources: { dem: demSource() },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": "#101614" } },
        {
          id: "hills",
          type: "hillshade",
          source: "dem",
          paint: {
            "hillshade-exaggeration": 0.45,
            "hillshade-shadow-color": "#05080c",
            "hillshade-highlight-color": "#d5e4ee",
            "hillshade-accent-color": "#1b3c48",
          },
        },
      ],
      metadata: { planeSource: "relief" },
    };
  }
}

function lineLayer(id, color, width, dash) {
  return {
    id,
    type: "line",
    source: id,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": color,
      "line-width": width,
      "line-opacity": 0.85,
      ...(dash ? { "line-dasharray": dash } : {}),
    },
  };
}

function lookOf(heading, view) {
  if (view === "left") return (heading + 270) % 360;
  if (view === "right") return (heading + 90) % 360;
  return heading;
}

export function createView(container, labelRoot) {
  let map = null;
  let maplibre = null;
  let ready = false;
  let failed = false;
  const problems = [];
  let mode = "cockpit";
  let follow = true;
  let mapFramed = false;
  let lastCam = null;
  const els = new Map();

  function setInteractive(on) {
    if (!map) return;
    const names = ["dragPan", "scrollZoom", "boxZoom", "dragRotate", "keyboard", "doubleClickZoom", "touchZoomRotate"];
    for (const name of names) {
      const h = map[name];
      if (h && h.enable) h[on ? "enable" : "disable"]();
    }
    if (on && map.dragRotate) map.dragRotate.disable();
    if (on && map.touchZoomRotate) map.touchZoomRotate.disableRotation();
  }

  function applyCamera(pos, heading, view) {
    if (!map || !ready || !pos) return;
    mode = view;
    const bearing = lookOf(heading, view);
    if (view === "map") {
      setInteractive(true);
      if (!follow) return;
      if (!mapFramed) {
        const alt = Math.min(280000, Math.max(pos.altM * 16, 70000));
        const cam = map.calculateCameraOptionsFromCameraLngLatAltRotation([pos.lon, pos.lat], alt, bearing, 0, 0);
        map.jumpTo(cam);
        mapFramed = true;
      } else {
        map.jumpTo({ center: [pos.lon, pos.lat], bearing, pitch: 0 });
      }
      lastCam = { view, bearing };
      return;
    }
    setInteractive(false);
    mapFramed = false;
    const pitch = PITCH[view] ?? 80;
    const key = `${view}:${pos.lat.toFixed(4)}:${pos.lon.toFixed(4)}:${Math.round(pos.altM)}:${bearing.toFixed(1)}`;
    if (key === lastCam) return;
    lastCam = key;
    const cam = map.calculateCameraOptionsFromCameraLngLatAltRotation(
      [pos.lon, pos.lat],
      Math.max(pos.altM, 80),
      bearing,
      pitch,
      0,
    );
    map.jumpTo(cam);
  }

  function project(label, viewer, heading, view) {
    const width = labelRoot.clientWidth || window.innerWidth;
    const height = labelRoot.clientHeight || window.innerHeight;
    const bearing = lookOf(heading, view);
    const rel = Math.abs(norm180((label.az != null && view !== "map" ? label.az : bearingDeg(viewer, label)) - bearing));
    if (view !== "map" && rel > 92) return null;

    if (map && ready && !failed) {
      try {
        const ground = map.project([label.lon, label.lat]);
        let y = ground.y;
        if (label.place === "air" && label.altM != null && view !== "map") {
          const dist = Math.max(1, haversineM(viewer, label));
          const elev = Math.atan2(label.altM - viewer.altM, dist);
          const groundElev = Math.atan2(-viewer.altM, dist);
          const fov = map.transform?.fov || (36.87 * Math.PI / 180);
          y -= (elev - groundElev) * (height / fov);
        }
        return { x: ground.x, y };
      } catch {
        /* angular fallback below */
      }
    }
    const pitch = PITCH[view] ?? 80;
    const lookEl = pitch - 90;
    const dist = Math.max(1, haversineM(viewer, label));
    const el = Math.atan2((label.altM || 0) - viewer.altM, dist) * 180 / Math.PI;
    const vfov = 40;
    const hfov = 2 * Math.atan(Math.tan((vfov * Math.PI / 180) / 2) * (width / height)) * 180 / Math.PI;
    const relAz = norm180(bearingDeg(viewer, label) - bearing);
    return {
      x: width / 2 + (relAz / hfov) * width,
      y: height / 2 - ((el - lookEl) / vfov) * height,
    };
  }

  function syncLabels(labels, viewer, heading, view) {
    const keep = new Set();
    const placed = [];
    for (const label of labels) {
      keep.add(label.id);
      let el = els.get(label.id);
      if (!el) {
        el = document.createElement("div");
        el.className = "label " + label.kind + (label.highlight ? " " + label.highlight : "");
        const card = document.createElement("div");
        card.className = "card";
        const name = document.createElement("b");
        name.className = "name";
        const meta = document.createElement("span");
        meta.className = "meta";
        card.append(name, meta);
        const tick = document.createElement("i");
        tick.className = "tick";
        el.append(card, tick);
        labelRoot.append(el);
        els.set(label.id, el);
      }
      el.querySelector(".name").textContent = label.primary;
      el.querySelector(".meta").textContent = label.secondary || "";
      const pt = viewer ? project(label, viewer, heading, view) : null;
      if (!pt) {
        el.hidden = true;
        continue;
      }
      let y = pt.y;
      for (const prev of placed) {
        if (Math.abs(prev.x - pt.x) < 96 && Math.abs(prev.y - y) < 34) y = prev.y - 36;
      }
      placed.push({ x: pt.x, y });
      const w = labelRoot.clientWidth;
      const h = labelRoot.clientHeight;
      const on = pt.x > 4 && pt.x < w - 4 && y > 198 && y < h - 112;
      el.hidden = !on;
      el.style.transform = `translate3d(${pt.x}px, ${y}px, 0) translate(-50%, -100%)`;
    }
    for (const [id, el] of els) {
      if (!keep.has(id)) {
        el.remove();
        els.delete(id);
      }
    }
  }

  function setGeoJSON(id, lines, color, width, dash) {
    if (!map || !ready || !map.isStyleLoaded()) return;
    const features = (lines || []).filter((line) => line.length > 1).map((line) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: line.map((p) => [p.lon, p.lat]) },
    }));
    const data = { type: "FeatureCollection", features };
    const src = map.getSource(id);
    if (src) {
      src.setData(data);
      return;
    }
    map.addSource(id, { type: "geojson", data });
    map.addLayer(lineLayer(id, color, width, dash));
  }

  return {
    get map() { return map; },
    get ready() { return ready; },
    get failed() { return failed; },
    get problems() { return problems; },
    lookOf,
    setFollow(value) { follow = value; if (value) mapFramed = false; },
    get follow() { return follow; },
    noteDrag() { if (mode === "map") follow = false; },
    async start(pos) {
      if (map || failed) return;
      maplibre = window.maplibregl;
      if (!maplibre) {
        failed = true;
        return;
      }
      const style = await buildStyle();
      try {
        map = new maplibre.Map({
          container,
          style,
          center: [pos?.lon || 0, pos?.lat || 20],
          zoom: 5,
          pitch: 75,
          bearing: 0,
          maxPitch: 85,
          minPitch: 0,
          fadeDuration: 0,
          attributionControl: false,
          refreshExpiredTiles: false,
          maxTileCacheSize: 80,
          pixelRatio: Math.min(window.devicePixelRatio || 1, 1.75),
        });
      } catch {
        failed = true;
        return;
      }
      map.on("error", (event) => {
        const msg = String(event?.error?.message || event?.error || "map error");
        if (problems.length < 6 && !problems.includes(msg)) problems.push(msg);
      });
      map.addControl(new maplibre.AttributionControl({ compact: true }), "bottom-left");
      map.on("dragstart", () => { if (mode === "map") follow = false; });
      // style.load can fire inside the constructor, before a listener exists.
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => { if (!settled) { settled = true; resolve(); } };
        map.on("style.load", finish);
        requestAnimationFrame(finish);
        setTimeout(finish, 8000);
      });
      const enable = () => {
        if (!map.getSource("dem")) map.addSource("dem", demSource());
        map.setTerrain({ source: "dem", exaggeration: 1.8 });
        ready = true;
        setGeoJSON("route", [], "#8fd8ea", 2, [1.2, 1.4]);
        setGeoJSON("rivers", [], "#6ea8b8", 1.4);
      };
      try {
        enable();
      } catch (err) {
        problems.push(String(err && err.message || err));
        await new Promise((resolve) => {
          map.once("style.load", resolve);
          setTimeout(resolve, 4000);
        });
        try {
          enable();
        } catch (err2) {
          problems.push(String(err2 && err2.message || err2));
          failed = true;
        }
      }
    },
    render({ pos, heading, view, routeLines, riverLines, labels }) {
      mode = view;
      if (pos) applyCamera(pos, heading, view);
      if (ready) {
        if (routeLines) setGeoJSON("route", routeLines, "#8fd8ea", 2.2, [1.2, 1.4]);
        if (riverLines) setGeoJSON("rivers", riverLines, "#6ea8b8", 1.5);
      }
      syncLabels(labels || [], pos, heading, view);
    },
    resize() { if (map) map.resize(); },
    destroy() {
      if (map) map.remove();
      map = null;
      els.forEach((el) => el.remove());
      els.clear();
    },
  };
}

export { EMPTY, PITCH };
