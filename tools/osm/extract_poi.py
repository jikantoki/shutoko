#!/usr/bin/env python3
"""
OpenStreetMap から小物 POI（ポスト・ベンチ・自販機・バス停など）を取り出して
poi.json を作るスクリプト（標準ライブラリのみ）。

使い方:
  python3 tools/osm/extract_poi.py apps/client/public/data/facilities/poi.json
  python3 tools/osm/extract_poi.py <出力> --input overpass.json ...

出力は {"poi": [[x, z, k], ...]} のコンパクトな配列（名前は持たない。
小物は名前より場所と種類が大事で、名前を持つと容量が数倍になるため）。
描画は apps/client/src/game/world/PoiProps.ts が種類ごとの
InstancedMesh をタイル単位で出し入れする。

カテゴリ（k）:
  0 郵便ポスト（amenity=post_box） 1 ベンチ（bench） 2 自販機（vending_machine）
  3 水飲み場（drinking_water） 4 駐輪場（bicycle_parking）
  5 シェアサイクル（bicycle_rental） 6 ATM 7 ゴミ箱（waste_basket）
  8 時計（clock） 9 噴水（fountain） 10 タクシー乗り場（taxi）
  11 充電スタンド（charging_station） 12 リサイクル（recycling）
  13 公衆電話（telephone） 14 あずまや・シェルター（shelter）
  15 宅配ロッカー（parcel_locker） 16 コインロッカー（luggage_locker）
  17 バイク駐車場（motorcycle_parking） 18 駐車場入口（parking_entrance）
  19 バス停（highway=bus_stop） 20 AED（emergency=defibrillator）
  21 消火栓（emergency=fire_hydrant） 22 公衆トイレ入口（amenity=toilets は施設看板側）

見送り（件数が膨大で負荷・散らかりに見合わない）:
  街灯（highway=street_lamp）・電柱（power=pole）・樹木（natural=tree）・
  ボラード/柵/壁（barrier=*）・横断歩道/信号の点（highway=crossing 等。
  信号は道路ネットワーク側で既に使っている）・案内板（tourism=information）。
  件数は README の OSM 取り込み節に実測を残す。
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
from progress import log, wrote  # noqa: E402

BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

CATEGORY = {}
def _add(k, key, values):
    for v in values:
        CATEGORY[(key, v)] = k

_add(0, "amenity", ["post_box"])
_add(1, "amenity", ["bench"])
_add(1, "leisure", ["picnic_table"])
_add(2, "amenity", ["vending_machine"])
_add(3, "amenity", ["drinking_water", "water_point"])
_add(4, "amenity", ["bicycle_parking"])
_add(5, "amenity", ["bicycle_rental"])
_add(6, "amenity", ["atm"])
_add(7, "amenity", ["waste_basket"])
_add(8, "amenity", ["clock"])
_add(9, "amenity", ["fountain"])
_add(10, "amenity", ["taxi"])
_add(11, "amenity", ["charging_station"])
_add(12, "amenity", ["recycling"])
_add(13, "amenity", ["telephone"])
_add(14, "amenity", ["shelter"])
_add(15, "amenity", ["parcel_locker"])
_add(16, "amenity", ["luggage_locker"])
_add(17, "amenity", ["motorcycle_parking"])
_add(18, "amenity", ["parking_entrance"])
_add(19, "highway", ["bus_stop"])
_add(20, "emergency", ["defibrillator"])
_add(21, "emergency", ["fire_hydrant"])
_add(22, "highway", ["elevator"])
_add(23, "highway", ["traffic_mirror"])
_add(24, "highway", ["speed_camera"])
_add(25, "railway", ["tram_stop"])
_add(26, "man_made", ["flagpole"])
_add(27, "man_made", ["water_tap"])
_add(28, "emergency", ["phone"])

LABELS = ["郵便ポスト", "ベンチ", "自販機", "水飲み場", "駐輪場", "シェアサイクル",
          "ATM", "ゴミ箱", "時計", "噴水", "タクシー乗り場", "充電スタンド",
          "リサイクル", "公衆電話", "シェルター", "宅配ロッカー", "コインロッカー",
          "バイク駐車場", "駐車場入口", "バス停", "AED", "消火栓",
          "エレベーター", "カーブミラー", "速度取締カメラ", "都電停留場",
          "旗竿", "水栓", "非常電話"]


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    by_key = {}
    for key, v in CATEGORY:
        by_key.setdefault(key, []).append(v)
    rows, cols = divisions_for(BBOX)
    elements = []
    log(f"小物POI: キー {len(by_key)} 種類を順に取得します（{', '.join(by_key)}）")
    for index, (key, values) in enumerate(by_key.items(), 1):
        def query(bbox, key=key, values=values):
            parts = "".join(
                f'{t}["{key}"="{v}"]{bbox};' for v in values for t in ("node", "way", "relation")
            )
            return f"[out:json][timeout:180];({parts});out center;"
        elements += fetch_elements(query, BBOX, "shutoko-poi-extract/1.0", rows, cols, label=f"小物POI {index}/{len(by_key)} {key}")
    return {"elements": elements}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input", nargs="*")
    args = ap.parse_args()
    log(f"小物POIデータを作ります → {args.output}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))
    if args.input:
        elements = []
        for path in args.input:
            data = json.load(open(path, encoding="utf-8"))
            if isinstance(data, dict) and "elements" in data:
                elements += data["elements"]
            elif isinstance(data, dict):
                for v in data.values():
                    if isinstance(v, list):
                        elements += v
        data = {"elements": elements}
    else:
        data = fetch_overpass()
    poi = []
    seen_ids = set()
    seen_pos = set()
    for el in data.get("elements", []):
        if (el["type"], el["id"]) in seen_ids:
            continue
        seen_ids.add((el["type"], el["id"]))
        tags = el.get("tags", {})
        k = None
        for key in ("amenity", "leisure", "highway", "emergency", "railway", "man_made"):
            v = tags.get(key)
            if v and (key, v) in CATEGORY:
                k = CATEGORY[(key, v)]
                break
        if k is None:
            continue
        if el["type"] == "node":
            lon, lat = el["lon"], el["lat"]
        elif el.get("center"):
            lon, lat = el["center"]["lon"], el["center"]["lat"]
        else:
            continue
        x, z = proj(lon, lat)
        # 同じ場所に重なった同種は1つに（node と way の二重登録対策）
        pos = (k, round(x / 3), round(z / 3))
        if pos in seen_pos:
            continue
        seen_pos.add(pos)
        poi.append([round(x, 1), round(z, 1), k])
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"poi": poi}, separators=(",", ":")), encoding="utf-8")
    counts = Counter(p[2] for p in poi)
    for k, label in enumerate(LABELS):
        if counts[k]:
            print(f"{k} {label}: {counts[k]} 件", file=sys.stderr)
    wrote(out, f"合計 {len(poi)} 件")


if __name__ == "__main__":
    main()
