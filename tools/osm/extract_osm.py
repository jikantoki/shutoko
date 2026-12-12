#!/usr/bin/env python3
"""
OSM（.osm.pbf）から、指定範囲の道路と信号を取り出して GeoJSON に保存するスクリプト。

使い方:
  pip install osmium
  python3 tools/osm/extract_osm.py work/kanto-xxxx.osm.pbf work/osm/c1_area.geojson

ポイント:
  - 座標の管理と「highwayタグ付きだけを通す」絞り込みは C++ 側（pyosmium）に任せて高速化
  - Python では範囲（BBOX）の判定とGeoJSONへの書き出しだけを行う
"""
import json
import sys
import time

import osmium

# 取り出す範囲（南, 西, 北, 東）。C1 都心環状線の周辺。
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from progress import log, source_file, wrote  # noqa: E402
BBOX = _area_bbox("road")

# 取り出す道路の種類（車が走れる道はすべて）
HIGHWAYS = {
    "motorway", "motorway_link",      # 首都高・高速道路
    "trunk", "trunk_link",            # 主要国道
    "primary", "primary_link",        # 国道・主要都道
    "secondary", "secondary_link",    # 都道
    "tertiary", "tertiary_link",      # 区道などの幹線
    "unclassified", "residential",    # 区道・生活道路
    "living_street",                  # 生活道路（歩行者優先）
    "service",                        # 施設内・ビルの間の道
}

# service のうち、駐車場の中の通路や個人の敷地への入口は除く（数が多いわりに走れない）
SKIP_SERVICE = {"parking_aisle", "driveway", "drive-through", "emergency_access"}
# 車が入れない道
NO_ACCESS = {"no", "private"}

# 信号・一時停止など、点として残すもの
POINT_KINDS = {"traffic_signals", "stop", "motorway_junction"}

# 道路について残すタグ
KEEP_TAGS = {
    "highway", "name", "ref", "oneway", "lanes", "maxspeed", "layer",
    "bridge", "tunnel", "junction", "lanes:forward", "lanes:backward",
    "service", "width", "destination", "destination:ref",
}


def in_bbox(lat, lon):
    s, w, n, e = BBOX
    return s <= lat <= n and w <= lon <= e


def main():
    if len(sys.argv) < 3:
        raise SystemExit("使い方: python3 tools/osm/extract_osm.py <関東.osm.pbf> <出力.geojson>（npm run data:osm では引数を渡せないため、直接実行してください）")
    src, dst = sys.argv[1], sys.argv[2]
    t0 = time.time()
    log(f"OSM から道路を取り出します: {src} → {dst}（範囲 {BBOX}）")
    source_file(src, "Geofabrik の関東 .osm.pbf。外部URLからは取得しません")
    features = []
    fp = (osmium.FileProcessor(src)
          .with_locations()
          .with_filter(osmium.filter.KeyFilter("highway")))
    scanned = 0
    for obj in fp:
        scanned += 1
        if scanned % 500_000 == 0:
            log(f"道路の取り出し中: {scanned:,} 件走査、範囲内 {len(features):,} 件")
        if obj.is_node():
            kind = obj.tags.get("highway")
            if kind not in POINT_KINDS or not obj.location.valid():
                continue
            lat, lon = obj.location.lat, obj.location.lon
            if not in_bbox(lat, lon):
                continue
            props = {"kind": kind, "osm_id": obj.id}
            for k in ("name", "ref", "direction", "traffic_signals:direction"):
                if k in obj.tags:
                    props[k] = obj.tags[k]
            features.append({"type": "Feature",
                             "geometry": {"type": "Point", "coordinates": [round(lon, 7), round(lat, 7)]},
                             "properties": props})
        elif obj.is_way():
            hw = obj.tags.get("highway")
            if hw not in HIGHWAYS:
                continue
            if hw == "service" and obj.tags.get("service") in SKIP_SERVICE:
                continue
            if obj.tags.get("area") == "yes":
                continue
            if hw in ("service", "residential", "unclassified", "living_street") and (
                obj.tags.get("access") in NO_ACCESS or obj.tags.get("motor_vehicle") in NO_ACCESS
            ):
                continue
            # 範囲内に入っている部分だけを線にする。
            # 範囲の外にはみ出す最初の1点も残す（範囲の端で道が途切れて、行き止まりにならないように）
            pts = []
            for nd in obj.nodes:
                loc = nd.location
                if loc.valid():
                    pts.append((nd.ref, round(loc.lon, 7), round(loc.lat, 7), in_bbox(loc.lat, loc.lon)))
            segments, seg = [], []
            for i, p in enumerate(pts):
                if p[3]:
                    if not seg and i > 0:
                        seg.append(pts[i - 1])
                    seg.append(p)
                elif seg:
                    seg.append(p)
                    if len(seg) >= 2:
                        segments.append(seg)
                    seg = []
            if len(seg) >= 2:
                segments.append(seg)
            if not segments:
                continue
            props = {k: obj.tags[k] for k in KEEP_TAGS if k in obj.tags}
            props["osm_id"] = obj.id
            for i, s in enumerate(segments):
                features.append({"type": "Feature",
                                 "geometry": {"type": "LineString", "coordinates": [[x, y] for _, x, y, _ in s]},
                                 "properties": {**props, "node_ids": [n for n, _, _, _ in s], "part": i}})
        elif obj.is_relation():
            break  # 道路と点は読み終わった
    with open(dst, "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "bbox": BBOX, "features": features}, f, ensure_ascii=False)
    lines = sum(1 for f in features if f["geometry"]["type"] == "LineString")
    wrote(dst, f"道路 {lines} 本、点 {len(features) - lines} 個、走査 {scanned:,} 件")


if __name__ == "__main__":
    main()
