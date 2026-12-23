#!/usr/bin/env python3
"""OSM 建物補完（extract_osm_buildings.py）の合成データ検証。

使い方: python3 tools/test-extract-osm-buildings.py
"""
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "osm"))
import extract_osm_buildings as ex  # noqa: E402

fail = 0


def check(name, cond):
    global fail
    print(f"{'ok' if cond else 'NG'} {name}")
    if not cond:
        fail += 1


# 高さタグの読み取り
check("height 数値", ex.parse_measure("12.5") == 12.5)
check("height m付き", ex.parse_measure("12 m") == 12)
check("height ft換算", abs(ex.parse_measure("40 ft") - 12.192) < 1e-9)
check("height 複数は最大", ex.parse_measure("9;15") == 15)
check("height 読めない", ex.parse_measure("高い") is None)
check("levels 小数", ex.parse_levels("3.5") == 3.5)

# 高さの優先順位: height > levels > 推定
h, basis = ex.building_height(
    {"building": "apartments", "height": "30", "building:levels": "5"},
    2, 400, "w1")
check("heightタグ優先", (h, basis) == (30.0, "height"))
h, basis = ex.building_height(
    {"building": "apartments", "height": "30", "min_height": "6"}, 2, 400, "w1")
check("min_heightを引く", h == 24.0 and basis == "height")
h, basis = ex.building_height(
    {"building": "apartments", "building:levels": "5"}, 2, 400, "w1")
check("levels×階高", h == 15.0 and basis == "levels")
h, basis = ex.building_height({"building": "house"}, 1, 80, "w1")
check("推定は±10%内", basis == "estimate" and 5.85 <= h <= 7.15)
h2, _ = ex.building_height({"building": "house"}, 1, 80, "w1")
check("推定は再現性あり", h == h2)

# 用途と推定高さ
check("用途: apartments", ex.usage_class({"building": "apartments"}) == 2)
check("用途: shopタグ", ex.usage_class({"building": "yes", "shop": "bakery"}) == 3)
check("用途: 不明", ex.usage_class({"building": "yes"}) == 0)
check("推定: 住宅は低層", ex.estimate_height(1, 80) == 6.5)
check("推定: 大きい倉庫でも高くしすぎない", ex.estimate_height(9, 20000) == 12.0)
check("推定: 車庫は低い", ex.estimate_height(11, 30, "garage") == 3.0)
# 種類コード（一軒家／集合住宅の区別を用途へ潰さず保持する）
check("種類: house/detached", ex.building_kind({"building": "house"}) == 1
      and ex.building_kind({"building": "detached"}) == 1)
check("種類: apartments", ex.building_kind({"building": "apartments"}) == 2)
check("種類: residential", ex.building_kind({"building": "residential"}) == 3)
check("種類: terrace/semidetached", ex.building_kind({"building": "terrace"}) == 4
      and ex.building_kind({"building": "semidetached_house"}) == 4)
check("種類: yes/その他は不明", ex.building_kind({"building": "yes"}) == 0
      and ex.building_kind({"building": "retail"}) == 0)
check("対象外 building", not ex.is_building({"building": "construction"}))
check("対象 building", ex.is_building({"building": "yes"}))

# 足元の面積・重心・リング整理
area, (cx, cz) = ex.polygon_area_centroid([0, 0, 10, 0, 10, 10, 0, 10])
check("面積", area == 100)
check("重心", (cx, cz) == (5, 5))
rings = ex.assemble_rings([[(0, 0), (0, 1)], [(0, 1), (1, 1), (1, 0), (0, 0)]])
check("リング組み立て", len(rings) == 1 and rings[0][0] == rings[0][-1])

# 対象自治体判定: 千葉市中央区（PLATEAUあり）は入らず、他区と8市だけ入る
areas = []
rings_out = []
x = 0
for pref, muni, level in sorted(ex.TARGET_AREAS):
    areas.append([pref, muni, level])
    rings_out.append([len(areas) - 1,
                      [x, 0, x + 1000, 0, x + 1000, 1000, x, 1000]])
    x += 2000
# 千葉市中央区のリングも混ぜる（対象外なので拾われないこと）
areas.append(["千葉県", "千葉市中央区", 8])
rings_out.append([len(areas) - 1, [x, 0, x + 1000, 0, x + 1000, 1000, x, 1000]])
with tempfile.NamedTemporaryFile(
        "w", suffix=".json", encoding="utf-8", delete=False) as f:
    json.dump({"areas": areas, "rings": rings_out}, f, ensure_ascii=False)
    boundaries = f.name
targets = ex.TargetAreas(boundaries)
check("対象市の中は拾う", targets.find(500, 500) is not None)
check("千葉市中央区は拾わない", targets.find(x + 500, 500) is None)
check("対象外は拾わない", targets.find(-500, -500) is None)

print("全て合格" if fail == 0 else f"{fail}件不合格")
sys.exit(0 if fail == 0 else 1)
