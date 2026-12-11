#!/usr/bin/env python3
"""
OpenStreetMap から学校・大学・幼稚園・図書館を取り出して facilities.json を
作るスクリプト（標準ライブラリのみ）。

使い方:
  python3 tools/osm/extract_facilities.py apps/client/public/data/facilities/facilities.json
  python3 tools/osm/extract_facilities.py <出力> --input overpass.json

カテゴリ（k）:
  0 学校（amenity=school） 1 大学（university） 2 幼稚園・保育園（kindergarten）
  3 専門学校等（college） 4 図書館（library） 5 郵便局（post_office）
  6 警察署（police） 7 交番・派出所（police で名前に交番・派出所を含む）
  8 役所（townhall） 9 消防署（fire_station） 10 病院（hospital）
  11 診療所・クリニック（clinic / doctors）
建物名データ（building-names.json）は校舎ごとの名前で用途も教育系で一括りのため、
施設単位の名前と場所はこのスクリプトで amenity から取る。
座標はゲーム内座標（x = 東、z = 南、メートル）。面の場合は中心点。
"""
import argparse
import json
import math
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402

BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))
CATEGORY = {"school": 0, "university": 1, "kindergarten": 2, "college": 3, "library": 4,
            "post_office": 5, "police": 6, "townhall": 8, "fire_station": 9,
            "hospital": 10, "clinic": 11, "doctors": 11}
LABELS = ["学校", "大学", "幼稚園・保育園", "専門学校等", "図書館", "郵便局",
          "警察署", "交番・派出所", "役所", "消防署", "病院", "診療所・クリニック"]


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    def query(bbox):
        parts = "".join(
            f'{t}["amenity"="{a}"]{bbox};' for a in CATEGORY for t in ("node", "way", "relation")
        )
        return f"[out:json][timeout:180];({parts});out center;"
    rows, cols = divisions_for(BBOX)
    return {"elements": fetch_elements(query, BBOX, "shutoko-facilities-extract/1.0", rows, cols)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input")
    args = ap.parse_args()
    data = json.load(open(args.input)) if args.input else fetch_overpass()
    facilities = []
    seen = set()
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        k = CATEGORY.get(tags.get("amenity", ""))
        if k is None:
            continue
        if el["type"] == "node":
            lon, lat = el["lon"], el["lat"]
        elif el.get("center"):
            lon, lat = el["center"]["lon"], el["center"]["lat"]
        else:
            continue
        x, z = proj(lon, lat)
        name = tags.get("name", "")
        if k == 6 and ("交番" in name or "派出所" in name):
            k = 7
        # 同じ施設の node と way が両方ある場合は名前と近さで重複を除く
        key = (k, name, round(x / 50), round(z / 50))
        if name and key in seen:
            continue
        seen.add(key)
        facilities.append({"x": round(x, 1), "z": round(z, 1), "k": k, "name": name})
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps({"facilities": facilities}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    counts = Counter(f["k"] for f in facilities)
    named = Counter(f["k"] for f in facilities if f["name"])
    for k, label in enumerate(LABELS):
        print(f"{label}: {counts[k]} 件（名前あり {named[k]}）", file=sys.stderr)
    print(f"合計 {len(facilities)} 件、{out} ({out.stat().st_size / 1024:.0f} KB)", file=sys.stderr)


if __name__ == "__main__":
    main()
