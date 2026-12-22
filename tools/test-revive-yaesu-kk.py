#!/usr/bin/env python3
"""
八重洲線・KK線復活（tools/osm/revive_yaesu_kk.py）の合成データ検証。
使い方: python3 tools/test-revive-yaesu_kk.py
"""
import importlib.util
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "revive", Path(__file__).parent / "osm" / "revive_yaesu_kk.py")
revive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(revive)

fail = 0


def check(name, cond):
    global fail
    print(f"{'ok' if cond else 'NG'} {name}")
    if not cond:
        fail += 1


def way(oid, highway, nodes, coords, **tags):
    return {
        "type": "Feature",
        "geometry": {"type": "LineString", "coordinates": coords},
        "properties": {"highway": highway, "osm_id": oid, "node_ids": nodes, "part": 0, **tags},
    }


# 範囲内（銀座付近）の座標
A = [139.770, 35.680]
B = [139.772, 35.675]
C = [139.765, 35.668]
D = [139.760, 35.662]
E = [139.775, 35.685]

current = [
    # 都心環状線（現行の本線。古い形に置き換えない）
    way(1, "motorway", [10, 11], [E, A], name="首都高速都心環状線"),
    # KK線の残置断片（短い）
    way(2, "motorway", [20, 21], [B, [139.7715, 35.674]], name="東京高速道路KK線", ref="D8"),
    # 環二トンネル（一般道。消さない）
    way(3, "primary", [30, 31], [C, D], name="環状第二号線", tunnel="yes"),
    # 一般道
    way(4, "primary", [40, 41], [A, B], name="晴海通り"),
]
old = [
    # 都心環状線の古い形（同ID。置き換えない）
    way(1, "motorway", [10, 11], [E, A], name="首都高速都心環状線"),
    # KK線の全形（断片より十分長いので置き換える）
    way(2, "motorway", [20, 22, 23], [B, C, D], name="東京高速道路KK線", ref="D8"),
    # 八重洲線（現行に無い。追加する）
    way(5, "motorway", [11, 50, 20], [A, [139.771, 35.678], B],
        name="首都高速八重洲線", tunnel="yes", layer="-1"),
    # 八重洲線につながる無名ランプ（追加する）
    way(6, "motorway_link", [50, 60], [[139.771, 35.678], [139.769, 35.677]]),
    # 他の本線（名前あり。追加も展開もしない）
    way(7, "motorway", [60, 61], [[139.769, 35.677], E], name="首都高速1号羽田線"),
    # 範囲外の八重洲線（追加しない）
    way(8, "motorway", [70, 71], [[139.700, 35.680], [139.710, 35.680]], name="首都高速八重洲線"),
]

merged, stats = revive.merge_revived(current, old)
ids = [f["properties"]["osm_id"] for f in merged]
check("八重洲線を追加", 5 in ids)
check("接続ランプを追加", 6 in ids)
check("KK線は古い全形に置き換え（1本だけ）", ids.count(2) == 1 and stats["replaced_ids"] == 1)
kk = next(f for f in merged if f["properties"]["osm_id"] == 2)
check("置き換えたKK線は全形", len(kk["geometry"]["coordinates"]) == 3)
check("都心環状線は現行のまま1本", ids.count(1) == 1)
check("他の本線は追加しない", 7 not in ids)
check("範囲外は追加しない", 8 not in ids)
check("環二トンネルは消えない", 3 in ids and stats["ring_tunnel_before"] == stats["ring_tunnel_after"] == 1)
check("一般道はそのまま", 4 in ids)
check("種路線を数える", stats["seeds"] == 2)
check("追加は3本（八重洲・ランプ・KK全形）", stats["added"] == 3)

# 種路線が無ければ追加ゼロ（呼び出し側でエラーにする）
_, stats2 = revive.merge_revived(current, [old[0]])
check("種路線なしは追加ゼロ", stats2["seeds"] == 0 and stats2["added"] == 0)

if fail:
    print(f"{fail}件失敗")
    sys.exit(1)
print("全て合格")
