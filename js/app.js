/** Wire the flight setup, GPS, live feeds, and the window. */

import {
  DEFAULT_ALT_M,
  bearingDeg,
  destination,
  formatAltM,
  formatHdg,
  formatKt,
  formatNm,
  formatWhen,
  greatCircle,
  haversineM,
  routeProgress,
  splitDateline,
} from "./geo.js";
import {
  airportLabel,
  buildLabels,
  callsignCandidates,
  icaoFirst,
  closestVertex,
  findAirport,
  loadFlight,
  loadLayers,
  saveFlight,
  saveLayers,
  searchAirports,
  validAirport,
  asAirport,
  airportCode,
  resolveHeading,
  resolvePosition,
  matchOwnShip,
  offRouteM,
  routeBearing,
} from "./flight.js";
import {
  ensureSatellites,
  liveByCallsign,
  loadAircraft,
  loadLaunch,
  lookupRoute,
  presentSats,
  visibleSats,
  visibleSatsAsync,
} from "./live.js";
import { createView } from "./view.js";
import { proxyBase } from "./config.js";

const BASE = new URL("..", import.meta.url);
const asset = (path) => new URL(path, BASE).href;

const $ = (id) => document.getElementById(id);

const stage = $("stage");
const setup = $("setup");
const view = createView($("map"), $("labels"));

const state = {
  viewName: "cockpit",
  origin: null,
  destination: null,
  callsign: "",
  own: null,
  override: null,
  layers: loadLayers(localStorage),
  gps: null,
  prevSample: null,
  compass: null,
  compassOn: false,
  aircraft: [],
  aircraftAt: 0,
  aircraftNote: "",
  liveNote: "",
  launch: null,
  sats: [],
  satNote: "",
  dismissedOwn: false,
  triedOwn: false,
  landmarks: null,
  launchSites: [],
  routeLines: null,
  riverLines: null,
  riverAt: null,
};

let airports = [];
let sim = null;
let started = false;
let aircraftTimer = 0;
let satTimer = 0;
let geoWatch = 0;

function readSim() {
  const raw = new URLSearchParams(location.search).get("sim");
  if (!raw) return null;
  const [lat, lon, alt, hdg, spd] = raw.split(",").map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return {
    lat,
    lon,
    altM: Number.isFinite(alt) ? alt : DEFAULT_ALT_M,
    hdg: Number.isFinite(hdg) ? hdg : 0,
    speed: Number.isFinite(spd) ? spd : 0,
    t0: performance.now(),
  };
}

function applySim() {
  if (!sim) return;
  let lat = sim.lat;
  let lon = sim.lon;
  if (sim.speed > 0) {
    const moved = destination(sim, sim.hdg, sim.speed * ((performance.now() - sim.t0) / 1000));
    lat = moved.lat;
    lon = moved.lon;
  }
  state.gps = {
    lat,
    lon,
    altM: sim.altM,
    accuracyM: 15,
    speedMps: sim.speed,
    course: sim.hdg,
    courseLocked: true,
    time: Date.now(),
  };
}

function persist() {
  saveFlight(localStorage, {
    callsign: state.callsign,
    origin: state.origin,
    destination: state.destination,
    own: state.own,
    override: state.override,
  });
}

function loadSaved() {
  const saved = loadFlight(localStorage);
  if (!saved) return false;
  if (validAirport(saved.origin)) state.origin = saved.origin;
  if (validAirport(saved.destination)) state.destination = saved.destination;
  state.callsign = saved.callsign || "";
  state.own = saved.own?.hex ? saved.own : null;
  state.override = Number.isFinite(saved.override) ? saved.override : null;
  return !!(state.origin || state.destination || state.callsign);
}

function fillInputs() {
  $("flight-input").value = state.callsign || "";
  $("origin-input").value = state.origin ? airportLabel(state.origin) : "";
  $("dest-input").value = state.destination ? airportLabel(state.destination) : "";
}

function currentPosition() {
  if (sim) applySim();
  const mine = state.own && state.aircraft.find((a) => a.hex === state.own.hex);
  const adsb = mine ? {
    lat: mine.lat,
    lon: mine.lon,
    altM: mine.altM,
    speedMps: mine.speedMps,
    track: mine.track,
    time: state.aircraftAt,
    confirmed: true,
    accuracyM: 80,
    fresh: Date.now() - state.aircraftAt < 50000,
  } : null;
  return {
    pos: resolvePosition({
      now: Date.now(),
      gps: state.gps,
      adsb,
      routeDest: state.destination,
    }),
    adsb,
  };
}

