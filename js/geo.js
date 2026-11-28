/** Earth geometry, aviation formatting, and a coarse sun position. */

export const EARTH_M = 6371000;
export const DEFAULT_ALT_M = 35000 * 0.3048;
const RAD = Math.PI / 180;

export function normDeg(deg) {
  const x = deg % 360;
  return x < 0 ? x + 360 : x;
}

export function norm180(deg) {
  const x = normDeg(deg);
  return x > 180 ? x - 360 : x;
}

export function haversineM(a, b) {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const dφ = (b.lat - a.lat) * RAD;
  const dλ = (b.lon - a.lon) * RAD;
  const s = Math.sin(dφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearingDeg(a, b) {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const dλ = (b.lon - a.lon) * RAD;
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return normDeg(Math.atan2(y, x) / RAD);
}

export function destination(from, bearing, distM) {
  const δ = distM / EARTH_M;
  const θ = bearing * RAD;
  const φ1 = from.lat * RAD;
  const λ1 = from.lon * RAD;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(
    Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
    Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2),
  );
  return { lat: φ2 / RAD, lon: norm180(λ2 / RAD) };
}

export function interpolate(a, b, f) {
  const d = haversineM(a, b);
  if (d < 10 || f <= 0) return { lat: a.lat, lon: a.lon };
  if (f >= 1) return { lat: b.lat, lon: b.lon };
  const φ1 = a.lat * RAD;
  const λ1 = a.lon * RAD;
  const φ2 = b.lat * RAD;
  const λ2 = b.lon * RAD;
  const δ = d / EARTH_M;
  const s = Math.sin(δ);
  const A = Math.sin((1 - f) * δ) / s;
  const B = Math.sin(f * δ) / s;
  const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
  const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
  const z = A * Math.sin(φ1) + B * Math.sin(φ2);
  return { lat: Math.atan2(z, Math.hypot(x, y)) / RAD, lon: Math.atan2(y, x) / RAD };
}

export function greatCircle(a, b, steps = 72) {
  const pts = [];
  for (let i = 0; i <= steps; i++) pts.push(interpolate(a, b, i / steps));
  return pts;
}

/** Split a path where it crosses the antimeridian so the map does not draw a chord across the world. */
export function splitDateline(points) {
  const lines = [[]];
  for (const p of points) {
    const line = lines[lines.length - 1];
    if (line.length && Math.abs(p.lon - line[line.length - 1].lon) > 180) lines.push([]);
    lines[lines.length - 1].push(p);
  }
  return lines.filter((line) => line.length > 1);
}

export function horizonM(altM) {
  const h = Math.max(0, altM || 0);
  return Math.sqrt(2 * EARTH_M * h + h * h) * 1.07;
}

export function crossTrackM(origin, dest, pos) {
  const d13 = haversineM(origin, pos) / EARTH_M;
  const θ13 = bearingDeg(origin, pos) * RAD;
  const θ12 = bearingDeg(origin, dest) * RAD;
  return Math.asin(Math.sin(d13) * Math.sin(θ13 - θ12)) * EARTH_M;
}

export function alongTrackM(origin, dest, pos) {
  const d13 = haversineM(origin, pos) / EARTH_M;
  const xt = crossTrackM(origin, dest, pos) / EARTH_M;
  const cosXt = Math.cos(xt);
  if (Math.abs(cosXt) < 1e-6) return 0;
  const ratio = Math.min(1, Math.max(-1, Math.cos(d13) / cosXt));
  const along = Math.acos(ratio) * EARTH_M;
  const rel = Math.abs(norm180(bearingDeg(origin, pos) - bearingDeg(origin, dest)));
  return rel > 90 ? -along : along;
}

export function routeProgress(origin, dest, pos) {
  const total = haversineM(origin, dest);
  if (total < 1000) return { total, along: total, remain: 0, cross: 0, fraction: 1 };
  const along = alongTrackM(origin, dest, pos);
  const clamped = Math.min(total, Math.max(0, along));
  return {
    total,
    along: clamped,
    remain: Math.max(0, total - clamped),
    cross: crossTrackM(origin, dest, pos),
    fraction: clamped / total,
  };
}

/** Move from `from` toward `dest` along the great circle. Never passes the destination. */
export function reckon(from, dest, speedMps, dtSec) {
  const remain = haversineM(from, dest);
  const step = Math.min(remain, Math.max(0, speedMps) * Math.max(0, dtSec));
  if (step < 1) return { lat: from.lat, lon: from.lon };
  return destination(from, bearingDeg(from, dest), step);
}

export function formatFt(ft) {
  if (ft == null || !Number.isFinite(ft)) return "—";
  if (ft >= 18000) return "FL" + String(Math.round(ft / 100)).padStart(3, "0");
  return Math.round(ft).toLocaleString("en-US") + " ft";
}

export function formatAltM(altM) {
  if (altM == null || !Number.isFinite(altM)) return "—";
  return formatFt(altM / 0.3048);
}

export function formatNm(meters) {
  if (!Number.isFinite(meters)) return "—";
  const nm = meters / 1852;
  if (Math.abs(nm) < 10) return nm.toFixed(1) + " nm";
  return Math.round(nm).toLocaleString("en-US") + " nm";
}

export function formatKt(mps) {
  if (mps == null || !Number.isFinite(mps) || mps < 1) return "";
  return Math.round(mps * 1.943844) + " kt";
}

export function formatHdg(deg) {
  return String(Math.round(normDeg(deg)) % 360).padStart(3, "0") + "°";
}

export function formatWhen(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const min = Math.round((t - now) / 60000);
  if (min < -180) return "passed";
  if (min < 1) return "now";
  if (min < 90) return min + "m";
  const h = Math.round(min / 60);
  if (h < 48) return h + "h";
  return Math.round(h / 24) + "d";
}

/** NOAA solar position, good enough to tint the sky. Returns degrees. */
export function sunPosition(date, lat, lon) {
  const day = (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000;
  const frac = (date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600) / 24;
  const γ = 2 * Math.PI / 365 * (day - 1 + (frac - 12) / 24);
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(γ) - 0.032077 * Math.sin(γ) - 0.014615 * Math.cos(2 * γ) - 0.040849 * Math.sin(2 * γ));
  const decl = 0.006918 - 0.399912 * Math.cos(γ) + 0.070257 * Math.sin(γ) - 0.006758 * Math.cos(2 * γ) + 0.000907 * Math.sin(2 * γ) - 0.002697 * Math.cos(3 * γ) + 0.00148 * Math.sin(3 * γ);
  const tst = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60 + eqtime + 4 * lon;
  const ha = (tst / 4 - 180) * RAD;
  const latR = lat * RAD;
  const el = Math.asin(Math.sin(latR) * Math.sin(decl) + Math.cos(latR) * Math.cos(decl) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(decl) * Math.cos(latR) - Math.sin(latR) * Math.cos(ha));
  return { az: normDeg(az / RAD), el: el / RAD };
}
