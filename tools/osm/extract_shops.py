#!/usr/bin/env python3
"""
OpenStreetMap から店の場所を取り出して shops.json を作るスクリプト（標準ライブラリのみ）。

使い方:
  python3 tools/osm/extract_shops.py apps/client/public/data/shops/shops.json
  python3 tools/osm/extract_shops.py <出力> --input overpass.json

カテゴリ（k）:
  0 コンビニ 1 スーパー・百貨店 2 飲食（レストラン・カフェ・居酒屋など）
  3 小売（その他） 4 薬局・ドラッグストア 5 銀行・郵便局
  6 ゲームセンター（leisure=amusement_arcade）
  7 パチンコ・スロット（leisure=adult_gaming_centre / amenity=gambling。宝くじ売り場は除く）
業種看板の精度を上げるため、shop / amenity の値（t）と cuisine タグ（c）も
保存する（ある場合だけ）。現行の shops.json には入っていないので、効かせるには
再生成が必要。再生成すると店の並びが変わるため、fronts.json（店先の壁位置、
shops.json と同じ順番）も合わせて作り直すこと。
座標はゲーム内座標（x = 東、z = 南、メートル）。変換式は geo.ts と同じ。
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
from progress import log, wrote  # noqa: E402
BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

FOOD = {"restaurant", "cafe", "fast_food", "bar", "pub", "izakaya", "bakery", "confectionery", "ice_cream", "food_court"}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def category_of(tags):
    shop = tags.get("shop", "")
    amenity = tags.get("amenity", "")
    if shop == "convenience":
        return 0
    if shop in ("supermarket", "department_store", "mall", "wholesale"):
        return 1
    if amenity in FOOD or shop in FOOD:
        return 2
    if shop in ("chemist", "pharmacy", "drugstore") or amenity == "pharmacy":
        return 4
    if amenity in ("bank", "post_office"):
        return 5
    if tags.get("leisure") == "amusement_arcade":
        return 6
    if tags.get("leisure") == "adult_gaming_centre":
        return 7
    if amenity == "gambling" and tags.get("gambling") != "lottery" and "宝くじ" not in tags.get("name", ""):
        return 7
    if shop:
        return 3
    return None


ENDPOINTS = ["https://maps.mail.ru/osm/tools/overpass/api/interpreter",
             "https://overpass-api.de/api/interpreter",
             "https://overpass.private.coffee/api/interpreter"]


def fetch_query(query, what=""):
    for attempt in range(6):
        endpoint = ENDPOINTS[attempt % 3]
        try:
            req = urllib.request.Request(
                endpoint,
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers={"User-Agent": "shutoko-shops-extract/1.0"},
            )
            with urllib.request.urlopen(req, timeout=180) as res:
                data = json.load(res)
            time.sleep(2)
            return data.get("elements", [])
        except Exception as err:
            host = endpoint.split("/")[2]
            if attempt + 1 < 6:
                wait = 10 * (attempt + 1)
                log(f"店{what}: Overpass 失敗（{attempt + 1}/6回目、{host}）: {err}。{wait}秒待って再試行します")
                time.sleep(wait)
            else:
                log(f"店{what}: Overpass 失敗（{attempt + 1}/6回目、{host}）: {err}")
    return None


def fetch_area(s, w, n, e, depth=0, what=""):
    bbox = f"({s},{w},{n},{e})"
    # shop と amenity を分けると軽い（まとめたクエリは失敗しやすい）
    queries = [
        f'[out:json][timeout:120];(node["shop"]{bbox};way["shop"]{bbox};);out center;',
        # 正規表現クエリを受け付けないミラーがあるので、値を並べる
        '[out:json][timeout:120];(' + ''.join(
            f'{t}["leisure"="{a}"]{bbox};'
            for a in ('amusement_arcade', 'adult_gaming_centre')
            for t in ('node', 'way', 'relation')
        ) + ');out center;',
        '[out:json][timeout:120];(' + ''.join(
            f'{t}["amenity"="{a}"]{bbox};'
            for a in ('restaurant', 'cafe', 'fast_food', 'bar', 'pub', 'bank', 'post_office', 'pharmacy', 'gambling')
            for t in ('node', 'way')
        ) + ');out center;',
    ]
    elements = []
    for query in queries:
        els = fetch_query(query, what)
        if els is None:
            break
        elements += els
    else:
        if depth:
            log(f"店{what}: 細分化した区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}): {len(elements)} 件")
        return elements
    if depth >= 3:
        raise SystemExit("店: Overpass API から取得できませんでした（6回試行＋細分化3段）。混雑している可能性があるので、時間をおいて再実行してください")
    log(f"店{what}: 区画 ({s:.3f},{w:.3f})-({n:.3f},{e:.3f}) を4分割して再取得します")
    elements = []
    for i in range(2):
        for j in range(2):
            elements += fetch_area(
                s + (n - s) * i / 2, w + (e - w) * j / 2,
                s + (n - s) * (i + 1) / 2, w + (e - w) * (j + 1) / 2, depth + 1, what,
            )
    return elements


def fetch_overpass():
    lat0, lon0, lat1, lon1 = BBOX
    elements = []
    log("店: Overpass 取得開始（4×4=16区画、区画ごとに shop / leisure / amenity の3クエリ）")
    for i in range(4):
        for j in range(4):
            elements += fetch_area(
                lat0 + (lat1 - lat0) * i / 4, lon0 + (lon1 - lon0) * j / 4,
                lat0 + (lat1 - lat0) * (i + 1) / 4, lon0 + (lon1 - lon0) * (j + 1) / 4,
                what=f" {i * 4 + j + 1}/16区画",
            )
            log(f"店: {i * 4 + j + 1}/16区画完了（累計 {len(elements)} 件）")
    return {"elements": elements}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input")
    args = ap.parse_args()
    log(f"店データを作ります → {args.output}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))
    data = json.load(open(args.input)) if args.input else fetch_overpass()
    shops = []
    seen = set()
    counts = {}
    for el in data.get("elements", []):
        key = (el["type"], el["id"])
        if key in seen:
            continue
        seen.add(key)
        tags = el.get("tags", {})
        k = category_of(tags)
        if k is None:
            continue
        center = el.get("center") or el
        if "lat" not in center or "lon" not in center:
            continue
        x, z = proj(center["lon"], center["lat"])
        shop = {"x": round(x, 1), "z": round(z, 1), "k": k, "name": (tags.get("name") or "")[:24]}
        kind = tags.get("shop") or tags.get("amenity") or tags.get("leisure")
        if kind:
            shop["t"] = kind
        if tags.get("cuisine"):
            shop["c"] = tags["cuisine"][:40]
        shops.append(shop)
        counts[k] = counts.get(k, 0) + 1
    with open(args.output, "w") as f:
        json.dump({"shops": shops}, f, ensure_ascii=False, separators=(",", ":"))
    wrote(args.output, f"店 {len(shops)} 件")
    print("カテゴリ別:", dict(sorted(counts.items())))


if __name__ == "__main__":
    main()