function currentHeading(pos, adsb) {
  const route = pos && state.destination ? routeBearing(pos, state.destination) : null;
  return resolveHeading({
    override: state.override,
    adsb: adsb ? { track: adsb.track, fresh: adsb.fresh } : null,
    gpsCourse: state.gps?.course,
    gpsSpeed: state.gps?.courseLocked ? 99 : state.gps?.speedMps,
    compass: state.compassOn ? state.compass : null,
    routeBearing: route,
  });
}

function showSetup() {
  setup.hidden = false;
  stage.hidden = true;
  fillInputs();
}

function showStage() {
  setup.hidden = true;
  stage.hidden = false;
  stage.classList.remove("view-left", "view-right", "view-cockpit", "view-map");
  stage.classList.add("view-" + state.viewName);
  if (!started) {
    started = true;
    bootStage();
  }
}

async function bootStage() {
  try {
    if (!sim) startGps();
    refreshAircraft(); // start the live lookup while the map library loads
    $("waiting").hidden = false;
    $("waiting-text").textContent = "Loading terrain…";
    await Promise.all([
      loadScript(asset("vendor/maplibre-gl.js")),
      loadScript(asset("vendor/satellite.min.js")),
      loadCss(asset("vendor/maplibre-gl.css")),
    ]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const { pos } = currentPosition();
    await view.start(pos || { lat: 20, lon: 0, altM: DEFAULT_ALT_M });
    if (view.failed) stage.classList.add("degraded");
  } catch {
    stage.classList.add("degraded");
  }
  $("waiting").hidden = true;
  refreshLaunch();
  refreshSats();
  aircraftTimer = window.setInterval(refreshAircraft, 15000);
  satTimer = window.setInterval(() => refreshSats(), 8000);
  window.setTimeout(() => refreshSats(true), 4000);
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.ready) resolve();
      else existing.addEventListener("load", () => resolve(), { once: true });
      return;
    }
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => { s.dataset.ready = "1"; resolve(); };
    s.onerror = () => reject(new Error("script"));
    document.head.append(s);
  });
}

function loadCss(href) {
  return new Promise((resolve) => {
    if (document.querySelector(`link[href="${href}"]`)) { resolve(); return; }
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = () => resolve();
    link.onerror = () => resolve();
    document.head.append(link);
  });
}

function startGps() {
  if (!navigator.geolocation) {
    state.aircraftNote = "This browser has no GPS.";
    return;
  }
  geoWatch = navigator.geolocation.watchPosition((position) => {
    const c = position.coords;
    let altM = c.altitude;
    if (altM == null || !Number.isFinite(altM) || altM > 25000 || altM < -400) altM = null;
    if (altM === 0 && c.altitudeAccuracy == null) altM = null;
    const fix = {
      lat: c.latitude,
      lon: c.longitude,
      altM,
      accuracyM: c.accuracy,
      speedMps: Number.isFinite(c.speed) ? c.speed : null,
      course: Number.isFinite(c.heading) && c.heading >= 0 && (c.speed || 0) > 8 ? c.heading : null,
      time: Date.now(),
    };
    if (state.prevSample && haversineM(state.prevSample, fix) > 45) {
      const dt = (fix.time - state.prevSample.time) / 1000;
      if (!Number.isFinite(fix.speedMps) && dt > 0) fix.speedMps = haversineM(state.prevSample, fix) / dt;
      if (fix.course == null && (fix.speedMps || 0) > 12) fix.course = bearingDeg(state.prevSample, fix);
    }
    state.prevSample = { lat: fix.lat, lon: fix.lon, time: fix.time };
    state.gps = fix;
  }, () => {
    state.aircraftNote = state.aircraftNote || "Location is off for this site.";
  }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 12000 });
}

