#!/usr/bin/env python3
"""
鉄道抽出（tools/osm/extract_rail.py）の合成データ検証。
私鉄・メトロ（railway=subway）の地上・高架・地下区間が出て、地下区間は深さ推定と
トンネルフラグ付きで地表に出ない高さになることを確かめる。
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
    # JR等の地下区間（地下として出る）
    way(7, 35.650, railway="rail", tunnel="yes"),
]

s, w, n, e = rail.BBOX
x0, z_south = rail.proj(w, s)
x1, z_north = rail.proj(e, n)
segs = rail.collect(elements, (x0, z_north, x1, z_south))
rail.assign_heights(segs)

check("地上・高架・地下の7区間すべて残る", len(segs) == 7)
by_lat = sorted(segs, key=lambda seg: seg["pts"][0][1])  # 北（z小）から
check("メトロ高架は高さ7m以上で橋フラグ付き",
      by_lat[0]["target"] >= 7 and by_lat[0]["flags"] & rail.F_BRIDGE)
check("メトロ地上は高さ0で軌間1435を保持",
      by_lat[1]["target"] == 0 and by_lat[1]["gauge"] == 1435)
check("メトロは鉄道（k=0）として出す",
      by_lat[0]["kind"] == 0 and by_lat[1]["kind"] == 0)
check("私鉄地上は架線フラグ付きで残る",
      bool(by_lat[5]["flags"] & rail.F_ELECTRIFIED))
# 地下4区間（tunnel+layer-1 / location=underground / layer-2 / JR tunnel）
under = [by_lat[i] for i in (2, 3, 4, 6)]
check("地下区間は全てトンネルフラグ付き",
      all(seg["flags"] & rail.F_TUNNEL for seg in under))
check("地上・高架区間にトンネルフラグは付かない",
      not any(by_lat[i]["flags"] & rail.F_TUNNEL for i in (0, 1, 5)))
check("地下1層（layer-1・指定なし）は深さ-12m",
      by_lat[2]["target"] == -12 and by_lat[3]["target"] == -12 and by_lat[6]["target"] == -12)
check("地下2層（layer-2）は深さ-20m", by_lat[4]["target"] == -20)
check("地下区間の高さは全点で天井（+4.8m）が地表に出ない深さ",
      all(max(seg["heights"]) + 4.8 < 0 for seg in under))

# 坑口: 地上区間と地下区間が端点でつながる場合は勾配でなめらかに下りる
portal = [
    {"type": "way", "id": 11, "tags": {"railway": "subway", "gauge": "1067"},
     "geometry": [{"lon": 139.740, "lat": 35.640}, {"lon": 139.750, "lat": 35.640}]},
    {"type": "way", "id": 12, "tags": {"railway": "subway", "tunnel": "yes", "layer": "-1"},
     "geometry": [{"lon": 139.750, "lat": 35.640}, {"lon": 139.770, "lat": 35.640}]},
]
psegs = rail.collect(portal, (x0, z_north, x1, z_south))
rail.assign_heights(psegs)
tun = [seg for seg in psegs if seg["flags"] & rail.F_TUNNEL][0]
check("坑口では地下区間が地上の高さから勾配で下りて深さ-12mに届く",
      tun["heights"][0] == 0 and min(tun["heights"]) == -12
      and all(b <= a + 1e-9 for a, b in zip(tun["heights"], tun["heights"][1:])))

sys.exit(1 if fail else 0)
