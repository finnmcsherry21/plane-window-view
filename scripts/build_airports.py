#!/usr/bin/env python3
"""Rebuild data/airports.json from the public-domain OurAirports CSV."""

import csv
import io
import json
import urllib.request
from pathlib import Path

URL = "https://davidmegginson.github.io/ourairports-data/airports.csv"
OUT = Path(__file__).resolve().parents[1] / "data" / "airports.json"


def main():
    raw = urllib.request.urlopen(URL, timeout=60).read().decode("utf-8")
    rows = []
    for record in csv.DictReader(io.StringIO(raw)):
        kind = record["type"]
        iata = (record.get("iata_code") or "").strip().upper()
        scheduled = record.get("scheduled_service") == "yes"
        if kind == "large_airport":
            keep = True
        elif kind == "medium_airport" and (scheduled or iata):
            keep = True
        elif kind == "small_airport" and scheduled and iata:
            keep = True
        else:
            keep = False
        if not keep:
            continue
        icao = (record.get("icao_code") or record.get("ident") or "").strip().upper()
        if len(icao) < 3:
            continue
        try:
            lat = round(float(record["latitude_deg"]), 4)
            lon = round(float(record["longitude_deg"]), 4)
        except ValueError:
            continue
        name = (record.get("name") or "").strip()
        name = name.replace(" International Airport", " Intl").replace(" Airport", "")
        if len(name) > 40:
            name = name[:39] + "…"
        city = (record.get("municipality") or "").strip()
        if len(city) > 24:
            city = city[:23] + "…"
        country = (record.get("iso_country") or "").strip()
        rows.append([iata, icao, name, city, country, lat, lon])
    seen = set()
    unique = []
    for row in rows:
        if row[1] in seen:
            continue
        seen.add(row[1])
        unique.append(row)
    unique.sort(key=lambda row: row[1])
    OUT.write_text(json.dumps(unique, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"{len(unique)} airports -> {OUT}")


if __name__ == "__main__":
    main()
