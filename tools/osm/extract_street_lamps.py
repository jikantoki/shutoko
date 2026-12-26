#!/usr/bin/env python3
"""
OpenStreetMap の街灯（highway=street_lamp）の実位置を取り出して
street-lamps.json を作るスクリプト（標準ライブラリのみ。P6）。

使い方:
  python3 tools/osm/extract_street_lamps.py apps/client/public/data/facilities/street-lamps.json
  python3 tools/osm/extract_street_lamps.py <出力> --input overpass.json ...
  （続けて 1km タイルへ切り分ける: python3 tools/osm/tile_points.py <出力>）
  まとめては npm run data:street-lamps

出力は {"lamps": [[x, z], ...]} のコンパクトな配列（0.1m 精度、名前・高さは
持たない。描画側は実位置に柱・アーム・灯具を立て、近くの等間隔街灯を
抑制する。データが無い所は従来の等間隔配置のまま）。
座標はゲーム内座標（x = 東、z = 南、メートル）。

23区時点の実測は 5,256 件（docs/world.md の見送り一覧）。1 件約 16 バイトで
全域 JSON でも約 85KB、一都三県で数万件でも 1MB 未満の見込み。
クライアントは street-lamps-tiles/ の近傍タイルだけ読むため、
実際に読むのは数KB程度。低画質では読まない（dataGating.ts）。
"""
import argparse
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402

BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))
# 同じ場所の二重登録を 1 本にまとめる距離（描画側 streetLamps.ts と同じ 3m）
DEDUPE_M = 3.0


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    rows, cols = divisions_for(BBOX)
    log("街灯: highway=street_lamp を取得します")
    elements = fetch_elements(
        lambda bbox: f'[out:json][timeout:180];node["highway"="street_lamp"]{bbox};out;',
        BBOX, "shutoko-street-lamps-extract/1.0", rows, cols, label="街灯",
    )
    return {"elements": elements}


def lamps_from_elements(elements):
    """Overpass の elements から [[x, z], ...] を作る（重複・二重登録を除く）"""
    lamps = []
    seen_ids = set()
    seen_cells = {}
    for el in elements:
        if el.get("type") != "node":
            continue
        if (el["type"], el["id"]) in seen_ids:
            continue
        seen_ids.add((el["type"], el["id"]))
        if el.get("tags", {}).get("highway") != "street_lamp":
            continue
        if "lon" not in el or "lat" not in el:
            continue
        x, z = proj(el["lon"], el["lat"])
        # 3m 以内に既にあるものは二重登録として落とす（格子で近傍だけ見る）
        gx, gz = math.floor(x / DEDUPE_M), math.floor(z / DEDUPE_M)
        dup = False
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                for qx, qz in seen_cells.get((gx + i, gz + j), ()):
                    if math.hypot(qx - x, qz - z) < DEDUPE_M:
                        dup = True
        if dup:
            continue
        seen_cells.setdefault((gx, gz), []).append((x, z))
        lamps.append([round(x, 1), round(z, 1)])
    return lamps


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input", nargs="*")
    args = ap.parse_args()
    log(f"街灯データを作ります → {args.output}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))
    if args.input:
        elements = []
        for path in args.input:
            data = json.load(open(path, encoding="utf-8"))
            if isinstance(data, dict) and "elements" in data:
                elements += data["elements"]
        data = {"elements": elements}
    else:
        data = fetch_overpass()
    lamps = lamps_from_elements(data.get("elements", []))
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"lamps": lamps}, separators=(",", ":")), encoding="utf-8")
    wrote(out, f"街灯 {len(lamps)} 件")


if __name__ == "__main__":
    main()
