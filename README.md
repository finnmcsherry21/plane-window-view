# Plane Window

A phone-sized view out the window of a flight. It uses the GPS in your hand, a keyless 3D satellite map with terrain, and a small atlas of cities, peaks, rivers, and lakes that stays on the phone. All it needs is the flight number on your boarding pass and the phone's GPS. When the network allows, your own aircraft's live ADS-B position and the next rocket launch are added.

Live: https://finnmcsherry21.github.io/plane-window-view/

## On a flight

Load the page once while you still have decent Wi-Fi, ideally before you board. The first visit downloads the map library (about 1 MB before compression) and the airport list. After that, a service worker keeps the app, the atlas, and map tiles you have already seen.

1. Allow location. Altitude comes from the GPS fix. If the phone has no altitude, the view uses 35,000 ft and marks it **EST**.
2. Enter the flight number from the boarding pass (`AS 2321`, `DL 1234`, `UA 88`) and tap **Show the view**, ideally at the gate while you still have Wi-Fi. The page asks [FlightRadar24's public flight list](https://api.flightradar24.com/common/v1/flight/list.json) for today's airports, times, and the operating callsign and transponder hex. That endpoint is keyless and sends `Access-Control-Allow-Origin: *`. A through flight that reuses the number is resolved by which origin your GPS is sitting at. Everything is saved on the phone, so the view keeps working with no network in the air.
3. Once airborne, the page follows that one aircraft on adsb.lol through the proxy below, by its hex first and then by callsign. A regional callsign that is only a guess (SkyWest, Endeavor, and the like) is accepted only if it is actually flying the scheduled route. [adsbdb](https://api.adsbdb.com/) is a backup city pair when FlightRadar24 has nothing, and it is checked against the live track. The airports and departure and arrival times are all filled in from the number and shown on one line at the top of the view. If the number is not found, the setup screen stays open and offers **Set the airports yourself**.
4. **Random flight** picks an airliner at cruise near one of two dozen busy hubs, looks its number up the same way, and opens the view riding along with it.
5. The last flight is remembered on the phone for the day. A saved aircraft lock older than 16 hours is dropped, because a hex names the airframe, not the flight.

**Left window**, **Forward**, and **Right window** look 90° left, ahead, and 90° right of the flight track. **Map** is the overhead 3D view. The track is your aircraft's ADS-B track, then GPS course, then the bearing from origin to destination. There is no compass.

If GPS drops out but you had a speed and a destination, the view dead-reckons along the great circle and labels the position **EST**. After five minutes without GPS or ADS-B, it uses the timetable instead (climb, cruise, and descent between the departure and the ETA) and labels it **EST (schedule)**. The route line and the “nm left” readout are the progress along that path.

Labels are limited to what is over the horizon at your altitude, then to what sits in that window. Mt Rainier, St Helens, Hood, and Shasta are in the atlas with other high peaks, large cities, and major rivers and lakes.

## What needs the network

| Layer | Source | If it fails |
| --- | --- | --- |
| Imagery and terrain | [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) satellite tiles, [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Terrarium elevation), and place and water names from the [OpenFreeMap](https://openfreemap.org/) vector style | Without OpenFreeMap the imagery stays and the app's own atlas labels remain. Without imagery a flat horizon remains |
| Route and times | [FlightRadar24 flight list](https://api.flightradar24.com/common/v1/flight/list.json), re-read every 3 minutes for delays. adsbdb is the backup city pair | Set the airports yourself on the setup screen |
| Your flight, live | [adsb.lol](https://adsb.lol/) `/v2/hex/…` and `/v2/callsign/…` through the proxy | GPS plus the saved route and times are used |
| Next launch | [Launch Library 2](https://thespacedevs.com/) | A saved launch is shown. Launch sites themselves are bundled |

### Live flights need a small proxy

adsb.lol does not send CORS headers, so a browser blocks them even though the same URLs work from a server. `proxy/worker.js` is a ~50-line Cloudflare Worker that forwards only that host and adds the header. It is free and needs no API keys:

1. In the Cloudflare dashboard, go to **Workers & Pages → Create → Worker**, paste `proxy/worker.js`, and deploy.
2. Either put the worker URL in `DEFAULT_PROXY` in `js/config.js` and push, or open the site once with `?proxy=https://<name>.<account>.workers.dev/` on each phone (it is remembered; `?proxy=off` forgets it).

Without a proxy, everything else still works: route and times from the flight number, launches, and GPS. No API keys are used anywhere.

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

`node --test test/logic.test.js` checks the geometry, callsign and schedule matching, the feed parsers, and the label range.

`scripts/build_airports.py` rebuilds `data/airports.json` from the public-domain OurAirports file (large and medium airports, plus small airports with scheduled service and an IATA code).

## Publishing

`.github/workflows/pages.yml` deploys to GitHub Pages with `actions/deploy-pages` on every push to `main`. In the repo settings, **Pages → Build and deployment → Source** must be **GitHub Actions**.