async function enableCompass() {
  try {
    const D = window.DeviceOrientationEvent;
    if (D && typeof D.requestPermission === "function") {
      const result = await D.requestPermission();
      if (result !== "granted") {
        $("compass-note").textContent = "Compass permission was denied.";
        return;
      }
    }
  } catch {
    $("compass-note").textContent = "Compass permission was denied.";
    return;
  }
  const onOrient = (event) => {
    if (typeof event.webkitCompassHeading === "number" && !Number.isNaN(event.webkitCompassHeading)) {
      state.compass = event.webkitCompassHeading;
      return;
    }
    if (event.absolute && typeof event.alpha === "number") state.compass = (360 - event.alpha) % 360;
  };
  window.addEventListener("deviceorientationabsolute", onOrient, true);
  window.addEventListener("deviceorientation", onOrient, true);
  state.compassOn = true;
  $("compass-btn").textContent = "Compass on";
  $("compass-note").textContent = "A metal fuselage often pulls the compass off. GPS track is steadier once you're moving.";
}

function bindAirport(input, listEl, which) {
  let results = [];
  input.addEventListener("input", () => {
    state[which] = null;
    renderList();
  });
  input.addEventListener("focus", renderList);
  input.addEventListener("blur", () => setTimeout(() => { listEl.hidden = true; }, 160));
  input.addEventListener("keydown", (event) => {
    if (listEl.hidden || !results.length) return;
    const buttons = [...listEl.querySelectorAll("button")];
    const current = buttons.findIndex((b) => b.classList.contains("active"));
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? Math.min(buttons.length - 1, current + 1) : Math.max(0, current - 1);
      buttons.forEach((b, i) => b.classList.toggle("active", i === next));
    } else if (event.key === "Enter" && current >= 0) {
      event.preventDefault();
      choose(results[current]);
    } else if (event.key === "Escape") listEl.hidden = true;
  });

  function choose(ap) {
    state[which] = ap;
    input.value = airportLabel(ap);
    listEl.hidden = true;
  }

  function renderList() {
    const q = input.value.split("·")[0];
    results = searchAirports(airports, q);
    listEl.replaceChildren();
    results.forEach((ap, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = index === 0 ? "active" : "";
      const code = document.createElement("span");
      code.className = "code";
      code.textContent = ap.iata || ap.icao;
      const name = document.createElement("span");
      name.className = "ap-name";
      name.textContent = ap.name;
      const meta = document.createElement("span");
      meta.className = "ap-meta";
      meta.textContent = [ap.city, ap.country].filter(Boolean).join(" · ");
      btn.append(code, name, meta);
      btn.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        choose(ap);
      });
      listEl.append(btn);
    });
    listEl.hidden = results.length === 0;
  }
}

async function resolveField(which, input) {
  if (validAirport(state[which])) return state[which];
  const token = input.value.split("·")[0].trim();
  if (!token) return null;
  if (!airports.length) airports = (await airportsPromise).slice();
  const found = findAirport(airports, token);
  if (found) state[which] = found;
  return found;
}

async function onLookup() {
  const note = $("lookup-note");
  const candidates = callsignCandidates($("flight-input").value);
  if (!candidates.length) {
    note.textContent = "Enter a flight number, like UA 234.";
    return;
  }
  note.textContent = "Looking up the flight…";
  state.own = null;
  let routeText = "";
  let found = null;
  for (const candidate of icaoFirst(candidates)) {
    try {
      const route = await lookupRoute(candidate);
      if (!route) continue;
      found = route;
      state.callsign = route.callsign || candidate;
      state.origin = route.origin;
      state.destination = route.destination;
      routeText = `${route.airline || state.callsign}: ${airportCode(route.origin)} → ${airportCode(route.destination)}`;
      break;
    } catch {
      /* try the next form of the callsign */
    }
  }
  if (!found) state.callsign = icaoFirst(candidates)[0];
  fillInputs();
  note.textContent = (routeText || "No published route.") + " Checking for a live position…";
  const live = await trackFlight(found ? [state.callsign] : icaoFirst(candidates));
  // adsbdb's callsign routes are crowd-sourced and can be out of date. Trust the aircraft.
  if (found && live.aircraft && offRouteM(state.origin, state.destination, live.aircraft) > 250000) {
    routeText = `${found.airline || state.callsign}: the published route (${airportCode(found.origin)} → ${airportCode(found.destination)}) doesn't match where it is, so it was cleared. Enter the airports if you know them`;
    state.origin = null;
    state.destination = null;
    fillInputs();
  }
  const liveText = live.aircraft
    ? `Live now: ${live.aircraft.callsign} at ${formatAltM(live.aircraft.altM)}${live.aircraft.track != null ? `, track ${formatHdg(live.aircraft.track)}` : ""}.`
    : live.needsProxy
      ? "Live position needs a proxy (see README), so the view will use your GPS."
      : live.error
        ? "Live feed unavailable right now."
        : "Not in the air right now.";
  note.textContent = `${routeText ? routeText + "." : "No published route. Enter the airports."} ${liveText}`;
  persist();
  state.routeLines = null;
}

