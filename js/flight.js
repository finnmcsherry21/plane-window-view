/** Flight setup, heading, own-ship matching, and which labels fit the window. */

import {
  DEFAULT_ALT_M,
  alongTrackM,
  bearingDeg,
  crossTrackM,
  formatFt,
  formatNm,
  greatCircle,
  haversineM,
  horizonM,
  interpolate,
  norm180,
  normDeg,
  reckon,
  routeProgress,
} from "./geo.js";

export const FLIGHT_KEY = "plane-window-flight";
export const LAYER_KEY = "plane-window-layers";

export const DEFAULT_LAYERS = {
  cities: true,
  peaks: true,
  water: true,
  aircraft: true,
  sats: true,
  launches: true,
};

/** IATA airline prefix to the ICAO callsign prefix used by ADS-B. */
export const AIRLINES = {
  UA: "UAL", AA: "AAL", DL: "DAL", WN: "SWA", AS: "ASA", B6: "JBU", NK: "NKS",
  F9: "FFT", HA: "HAL", G4: "AAY", SY: "SCX", AC: "ACA", WS: "WJA", PD: "POE",
  AM: "AMX", BA: "BAW", VS: "VIR", LH: "DLH", LX: "SWR", OS: "AUA", AF: "AFR",
  KL: "KLM", IB: "IBE", AY: "FIN", SK: "SAS", DY: "NOZ", FR: "RYR", U2: "EZY",
  EI: "EIN", TP: "TAP", AZ: "ITY", EK: "UAE", QR: "QTR", EY: "ETD", TK: "THY",
  SQ: "SIA", CX: "CPA", NH: "ANA", JL: "JAL", KE: "KAL", OZ: "AAR", CI: "CAL",
  BR: "EVA", CA: "CCA", MU: "CES", CZ: "CSN", HU: "CHH", QF: "QFA", NZ: "ANZ",
  LA: "LAN", AV: "AVA", CM: "CMP", AMX: "AMX", AI: "AIC", "6E": "IGO", SV: "SVA",
  ET: "ETH", MS: "MSR", AT: "RAM", LY: "ELY", LO: "LOT", OS2: "AUA", FI: "ICE",
  UX: "AEA", VY: "VLG", W6: "WZZ", HV: "TRA", PC: "PGT", SU: "AFL", S7: "SBI",
  MH: "MAS", GA: "GIA", TG: "THA", VN: "HVN", PR: "PAL", BI: "RBA", FJ: "FJI",
  TN: "THT", QX: "QXE", OO: "SKW", YX: "RPA", MQ: "ENY", "9E": "EDV", OH: "JIA",
  YV: "ASH", ZW: "AWI", G7: "GJS", CP: "CPZ", ASQ: "ASQ", WN2: "SWA",
};

export function asAirport(row) {
  return {
    iata: row[0] || "",
    icao: row[1] || "",
    name: row[2] || "",
    city: row[3] || "",
    country: row[4] || "",
    lat: row[5],
    lon: row[6],
  };
}

export function airportCode(ap) {
  return ap?.iata || ap?.icao || "";
}

export function airportLabel(ap) {
  if (!ap) return "";
  const code = airportCode(ap);
  return code ? `${code} · ${ap.name}` : ap.name;
}

export function validAirport(ap) {
  return !!(ap && Number.isFinite(ap.lat) && Number.isFinite(ap.lon) && (ap.icao || ap.iata || ap.name));
}

export function findAirport(list, code) {
  const s = String(code || "").trim().toUpperCase();
  if (!s) return null;
  return list.find((a) => a.iata === s || a.icao === s) || null;
}

export function searchAirports(list, query, limit = 6) {
  const s = String(query || "").trim().toUpperCase();
  if (s.length < 2) return [];
  const scored = [];
  for (const a of list) {
    let score = 0;
    const name = a.name.toUpperCase();
    const city = a.city.toUpperCase();
    if (a.iata && a.iata === s) score = 100;
    else if (a.icao === s) score = 96;
    else if (a.iata && a.iata.startsWith(s)) score = 82;
    else if (a.icao.startsWith(s)) score = 74;
    else if (name.startsWith(s)) score = 64;
    else if (city.startsWith(s)) score = 58;
    else if (name.includes(s)) score = 46;
    else if (city.includes(s)) score = 40;
    else continue;
    scored.push({ a, score });
  }
  scored.sort((x, y) => y.score - x.score || (y.a.iata ? 1 : 0) - (x.a.iata ? 1 : 0) || x.a.name.length - y.a.name.length);
  return scored.slice(0, limit).map((x) => x.a);
}

