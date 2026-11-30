/** Wire the flight setup, GPS, the live position of your flight, and the window. */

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
  routeBearing,
} from "./flight.js";
import {
  airlinersNear,
  liveByCallsign,
  liveByHex,
  loadLaunch,
  lookupPublishedRoute,
  lookupSchedule,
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
  // flightradar24, adsbdb, track, or manual (typed by you).
  routeSource: "",
  // The boarding-pass number, normalised (AS2321).
  flightNo: "",
  // The ADS-B callsign shown for it.
  callsign: "",
  // FlightRadar24's identity for today's instance: { hex, callsign, operator, iata }.
  ident: null,
  // The live aircraft locked as yours: { hex, callsign, confirmed }.
  own: null,
  mine: null,
  mineAt: 0,
  override: null,
  layers: loadLayers(localStorage),
  gps: null,
  prevSample: null,
  gpsNote: "",
  liveNote: "",
  launch: null,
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

// A saved lock older than this is dropped: a hex names the airframe, not the flight.
const SAVED_FOR_MS = 16 * 3600 * 1000;

const normFlight = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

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

/** Where the timetable says the flight is, for when neither GPS nor ADS-B has a fix. */
function scheduleFix(now = Date.now()) {
  const s = state.schedule;
  if (!s?.dep || !s?.arr || !state.origin || !state.destination) return null;
  const dep = Date.parse(s.dep);
  const arr = Date.parse(s.arr);
  if (!(now >= dep - 20 * 60 * 1000 && now <= arr + 40 * 60 * 1000)) return null;
  const point = schedulePoint(state.origin, state.destination, s.dep, s.arr, now);
  if (!point) return null;
  return {
    lat: point.lat,
    lon: point.lon,
    altM: point.altM,
    altEstimated: true,
    speedMps: null,
    source: "SCHED",
    estimated: true,
    time: now,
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
    savedAt: Date.now(),
    flightNo: state.flightNo,
    callsign: state.callsign,
    ident: state.ident,
    origin: state.origin,
    destination: state.destination,
    routeSource: state.routeSource,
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
  state.routeSource = saved.routeSource || "";
  state.flightNo = normFlight(saved.flightNo || saved.callsign);
  state.callsign = saved.callsign || "";
  state.override = Number.isFinite(saved.override) ? saved.override : null;
  const fresh = Number.isFinite(saved.savedAt) && Date.now() - saved.savedAt < SAVED_FOR_MS;
  if (fresh) {
    state.own = saved.own?.hex ? saved.own : null;
    state.ident = saved.ident || null;
  }
  if ((saved.dep || saved.arr) && state.origin && state.destination) {
    state.schedule = {
      dep: saved.dep || null,
      arr: saved.arr || null,
      schedDep: saved.schedDep || null,
      schedArr: saved.schedArr || null,
    };
  }
  return !!(state.origin || state.destination || state.flightNo);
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
  ];
  for (const [id, value] of pairs) {
    const el = $(id);
    if (el && document.activeElement !== el) el.value = value;
  }
  if (document.activeElement !== $("flight-input")) $("flight-input").value = state.flightNo;
}

/** One read-only line for the view: AS2321  SEA → SBP  dep 4:21 PM  ETA 6:33 PM. */
function flightLine() {
  const bits = [];
  if (state.flightNo) bits.push(state.flightNo);
  if (state.origin && state.destination) bits.push(`${airportCode(state.origin)} → ${airportCode(state.destination)}`);
  const dep = clock(state.schedule?.dep || state.schedule?.schedDep);
  const eta = clock(state.schedule?.arr || state.schedule?.schedArr);
  if (dep) bits.push(`dep ${dep}`);
  if (eta) bits.push(`ETA ${eta}`);
  return bits.join("   ");
}

function currentPosition() {
  if (sim) applySim();
  const now = Date.now();
  const mine = state.mine;
  const adsb = mine ? {
    lat: mine.lat,
    lon: mine.lon,
    altM: mine.altM,
    speedMps: mine.speedMps,
    track: mine.track,
    time: state.mineAt,
    confirmed: true,
    accuracyM: 80,
    fresh: now - state.mineAt < 50000,
  } : null;
  let pos = resolvePosition({ now, gps: state.gps, adsb, routeDest: state.destination });
  // Dead reckoning from the last GPS fix is good for a few minutes. After that, or with
  // no fix at all, the timetable is the better guess.
  const reckonStale = !state.gps || now - state.gps.time > 5 * 60 * 1000;
  if (!pos || (pos.estimated && reckonStale)) pos = scheduleFix(now) || pos;
  return { pos, adsb };
}

function currentHeading(pos, adsb) {
  const route = pos && state.destination ? routeBearing(pos, state.destination) : null;
  const gpsFresh = state.gps && Date.now() - state.gps.time < 30000;
  return resolveHeading({
    override: state.override,
    adsb: adsb ? { track: adsb.track, fresh: adsb.fresh } : null,
    gpsCourse: gpsFresh ? state.gps.course : null,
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
    refreshLive(); // start the live lookup while the map library loads
    $("waiting").hidden = false;
    $("waiting-text").textContent = "Loading terrain…";
    await Promise.all([
      loadScript(asset("vendor/maplibre-gl.js")),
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
  refreshSchedule();
  window.setInterval(refreshLive, 15000);
  window.setInterval(refreshSchedule, 3 * 60 * 1000);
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
    state.gpsNote = "This browser has no GPS.";
    return;
  }
  navigator.geolocation.watchPosition((position) => {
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
    state.gpsNote = "";
  }, (err) => {
    // A timeout only means no fix yet in the cabin; the watch keeps trying.
    if (err?.code === 1) state.gpsNote = "Location is off for this site. Allow it in the browser settings.";
    else if (!state.gps) state.gpsNote = "Waiting for a GPS fix. A window seat helps.";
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
    const changed = airportCode(state[which]) !== airportCode(ap);
    state[which] = ap;
    if (changed) {
      routeEpoch += 1;
      state.routeSource = "manual";
    }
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
  if (found) {
    state[which] = found;
    state.routeSource = "manual";
  }
  return found;
}

function setRoute(origin, destination, schedule, source) {
  state.origin = origin;
  state.destination = destination;
  state.schedule = schedule || null;
  state.routeSource = source || "";
  state.routeLines = null;
}

let routeEpoch = 0;
let routeChecked = false;

const SECONDARY = /^(QXE|SKW|EDV|RPA|ENY|PDT|JIA|ASH|GJS|AWI|UCA|ASQ)/;
const ICAO_CALLSIGN = /^[A-Z]{3}\d[A-Z0-9]*$/;

/** Ask adsbdb for the mainline callsign, and for an ICAO callsign the user actually typed. */
function publishedCandidates(typed, candidates) {
  const compact = normFlight(typed);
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

/**
 * ADS-B callsigns that could be this flight, best first: the one FlightRadar24 reports,
 * then the operating carrier's (QX2321 → QXE2321), then every carrier that flies the number.
 */
function liveCandidates(flightNo, ident) {
  const out = [];
  const push = (c) => { if (c && ICAO_CALLSIGN.test(c) && !out.includes(c)) out.push(c); };
  push(ident?.callsign);
  for (const c of operatingCallsigns(icaoFirst(callsignCandidates(ident?.operator)))) push(c);
  for (const c of operatingCallsigns(icaoFirst(callsignCandidates(flightNo)))) push(c);
  return out.slice(0, 6);
}

function ourAirport(ap) {
  if (!ap) return null;
  return findAirport(airports, ap.iata || ap.icao) || (Number.isFinite(ap.lat) && Number.isFinite(ap.lon) ? ap : null);
}

function freshGps() {
  return state.gps && Date.now() - state.gps.time < 120000 ? state.gps : null;
}

/**
 * The live aircraft for this flight. FlightRadar24's hex or callsign is the flight itself.
 * A guessed regional callsign may be a different flight with the same number, so it is
 * only kept when it is actually on the scheduled route.
 * Returns { aircraft, confirmed, detail }.
 */
async function findLive(ident, flightNo, route) {
  let detail = "";
  const attempt = async (fn, arg) => {
    try {
      return await fn(arg);
    } catch (err) {
      detail = err?.message || "live feed unavailable";
      return null;
    }
  };
  const hex = ident?.hex || state.own?.hex;
  if (hex) {
    const hit = await attempt(liveByHex, hex);
    if (hit && !hit.onGround) return { aircraft: hit, confirmed: true };
  }
  if (ident?.callsign) {
    const hit = await attempt(liveByCallsign, ident.callsign);
    if (hit && !hit.onGround) return { aircraft: hit, confirmed: true };
  }
  if (detail.startsWith("no ADS-B proxy")) return { detail };
  const guesses = liveCandidates(flightNo, ident).filter((c) => c !== ident?.callsign);
  const found = await Promise.all(guesses.map((cs) => attempt(liveByCallsign, cs)));
  for (const ac of found) {
    if (!ac || ac.onGround) continue;
    if (route?.origin && route?.destination && !routeAgrees(route.origin, route.destination, ac).ok) continue;
    return { aircraft: ac, confirmed: false };
  }
  return { detail };
}

function decideRoute(aircraft, schedule, publishedRoutes, trusted) {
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
        trusted,
        label: `${airportCode(origin)} → ${airportCode(destination)} (flightradar24)`,
      });
    }
  }
  for (const route of publishedRoutes || []) {
    const origin = ourAirport(route.origin);
    const destination = ourAirport(route.destination);
    if (!origin || !destination) continue;
    options.push({
      origin,
      destination,
      source: route.source || "adsbdb",
      label: `${airportCode(origin)} → ${airportCode(destination)} (${route.queried || route.source || "adsbdb"})`,
    });
  }
  const rejected = [];
  let chosen = null;
  const canCheck = !!(aircraft && Number.isFinite(aircraft.lat));
  for (const option of options) {
    // The timetable for the number on the boarding pass is the flight. A live track can
    // only overrule it when that track came from a guessed callsign. adsbdb is often stale.
    if (!canCheck || option.trusted) {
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

function scheduleFrom(sched, origin, destination, aircraft) {
  let dep = sched?.dep || null;
  let arr = sched?.eta || null;
  if ((!dep || !arr) && aircraft) {
    const guessed = inferTimes(origin, destination, aircraft);
    if (guessed) {
      dep = dep || guessed.dep;
      arr = arr || guessed.eta;
    }
  }
  if (!dep && !arr && !sched) return null;
  return {
    dep,
    arr,
    schedDep: sched?.schedDep || null,
    schedArr: sched?.schedArr || null,
  };
}

function applyChosen(chosen, aircraft) {
  if (!chosen?.origin || !chosen?.destination) return false;
  setRoute(chosen.origin, chosen.destination, scheduleFrom(chosen.schedule, chosen.origin, chosen.destination, aircraft), chosen.source);
  return true;
}

function identOf(picked) {
  if (!picked) return null;
  return { hex: picked.hex || "", callsign: picked.callsign || "", operator: picked.operator || "", iata: picked.iata || "" };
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
  return bits.join(", ");
}

function routeSentence(chosen, pair) {
  if (!pair) return "No route found. Type From and To.";
  const when = timeSentence(state.schedule);
  const tail = when ? ` ${when}.` : "";
  if (!chosen) return `Keeping ${pair}.${tail}`;
  if (chosen.source === "track") return `Guessed ${pair} from the live track.${tail} Edit From or To if that is wrong.`;
  return `Using ${pair} (${chosen.source}).${tail}`;
}

function lockAircraft(ac, confirmed) {
  state.mine = ac;
  state.mineAt = Date.now();
  state.own = { hex: ac.hex, callsign: ac.callsign, confirmed: !!confirmed };
  state.callsign = ac.callsign;
  state.liveNote = `Tracking ${ac.callsign} via ${ac.source || "adsb.lol"}`;
}

function setBusy(on) {
  for (const id of ["open-btn", "random-btn"]) $(id).disabled = on;
}

async function onLookup({ random = false } = {}) {
  const note = $("lookup-note");
  const flightNo = normFlight($("flight-input").value);
  if (!callsignCandidates(flightNo).length) {
    note.textContent = "Enter the flight number from your boarding pass, like AS 2321.";
    return false;
  }
  // Keep anything typed in From and To, in case the lookup finds nothing.
  await resolveField("origin", $("origin-input"));
  await resolveField("destination", $("dest-input"));
  note.textContent = `Looking up ${flightNo}…`;
  const epoch = ++routeEpoch;
  const changed = flightNo !== state.flightNo;
  state.flightNo = flightNo;
  state.own = null;
  state.mine = null;
  if (changed) state.ident = null;
  const candidates = liveCandidates(flightNo, null);
  const [schedule, published] = await Promise.all([
    lookupSchedule(scheduleQueries(flightNo)),
    lookupPublishedRoute(publishedCandidates(flightNo, candidates)),
  ]);
  if (epoch !== routeEpoch) return false;
  // A random flight is somewhere else, so where the phone is says nothing about the leg.
  const picked = pickSchedule(schedule.flights, Date.now(), random ? null : freshGps());
  state.ident = identOf(picked) || (changed ? null : state.ident);
  const live = await findLive(state.ident, flightNo, picked);
  if (epoch !== routeEpoch) return false;
  const ac = live.aircraft || null;
  if (ac) lockAircraft(ac, live.confirmed);
  const { chosen, rejected } = decideRoute(ac, picked, picked ? [] : published.routes, !ac || live.confirmed);
  applyChosen(chosen, ac);
  state.callsign = ac?.callsign || state.ident?.callsign || candidates[0] || flightNo;
  routeChecked = true;
  fillInputs();
  const pair = state.origin && state.destination ? `${airportCode(state.origin)} → ${airportCode(state.destination)}` : "";
  let liveText;
  if (ac) liveText = `Live: ${ac.callsign} at ${formatAltM(ac.altM)}${ac.track != null ? `, track ${formatHdg(ac.track)}` : ""}.`;
  else if (live.detail) liveText = `Live position unavailable (${live.detail}).`;
  else if (picked && !picked.departed) liveText = "Not airborne yet. Live tracking starts after takeoff.";
  else liveText = "Not seen on ADS-B right now.";
  const rejectText = rejected.length ? ` Rejected ${rejected.slice(0, 2).join("; ")}.` : "";
  if (!pair && !ac) {
    // Nothing to show yet. Stay here so the number can be checked or the airports typed.
    const failed = schedule.notes.some((n) => !/no flights/.test(n));
    note.textContent = failed
      ? `Couldn't reach the flight lookup. Check the connection, or set the airports below.`
      : `No flight ${flightNo} found today. Check the number on your boarding pass, or set the airports below.`;
    $("manual-route").open = true;
    persist();
    return false;
  }
  note.textContent = `${liveText} ${routeSentence(chosen, pair)}${rejectText}`;
  if (!ac) state.liveNote = pair ? `GPS + ${pair}` : "GPS only";
  persist();
  showStage();
  return true;
}

// Busy airspace, so a random pick almost always finds airliners at cruise.
const HUBS = [
  [41.98, -87.9], [33.64, -84.43], [32.9, -97.04], [39.86, -104.67], [33.94, -118.41],
  [40.64, -73.78], [47.45, -122.31], [37.62, -122.38], [25.79, -80.29], [43.68, -79.63],
  [51.47, -0.45], [50.03, 8.56], [52.31, 4.76], [49.01, 2.55], [40.47, -3.56],
  [25.25, 55.36], [1.36, 103.99], [35.55, 139.78], [22.31, 113.91], [-33.94, 151.18],
  [-23.43, -46.47], [19.44, -99.07], [28.56, 77.1], [41.26, 28.74],
];

/**
 * Pick an airliner that is in the air right now and open the view on it. The number
 * goes through the same lookup as a boarding pass, so the route and times are real.
 */
async function onRandom() {
  const note = $("lookup-note");
  setBusy(true);
  note.textContent = "Finding a flight in the air…";
  try {
    const hubs = [...HUBS].sort(() => Math.random() - 0.5).slice(0, 3);
    for (const [lat, lon] of hubs) {
      let list;
      try {
        list = await airlinersNear(lat, lon);
      } catch (err) {
        note.textContent = `Random flight needs the live feed (${err?.message || "unavailable"}).`;
        return;
      }
      list.sort(() => Math.random() - 0.5);
      for (const ac of list.slice(0, 4)) {
        const queries = scheduleQueries(ac.callsign).filter((q) => q !== ac.callsign);
        if (!queries.length) continue;
        const { flights } = await lookupSchedule(queries.slice(0, 2));
        const match = flights.find((f) => f.live && (f.hex === ac.hex || f.callsign === ac.callsign));
        if (!match?.iata) continue;
        $("flight-input").value = match.iata;
        state.origin = null;
        state.destination = null;
        state.routeSource = "";
        $("origin-input").value = "";
        $("dest-input").value = "";
        if (await onLookup({ random: true })) return;
      }
    }
    note.textContent = "Couldn't find a flight to follow right now. Try again.";
  } finally {
    setBusy(false);
  }
}

async function reconcileRoute(ac) {
  if (state.origin && state.destination && routeAgrees(state.origin, state.destination, ac).ok) return;
  const epoch = routeEpoch;
  const typed = state.flightNo || ac.callsign || "";
  const candidates = liveCandidates(typed, state.ident);
  const [published, schedule] = await Promise.all([
    lookupPublishedRoute(publishedCandidates(typed, candidates)),
    lookupSchedule(scheduleQueries(typed)),
  ]);
  if (epoch !== routeEpoch) return;
  const picked = pickSchedule(schedule.flights, Date.now(), freshGps());
  const { chosen, rejected } = decideRoute(ac, picked, published.routes, false);
  if (!applyChosen(chosen, ac)) return;
  const pair = `${airportCode(chosen.origin)} → ${airportCode(chosen.destination)}`;
  state.liveNote = chosen.source === "track" ? `Guessed ${pair} from track` : `Tracking ${ac.callsign} · ${pair}`;
  if (rejected.length) state.liveNote += ` · rejected ${rejected[0]}`;
  fillInputs();
  persist();
}

let liveBusy = false;

/** Poll the live position of your flight. No other traffic is fetched. */
async function refreshLive() {
  if (liveBusy || (!state.flightNo && !state.own?.hex)) return;
  if (navigator.onLine === false) return;
  liveBusy = true;
  try {
    const route = state.origin && state.destination ? { origin: state.origin, destination: state.destination } : null;
    const live = await findLive(state.ident, state.flightNo, route);
    if (live.aircraft) {
      const first = !state.mine;
      lockAircraft(live.aircraft, live.confirmed);
      if (first) persist();
      // A route you typed, or the timetable for this number, stands. Only a route that
      // came from adsbdb or nowhere is checked against the track.
      const trusted = state.routeSource === "flightradar24" || state.routeSource === "manual";
      if (!routeChecked) {
        routeChecked = true;
        if (!trusted) await reconcileRoute(live.aircraft);
      }
      if (state.origin && state.destination && state.schedule && !state.schedule.arr) {
        const guessed = inferTimes(state.origin, state.destination, live.aircraft);
        if (guessed) state.schedule.arr = guessed.eta;
      }
    } else if (live.detail && state.mine && Date.now() - state.mineAt > 60000) {
      state.liveNote = `Live position unavailable (${live.detail}) · GPS`;
    }
  } finally {
    liveBusy = false;
  }
}

/**
 * Re-read the timetable for the flight number every few minutes. Once the flight is
 * airborne FlightRadar24 adds its callsign and hex, and the ETA moves with delays.
 */
async function refreshSchedule() {
  if (!state.flightNo || navigator.onLine === false) return;
  const epoch = routeEpoch;
  let result;
  try {
    result = await lookupSchedule(scheduleQueries(state.flightNo));
  } catch {
    return;
  }
  if (epoch !== routeEpoch) return;
  const picked = pickSchedule(result.flights, Date.now(), freshGps());
  if (!picked) return;
  const origin = ourAirport(picked.origin);
  const destination = ourAirport(picked.destination);
  if (!origin || !destination) return;
  const same = state.origin && state.destination
    && airportCode(state.origin) === airportCode(origin) && airportCode(state.destination) === airportCode(destination);
  if (!same && state.routeSource === "manual") return;
  state.ident = identOf(picked);
  if (!same) {
    setRoute(origin, destination, scheduleFrom(picked, origin, destination, state.mine), "flightradar24");
  } else {
    state.schedule = scheduleFrom(picked, origin, destination, state.mine);
    if (state.routeSource !== "manual") state.routeSource = "flightradar24";
  }
  fillInputs();
  persist();
}

async function refreshLaunch() {
  try {
    state.launch = await loadLaunch(localStorage);
  } catch {
    state.launch = null;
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
  const src = pos ? (pos.source === "SCHED" ? "EST (schedule)" : pos.estimated ? "EST" : pos.source) : "NO FIX";
  $("hud-alt").textContent = [alt + est, spd, src].filter(Boolean).join("  ·  ");
  const hdgName = { GPS: "GPS track", ADSB: "ADS-B track", MANUAL: "manual", ROUTE: "route", NONE: "no track yet" }[heading.source] || heading.source;
  $("hud-hdg").textContent = `${formatHdg(heading.deg)}  ${hdgName}`;
  $("hud-flight").textContent = flightLine();
  const extra = [];
  if (pos && state.origin && state.destination) {
    const prog = routeProgress(state.origin, state.destination, pos);
    extra.push(`${formatNm(prog.remain)} left  ${Math.round(prog.fraction * 100)}%`);
  }
  const when = state.launch?.name ? formatWhen(state.launch.net) : "";
  if (state.launch?.name && state.layers.launches && when !== "passed") {
    extra.push(`Next launch  ${state.launch.name}${when ? "  ·  " + when : ""}${state.launch.stale ? "  ·  saved" : ""}`);
  }
  // Riding along on the live aircraft (a random flight, or following from the ground),
  // the phone's GPS does not matter.
  if (state.gpsNote && pos?.source !== "ADSB") extra.push(state.gpsNote);
  if (state.liveNote) extra.push(state.liveNote);
  if (navigator.onLine === false) extra.push("Offline — saved charts and places");
  $("hud-extra").textContent = extra.join("   ·   ");
  $("recenter").hidden = !(state.viewName === "map" && !view.follow);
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
  if (!setup.hidden) return;
  const { pos, adsb } = currentPosition();
  const heading = currentHeading(pos, adsb);
  renderHud(pos, heading);
  if (!pos) {
    $("waiting").hidden = false;
    $("waiting-text").textContent = sim ? "No simulated position." : (state.gpsNote || "Waiting for GPS. Allow location for this site.");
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

async function openFromForm(event) {
  event.preventDefault();
  const typed = normFlight($("flight-input").value);
  // A flight number that has not been looked up yet is looked up now, so the route and
  // times are saved on the phone before the network goes away.
  if (typed && (typed !== state.flightNo || !state.origin || !state.destination)) {
    setBusy(true);
    try {
      await onLookup();
    } finally {
      setBusy(false);
    }
    return;
  }
  await resolveField("origin", $("origin-input"));
  await resolveField("destination", $("dest-input"));
  if (!typed) {
    state.flightNo = "";
    state.callsign = "";
    state.ident = null;
    state.own = null;
    state.mine = null;
  }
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
  $("random-btn").addEventListener("click", onRandom);
  $("skip-btn").addEventListener("click", () => {
    state.liveNote = state.origin && state.destination
      ? `GPS + ${airportCode(state.origin)} → ${airportCode(state.destination)}`
      : "GPS only";
    persist();
    showStage();
  });
  $("more-btn").addEventListener("click", openSheet);
  $("sheet-close").addEventListener("click", closeSheet);
  $("sheet").addEventListener("click", (event) => { if (event.target === $("sheet")) closeSheet(); });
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
