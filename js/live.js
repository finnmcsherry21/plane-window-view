/** Keyless live feeds. Each call fails soft; the view keeps working without them. */

import { parseAdsbdb, parseAircraft, parseFr24Item } from "./flight.js";
import { proxied } from "./config.js";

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
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error("timed out");
    if (err instanceof TypeError) throw new Error("no connection");
    throw err;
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
 * Every published route for these callsigns from adsbdb (it sends
 * Access-Control-Allow-Origin: *). adsbdb can be stale, so the caller must check
 * each pair against the live aircraft.
 */
export async function lookupPublishedRoute(candidates) {
  const routes = [];
  const notes = [];
  await Promise.all((candidates || []).map(async (cs) => {
    try {
      const route = await lookupRoute(cs);
      if (route) routes.push({ ...route, source: "adsbdb", queried: cs });
      else notes.push(`adsbdb ${cs}: no route`);
    } catch (err) {
      notes.push(`adsbdb ${cs}: ${err?.message || "failed"}`);
    }
  }));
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

/**
 * adsb.lol sends no Access-Control-Allow-Origin, so the page reads it through the
 * proxy in config.js. Throws an error with needsProxy=true when there is no way through.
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
    const err = new Error(`proxy ${cause?.message || "failed"}`);
    err.needsProxy = true;
    throw err;
  }
}

/** Pick the record for this callsign: airborne first, then the most recently seen. */
export function pickLive(list, callsign) {
  const want = String(callsign || "").toUpperCase().replace(/\s+/g, "");
  const same = list.filter((a) => a.callsign.toUpperCase().replace(/\s+/g, "") === want);
  return same.find((a) => !a.onGround) || same[0] || null;
}

/** Live position for one callsign, or null when it is not in the air right now. */
export async function liveByCallsign(callsign) {
  const data = await liveJson(`https://api.adsb.lol/v2/callsign/${encodeURIComponent(callsign)}`);
  const hit = data ? pickLive(parseAircraft(data), callsign) : null;
  if (hit) hit.source = "adsb.lol";
  return hit;
}

/** Airline flights at cruise within 250 nm of a point, for picking a random flight. */
export async function airlinersNear(lat, lon) {
  const url = `https://api.adsb.lol/v2/lat/${lat.toFixed(2)}/lon/${lon.toFixed(2)}/dist/250`;
  const data = await liveJson(url);
  return (data ? parseAircraft(data) : []).filter((a) => !a.onGround
    && /^[A-Z]{3}\d{1,4}[A-Z]?$/.test(a.callsign) && (a.altFt || 0) > 25000 && (a.speedMps || 0) > 180);
}

/** Live position for one transponder address (the hex FlightRadar24 reports). */
export async function liveByHex(hex) {
  const want = String(hex || "").toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(want)) return null;
  const data = await liveJson(`https://api.adsb.lol/v2/hex/${want}`);
  const hit = data ? parseAircraft(data).find((a) => a.hex === want) || null : null;
  if (hit) hit.source = "adsb.lol";
  return hit;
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
