#!/usr/bin/env python3
"""extras/attributes-*.json から opening_hours だけを切り出して軽量ファイルにする。

attributes 全体は 41,727件・約11MB（gzip約2MB）あり、営業時間で店の明かりを
消すためだけにクライアントへ読ませるには重い。opening_hours を持つ分だけを
[x, z, 名前, opening_hours] の配列に切り出す（約0.8MB、gzip約0.2MB）。
店・施設との対応付けはクライアント側（openingHours.ts）が位置と名前で行う。

使い方: python3 tools/osm/extract_opening_hours.py [extrasフォルダ]
        （既定は apps/client/public/data/extras）
再生成は npm run data:opening-hours（data:extras で attributes を作り直した後に実行）
"""
import glob
import json
import os
import sys


def main() -> int:
    base = sys.argv[1] if len(sys.argv) > 1 else "apps/client/public/data/extras"
    rows = []
    for path in sorted(glob.glob(os.path.join(base, "attributes-*.json"))):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        for item in data.get("items", []):
            tags = item.get("tags") or {}
            hours = tags.get("opening_hours")
            if not hours:
                continue
            rows.append([item["x"], item["z"], tags.get("name") or "", hours])
    rows.sort(key=lambda r: (r[0], r[1], r[2]))
    out = os.path.join(base, "opening-hours.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"hours": rows}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"opening_hours {len(rows)}件 -> {out} ({os.path.getsize(out)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