/**
 * Look up a live ADS-B position for the first callsign that is airborne, and lock onto
 * it as your aircraft. Returns { aircraft } or { needsProxy } / { error } / {}.
 */
async function trackFlight(callsigns) {
  for (const cs of callsigns) {
    try {
      const ac = await liveByCallsign(cs);
      if (!ac) continue;
      state.aircraft = [ac, ...state.aircraft.filter((a) => a.hex !== ac.hex)];
      state.aircraftAt = Date.now();
      state.own = { hex: ac.hex, callsign: ac.callsign };
      state.callsign = ac.callsign;
      state.liveNote = `Tracking ${ac.callsign} live`;
      return { aircraft: ac };
    } catch (err) {
      state.liveNote = err?.needsProxy ? "Live position needs a proxy" : "Live feed unavailable";
      return err?.needsProxy ? { needsProxy: true } : { error: true };
    }
  }
  state.liveNote = callsigns.length ? `${callsigns[0]} not airborne` : "";
  return {};
}

async function findMyPlane() {
  const note = $("find-note");
  note.textContent = "Matching your GPS to nearby aircraft…";
  if (!sim) {
    if (!state.gps) {
      startGps();
      note.textContent = "Waiting for a GPS fix…";
      const fix = await waitForGps(8000);
      if (!fix) {
        note.textContent = "No GPS fix yet. Allow location, then try again.";
        return;
      }
    }
  } else applySim();
  const { pos } = currentPosition();
  if (!pos) {
    note.textContent = "No position yet.";
    return;
  }
  let aircraft = [];
  try {
    aircraft = await loadAircraft(pos.lat, pos.lon);
    state.aircraft = aircraft;
    state.aircraftAt = Date.now();
    state.aircraftNote = "";
  } catch {
    state.aircraftNote = "Aircraft feed unavailable.";
    note.textContent = "Couldn't read nearby aircraft. The view still works.";
    return;
  }
  const gps = {
    lat: pos.lat,
    lon: pos.lon,
    altM: state.gps?.altM ?? null,
    accuracyM: state.gps?.accuracyM ?? 50,
  };
  if (gps.altM == null) {
    note.textContent = "GPS has no altitude, so this phone can't be matched to a flight level.";
    return;
  }
  const match = matchOwnShip(gps, aircraft);
  if (!match) {
    note.textContent = "No aircraft matched your position and altitude.";
    return;
  }
  openBanner(match);
}

function waitForGps(ms) {
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (state.gps) { clearInterval(timer); resolve(state.gps); }
      else if (Date.now() - start > ms) { clearInterval(timer); resolve(null); }
    }, 250);
  });
}

function openBanner(match) {
  const ac = match.aircraft;
  $("banner-kicker").textContent = match.ambiguous ? "Closest aircraft — confirm the callsign" : "This looks like your aircraft";
  $("banner-title").textContent = ac.callsign;
  const bits = [ac.type, formatAltM(ac.altM), ac.track != null ? `track ${formatHdg(ac.track)}` : "", `${formatNm(match.distanceM)} from your GPS`].filter(Boolean);
  $("banner-meta").textContent = bits.join(" · ");
  $("banner").hidden = false;
  $("banner").dataset.hex = ac.hex;
}

async function acceptBanner() {
  const hex = $("banner").dataset.hex;
  const ac = state.aircraft.find((a) => a.hex === hex);
  $("banner").hidden = true;
  if (!ac) return;
  state.own = { hex: ac.hex, callsign: ac.callsign };
  state.callsign = ac.callsign;
  state.override = null;
  $("find-note").textContent = `Using ${ac.callsign}.`;
  try {
    const route = await lookupRoute(ac.callsign);
    if (route) {
      state.origin = route.origin;
      state.destination = route.destination;
      $("find-note").textContent = `${ac.callsign}: ${airportCode(route.origin)} → ${airportCode(route.destination)}`;
    }
  } catch {
    /* callsign still stands in for the route */
  }
  fillInputs();
  persist();
  state.routeLines = null;
}

