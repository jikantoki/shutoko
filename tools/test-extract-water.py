#!/usr/bin/env python3
"""
extract_water.py の面の取り出し検証（shapely が必要）。
使い方: python3 tools/test-extract-water.py

2026-12-23 一都三県生成で、北千葉など陸地約2,100km²が海になった事故の再発防止。
原因は、線・点を含む GeometryCollection になった水面全体を polygonize に通し、
水面の輪郭に囲まれた陸地の面まで水面として作り直したこと。
"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "osm"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from shapely.geometry import GeometryCollection, LineString, Point, Polygon  # noqa: E402
from shapely.ops import unary_union  # noqa: E402

import extract_water as ew  # noqa: E402

fail = 0


def check(name, cond):
    global fail
    print(f"{'ok' if cond else 'NG'} {name}")
    if not cond:
        fail += 1


# 海（下半分）と川（縦の帯）で囲まれた陸地（右上）が、水面に混ざらないこと
sea = Polygon([(0, 50), (100, 50), (100, 100), (0, 100)])
river = Polygon([(45, 0), (55, 0), (55, 50), (45, 50)])
land_point = Point(75, 25)
# 線・点が混ざると GeometryCollection になる（範囲の枠に触れた水域などで起きる）
water = unary_union([sea, river, LineString([(0, 0), (100, 0)]), Point(10, 10)])
check("前提: 水面が GeometryCollection になる", water.geom_type == "GeometryCollection")

parts = ew.polygonal_parts(water)
check("面だけを取り出せる", len(parts) == 1 and abs(parts[0].area - 5500) < 1e-6)
check("囲まれた陸地は水面に入らない", not any(p.contains(land_point) for p in parts))
check("海の点は水面に入る", any(p.contains(Point(75, 75)) for p in parts))

# as_polygons も GeometryCollection の中の面を polygonize し直さないこと
parts2 = ew.as_polygons([water])
check("as_polygons でも陸地が混ざらない", not any(p.contains(land_point) for p in parts2))

# 閉じた線（リレーションの外形など）は従来どおり面になること
ring = LineString([(0, 0), (10, 0), (10, 10), (0, 10), (0, 0)])
parts3 = ew.as_polygons([ring])
check("閉じた線は面になる", len(parts3) == 1 and abs(parts3[0].area - 100) < 1e-6)

# 複数 way のつなぎ合わせで閉じる外形（湖のリレーション）は面になること
seg1 = LineString([(0, 0), (10, 0), (10, 10)])
seg2 = LineString([(10, 10), (0, 10), (0, 0)])
parts5 = ew.as_polygons([seg1, seg2])
check("複数wayの外形は面になる", len(parts5) == 1 and abs(parts5[0].area - 100) < 1e-6)

# 穴のある面は穴を保つこと
with_hole = Polygon(
    [(0, 0), (100, 0), (100, 100), (0, 100)],
    [[(40, 40), (60, 40), (60, 60), (40, 60)]],
)
parts4 = ew.polygonal_parts(GeometryCollection([with_hole, Point(1, 1)]))
check("穴（島）が保たれる", len(parts4) == 1 and not parts4[0].contains(Point(50, 50)))

if fail:
    print(f"{fail}件失敗")
    sys.exit(1)
print("全て合格")
