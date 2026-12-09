#!/usr/bin/env python3
"""
OpenStreetMap から駅（地下鉄を除く）の場所と名前を取り出して stations.json を作る。

使い方:
  python3 tools/osm/extract_stations.py apps/client/public/data/rail/stations.json
"""
import json
import math
import sys
import urllib.parse
import urllib.request

BBOX = (35.595, 139.655, 35.755, 139.835)
ORIGIN_LAT, ORIGIN_LON = 35.6795, 139.7625
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def main():
    out = sys.argv[1]
    s, w, n, e = BBOX
    query = f"""
[out:json][timeout:120];
(
  node["railway"~"^(station|halt)$"]["station"!="subway"]({s},{w},{n},{e});
  way["railway"~"^(station|halt)$"]["station"!="subway"]({s},{w},{n},{e});
);
out center tags;
"""
    req = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        data=urllib.parse.urlencode({"data": query}).encode(),
        headers={"User-Agent": "shutoko-game/1.0"},
    )
    with urllib.request.urlopen(req, timeout=180) as res:
        data = json.load(res)
    stations = []
    seen = set()
    for el in data["elements"]:
        tags = el.get("tags", {})
        name = tags.get("name")
        if not name or tags.get("station") == "subway":
            continue
        lat = el.get("lat", el.get("center", {}).get("lat"))
        lon = el.get("lon", el.get("center", {}).get("lon"))
        if lat is None:
            continue
        x, z = proj(lon, lat)
        key = (name, round(x / 150), round(z / 150))
        if key in seen:
            continue
        seen.add(key)
        stations.append({"name": name, "x": round(x, 1), "z": round(z, 1)})
    stations.sort(key=lambda s: s["name"])
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"stations": stations}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(stations)} stations -> {out}")


if __name__ == "__main__":
    main()