function dismissBanner() {
  $("banner").hidden = true;
  state.dismissedOwn = true;
  $("find-note").textContent = "Okay — not locking onto that aircraft.";
}

let aircraftTick = 0;

async function refreshAircraft() {
  const own = state.own?.callsign || state.callsign;
  if (own) await trackFlight(icaoFirst(callsignCandidates(own)));
  if (!state.layers.aircraft || (aircraftTick++ % 3) !== 0) return;
  const { pos } = currentPosition();
  if (!pos) return;
  try {
    const nearby = await loadAircraft(pos.lat, pos.lon);
    const mine = state.own && state.aircraft.find((a) => a.hex === state.own.hex);
    state.aircraft = mine && !nearby.some((a) => a.hex === mine.hex) ? [mine, ...nearby] : nearby;
    state.aircraftAt = Date.now();
    state.aircraftNote = "";
  } catch (err) {
    state.aircraftNote = err?.needsProxy ? "No live traffic (needs proxy)" : "Aircraft feed unavailable";
  }
}

function maybeAutoOwn(pos) {
  if (sim || state.own || state.dismissedOwn || state.triedOwn) return;
  if (state.gps?.altM == null) return;
  state.triedOwn = true;
  const match = matchOwnShip({
    lat: pos.lat,
    lon: pos.lon,
    altM: state.gps.altM,
    accuracyM: state.gps.accuracyM,
  }, state.aircraft);
  if (match) openBanner(match);
}

async function refreshLaunch() {
  try {
    state.launch = await loadLaunch(localStorage);
  } catch {
    state.launch = null;
  }
}

let satBusy = false;
let starHold = [];
let starAt = 0;

async function refreshSats(forceStar = false) {
  if (!state.layers.sats || satBusy || !window.satellite) return;
  const { pos } = currentPosition();
  if (!pos) return;
  const dueStar = forceStar || (starAt > 0 && Date.now() - starAt > 20000);
  satBusy = true;
  try {
    const packs = await ensureSatellites({ includeStarlink: dueStar });
    const now = new Date();
    const coreVis = visibleSats(window.satellite, packs.core, pos, now);
    if (dueStar) {
      starHold = packs.star.length ? await visibleSatsAsync(window.satellite, packs.star, pos, now) : [];
      starAt = Date.now();
    }
    const visible = [...coreVis, ...starHold];
    state.sats = presentSats(visible);
    const iss = visible.some((s) => s.kind === "iss");
    const star = visible.filter((s) => s.kind === "starlink").length;
    const named = visible.length - star - (iss ? visible.filter((s) => s.kind === "iss").length : 0);
    const bits = [];
    if (iss) bits.push("ISS");
    if (star) bits.push(`Starlink ×${star}`);
    if (named > 0) bits.push(`${named} bright`);
    state.satNote = bits.length ? `${bits.join(" · ")} up` : "No satellites above the horizon";
  } catch {
    if (!state.sats.length) state.satNote = "Satellite elements unavailable.";
  } finally {
    satBusy = false;
  }
}

function riverGeometry() {
  if (!state.landmarks) return [];
  return state.landmarks.rivers.map((river) => river.c.map(([lon, lat]) => ({ lon, lat })));
}

function updateLines(pos) {
  if (state.origin && state.destination) {
    const line = greatCircle(state.origin, state.destination, 80);
    state.routeLines = splitDateline(line);
  } else state.routeLines = [];
  if (!state.landmarks) {
    state.riverLines = [];
    return;
  }
  const moved = !state.riverAt || !pos || haversineM(state.riverAt, pos) > 20000;
  if (moved) {
    state.riverLines = riverGeometry();
    state.riverAt = pos ? { lat: pos.lat, lon: pos.lon } : { lat: 0, lon: 0 };
  }
}

