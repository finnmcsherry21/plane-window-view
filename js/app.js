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
  inferTimes,
  operatingCallsigns,
  pickSchedule,
  schedulePoint,
  scheduleQueries,
  closestVertex,
  findAirport,
  parseHexRoute,
  loadFlight,
  loadLayers,
  saveFlight,
  saveLayers,
  searchAirports,
  validAirport,
  asAirport,
  airportCode,
  inferRoute,
  routeAgrees,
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
  lookupPublishedRoute,
  lookupSchedule,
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
  schedule: null,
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

function applySchedule() {
  const s = state.schedule;
  if (!s) return;
  if (state.own && state.aircraftAt && Date.now() - state.aircraftAt < 50000) {
    if (state.gps?.scheduled) state.gps = null;
    return;
  }
  if (state.gps && !state.gps.scheduled && Date.now() - state.gps.time < 20000) return;
  const now = Date.now();
  const dep = Date.parse(s.dep);
  const arr = Date.parse(s.arr);
  if (now < dep - 20 * 60 * 1000 || now > arr + 40 * 60 * 1000) return;
  const point = schedulePoint(s.origin, s.destination, s.dep, s.arr, now);
  if (!point) return;
  state.gps = {
    lat: point.lat,
    lon: point.lon,
    altM: point.altM,
    accuracyM: 8000,
    speedMps: 230,
    course: point.course,
    courseLocked: true,
    time: now,
    scheduled: true,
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
    dep: state.schedule?.dep || null,
    arr: state.schedule?.arr || null,
    schedDep: state.schedule?.schedDep || null,
    schedArr: state.schedule?.schedArr || null,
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
  if ((saved.dep || saved.arr) && state.origin && state.destination) {
    state.schedule = {
      origin: state.origin,
      destination: state.destination,
      dep: saved.dep || null,
      arr: saved.arr || null,
      schedDep: saved.schedDep || null,
      schedArr: saved.schedArr || null,
    };
  }
  return !!(state.origin || state.destination || state.callsign);
}

function toLocalInput(iso) {
  const d = new Date(iso || "");
  if (!iso || Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function clock(iso) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function fillInputs() {
  const pairs = [
    ["origin-input", state.origin ? airportLabel(state.origin) : ""],
    ["dest-input", state.destination ? airportLabel(state.destination) : ""],
    ["hud-origin", state.origin ? airportCode(state.origin) : ""],
    ["hud-dest", state.destination ? airportCode(state.destination) : ""],
  ];
  for (const [id, value] of pairs) {
    const el = $(id);
    if (el && document.activeElement !== el) el.value = value;
  }
  if (document.activeElement !== $("flight-input") && state.callsign) $("flight-input").value = state.callsign;
  const dep = toLocalInput(state.schedule?.dep);
  const eta = toLocalInput(state.schedule?.arr);
  for (const [id, value] of [["dep-input", dep], ["hud-dep", dep], ["eta-input", eta], ["hud-eta", eta]]) {
    const el = $(id);
    if (el && document.activeElement !== el) el.value = value;
  }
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
  fillInputs();
  stage.classList.remove("view-left", "view-right", "view-cockpit", "view-map", "view-chase");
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

function bindAirport(input, listEl, which) {
  let results = [];
  input.addEventListener("input", () => {
    state[which] = null;
    renderList();
  });
  input.addEventListener("focus", renderList);
  input.addEventListener("blur", () => setTimeout(() => {
    listEl.hidden = true;
    if (validAirport(state[which])) return;
    const found = findAirport(airports, input.value.split("·")[0]);
    if (found) choose(found);
  }, 160));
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
    routeEpoch += 1;
    if (state.schedule && state.origin && state.destination) {
      state.schedule = { ...state.schedule, origin: state.origin, destination: state.destination };
    } else state.schedule = null;
    state.routeLines = null;
    input.value = airportLabel(ap);
    listEl.hidden = true;
    fillInputs();
    persist();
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

function setRoute(origin, destination, schedule) {
  state.origin = origin;
  state.destination = destination;
  state.schedule = schedule || null;
  state.routeLines = null;
}

let routeEpoch = 0;
let routeChecked = false;

const SECONDARY = /^(QXE|SKW|EDV|RPA|ENY|PDT|JIA|ASH|GJS|AWI|UCA|ASQ)/;

/** Ask adsbdb for the mainline callsign, and for an ICAO callsign the user actually typed. */
function publishedCandidates(typed, candidates) {
  const compact = String(typed || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const out = [];
  const push = (s) => { if (s && !out.includes(s)) out.push(s); };
  if (/^[A-Z]{3}\d+$/.test(compact)) push(compact.replace(/^([A-Z]{3})0+(\d+)$/, (_, p, n) => p + String(Number(n))));
  for (const c of candidates) {
    if (/^[A-Z]{3}\d/.test(c) && !SECONDARY.test(c)) push(c);
  }
  if (!out.length) {
    const any = candidates.find((c) => /^[A-Z]{3}\d/.test(c));
    if (any) push(any);
  }
  return out.slice(0, 2);
}

function ourAirport(ap) {
  if (!ap) return null;
  return findAirport(airports, ap.iata || ap.icao) || (Number.isFinite(ap.lat) && Number.isFinite(ap.lon) ? ap : null);
}

function decideRoute(aircraft, schedule, publishedRoutes) {
  const options = [];
  if (schedule?.origin && schedule?.destination) {
    const origin = ourAirport(schedule.origin);
    const destination = ourAirport(schedule.destination);
    if (origin && destination) {
      options.push({
        origin,
        destination,
        source: "flightradar24",
        schedule,
        label: `${airportCode(origin)} → ${airportCode(destination)} (flightradar24)`,
      });
    }
  }
  for (const route of publishedRoutes || []) {
    if (route.origin && route.destination) {
      const origin = ourAirport(route.origin);
      const destination = ourAirport(route.destination);
      if (!origin || !destination) continue;
      options.push({
        origin,
        destination,
        source: route.source || "adsbdb",
        label: `${airportCode(origin)} → ${airportCode(destination)} (${route.queried || route.source || "adsbdb"})`,
      });
    } else if (route.hexdb) {
      const parsed = parseHexRoute(route.hexdb);
      const origin = parsed && findAirport(airports, parsed.from);
      const destination = parsed && findAirport(airports, parsed.to);
      if (origin && destination) {
        options.push({
          origin,
          destination,
          source: "hexdb",
          label: `${airportCode(origin)} → ${airportCode(destination)} (hexdb)`,
        });
      }
    }
  }
  const rejected = [];
  let chosen = null;
  const canCheck = !!(aircraft && Number.isFinite(aircraft.lat));
  for (const option of options) {
    if (!canCheck) {
      if (!chosen) chosen = option;
      continue;
    }
    const check = routeAgrees(option.origin, option.destination, aircraft);
    if (check.ok) {
      if (!chosen) chosen = option;
    } else rejected.push(`${option.label}: ${check.reason}`);
  }
  if (!chosen && canCheck) {
    const guessed = inferRoute(airports, aircraft);
    if (guessed?.origin && guessed?.destination) {
      chosen = { origin: guessed.origin, destination: guessed.destination, source: "track", label: "track" };
    }
  }
  return { chosen, rejected };
}

function applyChosen(chosen, aircraft) {
  if (!chosen?.origin || !chosen?.destination) {
    setRoute(null, null, null);
    return;
  }
  const sched = chosen.schedule;
  let dep = sched?.dep || null;
  let arr = sched?.eta || null;
  if ((!dep || !arr) && aircraft) {
    const guessed = inferTimes(chosen.origin, chosen.destination, aircraft);
    if (guessed) {
      dep = dep || guessed.dep;
      arr = arr || guessed.eta;
    }
  }
  const schedule = (dep || arr || sched) ? {
    origin: chosen.origin,
    destination: chosen.destination,
    dep,
    arr,
    schedDep: sched?.schedDep || null,
    schedArr: sched?.schedArr || null,
    source: chosen.source,
  } : null;
  setRoute(chosen.origin, chosen.destination, schedule);
}

function timeSentence(schedule) {
  if (!schedule) return "";
  const bits = [];
  const sd = clock(schedule.schedDep);
  const sa = clock(schedule.schedArr);
  if (sd || sa) bits.push(`sched ${sd || "?"}–${sa || "?"}`);
  const dep = clock(schedule.dep);
  const eta = clock(schedule.arr);
  if (dep && dep !== sd) bits.push(`dep ${dep}`);
  if (eta && eta !== sa) bits.push(`ETA ${eta}`);
  else if (eta && !sa) bits.push(`ETA ${eta}`);
  return bits.join(", ");
}

function routeSentence(chosen, pair) {
  if (!pair) return "No route matched the live track. Edit From and To.";
  const when = timeSentence(state.schedule);
  const tail = when ? ` ${when}.` : "";
  if (chosen?.source === "flightradar24") return `Using ${pair}.${tail}`;
  if (chosen?.source === "track") return `Guessed ${pair} from the live track.${tail} Edit From or To if that is wrong.`;
  return `Using ${pair}.${tail}`;
}

async function onLookup() {
  const note = $("lookup-note");
  const typed = $("flight-input").value;
  const candidates = operatingCallsigns(icaoFirst(callsignCandidates(typed)));
  if (!candidates.length) {
    note.classList.add("bad");
    note.textContent = "No flight found. Enter a number like UA 234, UA234, or UAL234, or type the airports below.";
    return;
  }
  note.classList.remove("bad");
  note.textContent = `Looking up ${candidates.slice(0, 4).join(" / ")}…`;
  state.own = null;
  const epoch = ++routeEpoch;
  const [live, published, schedule] = await Promise.all([
    trackFlight(candidates),
    lookupPublishedRoute(publishedCandidates(typed, candidates)),
    lookupSchedule(scheduleQueries(typed)),
  ]);
  if (epoch !== routeEpoch) return;
  const ac = live.aircraft || null;
  const picked = pickSchedule(schedule.flights);
  const { chosen, rejected } = decideRoute(ac, picked, published.routes);
  applyChosen(chosen, ac);
  state.callsign = ac?.callsign || picked?.iata || candidates[0];
  routeChecked = true;
  fillInputs();
  const pair = state.origin && state.destination ? `${airportCode(state.origin)} → ${airportCode(state.destination)}` : "";
  if (!ac && !pair) {
    const shown = typed.trim() || "that number";
    note.classList.add("bad");
    note.textContent = `No flight found for ${shown}. Nothing matched the live feed, the schedule, or a published route. Try UA 234 or UAL234, or enter From and To.`;
    state.liveNote = "";
    return;
  }
  note.classList.remove("bad");
  const liveText = ac
    ? `Live via ${live.source}: ${ac.callsign} at ${formatAltM(ac.altM)}${ac.track != null ? `, track ${formatHdg(ac.track)}` : ""}.`
    : "Not airborne right now.";
  const rejectText = rejected.length ? ` Rejected ${rejected.slice(0, 2).join("; ")}.` : "";
  note.textContent = `${liveText} ${routeSentence(chosen, pair)}${rejectText}`;
  state.liveNote = ac ? `Tracking ${ac.callsign} via ${live.source}` : (pair ? `Schedule ${pair}` : "GPS only");
  if (rejected.length && pair) state.liveNote += ` · rejected ${rejected[0]}`;
  persist();
  showStage();
}

/**
 * Look up a live ADS-B position for the first callsign that is airborne, and lock onto
 * it as your aircraft. Returns { aircraft } or { needsProxy } / { error } / {}.
 */
function lockAircraft(ac, source) {
  ac.source = source || ac.source || "adsb.lol";
  state.aircraft = [ac, ...state.aircraft.filter((a) => a.hex !== ac.hex)];
  state.aircraftAt = Date.now();
  state.own = { hex: ac.hex, callsign: ac.callsign };
  state.callsign = ac.callsign;
  state.liveNote = `Tracking ${ac.callsign} via ${ac.source}`;
}

async function trackFlight(callsigns) {
  let detail = "";
  const found = await Promise.all(callsigns.map(async (cs) => {
    try {
      return await liveByCallsign(cs);
    } catch (err) {
      detail = err?.message || "live feed unavailable";
      return null;
    }
  }));
  const hits = found.filter(Boolean);
  const hit = hits.find((ac) => !ac.onGround) || hits[0];
  if (hit) {
    lockAircraft(hit, hit.source || "adsb.lol");
    return { aircraft: hit, source: hit.source, detail };
  }
  applySchedule();
  const { pos } = currentPosition();
  if (pos) {
    try {
      const nearby = await loadAircraft(pos.lat, pos.lon);
      state.aircraft = nearby;
      state.aircraftAt = Date.now();
      for (const cs of callsigns) {
        const hit = nearby.find((a) => a.callsign.replace(/\s+/g, "").toUpperCase() === cs);
        if (hit && !hit.onGround) {
          lockAircraft(hit, "adsb.lol nearby");
          return { aircraft: hit, source: "adsb.lol nearby" };
        }
      }
      const match = matchOwnShip({ lat: pos.lat, lon: pos.lon, altM: pos.altM, accuracyM: 4000 }, nearby);
      if (match) {
        lockAircraft(match.aircraft, "adsb.lol nearest");
        return { aircraft: match.aircraft, source: "adsb.lol nearest" };
      }
    } catch (err) {
      detail = err?.message || detail;
    }
  }
  return { detail };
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
  } catch (err) {
    state.aircraftNote = err?.message || "Aircraft feed unavailable";
    const routeBit = state.origin && state.destination
      ? ` Your GPS still follows ${airportCode(state.origin)} → ${airportCode(state.destination)}.`
      : "";
    note.textContent = `Nearby aircraft failed (${state.aircraftNote}).${routeBit}`;
    state.liveNote = state.aircraftNote;
    return;
  }
  const gps = {
    lat: pos.lat,
    lon: pos.lon,
    altM: state.gps?.altM ?? null,
    accuracyM: state.gps?.accuracyM ?? 50,
  };
  const match = matchOwnShip(gps, aircraft);
  if (!match) {
    const routeBit = state.origin && state.destination
      ? ` Using your GPS on ${airportCode(state.origin)} → ${airportCode(state.destination)}.`
      : " Enter origin and destination and the view will follow that track.";
    note.textContent = `No cruise aircraft near your GPS.${routeBit}`;
    state.liveNote = "GPS" + (state.destination ? " + route" : "");
    return;
  }
  const how = match.how === "nearest-cruise" ? "Nearest cruise aircraft" : "Matched your altitude";
  note.textContent = `${how}: ${match.aircraft.callsign}, ${formatNm(match.distanceM)} away.`;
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
    const [published, schedule] = await Promise.all([
      lookupRoute(ac.callsign),
      lookupSchedule(scheduleQueries(ac.callsign)),
    ]);
    const picked = pickSchedule(schedule.flights);
    const { chosen, rejected } = decideRoute(ac, picked, published ? [published] : []);
    if (chosen?.origin && chosen?.destination) {
      applyChosen(chosen, ac);
      const pair = `${airportCode(chosen.origin)} → ${airportCode(chosen.destination)}`;
      const why = rejected.length ? ` Rejected ${rejected[0]}.` : "";
      $("find-note").textContent = `${ac.callsign}: ${pair}.${why}`;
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

async function reconcileRoute(ac) {
  if (state.origin && state.destination && routeAgrees(state.origin, state.destination, ac).ok) return;
  const epoch = routeEpoch;
  const typed = ac.callsign || state.callsign || "";
  const candidates = operatingCallsigns(icaoFirst(callsignCandidates(typed)));
  const [published, schedule] = await Promise.all([
    lookupPublishedRoute(publishedCandidates(typed, candidates)),
    lookupSchedule(scheduleQueries(typed)),
  ]);
  if (epoch !== routeEpoch) return;
  const picked = pickSchedule(schedule.flights);
  const { chosen, rejected } = decideRoute(ac, picked, published.routes);
  if (!chosen?.origin || !chosen?.destination) return;
  applyChosen(chosen, ac);
  const pair = `${airportCode(chosen.origin)} → ${airportCode(chosen.destination)}`;
  state.liveNote = chosen.source === "track" ? `Guessed ${pair} from track` : `Tracking ${ac.callsign} · ${pair}`;
  if (rejected.length) state.liveNote += ` · rejected ${rejected[0]}`;
  fillInputs();
  persist();
}

async function refreshAircraft() {
  const own = state.own?.callsign || state.callsign;
  if (own) {
    const live = await trackFlight(operatingCallsigns(icaoFirst(callsignCandidates(own))));
    if (live.aircraft && !routeChecked) {
      routeChecked = true;
      await reconcileRoute(live.aircraft);
    }
  }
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
  const hdgName = { GPS: "GPS track", ADSB: "ADS-B track", MANUAL: "manual", ROUTE: "route", NONE: "no track yet" }[heading.source] || heading.source;
  $("hud-hdg").textContent = `${formatHdg(heading.deg)}  ${hdgName}`;
  const extra = [];
  if (pos && state.origin && state.destination) {
    const prog = routeProgress(state.origin, state.destination, pos);
    extra.push(`${formatNm(prog.remain)} left  ${Math.round(prog.fraction * 100)}%`);
  }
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
  $("recenter").hidden = !((state.viewName === "map" || state.viewName === "chase") && !view.follow);
  document.querySelectorAll("#views button").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.view === state.viewName));
  });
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
  else applySchedule();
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
    lookBearing: view.lookOf(heading.deg, state.viewName),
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
  stage.classList.remove("view-left", "view-right", "view-cockpit", "view-map", "view-chase");
  stage.classList.add("view-" + name);
  if (name === "map" || name === "chase") view.setFollow(true);
}

function openSheet() {
  $("sheet").hidden = false;
  for (const input of $("sheet").querySelectorAll("input[data-layer]")) {
    input.checked = !!state.layers[input.dataset.layer];
  }
}

function closeSheet() { $("sheet").hidden = true; }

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
  bindAirport($("hud-origin"), $("hud-origin-list"), "origin");
  bindAirport($("hud-dest"), $("hud-dest-list"), "destination");
  $("flight-form").addEventListener("submit", openFromForm);
  $("lookup-btn").addEventListener("click", onLookup);
  $("find-btn").addEventListener("click", findMyPlane);
  $("skip-btn").addEventListener("click", () => {
    state.liveNote = state.origin && state.destination
      ? `GPS + ${airportCode(state.origin)} → ${airportCode(state.destination)}`
      : "GPS only";
    persist();
    showStage();
  });
  for (const [id, which] of [["dep-input", "dep"], ["hud-dep", "dep"], ["eta-input", "arr"], ["hud-eta", "arr"]]) {
    $(id).addEventListener("change", () => {
      const iso = fromLocalInput($(id).value);
      if (!state.schedule) {
        if (!state.origin || !state.destination) return;
        state.schedule = { origin: state.origin, destination: state.destination, dep: null, arr: null };
      }
      state.schedule[which] = iso;
      routeEpoch += 1;
      fillInputs();
      persist();
    });
  }
  $("banner-yes").addEventListener("click", acceptBanner);
  $("banner-no").addEventListener("click", dismissBanner);
  $("more-btn").addEventListener("click", openSheet);
  $("sheet-close").addEventListener("click", closeSheet);
  $("sheet").addEventListener("click", (event) => { if (event.target === $("sheet")) closeSheet(); });
  $("sheet-find").addEventListener("click", () => { closeSheet(); findMyPlane(); });
  $("sheet-edit").addEventListener("click", () => { closeSheet(); showSetup(); });
  $("recenter").addEventListener("click", () => view.setFollow(true));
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
    const keys = { "1": "left", "2": "cockpit", "3": "right", "4": "chase", "5": "map" };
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
