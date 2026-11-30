# Plane Window

A phone-sized view out the window of a flight. It uses the GPS in your hand, a keyless 3D satellite map with terrain, and a small atlas of cities, peaks, rivers, and lakes that stays on the phone. Live aircraft, satellites, and the next rocket launch are added when the network allows.

Live: https://finnmcsherry21.github.io/plane-window-view/

## On a flight

Load the page once while you still have decent Wi-Fi, ideally before you board. The first visit downloads the map library (about 1 MB before compression) and the airport list. After that, a service worker keeps the app, the atlas, and map tiles you have already seen.

1. Allow location. Altitude comes from the GPS fix. If the phone has no altitude, the view uses 35,000 ft and marks it **EST**.
2. Optional: enter the flight number from the boarding pass (`AS 2321`, `DL 1234`, `UA 88`) and tap **Look up**. The page asks [FlightRadar24's public flight list](https://api.flightradar24.com/common/v1/flight/list.json) for today's airports and the scheduled and estimated times. That endpoint is keyless and sends `Access-Control-Allow-Origin: *`. A regional flight is also searched under the operating callsign (Horizon, SkyWest, Endeavor, and the other carriers that fly that marketing number). [adsbdb](https://api.adsbdb.com/) is only a backup city pair. Any pair is kept only when the live aircraft is actually on that path. From, To, departure, and ETA stay editable on the view. Live position comes from adsb.lol through the proxy below. If the schedule is missing, departure and landing are estimated from the distance flown and the ground speed.
3. **Find my plane** uses your GPS and the nearest aircraft at cruise altitude. A phone that reports no altitude still matches. It asks you to confirm. If no live feed answers, the view keeps using GPS plus the airports you entered.
4. **Show the view.** The last flight is remembered on the phone.

**Left window**, **Forward**, and **Right window** look 90° left, ahead, and 90° right of the flight track, over satellite imagery and 3D terrain. **Chase** looks back at the airplane from above and behind; drag to orbit it. **Map** is the overhead 3D view with the airplane icon. The track is ADS-B heading, then GPS course, then the bearing from origin to destination. There is no compass.

If GPS drops out but you had a speed and a destination, the view dead-reckons along the great circle and labels the position **EST**. The route line and the “nm left” readout are the progress along that path.

Labels are limited to what is over the horizon at your altitude, then to what sits in that window. Mt Rainier, St Helens, Hood, and Shasta are in the atlas with other high peaks, large cities, and major rivers and lakes.

## What needs the network

| Layer | Source | If it fails |
| --- | --- | --- |
| Imagery and terrain | [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) satellite tiles, [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Terrarium elevation), and place and water names from the [OpenFreeMap](https://openfreemap.org/) vector style | Without OpenFreeMap the imagery stays and the app's own atlas labels remain. Without imagery a flat horizon remains |
| Route and times | [FlightRadar24 flight list](https://api.flightradar24.com/common/v1/flight/list.json), checked against the live track. adsbdb is the backup city pair | Type the airports and times yourself. From, To, departure, and ETA are on the view |
| Your flight, live | [adsb.lol](https://adsb.lol/) `/v2/callsign/…` through the proxy. adsb.fi returns 403 from the proxy, so it is not used | The setup screen names the failure, and GPS plus the route are used |
| Nearby aircraft | adsb.lol `/v2/lat/…` through your proxy | The line says the feed is unavailable. airplanes.live answers 403 unless you are a feeder, and OpenSky only allows its own site, so neither is called |
| Satellites | [CelesTrak](https://celestrak.org/) TLEs and [satellite.js](https://github.com/shashwatak/satellite-js) | Saved elements are reused for 12 hours. ISS and bright visual satellites load first; Starlink follows in the background |
| Next launch | [Launch Library 2](https://thespacedevs.com/) | A saved launch is shown. Launch sites themselves are bundled |

### Live flights need a small proxy

adsb.lol and adsb.fi do not send CORS headers, so a browser blocks them even though the same URLs work from a server. `proxy/worker.js` is a ~50-line Cloudflare Worker that forwards only those two hosts and adds the header. It is free and needs no API keys:

1. In the Cloudflare dashboard, go to **Workers & Pages → Create → Worker**, paste `proxy/worker.js`, and deploy.
2. Either put the worker URL in `DEFAULT_PROXY` in `js/config.js` and push, or open the site once with `?proxy=https://<name>.<account>.workers.dev/` on each phone (it is remembered; `?proxy=off` forgets it).

Without a proxy, everything else still works: route lookup, satellites, launches, and GPS. No API keys are used anywhere. Scheduled departure and arrival times are not included, because every source for them (FlightAware AeroAPI, AeroDataBox, aviationstack) needs a key.

Nothing is uploaded. The flight you typed stays in `localStorage`. Location leaves the phone only in the requests above.

## Install

In Safari or Chrome, use **Add to Home Screen**. The manifest opens it full screen. HTTPS on GitHub Pages is what iOS needs for precise location.

## Local testing

```bash
python3 -m http.server 4173
```

Then open `http://127.0.0.1:4173/`.

A position can be injected for development only. It is not in the interface:

```text
http://127.0.0.1:4173/?sim=47.12,-121.76,10668,180
```

That is latitude, longitude, altitude in meters, true heading, and an optional speed in meters per second. `?nosw=1` skips the service worker while you are editing.

To try live flights locally, run `node scripts/dev-proxy.mjs` and open `http://127.0.0.1:4173/?proxy=http://127.0.0.1:8787/` once.

`node --test test/logic.test.js` checks the geometry, the own-ship match, the feed parsers, and the label range.

`scripts/build_airports.py` rebuilds `data/airports.json` from the public-domain OurAirports file (large and medium airports, plus small airports with scheduled service and an IATA code).

## Publishing

`.github/workflows/pages.yml` deploys to GitHub Pages with `actions/deploy-pages` on every push to `main`. In the repo settings, **Pages → Build and deployment → Source** must be **GitHub Actions**.