function renderHud(pos, heading) {
  const alt = pos ? formatAltM(pos.altM) : "—";
  const est = pos?.altEstimated ? " EST" : "";
  const spd = pos ? formatKt(pos.speedMps) : "";
  const src = pos ? (pos.estimated ? "EST" : pos.source) : "NO FIX";
  $("hud-alt").textContent = [alt + est, spd, src].filter(Boolean).join("  ·  ");
  const hdgName = { GPS: "GPS", ADSB: "ADS-B", COMPASS: "compass", MANUAL: "manual", ROUTE: "route", NONE: "no heading" }[heading.source] || heading.source;
  $("hud-hdg").textContent = `${formatHdg(heading.deg)}  ${hdgName}`;
  if (pos && state.origin && state.destination) {
    const prog = routeProgress(state.origin, state.destination, pos);
    const from = airportCode(state.origin);
    const to = airportCode(state.destination);
    $("hud-route").textContent = `${from} → ${to}   ${formatNm(prog.remain)} left   ${Math.round(prog.fraction * 100)}%`;
  } else if (state.callsign) {
    $("hud-route").textContent = state.callsign;
  } else {
    $("hud-route").textContent = "No route set";
  }
  const extra = [];
  if (state.launch?.name) {
    const when = formatWhen(state.launch.net);
    extra.push(`Next launch  ${state.launch.name}${when ? "  ·  " + when : ""}${state.launch.stale ? "  ·  saved" : ""}`);
  }
  if (state.liveNote) extra.push(state.liveNote);
  if (state.aircraftNote) extra.push(state.aircraftNote);
  else if (state.layers.aircraft && state.aircraft.length) extra.push(`${state.aircraft.length} aircraft nearby`);
  if (state.satNote && state.layers.sats) extra.push(state.satNote);
  if (navigator.onLine === false) extra.push("Offline — saved charts and places");
  $("hud-extra").textContent = extra.join("   ·   ");
  $("recenter").hidden = !(state.viewName === "map" && !view.follow);
  document.querySelectorAll("#views button").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.view === state.viewName));
  });
  $("sheet-hdg").textContent = formatHdg(state.override ?? heading.deg);
}

let frameRoute = "";
let frameRivers = "";

function frame() {
  try {
    frameBody();
  } catch (error) {
    window.__frameError = String(error && error.stack || error);
  }
  requestAnimationFrame(frame);
}

function frameBody() {
  if (sim) applySim();
  if (!setup.hidden) return;
  const { pos, adsb } = currentPosition();
  const heading = currentHeading(pos, adsb);
  renderHud(pos, heading);
  if (!pos) {
    $("waiting").hidden = false;
    $("waiting-text").textContent = sim ? "No simulated position." : "Waiting for GPS. Allow location for this site, or set a route and wait for a fix.";
    return;
  }
  if (view.ready || view.failed) $("waiting").hidden = true;
  updateLines(pos);
  const aimed = buildLabels({
    pos,
    lookBearing: heading.deg,
    view: state.viewName,
    layers: state.layers,
    cities: (state.landmarks?.cities || []).map((c) => ({ name: c.n, lat: c.lat, lon: c.lon, pop: c.pop })),
    peaks: (state.landmarks?.peaks || []).map((p) => ({ name: p.n, lat: p.lat, lon: p.lon, ft: p.ft })),
    lakes: (state.landmarks?.lakes || []).map((l) => ({ name: l.n, lat: l.lat, lon: l.lon })),
    rivers: state.layers.water ? (state.landmarks?.rivers || []).map((river) => ({ name: river.n, label: closestVertex(pos, river.c) })) : [],
    aircraft: state.layers.aircraft ? state.aircraft.filter((a) => a.hex !== state.own?.hex && !a.onGround) : [],
    sats: state.layers.sats ? state.sats : [],
    launches: launchPoints(),
    airports: [state.origin, state.destination].filter(Boolean),
  });
  const routeKey = JSON.stringify(state.routeLines);
  const riverKey = state.riverAt ? `${state.riverAt.lat.toFixed(2)}:${state.riverAt.lon.toFixed(2)}` : "";
  view.render({
    pos,
    heading: heading.deg,
    view: state.viewName,
    routeLines: routeKey !== frameRoute ? state.routeLines : null,
    riverLines: riverKey !== frameRivers ? state.riverLines : null,
    labels: aimed,
  });
  if (view.ready) {
    frameRoute = routeKey;
    frameRivers = riverKey;
  }
}

function launchPoints() {
  if (!state.layers.launches) return [];
  const sites = state.launchSites.map((site) => ({
    ...site,
    soon: state.launch?.lat != null && haversineM(site, state.launch) < 50000,
  }));
  if (state.launch?.lat != null && !sites.some((s) => s.soon)) {
    sites.push({ name: state.launch.site || state.launch.name, lat: state.launch.lat, lon: state.launch.lon, soon: true });
  }
  return sites;
}

