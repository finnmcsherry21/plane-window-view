/**
 * Live ADS-B feeds (adsb.lol, adsb.fi) answer from a server but send no CORS
 * headers, so a browser can only read them through a small proxy you control.
 * See proxy/worker.js and the README. Set DEFAULT_PROXY to bake your proxy URL
 * into the site, or open the page once with ?proxy=https://your-proxy.example/
 * (it is remembered on that device; ?proxy=off forgets it).
 */

export const DEFAULT_PROXY = "https://plane-proxy.finnmcsherry.workers.dev/";

const KEY = "plane-window-proxy";

function store() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function proxyBase() {
  const s = store();
  try {
    const param = typeof location !== "undefined" ? new URLSearchParams(location.search).get("proxy") : null;
    if (param != null) {
      if (param === "" || param === "off") s?.removeItem(KEY);
      else if (/^https?:\/\//i.test(param)) s?.setItem(KEY, param);
    }
  } catch {
    /* no location in tests */
  }
  return s?.getItem(KEY) || DEFAULT_PROXY || "";
}

/** The proxied form of an absolute URL, or null when no proxy is set. */
export function proxied(url, base = proxyBase()) {
  if (!base) return null;
  return `${base}${base.includes("?") ? "&" : "?"}url=${encodeURIComponent(url)}`;
}
