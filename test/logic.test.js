import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEFAULT_ALT_M,
  bearingDeg,
  greatCircle,
  haversineM,
  horizonM,
  interpolate,
  routeProgress,
  splitDateline,
} from "../js/geo.js";
import {
  asAirport,
  buildLabels,
  callsignCandidates,
  findAirport,
  icaoFirst,
  inferRoute,
  inferTimes,
  operatingCallsigns,
  parseFr24Item,
  pickSchedule,
  routeAgrees,
  scheduleQueries,
  schedulePoint,
  parseAdsbdb,
  parseAircraft,
  resolveHeading,
  resolvePosition,
  searchAirports,
} from "../js/flight.js";
import { parseLaunch, pickLive } from "../js/live.js";
import { proxied } from "../js/config.js";

const airports = JSON.parse(readFileSync(new URL("../data/airports.json", import.meta.url))).map(asAirport);

const SEA = findAirport(airports, "SEA");
const SFO = findAirport(airports, "SFO");

test("horizon at cruise is a few hundred kilometres", () => {
  const km = horizonM(10668) / 1000;
  assert.ok(km > 360 && km < 430, km);
});

test("SEA to SFO is a southbound great circle", () => {
  assert.ok(SEA && SFO);
  const km = haversineM(SEA, SFO) / 1000;
  assert.ok(km > 1000 && km < 1200, km);
  const mid = interpolate(SEA, SFO, 0.5);
  const progress = routeProgress(SEA, SFO, mid);
  assert.ok(progress.fraction > 0.45 && progress.fraction < 0.55, progress.fraction);
  const via = haversineM(SEA, mid) + haversineM(mid, SFO);
  assert.ok(Math.abs(via - haversineM(SEA, SFO)) < 2000);
  assert.equal(greatCircle(SEA, SFO, 8).length, 9);
});

test("a route that crosses the date line is split", () => {
  const lines = splitDateline([
    { lat: 50, lon: 170 },
    { lat: 50, lon: 175 },
    { lat: 50, lon: -175 },
    { lat: 50, lon: -170 },
  ]);
  assert.equal(lines.length, 2);
});

test("Cascades labels respect the horizon and the forward cone", () => {
  const pos = { lat: 47.12, lon: -121.76, altM: 10668 };
  const labels = buildLabels({
    pos,
    lookBearing: 180,
    view: "cockpit",
    layers: { cities: true, peaks: true, water: true, launches: true },
    peaks: [
      { name: "Mt Rainier", lat: 46.8523, lon: -121.7603, ft: 14411 },
      { name: "Mt Hood", lat: 45.3736, lon: -121.6959, ft: 11249 },
      { name: "Mt Shasta", lat: 41.4092, lon: -122.1949, ft: 14179 },
    ],
    cities: [{ name: "Seattle", lat: 47.6062, lon: -122.3321, pop: 750 }],
  });
  const names = labels.map((l) => l.name);
  assert.ok(names.includes("Mt Rainier"));
  assert.ok(names.includes("Mt Hood"));
  assert.ok(!names.includes("Mt Shasta"));
  assert.ok(!names.includes("Seattle"));
});

test("a marketing flight number also searches the regional operators", () => {
  const as = operatingCallsigns(icaoFirst(callsignCandidates("AS 2321")));
  for (const cs of ["ASA2321", "QXE2321", "SKW2321"]) assert.ok(as.includes(cs), as.join(","));
  const dl = operatingCallsigns(icaoFirst(callsignCandidates("DL 5159")));
  for (const cs of ["DAL5159", "EDV5159", "SKW5159"]) assert.ok(dl.includes(cs), dl.join(","));
  const ua = operatingCallsigns(icaoFirst(callsignCandidates("UA 88")));
  assert.ok(ua.includes("UAL88"));
  assert.ok(ua.includes("SKW88"));
  const aa = operatingCallsigns(icaoFirst(callsignCandidates("AA 1945")));
  assert.ok(aa.includes("AAL1945"));
  assert.ok(aa.includes("PDT1945"));
  const typed = operatingCallsigns(icaoFirst(callsignCandidates("QXE2321")));
  assert.ok(typed.includes("QXE2321"));
  assert.deepEqual(scheduleQueries("AS 2321"), ["AS2321"]);
  assert.ok(scheduleQueries("QXE2321").includes("AS2321"));
  assert.ok(scheduleQueries("EDV5159").includes("DL5159"));
  assert.deepEqual(scheduleQueries("DL 955"), ["DL955"]);
  const mid = schedulePoint(
    { lat: 47.45, lon: -122.31 },
    { lat: 35.24, lon: -120.64 },
    "2026-11-30T00:20:00Z",
    "2026-11-30T02:36:00Z",
    Date.parse("2026-11-30T01:10:00Z"),
  );
  assert.ok(mid.fraction > 0.3 && mid.fraction < 0.5, mid.fraction);
});

