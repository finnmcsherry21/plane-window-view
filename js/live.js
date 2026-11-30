/** Keyless live feeds. Each call fails soft; the view keeps working without them. */

import { parseAdsbdb, parseAircraft, parseFr24Item } from "./flight.js";
import { proxied } from "./config.js";

export function aircraftUrl(lat, lon, distNm = 40) {
  const dist = Math.max(5, Math.min(80, Math.round(distNm)));
  return `https://api.adsb.lol/v2/lat/${lat.toFixed(3)}/lon/${lon.toFixed(3)}/dist/${dist}`;
}

export const TLE = {
  stations: "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle",
  visual: "https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=tle",
  starlink: "https://celestrak.org/NORAD/elements/gp.php?GROUP=starlink&FORMAT=tle",
};

export const LAUNCH_URL = "https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=1&mode=detailed";
export const ROUTE_URL = "https://api.adsbdb.com/v0/callsign/";

const LAUNCH_KEY = "plane-window-launch";

async function fetchWithTimeout(url, timeoutMs, as = "text") {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: as === "json" ? "application/json" : "text/plain" } });
    if (res.status === 404) return { notFound: true };
    if (!res.ok) throw new Error(String(res.status));
    return as === "json" ? { data: await res.json() } : { text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupRoute(callsign) {
  const result = await fetchWithTimeout(ROUTE_URL + encodeURIComponent(callsign), 8000, "json");
  if (result.notFound || !result.data) return null;
  return parseAdsbdb(result.data);
}

/**
 * Every published route for these callsigns. adsbdb and hexdb both send
 * Access-Control-Allow-Origin: *. The caller must check each pair against the live aircraft.
 */
export async function lookupPublishedRoute(candidates) {
  const routes = [];
  const notes = [];
  for (const cs of candidates) {
    try {
      const route = await lookupRoute(cs);
      if (route) routes.push({ ...route, source: "adsbdb", queried: cs });
      else notes.push(`adsbdb ${cs}: no route`);
    } catch (err) {
      notes.push(`adsbdb ${cs}: ${err?.message || "failed"}`);
    }
  }
  if (!routes.length) {
    for (const cs of candidates.slice(0, 2)) {
      try {
        const result = await fetchWithTimeout(`https://hexdb.io/api/v1/route/iata/${encodeURIComponent(cs)}`, 8000, "json");
        if (result?.data?.route) routes.push({ hexdb: result.data, source: "hexdb", queried: cs });
        else notes.push(`hexdb ${cs}: no route`);
      } catch (err) {
        notes.push(`hexdb ${cs}: ${err?.message || "failed"}`);
      }
    }
  }
  return { routes, notes };
}

const FR24_LIST = "https://api.flightradar24.com/common/v1/flight/list.json?fetchBy=flight&limit=15&page=1&query=";

/**
 * Today's flights for these marketing numbers. The list endpoint is keyless and
 * sends Access-Control-Allow-Origin: *, so the page can read it directly.
 */
export async function lookupSchedule(queries) {
  const flights = [];
  const notes = [];
  await Promise.all((queries || []).slice(0, 5).map(async (query) => {
    try {
      const result = await fetchWithTimeout(FR24_LIST + encodeURIComponent(query), 8000, "json");
      const items = result?.data?.result?.response?.data || [];
      if (!items.length) notes.push(`flightradar24 ${query}: no flights`);
      for (const item of items) {
        const parsed = parseFr24Item(item);
        if (parsed) flights.push({ ...parsed, queried: query });
      }
    } catch (err) {
      notes.push(`flightradar24 ${query}: ${err?.message || "failed"}`);
    }
  }));
  return { flights, notes };
}

export const CALLSIGN_URLS = [
  (cs) => `https://api.adsb.lol/v2/callsign/${encodeURIComponent(cs)}`,
];

let directBlocked = false;

/**
 * adsb.lol and adsb.fi send no Access-Control-Allow-Origin, so a direct browser
 * fetch fails. Use the configured proxy; try direct once in case that changes.
 * Throws an error with needsProxy=true when there is no way through.
 */
async function liveJson(url) {
  const via = proxied(url);
  if (!via) {
    const err = new Error("no ADS-B proxy configured");
    err.needsProxy = true;
    throw err;
  }
  try {
    const result = await fetchWithTimeout(via, 8000, "json");
    return result.data || null;
  } catch (cause) {
    directBlocked = true;
    const err = new Error(`proxy ${cause?.message || "failed"}`);
    err.needsProxy = true;
    throw err;
  }
}

export async function loadAircraft(lat, lon) {
  const data = await liveJson(aircraftUrl(lat, lon, 40));
  return data ? parseAircraft(data) : [];
}

/** Pick the record for this callsign: airborne first, then the most recently seen. */
export function pickLive(list, callsign) {
  const want = String(callsign || "").toUpperCase().replace(/\s+/g, "");
  const same = list.filter((a) => a.callsign.toUpperCase().replace(/\s+/g, "") === want);
  return same.find((a) => !a.onGround) || same[0] || null;
}

/** Live position for one callsign, or null when it is not in the air right now. */
export async function liveByCallsign(callsign) {
  let lastErr = null;
  for (const make of CALLSIGN_URLS) {
    const url = make(callsign);
    const source = url.includes("adsb.fi") ? "adsb.fi" : "adsb.lol";
    try {
      const data = await liveJson(url);
      const hit = data ? pickLive(parseAircraft(data), callsign) : null;
      if (hit) {
        hit.source = source;
        return hit;
      }
      lastErr = null;
    } catch (err) {
      lastErr = err;
      if (err.needsProxy) break;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

export function parseLaunch(data) {
  const row = data?.results?.[0];
  if (!row) return null;
  const pad = row.pad || {};
  const loc = pad.location || {};
  const lat = typeof pad.latitude === "number" ? pad.latitude : (typeof loc.latitude === "number" ? loc.latitude : null);
  const lon = typeof pad.longitude === "number" ? pad.longitude : (typeof loc.longitude === "number" ? loc.longitude : null);
  return {
    name: String(row.name || "Launch").split("|")[0].trim(),
    net: row.net || row.window_start || null,
    status: row.status?.abbrev || row.status?.name || "",
    pad: pad.name || "",
    site: loc.name || pad.name || "",
    lat,
    lon,
    provider: row.launch_service_provider?.name || "",
    fetched: Date.now(),
  };
}

export function readLaunchCache(storage, maxAgeMs) {
  try {
    const data = JSON.parse(storage.getItem(LAUNCH_KEY) || "null");
    if (!data?.name) return null;
    if (maxAgeMs != null && Date.now() - (data.fetched || 0) > maxAgeMs) return { ...data, stale: true };
    return data;
  } catch {
    return null;
  }
}

export function writeLaunchCache(storage, launch) {
  storage.setItem(LAUNCH_KEY, JSON.stringify(launch));
}

export async function loadLaunch(storage) {
  const fresh = readLaunchCache(storage, 3 * 60 * 60 * 1000);
  if (fresh && !fresh.stale) return fresh;
  try {
    const result = await fetchWithTimeout(LAUNCH_URL, 12000, "json");
    const parsed = parseLaunch(result.data);
    if (parsed) {
      writeLaunchCache(storage, parsed);
      return parsed;
    }
  } catch {
    /* use the stale card if we have one */
  }
  const any = readLaunchCache(storage, null);
  return any ? { ...any, stale: true } : null;
}

export function parseTLE(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("1 ") || !lines[i + 1]?.startsWith("2 ")) continue;
    const prev = lines[i - 1];
    const name = prev && !prev.startsWith("1 ") && !prev.startsWith("2 ") ? prev : "SAT";
    out.push({
      name,
      norad: lines[i].slice(2, 7).trim(),
      tle1: lines[i],
      tle2: lines[i + 1],
    });
    i += 1;
  }
  return out;
}

async function cachedText(url, maxAgeMs) {
  let cache = null;
  try {
    if (typeof caches !== "undefined") cache = await caches.open("plane-window-live");
  } catch {
    cache = null;
  }
  if (cache) {
    const hit = await cache.match(url);
    if (hit) {
      const at = Number(hit.headers.get("x-cached-at") || 0);
      if (Date.now() - at < maxAgeMs) return hit.text();
      try {
        const result = await fetchWithTimeout(url, 20000, "text");
        if (result.text) {
          await cache.put(url, new Response(result.text, { headers: { "x-cached-at": String(Date.now()) } }));
          return result.text;
        }
      } catch {
        return hit.text();
      }
    }
  }
  const result = await fetchWithTimeout(url, 20000, "text");
  if (!result.text) throw new Error("empty");
  if (cache) {
    try {
      await cache.put(url, new Response(result.text, { headers: { "x-cached-at": String(Date.now()) } }));
    } catch {
      /* private mode */
    }
  }
  return result.text;
}

let tleCore = null;
let tleStar = null;
let tleAt = 0;

export async function ensureSatellites({ includeStarlink = false } = {}) {
  if (!tleCore || Date.now() - tleAt > 12 * 60 * 60 * 1000) {
    const [stations, visual] = await Promise.all([
      cachedText(TLE.stations, 12 * 60 * 60 * 1000),
      cachedText(TLE.visual, 12 * 60 * 60 * 1000),
    ]);
    const byId = new Map();
    for (const rec of [...parseTLE(stations), ...parseTLE(visual)]) {
      if (satKind(rec.name) === "starlink") continue;
      byId.set(rec.norad, rec);
    }
    tleCore = [...byId.values()];
    tleAt = Date.now();
  }
  if (includeStarlink && !tleStar) {
    try {
      const text = await cachedText(TLE.starlink, 12 * 60 * 60 * 1000);
      const byId = new Map();
      for (const rec of parseTLE(text)) byId.set(rec.norad, rec);
      tleStar = [...byId.values()];
    } catch {
      tleStar = [];
    }
  }
  return { core: tleCore, star: tleStar || [] };
}

export function satKind(name) {
  const n = String(name || "").toUpperCase();
  if (n.startsWith("ISS (ZARYA)")) return "iss";
  if (n.startsWith("STARLINK")) return "starlink";
  return "";
}

export function visibleSats(satellite, records, viewer, date) {
  const gmst = satellite.gstime(date);
  const observer = {
    longitude: viewer.lon * Math.PI / 180,
    latitude: viewer.lat * Math.PI / 180,
    height: (viewer.altM || 0) / 1000,
  };
  const found = [];
  for (const rec of records) {
    let satrec = rec.satrec;
    if (!satrec) {
      try {
        satrec = satellite.twoline2satrec(rec.tle1, rec.tle2);
        rec.satrec = satrec;
      } catch {
        continue;
      }
    }
    const pv = satellite.propagate(satrec, date);
    if (!pv?.position || !Number.isFinite(pv.position.x)) continue;
    const geo = satellite.eciToGeodetic(pv.position, gmst);
    const lat = satellite.degreesLat(geo.latitude);
    const lon = satellite.degreesLong(geo.longitude);
    const altM = geo.height * 1000;
    if (geo.height < 2000 && Math.abs(lat - viewer.lat) > 40) continue;
    const ecf = satellite.eciToEcf(pv.position, gmst);
    const look = satellite.ecfToLookAngles(observer, ecf);
    const el = look.elevation * 180 / Math.PI;
    if (el < 10) continue;
    const az = (look.azimuth * 180 / Math.PI + 360) % 360;
    found.push({
      name: rec.name,
      norad: rec.norad,
      lat,
      lon,
      altM,
      el,
      az,
      kind: satKind(rec.name),
    });
  }
  found.sort((a, b) => b.el - a.el);
  return found;
}

/** Spread a large catalog across turns so the window stays responsive. */
export async function visibleSatsAsync(satellite, records, viewer, date, chunk = 700) {
  const all = [];
  for (let i = 0; i < records.length; i += chunk) {
    all.push(...visibleSats(satellite, records.slice(i, i + chunk), viewer, date));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  all.sort((a, b) => b.el - a.el);
  return all;
}

/** Keep ISS, a few bright satellites, and a capped Starlink set plus a count. */
export function presentSats(list) {
  const iss = list.filter((s) => s.kind === "iss").slice(0, 2);
  const star = list.filter((s) => s.kind === "starlink").sort((a, b) => b.el - a.el);
  const other = list.filter((s) => !s.kind).sort((a, b) => b.el - a.el).slice(0, 8);
  const shown = [...iss, ...other, ...star.slice(0, 6)];
  if (star.length > 6) {
    const rest = star.slice(6);
    shown.push({ ...rest[0], name: `Starlink ×${rest.length}`, cluster: true, kind: "starlink" });
  }
  return shown;
}