/**
 * Marketing carrier to the ICAO callsigns that actually fly the number.
 * The first entry is the mainline; the rest are regional operators.
 */
export const REGIONALS = {
  AS: ["ASA", "QXE", "SKW"],
  QX: ["QXE"],
  OO: ["SKW"],
  DL: ["DAL", "SKW", "EDV", "RPA", "ENY"],
  "9E": ["EDV"],
  UA: ["UAL", "SKW", "RPA", "ASH", "GJS"],
  AA: ["AAL", "ENY", "PDT", "JIA", "SKW"],
  YX: ["RPA"],
  MQ: ["ENY"],
  OH: ["JIA"],
  YV: ["ASH"],
  G7: ["GJS"],
  C5: ["UCA"],
  PT: ["PDT"],
  ZW: ["AWI"],
};

const ICAO_TO_IATA = {};
for (const [iata, icao] of Object.entries(AIRLINES)) {
  if (!ICAO_TO_IATA[icao]) ICAO_TO_IATA[icao] = iata;
}

/**
 * ADS-B broadcasts the operating callsign. A boarding-pass number such as
 * "DL 5159" is tried as the mainline and as each known regional.
 * An ICAO callsign the user typed is kept as itself.
 */
export function operatingCallsigns(candidates) {
  const out = [];
  const push = (s) => { if (s && !out.includes(s)) out.push(s); };
  for (const c of candidates) push(c);
  for (const c of candidates) {
    const iata = c.match(/^([A-Z0-9]{2})(\d{1,5})$/);
    if (iata) {
      const num = String(Number(iata[2]));
      const ops = REGIONALS[iata[1]];
      if (ops) for (const op of ops) push(op + num);
      else if (AIRLINES[iata[1]]) push(AIRLINES[iata[1]] + num);
      continue;
    }
    const icao = c.match(/^([A-Z]{3})(\d{1,5})$/);
    if (!icao) continue;
    const num = String(Number(icao[2]));
    push(icao[1] + num);
    for (const ops of Object.values(REGIONALS)) {
      if (ops[0] === icao[1]) for (const op of ops) push(op + num);
    }
  }
  return icaoFirst(out);
}

/** Flight numbers to ask a schedule source. Marketing IATA numbers, not ICAO. */
export function scheduleQueries(input) {
  const raw = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const out = [];
  const push = (s) => { if (s && !out.includes(s)) out.push(s); };
  const iata = raw.match(/^([A-Z0-9]{2})(\d{1,5})$/);
  if (iata) push(iata[1] + String(Number(iata[2])));
  const icao = raw.match(/^([A-Z]{3})(\d{1,5})$/);
  if (icao) {
    const num = String(Number(icao[2]));
    const own = ICAO_TO_IATA[icao[1]];
    if (own) push(own + num);
    for (const [marketing, ops] of Object.entries(REGIONALS)) {
      if (ops.includes(icao[1])) push(marketing + num);
    }
  }
  if (!out.length && raw) push(raw);
  return out.slice(0, 5);
}

/** Prefer the airborne instance, otherwise the nearest flight that has not already landed. */
export function pickSchedule(flights, now = Date.now()) {
  const usable = (flights || []).filter((f) => f?.origin && f?.destination);
  const live = usable.find((f) => f.live);
  if (live) return live;
  const upcoming = usable.filter((f) => {
    const arr = Date.parse(f.eta || f.schedArr || "");
    const dep = Date.parse(f.schedDep || f.dep || "");
    if (Number.isFinite(arr) && arr < now - 30 * 60 * 1000) return false;
    if (Number.isFinite(dep) && dep > now + 36 * 3600 * 1000) return false;
    return Number.isFinite(dep) || Number.isFinite(arr);
  });
  const pool = upcoming.length ? upcoming : usable;
  pool.sort((a, b) => {
    const da = Date.parse(a.schedDep || a.dep || a.eta || "");
    const db = Date.parse(b.schedDep || b.dep || b.eta || "");
    const ad = Number.isFinite(da) ? Math.abs(da - now) : Infinity;
    const bd = Number.isFinite(db) ? Math.abs(db - now) : Infinity;
    return ad - bd;
  });
  return pool[0] || null;
}