test("the schedule picker keeps the airborne flight, and times can be inferred", () => {
  const landed = { origin: { iata: "JFK" }, destination: { iata: "LAX" }, live: false, schedDep: "2026-11-29T14:00:00Z", eta: "2026-11-29T19:47:00Z", dep: "2026-11-29T14:21:00Z" };
  const upcoming = { origin: { iata: "JFK" }, destination: { iata: "LAX" }, live: false, schedDep: "2026-11-30T14:00:00Z", eta: "2026-11-30T20:18:00Z", dep: "2026-11-30T14:00:00Z" };
  const live = { origin: { iata: "SEA" }, destination: { iata: "SBP" }, live: true, schedDep: "2026-11-30T00:09:00Z", dep: "2026-11-30T00:30:00Z", eta: "2026-11-30T02:36:00Z" };
  const now = Date.parse("2026-11-30T01:30:00Z");
  assert.equal(pickSchedule([upcoming, landed, live], now), live);
  assert.equal(pickSchedule([landed, upcoming], now), upcoming);
  const parsed = parseFr24Item({
    identification: { number: { default: "AS2321" }, callsign: null },
    status: { live: true, text: "Estimated 18:36" },
    airport: {
      origin: { name: "Seattle", code: { iata: "SEA", icao: "KSEA" }, position: { latitude: 47.45, longitude: -122.31 } },
      destination: { name: "San Luis Obispo", code: { iata: "SBP", icao: "KSBP" }, position: { latitude: 35.24, longitude: -120.64 } },
    },
    time: { scheduled: { departure: 1764461340, arrival: 1764469980 }, real: { departure: 1764462600, arrival: null }, estimated: { arrival: 1764470160 }, other: { eta: 1764470160 } },
  });
  assert.equal(parsed.iata, "AS2321");
  assert.equal(parsed.origin.iata, "SEA");
  assert.equal(parsed.destination.iata, "SBP");
  assert.equal(parsed.live, true);
  assert.ok(parsed.dep && parsed.eta && parsed.schedDep);
  const times = inferTimes(
    { lat: 47.45, lon: -122.31 },
    { lat: 35.24, lon: -120.64 },
    { lat: 42.0, lon: -121.4, speedMps: 200 },
    now,
  );
  assert.ok(Date.parse(times.dep) < now);
  assert.ok(Date.parse(times.eta) > now);
});

test("a live track rejects a city pair the aircraft is not flying", () => {
  const sea = findAirport(airports, "SEA");
  const sbp = findAirport(airports, "SBP");
  const lax = findAirport(airports, "LAX");
  const pdx = findAirport(airports, "PDX");
  const horizon = { lat: 43.5527, lon: -121.473, altM: 10660, track: 170.6 };
  const south = routeAgrees(sea, sbp, horizon);
  assert.equal(south.ok, true, south.reason);
  assert.equal(routeAgrees(lax, sea, horizon).ok, false);
  assert.equal(routeAgrees(lax, pdx, horizon).ok, false);
  assert.equal(routeAgrees(sea, sbp, { ...horizon, track: 350 }).ok, false);
  const mid = interpolate(lax, sea, 0.5);
  const onLaxSea = { ...mid, altM: 10000, track: bearingDeg(mid, sea) };
  assert.equal(routeAgrees(lax, sea, onLaxSea).ok, true);
  const guessed = inferRoute(airports, horizon);
  assert.equal(guessed?.origin?.iata, "SEA");
  assert.ok(guessed.destination.lat < horizon.lat);
  assert.ok(!/NAVAL|AIR FORCE/i.test(guessed.destination.name), guessed.destination.iata);
});

test("flight numbers become ADS-B callsigns", () => {
  assert.deepEqual(callsignCandidates("ua 234"), ["UA234", "UAL234"]);
  assert.ok(callsignCandidates("UAL0234").includes("UAL234"));
  assert.deepEqual(callsignCandidates("AS321").slice(0, 2), ["AS321", "ASA321"]);
});

test("airport search prefers the IATA code", () => {
  const hits = searchAirports(airports, "sea");
  assert.equal(hits[0].iata, "SEA");
  assert.equal(findAirport(airports, "KSEA").iata, "SEA");
  assert.equal(searchAirports(airports, "s").length, 0);
});

