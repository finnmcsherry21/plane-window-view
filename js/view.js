/** MapLibre window camera, route/river lines, and screen-space labels. */

import { bearingDeg, haversineM, norm180 } from "./geo.js";

const PITCH = { left: 83, right: 83, cockpit: 78, map: 55 };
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

const IMAGERY = {
  type: "raster",
  tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
  tileSize: 256,
  maxzoom: 19,
  attribution: "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community",
};

// Place and water names from the OpenFreeMap vector style, drawn over the imagery.
const KEEP_LABEL = /^(label_|water_name|waterway_line_label|airport)/;

function satelliteLayers() {
  return [
    { id: "bg", type: "background", paint: { "background-color": "#0b1014" } },
    { id: "imagery", type: "raster", source: "imagery", paint: { "raster-fade-duration": 0 } },
    {
      id: "hills",
      type: "hillshade",
      source: "dem",
      paint: {
        "hillshade-exaggeration": 0.25,
        "hillshade-shadow-color": "#000000",
        "hillshade-highlight-color": "#ffffff",
        "hillshade-accent-color": "#000000",
      },
    },
  ];
}

function brightLabel(layer) {
  const paint = { ...(layer.paint || {}) };
  paint["text-color"] = layer.id.startsWith("water") || layer.id.startsWith("waterway") ? "#bfe6f2" : "#ffffff";
  paint["text-halo-color"] = "rgba(0, 0, 0, 0.85)";
  paint["text-halo-width"] = 1.6;
  paint["text-halo-blur"] = 0.4;
  return { ...layer, paint };
}