function unixIso(sec) {
  return typeof sec === "number" && sec > 1e9 ? new Date(sec * 1000).toISOString() : null;
}

/** One row from the FlightRadar24 public flight list. */
export function parseFr24Item(item) {
  const ap = item?.airport;
  const origin = frAirport(ap?.origin);
  const destination = frAirport(ap?.destination);
  if (!origin || !destination) return null;
  const tm = item.time || {};
  const schedDep = unixIso(tm.scheduled?.departure);
  const schedArr = unixIso(tm.scheduled?.arrival);
  const dep = unixIso(tm.real?.departure) || unixIso(tm.estimated?.departure) || schedDep;
  const eta = unixIso(tm.real?.arrival) || unixIso(tm.estimated?.arrival) || unixIso(tm.other?.eta) || schedArr;
  const num = item.identification?.number?.default || "";
  return {
    iata: num,
    callsign: item.identification?.callsign || num,
    origin,
    destination,
    schedDep,
    schedArr,
    dep,
    eta,
    live: !!item.status?.live,
    status: item.status?.text || "",
    source: "flightradar24",
  };
}

function frAirport(ap) {
  if (!ap?.code?.iata && !ap?.code?.icao) return null;
  const lat = ap.position?.latitude;
  const lon = ap.position?.longitude;
  return {
    iata: ap.code?.iata || "",
    icao: ap.code?.icao || "",
    name: ap.name || "",
    city: "",
    country: "",
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
  };
}

const NM = 1852;

/**
 * A published city pair is only usable when the live aircraft is actually on it.
 * Reject paths more than 100 nm off, or whose direction disagrees with the track.
 */
export function routeAgrees(origin, destination, aircraft) {
  if (!origin || !destination || !aircraft || !Number.isFinite(aircraft.lat)) {
    return { ok: false, reason: "no live fix to check" };
  }
  const cross = Math.abs(crossTrackM(origin, destination, aircraft));
  const along = alongTrackM(origin, destination, aircraft);
  const total = haversineM(origin, destination);
  if (cross > 100 * NM) return { ok: false, reason: `${Math.round(cross / NM)} nm off the path` };
  if (along < -80 * NM || along > total + 80 * NM) return { ok: false, reason: "not between those airports" };
  if (Number.isFinite(aircraft.track)) {
    const remain = haversineM(aircraft, destination);
    if (remain > 40 * NM) {
      const ahead = bearingDeg(aircraft, destination);
      const diff = Math.abs(norm180(ahead - aircraft.track));
      if (diff > 50) return { ok: false, reason: `track ${Math.round(aircraft.track)}° is not toward ${destination.iata || "destination"}` };
    }
  }
  return { ok: true, crossM: cross };
}

/**
 * Guess a city pair from where the aircraft is and which way it is pointing.
 * Cruise altitude prefers a city a few hundred miles ahead over the nearest field.
 */
export function inferRoute(list, aircraft) {
  if (!list || !aircraft || !Number.isFinite(aircraft.lat) || !Number.isFinite(aircraft.lon) || !Number.isFinite(aircraft.track)) {
    return null;
  }
  const cruise = (aircraft.altM || 0) > 6000;
  const minM = 40 * NM;
  const maxM = (cruise ? 1800 : 700) * NM;
  const cone = 24;
  const ahead = [];
  const behind = [];
  for (const ap of list) {
    if (!ap?.iata || ap.iata.length !== 3) continue;
    const dist = haversineM(aircraft, ap);
    if (dist < minM || dist > maxM) continue;
    const brg = bearingDeg(aircraft, ap);
    const toTrack = Math.abs(norm180(brg - aircraft.track));
    const toBack = Math.abs(norm180(brg - normDeg(aircraft.track + 180)));
    const penalty = fieldPenalty(ap);
    if (toTrack <= cone) ahead.push({ ap, dist, diff: toTrack, penalty });
    else if (toBack <= cone) behind.push({ ap, dist, diff: toBack, penalty });
  }
  const rank = (rows, role) => {
    rows.sort((a, b) => inferScore(a, role, cruise) - inferScore(b, role, cruise));
    return rows[0]?.ap || null;
  };
  const origin = rank(behind, "origin");
  const destination = rank(ahead, "dest");
  if (!origin && !destination) return null;
  return { origin, destination };
}

