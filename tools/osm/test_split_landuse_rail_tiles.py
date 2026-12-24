#!/usr/bin/env python3
"""split_landuse_rail_tiles.py の合成テスト。

使い方: python3 tools/osm/test_split_landuse_rail_tiles.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from split_landuse_rail_tiles import split_landuse, split_rail  # noqa: E402

failures = 0


def check(name, cond, detail=""):
    global failures
    if cond:
        print(f"ok: {name}")
    else:
        failures += 1
        print(f"NG: {name} {detail}")


# 土地利用: 小さい面は重心セルへ1回、大きい面は交わる全タイルへ
data = {
    "polygons": [
        {"k": 0, "pts": [0, 0, 100, 0, 100, 100, 0, 100]},
        # セル(2000)より大きい面: x -100..4500, z 0..100
        {"k": 1, "pts": [-100, 0, 4500, 0, 4500, 100, -100, 100]},
        # coarse 対象（面積 40000）
        {"k": 2, "pts": [0, 3000, 200, 3000, 200, 3200, 0, 3200]},
    ]
}
tiles, coarse, seen, assignments = split_landuse(data, 2000)
check("全 id が現れる", seen == {0, 1, 2})
big_tiles = [k for k, v in tiles.items() if any(e["id"] == 1 for e in v)]
check("大きい面は交わる3タイルへ", sorted(big_tiles) == ["-1_0", "0_0", "1_0", "2_0"] or len(big_tiles) == 4,
      f"got {sorted(big_tiles)}")
small_tiles = [k for k, v in tiles.items() if any(e["id"] == 0 for e in v)]
check("小さい面は1タイルだけ", small_tiles == ["0_0"])
check("coarse は面積下限以上だけ", [c["id"] for c in coarse] == [1, 2],
      f"got {[c['id'] for c in coarse]}")
check("割当件数", assignments == 1 + len(big_tiles) + 1)

# 鉄道: セル境界で切り分け、合計長一致、側線は coarse から除く
rail = {
    "segments": [
        {"k": 0, "g": 1067, "f": 8, "pts": [0, 10, 0, 5000, 10, 0]},
        {"k": 0, "g": 1067, "f": 16, "pts": [0, 0, 5000, 1000, 0, 5000]},
    ]
}
tiles, coarse, total, piece = split_rail(rail, 2000)
check("小片合計長が一致", abs(total - piece) < 1e-6, f"{piece} vs {total}")
check("複数タイルへ分かれる", len(tiles) >= 3, f"got {sorted(tiles)}")
check("coarse は側線を除く", len(coarse) == 1)
for key, segs in tiles.items():
    for seg in segs:
        xs = seg["pts"][0::3]
        zs = seg["pts"][2::3]
        tx, tz = map(int, key.split("_"))
        # 小片の点は自分のセル内（境界点は許容）
        ok = all(tx * 2000 - 1e-6 <= x <= (tx + 1) * 2000 + 1e-6 for x in xs) and \
            all(tz * 2000 - 1e-6 <= z <= (tz + 1) * 2000 + 1e-6 for z in zs)
        check(f"小片がセル {key} 内", ok)

if failures:
    print(f"{failures} 件失敗")
    sys.exit(1)
print("全テスト合格")