test("heading falls through ADS-B, GPS, then the route", () => {
  assert.equal(resolveHeading({ override: 10, adsb: { track: 20, fresh: true }, gpsCourse: 30, gpsSpeed: 100, routeBearing: 50 }).source, "MANUAL");
  assert.equal(resolveHeading({ override: null, adsb: { track: 20, fresh: true }, gpsCourse: 30, gpsSpeed: 100, routeBearing: 50 }).source, "ADSB");
  assert.equal(resolveHeading({ override: null, adsb: null, gpsCourse: 30, gpsSpeed: 100, routeBearing: 50 }).deg, 30);
  assert.equal(resolveHeading({ override: null, adsb: null, gpsCourse: 30, gpsSpeed: 2, routeBearing: 175 }).source, "ROUTE");
  assert.equal(resolveHeading({ override: null, adsb: null, gpsCourse: null, gpsSpeed: 0, routeBearing: 175 }).source, "ROUTE");
});

test("missing GPS altitude becomes 35,000 ft, and a stale fix dead-reckons", () => {
  const now = 1_000_000;
  const held = resolvePosition({
    now,
    gps: { lat: 47, lon: -122, altM: null, accuracyM: 20, speedMps: 200, time: now - 1000 },
    adsb: null,
    routeDest: null,
  });
  assert.ok(Math.abs(held.altM - DEFAULT_ALT_M) < 1);
  assert.equal(held.altEstimated, true);
  const stale = resolvePosition({
    now: now + 60000,
    gps: { lat: 47.45, lon: -122.31, altM: 10000, accuracyM: 20, speedMps: 250, time: now },
    adsb: null,
    routeDest: SFO,
  });
  assert.equal(stale.estimated, true);
  assert.equal(stale.source, "EST");
  assert.ok(stale.lat < 47.45);
  assert.ok(haversineM({ lat: 47.45, lon: -122.31 }, stale) < 20000);
});

test("route and aircraft payloads parse", () => {
  const route = parseAdsbdb({
    response: {
      flightroute: {
        callsign_icao: "UAL234",
        callsign_iata: "UA234",
        airline: { name: "United Airlines" },
        origin: { iata_code: "SEA", icao_code: "KSEA", name: "Seattle-Tacoma Intl", municipality: "Seattle", latitude: 47.45, longitude: -122.31 },
        destination: { iata_code: "SFO", icao_code: "KSFO", name: "San Francisco Intl", municipality: "San Francisco", latitude: 37.62, longitude: -122.38 },
      },
    },
  });
  assert.equal(route.origin.iata, "SEA");
  assert.equal(route.destination.icao, "KSFO");
  const craft = parseAircraft({
    ac: [
      { hex: "ABC123", flight: "UAL234  ", t: "B738", lat: 47, lon: -122, alt_baro: 35000, alt_geom: 35500, gs: 450, track: 180 },
      { hex: "GGG", flight: "N1", lat: 47, lon: -122, alt_baro: "ground" },
    ],
  });
  assert.equal(craft[0].callsign, "UAL234");
  assert.equal(craft[0].altFt, 35500);
  assert.equal(craft[1].onGround, true);
  assert.ok(craft[0].speedMps > 200);
});

test("launch list payload keeps the pad", () => {
  const launch = parseLaunch({
    results: [{
      name: "Long March 6C | Unknown Payload",
      net: "2026-11-29T03:50:00Z",
      status: { abbrev: "Go" },
      pad: { name: "Launch Complex 9A", latitude: 38.8583, longitude: 111.5802, location: { name: "Taiyuan" } },
      launch_service_provider: { name: "CASC" },
    }],
  });
  assert.equal(launch.name, "Long March 6C");
  assert.equal(launch.lat, 38.8583);
  assert.equal(launch.site, "Taiyuan");
});

test("a tracked flight far from the phone becomes the viewpoint", () => {
  const now = 2_000_000;
  const gps = { lat: 42.36, lon: -71.06, altM: 20, accuracyM: 10, time: now - 500 };
  const adsb = { lat: 40.5, lon: -80, altM: 11000, speedMps: 230, track: 270, time: now - 2000, confirmed: true, fresh: true, accuracyM: 80 };
  assert.equal(resolvePosition({ now, gps, adsb, routeDest: null }).source, "ADSB");
  const aboard = { ...adsb, lat: 42.37, lon: -71.05 };
  assert.equal(resolvePosition({ now, gps, adsb: aboard, routeDest: null }).source, "GPS");
});