function fieldPenalty(ap) {
  const name = `${ap.name} ${ap.city}`.toUpperCase();
  if (/NAVAL|AIR FORCE|AIR BASE|\bAFB\b|ARMY|MARINE|SPACE FORCE|SEAPLANE|AIRSTRIP|\bISLAND\b|\bSPB\b/.test(name)) return 30;
  if (/INTL|INTERNATIONAL/.test(name)) return -1.5;
  return 0;
}

function inferScore(row, role, cruise) {
  const align = Math.max(0, row.diff + (row.penalty || 0));
  let score = align * 18 * NM;
  const nm = row.dist / NM;
  if (role === "dest" && cruise) {
    if (nm < 200) score += (200 - nm) * 6 * NM;
    else if (nm > 1200) score += (nm - 1200) * 2 * NM;
    score += row.dist * 0.015;
  } else score += row.dist * 0.2;
  return score;
}

/** Departure and landing from the distance already flown and the distance still ahead. */
export function inferTimes(origin, destination, aircraft, now = Date.now()) {
  const gs = aircraft?.speedMps;
  if (!destination || !aircraft || !Number.isFinite(aircraft.lat) || !gs || gs < 40) return null;
  const remain = haversineM(aircraft, destination);
  const eta = new Date(now + (remain / gs) * 1000).toISOString();
  let dep = null;
  if (origin && Number.isFinite(origin.lat)) {
    const flown = Math.max(0, haversineM(origin, aircraft));
    dep = new Date(now - (flown / gs) * 1000).toISOString();
  }
  return { dep, eta, estimated: true };
}

/** Fraction 0–1 along a scheduled flight, plus a descent near arrival. */
export function schedulePoint(origin, destination, depIso, arrIso, now = Date.now()) {
  const dep = Date.parse(depIso);
  const arr = Date.parse(arrIso);
  if (!Number.isFinite(dep) || !Number.isFinite(arr) || arr <= dep) return null;
  const fraction = Math.min(1, Math.max(0, (now - dep) / (arr - dep)));
  const pos = interpolate(origin, destination, fraction);
  const descend = fraction > 0.82;
  const altM = descend ? Math.max(500, DEFAULT_ALT_M * (1 - (fraction - 0.82) / 0.18)) : DEFAULT_ALT_M;
  return {
    ...pos,
    fraction,
    altM,
    course: bearingDeg(pos, fraction < 0.98 ? destination : origin),
  };
}

/** Candidates with ICAO-style callsigns (UAL234) first, which is what ADS-B broadcasts. */
export function icaoFirst(candidates) {
  const icao = candidates.filter((c) => /^[A-Z]{3}\d/.test(c));
  return [...icao, ...candidates.filter((c) => !icao.includes(c))];
}

export function callsignCandidates(input) {
  const raw = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!raw) return [];
  const out = [];
  const push = (s) => {
    if (s && !out.includes(s)) out.push(s);
  };
  push(raw);
  const iata = raw.match(/^([A-Z0-9]{2})(\d{1,5})$/);
  if (iata && AIRLINES[iata[1]]) {
    push(AIRLINES[iata[1]] + iata[2]);
    push(AIRLINES[iata[1]] + String(Number(iata[2])));
  }
  const icao = raw.match(/^([A-Z]{3})0+(\d{1,5})$/);
  if (icao) push(icao[1] + icao[2]);
  return out;
}

export function parseAdsbdb(data) {
  const fr = data?.response?.flightroute;
  if (!fr?.origin || !fr?.destination) return null;
  const toAp = (o) => ({
    iata: o.iata_code || "",
    icao: o.icao_code || "",
    name: (o.name || "").replace(" International Airport", " Intl").replace(" Airport", ""),
    city: o.municipality || "",
    country: o.country_iso_name || "",
    lat: o.latitude,
    lon: o.longitude,
  });
  const origin = toAp(fr.origin);
  const destination = toAp(fr.destination);
  if (!validAirport(origin) || !validAirport(destination)) return null;
  return {
    callsign: fr.callsign_icao || fr.callsign || "",
    iataCallsign: fr.callsign_iata || "",
    airline: fr.airline?.name || "",
    origin,
    destination,
  };
}