async function buildStyle() {
  const style = {
    version: 8,
    sources: { imagery: IMAGERY, dem: demSource() },
    layers: satelliteLayers(),
    sky: {
      "sky-color": "#3f78b5",
      "horizon-color": "#cfe3f0",
      "fog-color": "#d8e6ee",
      "sky-horizon-blend": 0.6,
      "horizon-fog-blend": 0.7,
      "fog-ground-blend": 0.85,
      "atmosphere-blend": 0.8,
    },
    metadata: { planeSource: "satellite" },
  };
  try {
    const res = await fetch("https://tiles.openfreemap.org/styles/liberty");
    if (!res.ok) throw new Error(String(res.status));
    const vector = await res.json();
    const labels = (vector.layers || []).filter((layer) => layer.type === "symbol" && KEEP_LABEL.test(layer.id));
    const used = new Set(labels.map((layer) => layer.source));
    for (const name of used) if (vector.sources?.[name]) style.sources[name] = vector.sources[name];
    if (vector.glyphs) style.glyphs = vector.glyphs;
    if (vector.sprite) style.sprite = vector.sprite;
    style.layers.push(...labels.map(brightLabel));
    style.metadata.planeLabels = "openfreemap";
  } catch {
    // Imagery and terrain still draw; the app's own atlas labels stay on top.
    style.metadata.planeLabels = "atlas-only";
  }
  return style;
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
  let orbitPitch = 62;
  let chaseDrag = null;
  const els = new Map();
  let plane = null;

  function planeElement() {
    const el = document.createElement("div");
    el.className = "plane-marker";
    el.setAttribute("aria-label", "Your aircraft");
    el.innerHTML = '<svg viewBox="0 0 64 64" width="54" height="54" aria-hidden="true">'
      + '<path d="M32 3c2.2 0 3.6 2.4 3.6 5.4v15.2l22.4 13.2v5.6l-22.4-7v12.4l6.4 4.8v4.4L32 54.4 22 57v-4.4l6.4-4.8V35.4l-22.4 7v-5.6l22.4-13.2V8.4C28.4 5.4 29.8 3 32 3z"'
      + ' fill="#ffc14d" stroke="#1a1206" stroke-width="2" stroke-linejoin="round"/></svg>';
    return el;
  }

  function syncPlane(pos, heading, view) {
    if (!map || !ready || !maplibre?.Marker) return;
    if ((view !== "map" && view !== "chase") || !pos) {
      if (plane) plane.getElement().hidden = true;
      return;
    }
    if (!plane) {
      plane = new maplibre.Marker({
        element: planeElement(),
        rotationAlignment: "map",
        pitchAlignment: "viewport",
        anchor: "center",
      }).setLngLat([pos.lon, pos.lat]).addTo(map);
    }
    plane.getElement().hidden = false;
    plane.setLngLat([pos.lon, pos.lat]);
    // Rotation is relative to true north because the marker is aligned to the map.
    plane.setRotation(Number.isFinite(heading) ? heading : 0);
  }

  function setGestures(view) {
    if (!map) return;
    const handlers = ["dragPan", "scrollZoom", "boxZoom", "dragRotate", "keyboard", "doubleClickZoom", "touchZoomRotate", "touchPitch"];
    for (const name of handlers) {
      const h = map[name];
      if (h && h.disable) h.disable();
    }
    if (view === "map") {
      map.dragPan.enable();
      map.scrollZoom.enable();
      map.touchZoomRotate.enable();
      map.touchZoomRotate.disableRotation();
      if (map.doubleClickZoom) map.doubleClickZoom.enable();
    } else if (view === "chase") {
      map.scrollZoom.enable();
      map.touchZoomRotate.enable();
      map.touchZoomRotate.enableRotation();
      if (map.touchPitch) map.touchPitch.enable();
    }
  }

  function chaseZoom(altM) {
    const km = Math.max(2, (altM || 10000) / 1000);
    return Math.min(13.2, Math.max(9.2, 13.5 - Math.log2(km)));
  }

  function applyCamera(pos, heading, view) {
    if (!map || !ready || !pos) return;
    mode = view;
    const bearing = lookOf(heading, view);
    if (view === "chase") {
      setGestures("chase");
      mapFramed = false;
      const camBearing = follow ? bearing : map.getBearing();
      const camPitch = follow ? orbitPitch : map.getPitch();
      map.jumpTo({
        center: [pos.lon, pos.lat],
        bearing: camBearing,
        pitch: Math.min(80, Math.max(15, camPitch)),
        zoom: follow ? chaseZoom(pos.altM) : map.getZoom(),
      });
      lastCam = { view, bearing: camBearing };
      return;
    }
    if (view === "map") {
      setGestures("map");
      if (!follow) return;
      if (!mapFramed) {
        // Zoom as if looking straight down from well above the aircraft, then tilt for 3D.
        const alt = Math.min(280000, Math.max(pos.altM * 10, 50000));
        const flat = map.calculateCameraOptionsFromCameraLngLatAltRotation([pos.lon, pos.lat], alt, bearing, 0, 0);
        map.jumpTo({ center: [pos.lon, pos.lat], zoom: flat.zoom, bearing, pitch: PITCH.map });
        mapFramed = true;
      } else {
        map.jumpTo({ center: [pos.lon, pos.lat], bearing, pitch: PITCH.map });
      }
      lastCam = { view, bearing };
      return;
    }
    setGestures("window");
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

    if (map && ready && !failed && view !== "chase") {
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
        const usable = Number.isFinite(ground.x) && Number.isFinite(y)
          && Math.abs(ground.x - width / 2) < width * 1.25
          && y > -height * 0.35 && y < height * 1.35;
        if (usable) return { x: ground.x, y };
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

  function labelBand() {
    const rootBox = labelRoot.getBoundingClientRect();
    const top = document.getElementById("top")?.getBoundingClientRect();
    const bottom = document.getElementById("bottom")?.getBoundingClientRect();
    // The anchor is the label's bottom tick; the card itself sits about 30px above it.
    const minY = (top && top.height ? top.bottom - rootBox.top : 0) + 34;
    const maxY = (bottom && bottom.height ? bottom.top - rootBox.top : rootBox.height) - 6;
    return { minY, maxY };
  }

  function syncLabels(labels, viewer, heading, view) {
    const keep = new Set();
    const placed = [];
    const band = labelBand();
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
      const w = labelRoot.clientWidth || window.innerWidth;
      const h = labelRoot.clientHeight || window.innerHeight;
      if (w < 20 || h < 20) {
        el.hidden = true;
        continue;
      }
      let x = pt.x;
      let y = pt.y;
      const minY = Math.min(band.minY, h - 80);
      const maxY = Math.max(band.maxY, minY + 48);
      // Pull anything in this window's view into the glass. High pitch puts the
      // horizon under the header, which used to hide every label on a phone.
      x = Math.min(w - 24, Math.max(24, x));
      y = Math.min(maxY - 4, Math.max(minY, y));
      const clash = (yy) => placed.some((prev) => Math.abs(prev.x - x) < 92 && Math.abs(prev.y - yy) < 32);
      for (let step = 0; step < 5 && clash(y); step++) {
        const down = y + 34;
        y = down < maxY ? down : minY + (step % 3) * 16;
        x = Math.min(w - 24, Math.max(24, x + (step % 2 ? 28 : -28)));
      }
      const on = y >= minY - 2 && y < maxY && !clash(y);
      if (on) placed.push({ x, y });
      el.hidden = !on;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.transform = "translate(-50%, -100%)";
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
    setFollow(value) { follow = value; if (value) { mapFramed = false; orbitPitch = 62; } },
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
      // Compact attribution starts expanded; keep it to the (i) button on small screens.
      map.once("load", () => container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));
      map.on("dragstart", () => { if (mode === "map") follow = false; });
      const endChaseDrag = (event) => {
        if (!chaseDrag || event.pointerId !== chaseDrag.id) return;
        chaseDrag = null;
      };
      container.addEventListener("pointerdown", (event) => {
        if (mode !== "chase" || !event.isPrimary) return;
        chaseDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, bearing: map.getBearing(), pitch: map.getPitch() };
        follow = false;
        if (container.setPointerCapture) container.setPointerCapture(event.pointerId);
        event.preventDefault();
        event.stopPropagation();
      }, true);
      container.addEventListener("pointermove", (event) => {
        if (!chaseDrag || event.pointerId !== chaseDrag.id || mode !== "chase") return;
        const bearing = (chaseDrag.bearing + (event.clientX - chaseDrag.x) * 0.45 + 360) % 360;
        orbitPitch = Math.min(80, Math.max(18, chaseDrag.pitch - (event.clientY - chaseDrag.y) * 0.28));
        map.jumpTo({ center: map.getCenter(), bearing, pitch: orbitPitch });
        event.preventDefault();
        event.stopPropagation();
      }, true);
      container.addEventListener("pointerup", endChaseDrag, true);
      container.addEventListener("pointercancel", endChaseDrag, true);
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
        map.setTerrain({ source: "dem", exaggeration: 2.2 });
        if (style.sky && map.setSky) map.setSky(style.sky);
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
      syncPlane(pos, heading, view);
      syncLabels(labels || [], pos, heading, view);
    },
    resize() { if (map) map.resize(); },
    destroy() {
      if (plane) plane.remove();
      plane = null;
      if (map) map.remove();
      map = null;
      els.forEach((el) => el.remove());
      els.clear();
    },
  };
}

export { EMPTY, PITCH };