test("live lookup keeps only the exact callsign, airborne first", () => {
  const list = parseAircraft({
    ac: [
      { hex: "a1", flight: "UAL2340 ", lat: 40, lon: -80, alt_baro: 30000 },
      { hex: "a2", flight: "UAL234  ", lat: 40, lon: -80, alt_baro: "ground" },
      { hex: "a3", flight: "UAL234", lat: 41, lon: -81, alt_baro: 35000, track: 90 },
    ],
  });
  assert.equal(pickLive(list, "UAL234").hex, "a3");
  assert.equal(pickLive(list, "DAL1"), null);
  assert.deepEqual(icaoFirst(callsignCandidates("UA 234")), ["UAL234", "UA234"]);
});

test("proxy URLs wrap the target", () => {
  assert.equal(proxied("https://api.adsb.lol/v2/callsign/UAL1", ""), null);
  assert.equal(
    proxied("https://api.adsb.lol/v2/callsign/UAL1", "https://p.example/"),
    "https://p.example/?url=https%3A%2F%2Fapi.adsb.lol%2Fv2%2Fcallsign%2FUAL1",
  );
});

test("labels still show near the ground", () => {
  const labels = buildLabels({
    pos: { lat: 47.45, lon: -122.31, altM: 120 },
    lookBearing: 0,
    view: "cockpit",
    layers: { cities: true },
    cities: [{ name: "Seattle", lat: 47.6062, lon: -122.3321, pop: 750 }],
  });
  assert.deepEqual(labels.map((l) => l.name), ["Seattle"]);
});

test("FlightRadar24 rows carry the live callsign, hex, and operating carrier", () => {
  const base = {
    airport: {
      origin: { name: "London Heathrow", code: { iata: "LHR", icao: "EGLL" }, position: { latitude: 51.47, longitude: -0.45 } },
      destination: { name: "New York JFK", code: { iata: "JFK", icao: "KJFK" }, position: { latitude: 40.64, longitude: -73.78 } },
    },
  };
  const live = parseFr24Item({
    ...base,
    identification: { number: { default: "BA117", alternative: null }, callsign: "BAW17R" },
    aircraft: { hex: "400685" },
    status: { live: true },
    time: { scheduled: { departure: 1796026800, arrival: 1796055600 }, real: { departure: 1796029650 } },
  });
  assert.equal(live.callsign, "BAW17R");
  assert.equal(live.hex, "400685");
  assert.equal(live.departed, true);
  const scheduled = parseFr24Item({
    ...base,
    identification: { number: { default: "AS2321", alternative: "QX2321" }, callsign: null },
    aircraft: null,
    status: { live: false },
    time: { scheduled: { departure: 1796774460, arrival: 1796783160 }, real: {} },
  });
  assert.equal(scheduled.callsign, "");
  assert.equal(scheduled.hex, "");
  assert.equal(scheduled.operator, "QX2321");
  assert.equal(scheduled.departed, false);
  assert.ok(operatingCallsigns(icaoFirst(callsignCandidates(scheduled.operator))).includes("QXE2321"));
});

test("a phone at the gate picks the leg that leaves from that airport", () => {
  const sea = findAirport(airports, "SEA");
  const sfo = findAirport(airports, "SFO");
  const lax = findAirport(airports, "LAX");
  const now = Date.parse("2026-11-30T18:00:00Z");
  const leg1 = { origin: sfo, destination: sea, live: true, departed: true, dep: "2026-11-30T16:00:00Z", eta: "2026-11-30T18:10:00Z" };
  const leg2 = { origin: sea, destination: lax, live: false, departed: false, schedDep: "2026-11-30T19:00:00Z", dep: "2026-11-30T19:00:00Z", eta: "2026-11-30T21:40:00Z" };
  assert.equal(pickSchedule([leg1, leg2], now), leg1);
  const atGate = { lat: sea.lat + 0.01, lon: sea.lon, altM: 120, speedMps: 0 };
  assert.equal(pickSchedule([leg1, leg2], now, atGate), leg2);
  const cruising = { lat: 42, lon: -122, altM: 10000, speedMps: 230 };
  assert.equal(pickSchedule([leg1, leg2], now, cruising), leg1);
});

test("the timetable position climbs out and descends instead of sitting at cruise", () => {
  const a = { lat: 47.45, lon: -122.31 };
  const b = { lat: 35.24, lon: -120.64 };
  const dep = "2026-11-30T00:00:00Z";
  const arr = "2026-11-30T02:00:00Z";
  const at = (min) => schedulePoint(a, b, dep, arr, Date.parse(dep) + min * 60000);
  assert.ok(at(0).altM < 500);
  assert.ok(at(60).altM > 10000);
  assert.ok(at(119).altM < 1500);
});