export function parseAircraft(payload) {
  const list = payload?.ac || payload?.aircraft || [];
  const out = [];
  for (const a of list) {
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    const baro = a.alt_baro;
    const geom = a.alt_geom;
    const onGround = baro === "ground" || geom === "ground";
    const altFt = typeof geom === "number" ? geom : (typeof baro === "number" ? baro : null);
    out.push({
      hex: (a.hex || "").toLowerCase(),
      callsign: String(a.flight || a.r || a.hex || "").trim() || "—",
      type: a.t || "",
      lat: a.lat,
      lon: a.lon,
      altFt,
      altM: altFt == null ? null : altFt * 0.3048,
      track: typeof a.track === "number" ? a.track : null,
      speedMps: typeof a.gs === "number" ? a.gs * 0.514444 : null,
      onGround,
    });
  }
  return out;
}

/**
 * Match the phone to a nearby airborne aircraft.
 * A cabin GPS often has no altitude, so a tight vertical match is tried first and
 * then the nearest aircraft already at cruise altitude.
 */
export function matchOwnShip(gps, aircraft) {
  if (!gps || !Number.isFinite(gps.lat)) return null;
  const acc = Math.max(30, gps.accuracyM || 0);
  const horizLimit = Math.min(12000, Math.max(4000, acc * 4));
  const flying = aircraft.filter((ac) => !ac.onGround && ac.altM != null && Number.isFinite(ac.lat));
  const hits = [];
  if (gps.altM != null) {
    for (const ac of flying) {
      const d = haversineM(gps, ac);
      if (d > horizLimit) continue;
      const vert = Math.abs(gps.altM - ac.altM);
      if (vert > 800) continue;
      hits.push({ aircraft: ac, distanceM: d, vertM: vert, score: d + vert * 0.35, how: "altitude" });
    }
  }
  if (!hits.length) {
    for (const ac of flying) {
      if (ac.altM < 2500) continue;
      const d = haversineM(gps, ac);
      if (d > 20000) continue;
      hits.push({ aircraft: ac, distanceM: d, vertM: null, score: d, how: "nearest-cruise" });
    }
  }
  hits.sort((a, b) => a.score - b.score);
  if (!hits.length) return null;
  const best = hits[0];
  const ambiguous = hits.length > 1 && hits[1].distanceM < best.distanceM * 1.5 + 400;
  return { ...best, ambiguous, others: hits.length };
}

export function resolveHeading({ override, adsb, gpsCourse, gpsSpeed, routeBearing }) {
  if (override != null && Number.isFinite(override)) return { deg: normDeg(override), source: "MANUAL" };
  if (adsb && adsb.fresh && Number.isFinite(adsb.track)) return { deg: normDeg(adsb.track), source: "ADSB" };
  if (Number.isFinite(gpsCourse) && (gpsSpeed || 0) > 12) return { deg: normDeg(gpsCourse), source: "GPS" };
  if (Number.isFinite(routeBearing)) return { deg: normDeg(routeBearing), source: "ROUTE" };
  return { deg: 0, source: "NONE" };
}

/** hexdb.io returns { flight, route: "SEA-FAI" }. Airports are resolved by the caller. */
export function parseHexRoute(data) {
  const route = String(data?.route || "");
  const parts = route.split("-").map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (parts.length < 2) return null;
  return { callsign: String(data.flight || "").trim(), from: parts[0], to: parts[1] };
}

function usableFix(fix, now, maxAge, maxAcc) {
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return false;
  if (now - fix.time > maxAge) return false;
  if (fix.accuracyM != null && fix.accuracyM > maxAcc) return false;
  return true;
}

/**
 * Prefer a fresh GPS fix. If it goes stale, use a confirmed ADS-B own-ship,
 * then dead-reckon along the great circle at the last ground speed.
 */
