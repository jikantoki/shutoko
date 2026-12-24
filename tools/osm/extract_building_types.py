#!/usr/bin/env python3
"""
OpenStreetMap の建物タグ（building=*）から、建物の種類を取り出して
osm-buildings.json を作るスクリプト（標準ライブラリのみ、Overpass API 使用）。

使い方:
  python3 tools/osm/extract_building_types.py apps/client/public/data/buildings/osm-buildings.json
  python3 tools/osm/extract_building_types.py <出力> --input overpass.json
    （関東PBFから作った入力JSONでもよい。範囲拡大時はOverpass取得の代わりに使う。
      入力JSONの作り方は tools/osm/pbf_inputs.py）

k は用途クラス（1 住宅 / 2 共同住宅 / 3 店舗 / 4 業務 / 5 宿泊 / 6 文化厚生 /
7 教育 / 8 官公庁 / 9 運輸倉庫 / 10 工場）。convert-bldg.ts が位置で突き合わせる。
4番目の値 pk は公共施設詳細分類（public_facility.py。R4 Muse52）。
座標はゲーム内座標（x = 東、z = 南、メートル）。
"""
import argparse
import json
import math
import sys
import time
import urllib.parse
import urllib.request

from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import OverpassUnavailable, divisions_for, fetch_query, log_browser_test_url, log_sources  # noqa: E402
from progress import log, wrote  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from public_facility import kind_from_tags  # noqa: E402
BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

# building=* の値 → 用途クラス（yes・garage など種類が分からないものは除く）
BUILDING_USAGE = {
    "house": 1, "detached": 1, "residential": 1, "terrace": 1, "bungalow": 1, "semidetached_house": 1,
    "apartments": 2, "dormitory": 2,
    "commercial": 3, "retail": 3, "kiosk": 3, "supermarket": 3,
    "office": 4,
    "hotel": 5,
    "church": 6, "temple": 6, "shrine": 6, "chapel": 6, "mosque": 6,
    "school": 7, "university": 7, "kindergarten": 7, "college": 7,
    "government": 8, "public": 8, "civic": 8, "fire_station": 8,
    "police": 8, "townhall": 8, "library": 6, "sports_hall": 6, "hospital": 6,
    "warehouse": 9, "train_station": 9, "transportation": 9, "hangar": 9,
    "industrial": 10, "factory": 10, "manufacture": 10,
}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_area(s, w, n, e, depth=0, what=""):
    bbox = f"({s},{w},{n},{e})"
    query = (f'[out:json][timeout:120];(way["building"]{bbox};'
             f'way["amenity"~"^(school|hospital|fire_station|police|townhall|library|kindergarten|university|community_centre)$"]{bbox};);out center;')
    log_sources("建物種類", query)
    try:
        els = fetch_query(query, "shutoko-buildings-extract/1.0", label=f"建物種類{what}", base_wait=10)
    except OverpassUnavailable as err:
        raise SystemExit(str(err)) from err
    if els is not None:
        log(f"建物種類{what}: " + ("細分化した区画 " if depth else "区画 ") + f"({s:.3f},{w:.3f})-({n:.3f},{e:.3f}): {len(els)} 件")
        return els
    if depth >= 3:
        log_browser_test_url("建物種類", query)
        raise SystemExit("建物種類: Overpass API から取得できませんでした（試行＋細分化3段）。混雑している可能性があるので、時間をおいて再実行してください")
    log(f"建物種類{what}: 区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}) を4分割して再取得します")
    elements = []
    for i in range(2):
        for j in range(2):
            elements += fetch_area(s + (n - s) * i / 2, w + (e - w) * j / 2,
                                   s + (n - s) * (i + 1) / 2, w + (e - w) * (j + 1) / 2, depth + 1, what)
    return elements


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input", help="Overpass JSON（取得の代わり。関東PBFから作った入力JSONでもよい）")
    args = ap.parse_args()
    if args.input:
        # --input では Overpass へ一切アクセスしない（範囲拡大時のPBF入力経路）
        log(f"建物種類データを作ります → {args.output}（入力 {args.input}）")
        with open(args.input, encoding="utf-8") as f:
            elements = json.load(f).get("elements", [])
        log(f"建物種類: 入力 {len(elements)} 件を変換します")
    else:
        rows, cols = divisions_for(BBOX)
        rows, cols = max(4, rows), max(4, cols)
        log(f"建物種類データを作ります → {args.output}（Overpass から取得、{rows}×{cols}={rows * cols}区画）")
        lat0, lon0, lat1, lon1 = BBOX
        elements = []
        for i in range(rows):
            for j in range(cols):
                elements += fetch_area(lat0 + (lat1 - lat0) * i / rows, lon0 + (lon1 - lon0) * j / cols,
                                       lat0 + (lat1 - lat0) * (i + 1) / rows, lon0 + (lon1 - lon0) * (j + 1) / cols,
                                       what=f" {i * cols + j + 1}/{rows * cols}区画")
                log(f"建物種類: {i * cols + j + 1}/{rows * cols}区画完了（累計 {len(elements)} 件）")
    buildings = []
    seen = set()
    counts = {}
    for el in elements:
        if el["id"] in seen:
            continue
        seen.add(el["id"])
        tags = el.get("tags") or {}
        k = BUILDING_USAGE.get(tags.get("building", ""))
        if k is None:
            pk0 = kind_from_tags(tags)
            k = {1: 7, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 23: 7, 16: 6, 24: 6, 17: 6,
                 18: 6, 19: 6, 20: 6, 9: 8, 10: 8, 11: 8, 12: 8, 13: 8, 14: 8, 15: 8}.get(pk0)
        # way は center、node は lat/lon そのもの（--input の node 要素にも対応）
        center = el.get("center") or el
        if k is None or "lat" not in center or "lon" not in center:
            continue
        x, z = proj(center["lon"], center["lat"])
        pk = kind_from_tags(el.get("tags") or {})
        buildings.append([round(x, 1), round(z, 1), k, pk] if pk else [round(x, 1), round(z, 1), k])
        counts[k] = counts.get(k, 0) + 1
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump({"buildings": buildings}, f, separators=(",", ":"))
    wrote(args.output, f"建物 {len(buildings)} 件")
    print("用途別:", dict(sorted(counts.items())))


if __name__ == "__main__":
    main()
