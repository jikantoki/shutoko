#!/usr/bin/env python3
"""
OpenStreetMap の名前付き建物（building=* + name=*）を取り出して
building-names.json を作るスクリプト（標準ライブラリのみ、Overpass API 使用）。

使い方:
  python3 tools/osm/extract_building_names.py apps/client/public/data/buildings/building-names.json

建物の壁に建物名の看板を付けるためのデータ。看板の置き場所（どの壁の
どの高さか）は tools/plateau/building-signs.ts が PLATEAU の建物と
突き合わせて決める（buildings/signs.json）。

出力: { "buildings": [[x, z, k, "名前"], ...] }
  x, z はゲーム内座標（x = 東、z = 南、メートル、小数1桁）
  k は用途クラス（extract_building_types.py と同じ。
    0 不明 / 1 住宅 / 2 共同住宅 / 3 店舗 / 4 業務 / 5 宿泊 / 6 文化厚生 /
    7 教育 / 8 官公庁 / 9 運輸倉庫 / 10 工場）
名前はそのまま（前後の空白だけ落とす）。同じ建物が区画の境目で
重複しないよう、OSM の id で重複を除く。
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
import sys
import time
import urllib.parse
import urllib.request

from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from progress import log, wrote  # noqa: E402
BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

# building=* の値 → 用途クラス（extract_building_types.py と同じ対応）
BUILDING_USAGE = {
    "house": 1, "detached": 1, "residential": 1, "terrace": 1, "bungalow": 1, "semidetached_house": 1,
    "apartments": 2, "dormitory": 2,
    "commercial": 3, "retail": 3, "kiosk": 3, "supermarket": 3,
    "office": 4,
    "hotel": 5,
    "hospital": 6, "church": 6, "temple": 6, "shrine": 6, "chapel": 6, "mosque": 6,
    "school": 7, "university": 7, "kindergarten": 7, "college": 7,
    "government": 8, "public": 8, "civic": 8, "fire_station": 8,
    "warehouse": 9, "train_station": 9, "transportation": 9, "hangar": 9,
    "industrial": 10, "factory": 10, "manufacture": 10,
}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_area(s, w, n, e, depth=0, what=""):
    bbox = f"({s},{w},{n},{e})"
    query = (
        f'[out:json][timeout:120];'
        f'(way["building"]["name"]{bbox};node["building"]["name"]{bbox};);out center;'
    )
    for attempt in range(6):
        try:
            endpoint = ["https://maps.mail.ru/osm/tools/overpass/api/interpreter",
                        "https://overpass-api.de/api/interpreter",
                        "https://overpass.private.coffee/api/interpreter"][attempt % 3]
            req = urllib.request.Request(
                endpoint,
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers={"User-Agent": "shutoko-building-names-extract/1.0"},
            )
            with urllib.request.urlopen(req, timeout=180) as res:
                data = json.load(res)
            els = data.get("elements", [])
            log(f"建物名{what}: " + ("細分化した区画 " if depth else "区画 ") + f"({s:.3f},{w:.3f})-({n:.3f},{e:.3f}): {len(els)} 件")
            time.sleep(2)
            return els
        except Exception as err:
            host = endpoint.split("/")[2]
            if attempt + 1 < 6:
                wait = 5 * (attempt + 1)
                log(f"建物名{what}: Overpass 失敗（{attempt + 1}/6回目、{host}）: {err}。{wait}秒待って再試行します")
                time.sleep(wait)
            else:
                log(f"建物名{what}: Overpass 失敗（{attempt + 1}/6回目、{host}）: {err}")
    if depth >= 3:
        raise SystemExit("建物名: Overpass API から取得できませんでした（6回試行＋細分化3段）。混雑している可能性があるので、時間をおいて再実行してください")
    log(f"建物名{what}: 区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}) を4分割して再取得します")
    elements = []
    for i in range(2):
        for j in range(2):
            elements += fetch_area(s + (n - s) * i / 2, w + (e - w) * j / 2,
                                   s + (n - s) * (i + 1) / 2, w + (e - w) * (j + 1) / 2, depth + 1, what)
    return elements


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    args = ap.parse_args()
    log(f"建物名データを作ります → {args.output}（Overpass から取得、8×8=64区画、並行4）")
    lat0, lon0, lat1, lon1 = BBOX
    elements = []
    # 区画は細かく分ける（大きい区画は Overpass がタイムアウトしやすい）。
    # 1区画ずつだと時間がかかるので、少しだけ並行に取る
    cells = [
        (lat0 + (lat1 - lat0) * i / 8, lon0 + (lon1 - lon0) * j / 8,
         lat0 + (lat1 - lat0) * (i + 1) / 8, lon0 + (lon1 - lon0) * (j + 1) / 8)
        for i in range(8) for j in range(8)
    ]
    results = [None] * len(cells)
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = {
            pool.submit(fetch_area, *cell, what=f" {index + 1}/{len(cells)}区画"): index
            for index, cell in enumerate(cells)
        }
        done = 0
        for future in as_completed(futures):
            results[futures[future]] = future.result()
            done += 1
            log(f"建物名: {done}/{len(cells)}区画完了（累計 {sum(len(r) for r in results if r)} 件）")
    elements = [el for els in results for el in els]
    buildings = []
    seen = set()
    counts = {}
    for el in elements:
        key = (el.get("type"), el["id"])
        if key in seen:
            continue
        seen.add(key)
        tags = el.get("tags") or {}
        name = (tags.get("name") or "").strip()
        if not name:
            continue
        center = el.get("center") or el
        if "lat" not in center or "lon" not in center:
            continue
        k = BUILDING_USAGE.get(tags.get("building", ""), 0)
        x, z = proj(center["lon"], center["lat"])
        buildings.append([round(x, 1), round(z, 1), k, name])
        counts[k] = counts.get(k, 0) + 1
    with open(args.output, "w") as f:
        json.dump({"buildings": buildings}, f, ensure_ascii=False, separators=(",", ":"))
    wrote(args.output, f"名前付き建物 {len(buildings)} 件")
    print("用途別:", dict(sorted(counts.items())))


if __name__ == "__main__":
    main()