export function resolvePosition({ now, gps, adsb, routeDest }) {
  // A confirmed, fresh aircraft far from the phone means you are following a flight
  // from the ground, so ride along with the aircraft instead of the phone.
  const remote = adsb?.confirmed && adsb.fresh && usableFix(adsb, now, 50000, 20000)
    && usableFix(gps, now, 12000, 8000) && haversineM(gps, adsb) > 50000;
  if (!remote && usableFix(gps, now, 12000, 8000)) {
    return {
      lat: gps.lat,
      lon: gps.lon,
      altM: gps.altM ?? adsb?.altM ?? DEFAULT_ALT_M,
      altEstimated: gps.altM == null,
      speedMps: gps.speedMps ?? adsb?.speedMps ?? null,
      source: "GPS",
      estimated: false,
      time: gps.time,
    };
  }
  if (adsb?.confirmed && usableFix(adsb, now, 50000, 20000)) {
    return {
      lat: adsb.lat,
      lon: adsb.lon,
      altM: adsb.altM ?? gps?.altM ?? DEFAULT_ALT_M,
      altEstimated: adsb.altM == null && gps?.altM == null,
      speedMps: adsb.speedMps ?? gps?.speedMps ?? null,
      source: "ADSB",
      estimated: false,
      time: adsb.time,
    };
  }
  const last = gps || (adsb?.confirmed ? adsb : null);
  if (last && Number.isFinite(last.lat)) {
    const speed = last.speedMps || 0;
    if (routeDest && speed > 20) {
      const dt = Math.min(20 * 60, Math.max(0, (now - last.time) / 1000));
      const moved = reckon(last, routeDest, speed, dt);
      return {
        lat: moved.lat,
        lon: moved.lon,
        altM: last.altM ?? DEFAULT_ALT_M,
        altEstimated: last.altM == null,
        speedMps: speed,
        source: "EST",
        estimated: true,
        time: now,
      };
    }
    return {
      lat: last.lat,
      lon: last.lon,
      altM: last.altM ?? DEFAULT_ALT_M,
      altEstimated: last.altM == null,
      speedMps: speed || null,
      source: gps ? "GPS" : "ADSB",
      estimated: true,
      time: last.time,
    };
  }
  return null;
}

export function loadFlight(storage) {
  try {
    const data = JSON.parse(storage.getItem(FLIGHT_KEY) || "null");
    if (!data || data.v !== 1) return null;
    return data;
  } catch {
    return null;
  }
}

export function saveFlight(storage, data) {
  storage.setItem(FLIGHT_KEY, JSON.stringify({ v: 1, ...data }));
}

export function loadLayers(storage) {
  try {
    const data = JSON.parse(storage.getItem(LAYER_KEY) || "null");
    if (!data) return { ...DEFAULT_LAYERS };
    return { ...DEFAULT_LAYERS, ...data };
  } catch {
    return { ...DEFAULT_LAYERS };
  }
}

export function saveLayers(storage, layers) {
  storage.setItem(LAYER_KEY, JSON.stringify(layers));
}

function pushLabel(out, pos, lookBearing, view, cone, partial) {
  const distM = haversineM(pos, partial);
  const horizon = partial.horizonM;
  if (partial.kind !== "sat" && distM > horizon) return;
  const bearing = partial.az != null ? partial.az : bearingDeg(pos, partial);
  const rel = Math.abs(norm180(bearing - lookBearing));
  if (view !== "map" && rel > cone) return;
  out.push({ ...partial, distM, rel, bearing });
}

function take(list, kind, n, score) {
  const mine = list.filter((l) => l.kind === kind).sort((a, b) => score(a) - score(b));
  const keep = new Set(mine.slice(0, n).map((l) => l.id));
  return list.filter((l) => l.kind !== kind || keep.has(l.id));
}

