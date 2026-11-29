// Local stand-in for proxy/worker.js, for testing live flights on your computer.
//   node scripts/dev-proxy.mjs          (listens on http://127.0.0.1:8787/)
// Then open http://127.0.0.1:4173/?proxy=http://127.0.0.1:8787/
import { createServer } from "node:http";

const ALLOW_HOSTS = new Set(["api.adsb.lol", "opendata.adsb.fi"]);
const PORT = Number(process.env.PORT || 8787);

createServer(async (req, res) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Accept",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors).end();
    return;
  }
  let target;
  try {
    target = new URL(new URL(req.url, "http://x").searchParams.get("url") || "");
  } catch {
    res.writeHead(400, cors).end("missing ?url=");
    return;
  }
  if (target.protocol !== "https:" || !ALLOW_HOSTS.has(target.hostname)) {
    res.writeHead(403, cors).end("host not allowed");
    return;
  }
  try {
    const upstream = await fetch(target, { headers: { Accept: "application/json", "User-Agent": "plane-window-dev-proxy" } });
    const body = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, { ...cors, "Content-Type": upstream.headers.get("content-type") || "application/json" }).end(body);
  } catch (err) {
    res.writeHead(502, cors).end(String(err));
  }
}).listen(PORT, "127.0.0.1", () => console.log(`dev proxy on http://127.0.0.1:${PORT}/`));
