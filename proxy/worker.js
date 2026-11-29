/**
 * Minimal CORS proxy for Plane Window's live ADS-B feeds, as a Cloudflare Worker.
 * adsb.lol and adsb.fi answer from servers but send no CORS headers, so the page
 * cannot read them directly. This forwards GET ?url=<encoded URL> to an allowlisted
 * host only and adds Access-Control-Allow-Origin. No keys are involved.
 *
 * Deploy: Cloudflare dashboard → Workers → Create → paste this file → Deploy.
 * Then put the worker URL in js/config.js (DEFAULT_PROXY) or open the site once
 * with ?proxy=https://<name>.<account>.workers.dev/
 */

const ALLOW_HOSTS = new Set(["api.adsb.lol", "opendata.adsb.fi"]);
// Restrict to your site. Add http://127.0.0.1:4173 while testing locally.
const ALLOW_ORIGINS = new Set(["https://finnmcsherry21.github.io", "http://127.0.0.1:4173", "http://localhost:4173"]);

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": ALLOW_ORIGINS.has(origin) ? origin : "https://finnmcsherry21.github.io",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Accept",
    Vary: "Origin",
  };
}

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== "GET") return new Response("GET only", { status: 405, headers: cors(origin) });
    let target;
    try {
      target = new URL(new URL(request.url).searchParams.get("url") || "");
    } catch {
      return new Response("missing ?url=", { status: 400, headers: cors(origin) });
    }
    if (target.protocol !== "https:" || !ALLOW_HOSTS.has(target.hostname)) {
      return new Response("host not allowed", { status: 403, headers: cors(origin) });
    }
    const upstream = await fetch(target.toString(), {
      headers: { Accept: "application/json", "User-Agent": "plane-window-proxy" },
      cf: { cacheTtl: 5 },
    });
    const headers = new Headers(cors(origin));
    headers.set("Content-Type", upstream.headers.get("Content-Type") || "application/json");
    headers.set("Cache-Control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