export function buildLabels({
  pos,
  lookBearing,
  view,
  layers,
  cities = [],
  peaks = [],
  lakes = [],
  rivers = [],
  aircraft = [],
  sats = [],
  launches = [],
  airports = [],
}) {
  if (!pos) return [];
  // Near the ground the geometric horizon is only a few km, and the tilted map shows far
  // more than that, so give labels a floor.
  const horizon = Math.max(horizonM(pos.altM), view === "map" ? 200000 : 60000);
  const cone = view === "map" ? 180 : view === "cockpit" ? 62 : 78;
  const out = [];
  const add = (partial) => pushLabel(out, pos, lookBearing, view, cone, { horizonM: horizon, ...partial });

  if (layers.cities) {
    for (const c of cities) add({ id: `city:${c.name}`, kind: "city", name: c.name, lat: c.lat, lon: c.lon, pop: c.pop || 100, place: "ground" });
  }
  if (layers.peaks) {
    for (const p of peaks) add({ id: `peak:${p.name}`, kind: "peak", name: p.name, lat: p.lat, lon: p.lon, ft: p.ft, place: "ground" });
  }
  if (layers.water) {
    for (const l of lakes) add({ id: `lake:${l.name}`, kind: "lake", name: l.name, lat: l.lat, lon: l.lon, place: "ground" });
    for (const r of rivers) {
      if (!r.label) continue;
      add({ id: `river:${r.name}`, kind: "river", name: r.name, lat: r.label.lat, lon: r.label.lon, place: "ground" });
    }
  }
  if (layers.aircraft) {
    for (const ac of aircraft) {
      add({
        id: `ac:${ac.hex || ac.callsign}`,
        kind: "aircraft",
        name: ac.callsign,
        lat: ac.lat,
        lon: ac.lon,
        altM: ac.altM,
        altFt: ac.altFt,
        track: ac.track,
        place: view === "map" ? "ground" : "air",
      });
    }
  }
  if (layers.sats) {
    for (const s of sats) {
      add({
        id: `sat:${s.norad || s.name}`,
        kind: "sat",
        name: s.name,
        lat: s.lat,
        lon: s.lon,
        altM: s.altM,
        el: s.el,
        az: s.az,
        highlight: s.kind || "",
        place: view === "map" ? "ground" : "air",
      });
    }
  }
  if (layers.launches) {
    for (const s of launches) add({ id: `pad:${s.name}`, kind: "launch", name: s.name, lat: s.lat, lon: s.lon, soon: !!s.soon, place: "ground" });
  }
  for (const ap of airports) {
    add({ id: `ap:${airportCode(ap)}`, kind: "route", name: airportCode(ap) || ap.name, lat: ap.lat, lon: ap.lon, place: "ground", detail: ap.city || ap.name });
  }

  let labels = out;
  labels = take(labels, "city", view === "map" ? 10 : 6, (l) => l.distM / Math.sqrt(l.pop || 80) + l.rel * 800);
  labels = take(labels, "peak", view === "map" ? 8 : 6, (l) => l.distM / (l.ft > 12000 ? 1.8 : 1) + l.rel * 400);
  labels = take(labels, "lake", 4, (l) => l.distM + l.rel * 300);
  labels = take(labels, "river", 3, (l) => l.distM + l.rel * 300);
  labels = take(labels, "aircraft", 10, (l) => l.distM);
  labels = take(labels, "sat", 12, (l) => (l.highlight === "iss" ? -1000 : 0) - (l.el || 0));
  labels = take(labels, "launch", 4, (l) => (l.soon ? -1e7 : 0) + l.distM);
  return labels.map((l) => ({
    ...l,
    primary: l.name,
    secondary: secondary(l),
  }));
}

function secondary(l) {
  if (l.kind === "peak") return `${formatFt(l.ft)} · ${formatNm(l.distM)}`;
  if (l.kind === "aircraft") return `${formatFt(l.altFt)} · ${formatNm(l.distM)}`;
  if (l.kind === "sat") {
    const el = l.el != null ? `${Math.round(l.el)}° up` : "";
    return el;
  }
  if (l.kind === "launch") return l.soon ? "Next launch" : formatNm(l.distM);
  if (l.kind === "route") return l.detail || formatNm(l.distM);
  return formatNm(l.distM);
}

export function closestVertex(pos, coords) {
  let best = null;
  let bestD = Infinity;
  for (const pair of coords) {
    const point = { lon: pair[0], lat: pair[1] };
    const d = haversineM(pos, point);
    if (d < bestD) {
      bestD = d;
      best = point;
    }
  }
  return best;
}

/** Distance from a point to the great-circle route, sampled. */
export function offRouteM(origin, destination, point, steps = 120) {
  if (!validAirport(origin) || !validAirport(destination) || !point) return 0;
  let best = Infinity;
  for (const p of greatCircle(origin, destination, steps)) best = Math.min(best, haversineM(p, point));
  return best;
}

export function routeBearing(pos, destination) {
  if (!pos || !destination) return null;
  return bearingDeg(pos, destination);
}

export { routeProgress, alongTrackM };
