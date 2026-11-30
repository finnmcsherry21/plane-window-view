const SHELL = "plane-window-shell-v7";
const TILES = "plane-window-tiles-v2";
const FILES = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/app.css",
  "./js/app.js",
  "./js/config.js",
  "./js/geo.js",
  "./js/flight.js",
  "./js/live.js",
  "./js/view.js",
  "./vendor/maplibre-gl.js",
  "./vendor/maplibre-gl.css",
  "./vendor/satellite.min.js",
  "./data/airports.json",
  "./data/landmarks.json",
  "./data/launch-sites.json",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./favicon.ico",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(FILES.map(async (path) => {
      try { await cache.add(new URL(path, self.location)); } catch { /* a missing icon should not block the shell */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, TILES, "plane-window-live"]);
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => !keep.has(key)).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

function isTile(url) {
  if (url.hostname.endsWith("basemaps.cartocdn.com")) return true;
  if (url.hostname === "tiles.openfreemap.org") return true;
  if (url.hostname === "server.arcgisonline.com" && url.pathname.includes("/World_Imagery/")) return true;
  return url.hostname === "s3.amazonaws.com" && url.pathname.includes("/elevation-tiles-prod/");
}

async function trim(cache, max) {
  const keys = await cache.keys();
  if (keys.length <= max) return;
  await Promise.all(keys.slice(0, keys.length - max).map((key) => cache.delete(key)));
}

async function networkFirst(request) {
  const cache = await caches.open(SHELL);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const res = await fetch(request, { signal: ctrl.signal });
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch {
    const hit = await cache.match(request);
    if (hit) return hit;
    return fetch(request);
  } finally {
    clearTimeout(timer);
  }
}

async function fromCacheOrNetwork(request) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(request);
  if (hit) {
    fetch(request).then((res) => { if (res.ok) cache.put(request, res); }).catch(() => {});
    return hit;
  }
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone());
  return res;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (request.mode === "navigate") {
      event.respondWith((async () => {
        try {
          const res = await fetch(request);
          const cache = await caches.open(SHELL);
          cache.put("./index.html", res.clone());
          return res;
        } catch {
          return (await caches.match("./index.html")) || (await caches.match("./"));
        }
      })());
      return;
    }
    const fresh = /\/js\/(app|live|flight|geo|view|config)\.js$/.test(url.pathname) || url.pathname.endsWith("/css/app.css");
    event.respondWith(fresh ? networkFirst(request) : fromCacheOrNetwork(request));
    return;
  }
  if (!isTile(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(TILES);
    const hit = await cache.match(request);
    if (hit) return hit;
    const res = await fetch(request);
    if (res.ok) {
      cache.put(request, res.clone());
      trim(cache, 400);
    }
    return res;
  })());
});
