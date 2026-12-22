#!/usr/bin/env python3
"""
鉄道抽出（tools/osm/extract_rail.py）の合成データ検証。
私鉄・メトロ（railway=subway）の地上・高架区間が出て、地下区間だけ落ちることを確かめる。
使い方: python3 tools/test-extract-rail.py
"""
import importlib.util
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "extract_rail", Path(__file__).parent / "osm" / "extract_rail.py")
rail = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rail)

fail = 0


def check(name, cond):
    global fail
    print(f"{'ok' if cond else 'NG'} {name}")
    if not cond:
        fail += 1


def way(oid, lat, **tags):
    # 東西に約900mの直線（範囲内）
    return {
        "type": "way",
        "id": oid,
        "tags": tags,
        "geometry": [
            {"lon": 139.760, "lat": lat},
            {"lon": 139.770, "lat": lat},
        ],
    }


elements = [
    # メトロ高架（東西線・日比谷線の高架のような形）
    way(1, 35.680, railway="subway", bridge="yes", layer="1", gauge="1067"),
    # メトロ地上（銀座線・丸ノ内線の地上区間のような形。tunnel なし）
    way(2, 35.675, railway="subway", gauge="1435"),
    # メトロ地下（tunnel）
    way(3, 35.670, railway="subway", tunnel="yes", layer="-1"),
    # メトロ地下（location=underground のみ）
    way(4, 35.665, railway="subway", location="underground"),
    # メトロ地下（layer が負のみ）
    way(5, 35.660, railway="subway", layer="-2"),
    # 私鉄地上（従来どおり出る）
    way(6, 35.655, railway="rail", gauge="1067", electrified="contact_line"),
    # JR等の地下区間（従来どおり落ちる）
    way(7, 35.650, railway="rail", tunnel="yes"),
]

s, w, n, e = rail.BBOX
x0, z_south = rail.proj(w, s)
x1, z_north = rail.proj(e, n)
segs = rail.collect(elements, (x0, z_north, x1, z_south))
rail.assign_heights(segs)

check("地上・高架の3区間だけ残る（地下4区間は落ちる）", len(segs) == 3)
by_lat = sorted(segs, key=lambda seg: seg["pts"][0][1])  # 北（z小）から
check("メトロ高架は高さ7m以上で橋フラグ付き",
      by_lat[0]["target"] >= 7 and by_lat[0]["flags"] & rail.F_BRIDGE)
check("メトロ地上は高さ0で軌間1435を保持",
      by_lat[1]["target"] == 0 and by_lat[1]["gauge"] == 1435)
check("メトロは鉄道（k=0）として出す",
      by_lat[0]["kind"] == 0 and by_lat[1]["kind"] == 0)
check("私鉄地上は架線フラグ付きで残る",
      bool(by_lat[2]["flags"] & rail.F_ELECTRIFIED))

sys.exit(1 if fail else 0)