function setViewName(name) {
  state.viewName = name;
  stage.classList.remove("view-left", "view-right", "view-cockpit", "view-map");
  stage.classList.add("view-" + name);
  if (name === "map") view.setFollow(true);
}

function openSheet() {
  $("sheet").hidden = false;
  for (const input of $("sheet").querySelectorAll("input[data-layer]")) {
    input.checked = !!state.layers[input.dataset.layer];
  }
}

function closeSheet() { $("sheet").hidden = true; }

function nudge(delta) {
  const { pos, adsb } = currentPosition();
  const heading = currentHeading(pos, adsb);
  const base = state.override ?? heading.deg;
  state.override = (base + delta + 360) % 360;
  persist();
}

async function openFromForm(event) {
  event.preventDefault();
  await resolveField("origin", $("origin-input"));
  await resolveField("destination", $("dest-input"));
  state.callsign = $("flight-input").value.trim().toUpperCase();
  if (state.own && !callsignCandidates(state.callsign).includes(state.own.callsign.toUpperCase())) state.own = null;
  persist();
  state.routeLines = null;
  showStage();
}

const airportsPromise = fetch(asset("data/airports.json")).then((r) => r.json()).then((rows) => rows.map(asAirport));
const landmarksPromise = fetch(asset("data/landmarks.json")).then((r) => r.json());
const padsPromise = fetch(asset("data/launch-sites.json")).then((r) => r.json());

async function init() {
  proxyBase(); // remember a ?proxy= from the address bar on this device
  sim = readSim();
  if (sim) document.documentElement.dataset.sim = "1";
  airports = await airportsPromise;
  state.landmarks = await landmarksPromise;
  state.launchSites = await padsPromise;
  bindAirport($("origin-input"), $("origin-list"), "origin");
  bindAirport($("dest-input"), $("dest-list"), "destination");
  $("flight-form").addEventListener("submit", openFromForm);
  $("lookup-btn").addEventListener("click", onLookup);
  $("find-btn").addEventListener("click", findMyPlane);
  $("skip-btn").addEventListener("click", () => { persist(); showStage(); });
  $("banner-yes").addEventListener("click", acceptBanner);
  $("banner-no").addEventListener("click", dismissBanner);
  $("more-btn").addEventListener("click", openSheet);
  $("sheet-close").addEventListener("click", closeSheet);
  $("sheet").addEventListener("click", (event) => { if (event.target === $("sheet")) closeSheet(); });
  $("hdg-auto").addEventListener("click", () => { state.override = null; persist(); });
  $("hdg-minus").addEventListener("click", () => nudge(-5));
  $("hdg-plus").addEventListener("click", () => nudge(5));
  $("compass-btn").addEventListener("click", enableCompass);
  $("sheet-find").addEventListener("click", () => { closeSheet(); findMyPlane(); });
  $("sheet-edit").addEventListener("click", () => { closeSheet(); showSetup(); });
  $("recenter").addEventListener("click", () => view.setFollow(true));
  $("hud-route").addEventListener("click", showSetup);
  $("hud-hdg").addEventListener("click", openSheet);
  for (const btn of $("views").querySelectorAll("button")) {
    btn.addEventListener("click", () => setViewName(btn.dataset.view));
  }
  for (const input of $("sheet").querySelectorAll("input[data-layer]")) {
    input.addEventListener("change", () => {
      state.layers[input.dataset.layer] = input.checked;
      saveLayers(localStorage, state.layers);
    });
  }
  window.addEventListener("keydown", (event) => {
    if (event.target.matches("input, textarea")) return;
    const keys = { "1": "left", "2": "cockpit", "3": "right", "4": "map" };
    if (keys[event.key] && setup.hidden) setViewName(keys[event.key]);
  });
  window.addEventListener("resize", () => view.resize());
  const remembered = loadSaved();
  fillInputs();
  if (remembered) showStage();
  else showSetup();
  requestAnimationFrame(frame);
  if (sim) {
    window.__plane = {
      get map() { return view.map; },
      get state() { return state; },
      get view() { return view; },
    };
  }
  if ("serviceWorker" in navigator && !new URLSearchParams(location.search).has("nosw")) {
    navigator.serviceWorker.register(asset("sw.js")).catch(() => {});
  }
}

init().catch(() => {
  const el = $("boot-error");
  el.hidden = false;
  el.textContent = "This page didn't finish starting. Reload once you're on a better connection.";
});
