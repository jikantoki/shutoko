#!/usr/bin/env python3
"""
OpenStreetMap からガソリンスタンド・自動車ディーラー・整備工場を取り出して
auto.json を作るスクリプト（標準ライブラリのみ）。現行の店データには
入っていないため、新規取得する。

使い方:
  python3 tools/osm/extract_auto.py apps/client/public/data/facilities/auto.json
  python3 tools/osm/extract_auto.py <出力> --input overpass.json

出力は facilities.json と同じ形式（{"facilities": [{"x","z","k","name"}]}）。
カテゴリ（k）: 16 ガソリンスタンド（amenity=fuel） 17 自動車ディーラー（shop=car）
18 整備工場（shop=car_repair / car_parts）。座標はゲーム内座標。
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
from progress import log, wrote  # noqa: E402

BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))
LABELS = {16: "ガソリンスタンド", 17: "自動車ディーラー", 18: "整備工場"}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def category_of(tags):
    if tags.get("amenity") == "fuel":
        return 16
    if tags.get("shop") == "car":
        return 17
    if tags.get("shop") in ("car_repair", "car_parts"):
        return 18
    return None


def fetch_overpass():
    def query(bbox):
        return f"""[out:json][timeout:180];
(
  node["amenity"="fuel"]{bbox};
  way["amenity"="fuel"]{bbox};
  node["shop"~"^(car|car_repair|car_parts)$"]{bbox};
  way["shop"~"^(car|car_repair|car_parts)$"]{bbox};
);
out center;"""
    rows, cols = divisions_for(BBOX)
    return {"elements": fetch_elements(query, BBOX, "shutoko-auto-extract/1.0", rows, cols, label="ガソリンスタンド等")}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input", nargs="*")
    args = ap.parse_args()
    log(f"ガソリンスタンド・ディーラー・整備工場データを作ります → {args.output}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))
    if args.input:
        elements = []
        for path in args.input:
            d = json.load(open(path, encoding="utf-8"))
            if isinstance(d, dict) and "elements" in d:
                elements += d["elements"]
            elif isinstance(d, dict):
                for v in d.values():
                    if isinstance(v, list):
                        elements += v
        data = {"elements": elements}
    else:
        data = fetch_overpass()
    facilities = []
    seen = set()
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        k = category_of(tags)
        if k is None:
            continue
        if el["type"] == "node":
            lon, lat = el["lon"], el["lat"]
        elif el.get("center"):
            lon, lat = el["center"]["lon"], el["center"]["lat"]
        else:
            continue
        x, z = proj(lon, lat)
        name = tags.get("name") or tags.get("brand") or tags.get("operator") or ""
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
    for k, label in LABELS.items():
        print(f"{label}: {counts[k]} 件", file=sys.stderr)
    wrote(out, f"合計 {len(facilities)} 件")


if __name__ == "__main__":
    main()
