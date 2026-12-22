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

# --- 橋渡し（行き止まり端点から旧本線をたどって現行本線へつなぐ） ---
# 現行の都心環状線（北行き。廃止後に描き直され、旧接続ノードは消えている）
cur_c1 = [way(100, "motorway", [1000, 1001, 1002],
              [[139.7720, 35.6740], [139.7720, 35.6750], [139.7720, 35.6760]],
              name="首都高速都心環状線", ref="C1", oneway="yes")]
# KK線東行き。終点ノード2001は現行に無く、旧データでは都心環状線へ続く
kk = way(200, "motorway", [2000, 2001],
         [[139.7700, 35.6740], [139.7710, 35.6740]],
         name="東京高速道路KK線", ref="D8", oneway="yes", lanes="2", layer="2")
old_c1 = [
    way(201, "motorway", [2001, 2002, 2003],
        [[139.7710, 35.6740], [139.7716, 35.6746], [139.77190, 35.67495]],
        name="首都高速都心環状線", ref="C1", oneway="yes", lanes="2", layer="2"),
    way(202, "motorway", [2003, 2004],
        [[139.77190, 35.67495], [139.77198, 35.6760]],
        name="首都高速都心環状線", ref="C1", oneway="yes"),
]
merged3, stats3 = revive.merge_revived(cur_c1, [kk] + old_c1)
bridges3 = [f for f in merged3 if f["properties"]["osm_id"] < 0]
check("KK線終点を橋渡しする", stats3["bridges"] == 1 and len(bridges3) == 1)
check("橋渡しは旧線形をたどって現行本線ノードへ合流",
      bridges3 and bridges3[0]["properties"]["node_ids"] == [2001, 2002, 2003, 1001])
check("橋渡しは合成ランプ（motorway_link・一方通行・名前は旧本線）",
      bridges3 and bridges3[0]["properties"]["highway"] == "motorway_link"
      and bridges3[0]["properties"]["oneway"] == "yes"
      and bridges3[0]["properties"]["name"] == "首都高速都心環状線")
check("旧本線そのものは追加しない（二重路面にしない）",
      all(f["properties"]["osm_id"] not in (201, 202) for f in merged3))
check("橋渡しできなかった端点は残らない", stats3["unbridged"] == [])

# 一般道へ出る出口ランプの端点は橋渡ししない
exit_ramp = way(301, "motorway_link", [2000, 3001],
                [[139.7700, 35.6740], [139.7700, 35.6730]], oneway="yes")
merged4, stats4 = revive.merge_revived(cur_c1, [kk, exit_ramp] + old_c1)
check("出口ランプ端点は橋渡ししない",
      stats4["bridges"] == 1 and stats4["unbridged"] == []
      and all(3001 not in f["properties"]["node_ids"]
              for f in merged4 if f["properties"]["osm_id"] < 0))

# 入口側（種路線の始点が行き止まり）も上流の旧本線をたどって橋渡しする
cur_c1_east = [way(110, "motorway", [1099, 1100, 1101],
                   [[139.7594, 35.6800], [139.7604, 35.6800], [139.7614, 35.6800]],
                   name="首都高速都心環状線", ref="C1", oneway="yes")]
yaesu = way(210, "motorway", [2102, 2103],
            [[139.7620, 35.6800], [139.7630, 35.6800]],
            name="首都高速八重洲線", ref="Y", oneway="yes")
old_c1_up = way(211, "motorway", [2100, 2101, 2102],
                [[139.7605, 35.68005], [139.7618, 35.6800], [139.7620, 35.6800]],
                name="首都高速都心環状線", ref="C1", oneway="yes")
merged5, stats5 = revive.merge_revived(cur_c1_east, [yaesu, old_c1_up])
bridges5 = [f for f in merged5 if f["properties"]["osm_id"] < 0]
check("入口側の行き止まりも橋渡しする（交通方向の順）",
      stats5["bridges"] == 1 and bridges5
      and bridges5[0]["properties"]["node_ids"] == [1100, 2100, 2101, 2102])

# 対向車線（南行き）へは誤接続しない
cur_c1_south = [way(120, "motorway", [1200, 1202, 1201],
                    [[139.7720, 35.6760], [139.7720, 35.6750], [139.7720, 35.6740]],
                    name="首都高速都心環状線", ref="C1", oneway="yes")]
_, stats6 = revive.merge_revived(cur_c1_south, [kk] + old_c1)
check("対向車線へは橋渡しせず報告する",
      stats6["bridges"] == 0 and len(stats6["unbridged"]) == 1)

# 上限（1000m）を超えて旧線形をたどらないと現行へ届かない所は触らない
old_c1_far = way(220, "motorway", [2001, 2201, 2202],
                 [[139.7710, 35.6740], [139.7710, 35.6850], [139.7720, 35.6850]],
                 name="首都高速都心環状線", ref="C1", oneway="yes")
cur_c1_far = [way(130, "motorway", [1300, 1301],
                  [[139.7720, 35.6840], [139.7720, 35.6860]],
                  name="首都高速都心環状線", ref="C1", oneway="yes")]
_, stats7 = revive.merge_revived(cur_c1_far, [kk, old_c1_far])
check("上限を超える橋渡しはしない",
      stats7["bridges"] == 0 and len(stats7["unbridged"]) == 1)

if fail:
    print(f"{fail}件失敗")
    sys.exit(1)
print("全て合格")
