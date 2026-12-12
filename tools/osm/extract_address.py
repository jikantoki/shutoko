#!/usr/bin/env python3
"""extras/place.json と misc-*.json から、座標→住所（区＋町名）引き用の軽量ファイルを作る。

地名点（place.json、1,960件。丁目・町単位の中心付近）には区名がなく、
住所点（misc-*.json の address 19,824件）には区名（addr:city）があるが
町名タグは抽出時に落とされている。そこで抽出時に、地名点ごとに近傍の
住所点の区名を距離で重み付けした多数決で焼き込み、
[x, z, 区名, 町名] の配列（extras/address.json）に切り出す。
クライアントは misc 4ファイル（計約6MB）を読まずにこの1ファイルだけ読めばよい。

addr:city には「上野」「Koto」等のゴミ値が約0.3%混ざるため、
23区の名前で始まるものだけを採用する（「品川区東大井」は品川区として拾う）。

使い方: python3 tools/osm/extract_address.py [extrasフォルダ]
        （既定は apps/client/public/data/extras）
再生成は npm run data:address（data:extras で place / misc を作り直した後に実行）
"""
import glob
import json
import math
import os
import sys
from collections import Counter, defaultdict

WARDS = [
    "千代田区", "中央区", "港区", "新宿区", "文京区", "台東区", "墨田区",
    "江東区", "品川区", "目黒区", "大田区", "世田谷区", "渋谷区", "中野区",
    "杉並区", "豊島区", "北区", "荒川区", "板橋区", "練馬区", "足立区",
    "葛飾区", "江戸川区",
]

# 区名の多数決に使う住所点の半径（m）。地名点は丁目の中心付近にあるため、
# 300m 以内の住所点は大半が同じ区。届かない地名点は半径を広げて探す
VOTE_RADIUS = 300.0
CELL = 300.0


def ward_of(city: str) -> str | None:
    for ward in WARDS:
        if city.startswith(ward):
            return ward
    return None


def main() -> int:
    base = sys.argv[1] if len(sys.argv) > 1 else "apps/client/public/data/extras"
    with open(os.path.join(base, "place.json"), encoding="utf-8") as f:
        places = json.load(f).get("items", [])

    # 区名つき住所点をグリッド索引にする
    grid: dict[tuple[int, int], list[tuple[float, float, str]]] = defaultdict(list)
    n_addr = 0
    for path in sorted(glob.glob(os.path.join(base, "misc-*.json"))):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        for item in data.get("items", []):
            if item.get("k") != "address":
                continue
            ward = ward_of((item.get("tags") or {}).get("addr:city") or "")
            if not ward or "x" not in item or "z" not in item:
                continue
            grid[(math.floor(item["x"] / CELL), math.floor(item["z"] / CELL))].append(
                (item["x"], item["z"], ward)
            )
            n_addr += 1

    def vote(x: float, z: float, radius: float) -> str | None:
        scores: Counter[str] = Counter()
        gx, gz = math.floor(x / CELL), math.floor(z / CELL)
        span = math.ceil(radius / CELL)
        for a in range(gx - span, gx + span + 1):
            for b in range(gz - span, gz + span + 1):
                for px, pz, ward in grid.get((a, b), []):
                    d = math.hypot(px - x, pz - z)
                    if d <= radius:
                        scores[ward] += 1.0 / (d + 20.0) ** 2
        return scores.most_common(1)[0][0] if scores else None

    rows = []
    no_ward = 0
    for item in places:
        name = (item.get("tags") or {}).get("name") or ""
        if not name or "x" not in item or "z" not in item:
            continue
        ward = None
        for radius in (VOTE_RADIUS, 600.0, 1200.0, 2400.0, 4800.0):
            ward = vote(item["x"], item["z"], radius)
            if ward:
                break
        if not ward:
            no_ward += 1
            continue
        rows.append([item["x"], item["z"], ward, name])
    rows.sort(key=lambda r: (r[2], r[3], r[0], r[1]))

    out = os.path.join(base, "address.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"places": rows}, f, ensure_ascii=False, separators=(",", ":"))
    wards = Counter(r[2] for r in rows)
    print(
        f"地名 {len(rows)}件（区名が付かなかった地名 {no_ward}件、"
        f"区名つき住所点 {n_addr}件、{len(wards)}区）-> {out} ({os.path.getsize(out)} bytes)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
