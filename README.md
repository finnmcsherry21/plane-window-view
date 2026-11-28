# Plane Window

A phone-sized view out the window of a flight. It uses the GPS in your hand, a keyless 3D terrain map, and a small atlas of cities, peaks, rivers, and lakes that stays on the phone. Live aircraft, satellites, and the next rocket launch are added when the network allows.

Open it at [finnmcsherry21.github.io/plane-window-view](https://finnmcsherry21.github.io/plane-window-view/) after the site is published from `main`.

## On a flight

Load the page once while you still have decent Wi-Fi, ideally before you board. The first visit downloads the map library (about 1 MB before compression) and the airport list. After that, a service worker keeps the app, the atlas, and map tiles you have already seen.

1. Allow location. Altitude comes from the GPS fix. If the phone has no altitude, the view uses 35,000 ft and marks it **EST**.
2. Optional: enter a flight number (`UA 234` or `UAL234`) and tap **Look up**. That asks [adsbdb](https://www.adsbdb.com/) for the origin and destination. If it misses, type the airports. Search works with the city, the IATA code, or the ICAO code.
3. **Find my plane** compares your GPS position and altitude with nearby ADS-B traffic and asks you to confirm before it uses that callsign, track, and altitude. It will also fill the route when one is published.
4. **Show the view.** The last flight is remembered on the phone.

**Left**, **Forward**, and **Right** look out those windows. **Map** is track-up overhead; pinch to zoom, and tap **Recenter** after you drag.

Heading is chosen in this order: a manual setting, your confirmed aircraft’s ADS-B track, GPS course once you’re moving, the compass, then the great-circle bearing to the destination. Tap the heading to nudge it by 5° or to turn the compass on. iPhone will ask for motion permission. A metal fuselage usually makes the compass worse than the GPS track.

If GPS drops out but you had a speed and a destination, the view dead-reckons along the great circle and labels the position **EST**. The route line and the “nm left” readout are the progress along that path.

Labels are limited to what is over the horizon at your altitude, then to what sits in that window. Mt Rainier, St Helens, Hood, and Shasta are in the atlas with other high peaks, large cities, and major rivers and lakes.

## What needs the network

| Layer | Source | If it fails |
| --- | --- | --- |
| Terrain | [OpenFreeMap](https://openfreemap.org/) dark style and [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Terrarium elevation). If the basemap is blocked, shaded relief from the elevation tiles is used instead | A flat horizon remains, and the atlas labels stay |
| Route lookup | [adsbdb](https://api.adsbdb.com/) callsign API | Type the airports yourself |
| Nearby aircraft | [adsb.lol](https://adsb.lol/) `/v2/lat/…` | The line says the feed is unavailable. airplanes.live currently answers 403 unless you are a feeder, so it is not called |
| Satellites | [CelesTrak](https://celestrak.org/) TLEs and [satellite.js](https://github.com/shashwatak/satellite-js) | Saved elements are reused for 12 hours. ISS and bright visual satellites load first; Starlink follows in the background |
| Next launch | [Launch Library 2](https://thespacedevs.com/) | A saved launch is shown. Launch sites themselves are bundled |

adsb.lol does not send CORS headers, so a browser may block the aircraft request even though the same URL works from a server. The page catches that and keeps going. No API keys are used.

Nothing is uploaded. The flight you typed stays in `localStorage`. Location leaves the phone only in the requests above.

## Install

In Safari or Chrome, use **Add to Home Screen**. The manifest opens it full screen. HTTPS on GitHub Pages is what iOS needs for precise location and the compass prompt.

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

`node --test test/logic.test.js` checks the geometry, the own-ship match, and the feed parsers.

`scripts/build_airports.py` rebuilds `data/airports.json` from the public-domain OurAirports file (large and medium airports, plus small airports with scheduled service and an IATA code).

## Publishing

`.github/workflows/pages.yml` deploys to GitHub Pages with `actions/deploy-pages` on every push to `main`. In the repo settings, **Pages → Build and deployment → Source** must be **GitHub Actions**.
