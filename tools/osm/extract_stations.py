#!/usr/bin/env python3
"""
OpenStreetMap から駅（地下鉄を除く）の場所と名前を取り出して stations.json を作る。

使い方:
  python3 tools/osm/extract_stations.py apps/client/public/data/rail/stations.json
  python3 tools/osm/extract_stations.py <出力> --input <Overpass応答JSON>
    （関東PBFから作った入力JSONでもよい。範囲拡大時はOverpass取得の代わりに使う）
"""
import json
import math
import sys
import urllib.parse
import urllib.request

from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402
BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    def query(bbox):
        return f"""
[out:json][timeout:120];
(
  node["railway"~"^(station|halt)$"]["station"!="subway"]{bbox};
  way["railway"~"^(station|halt)$"]["station"!="subway"]{bbox};
);
out center tags;
"""
    rows, cols = divisions_for(BBOX)
    return {"elements": fetch_elements(query, BBOX, "shutoko-game/1.0", rows, cols, label="駅")}


def main():
    if len(sys.argv) < 2:
        raise SystemExit("使い方: python3 tools/osm/extract_stations.py <出力 stations.json>")
    out = sys.argv[1]
    input_path = sys.argv[sys.argv.index('--input') + 1] if '--input' in sys.argv else None
    log(f"駅データを作ります → {out}" + (f"（入力 {input_path}）" if input_path else "（Overpass から取得）"))
    data = json.load(open(input_path, encoding='utf-8')) if input_path else fetch_overpass()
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
    wrote(out, f"駅 {len(stations)} 件")


if __name__ == "__main__":
    main()
