#!/usr/bin/env python3
"""
tile_points.py の分割検証。
使い方: python3 tools/test-tile-points.py

2026-12-24 L2（点データタイル化）。signs と building-names が同じ
buildings/tiles/ へ書いて上書き衝突していた事故の再発防止と、
全形式（parking/poi/large/billboards/opening-hours/bus）の分割確認。
"""
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "osm"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import tile_points as tp  # noqa: E402

fail = 0


def check(name, cond):
    global fail
    print(f"{'ok' if cond else 'NG'} {name}")
    if not cond:
        fail += 1


with tempfile.TemporaryDirectory() as td:
    root = Path(td)
    (root / "buildings").mkdir()
    (root / "facilities").mkdir()
    (root / "shops").mkdir()
    (root / "extras").mkdir()

    def write(rel, data):
        p = root / rel
        p.write_text(json.dumps(data), encoding="utf-8")
        return p

    # signs と building-names が別フォルダに分かれること（上書き衝突の再発防止）
    signs = write("buildings/signs.json", {"signs": [[100, 100, 0, 0, 0, 0, 0, "A"], [1500, 100, 0, 0, 0, 0, 0, "B"]]})
    names = write("buildings/building-names.json", {"buildings": [[100, 100, 5, "ホテル"], [2500, 100, 1, "ビル"]]})
    tp.split(signs)
    tp.split(names)
    check("signs は signs-tiles/ へ", (root / "buildings/signs-tiles/manifest.json").exists())
    check("building-names は tiles/ へ", (root / "buildings/tiles/manifest.json").exists())
    sm = json.loads((root / "buildings/signs-tiles/manifest.json").read_text())
    nm = json.loads((root / "buildings/tiles/manifest.json").read_text())
    check("signs manifest key/total", sm["key"] == "signs" and sm["total"] == 2)
    check("names manifest key/total", nm["key"] == "buildings" and nm["total"] == 2)
    check("signs タイル中身", json.loads((root / "buildings/signs-tiles/0_0.json").read_text())["signs"][0][7] == "A")

    # facilities 系の同フォルダ衝突（facilities/auto/large/poi）
    fac = write("facilities/facilities.json", {"facilities": [{"x": 10, "z": 10, "k": 1, "name": "学校"}]})
    auto = write("facilities/auto.json", {"facilities": [{"x": 20, "z": 20, "k": 16, "name": "GS"}]})
    large = write("facilities/large.json", {"buildings": [{"chain": "x", "name": "店", "h": 10, "poly": [0, 0, 2000, 0, 2000, 100, 0, 100]}]})
    poi = write("facilities/poi.json", {"poi": [[300, 300, 19], [-1500, -500, 3]]})
    for p in (fac, auto, large, poi):
        tp.split(p)
    check("facilities は tiles/ へ", (root / "facilities/tiles/manifest.json").exists())
    check("auto は auto-tiles/ へ", (root / "facilities/auto-tiles/manifest.json").exists())
    check("large は large-tiles/ へ（重心1000,50→1_0）", (root / "facilities/large-tiles/1_0.json").exists())
    check("poi は poi-tiles/ へ（負座標 -2_-1）", (root / "facilities/poi-tiles/-2_-1.json").exists())

    # parking / billboards / opening-hours
    parking = write("parking.json", {"lots": [{"x": 5, "z": 5, "name": "P", "op": "x"}]})
    boards = write("buildings/billboards.json", {"billboards": [{"x": 5, "z": 5}]})
    hours = write("extras/opening-hours.json", {"hours": [[5, 5, "店", "24/7"]]})
    for p in (parking, boards, hours):
        tp.split(p)
    check("parking は parking-tiles/ へ", (root / "parking-tiles/manifest.json").exists())
    check("billboards は billboards-tiles/ へ", (root / "buildings/billboards-tiles/manifest.json").exists())
    check("opening-hours は opening-hours-tiles/ へ", (root / "extras/opening-hours-tiles/manifest.json").exists())

    # bus は bus_stop だけに絞って統合
    bus1 = write("extras/bus-01.json", {"items": [
        {"k": "bus_stop", "x": 10, "z": 10, "name": "停留所"},
        {"k": "route", "x": 10, "z": 10},
        {"k": "bus_stop", "name": "座標なし"},
    ]})
    bus2 = write("extras/bus-02.json", {"items": [{"k": "bus_stop", "x": 2100, "z": 10, "name": "遠い停留所"}]})
    tp.split_bus([bus1, bus2])
    bm = json.loads((root / "extras/bus-tiles/manifest.json").read_text())
    check("bus は bus_stop のみ2件", bm["total"] == 2 and bm["key"] == "items")

    # shops + fronts 同梱と bustle 焼き込み、古いタイルの掃除
    shops = [{"x": i * 37 % 3000, "z": i * 91 % 3000, "k": i % 8, "name": f"店{i}"} for i in range(200)]
    shop_path = write("shops/shops.json", {"shops": shops})
    write("shops/fronts.json", {"fronts": [None] * len(shops)})
    stale = root / "shops/tiles"
    stale.mkdir()
    (stale / "99_99.json").write_text("{}")
    tp.split(shop_path)
    check("古いタイルが消える", not (stale / "99_99.json").exists())
    tile0 = json.loads(next(stale.glob("*_*.json")).read_text())
    check("fronts 同梱", "fronts" in tile0 and len(tile0["fronts"]) == len(tile0["shops"]))
    bustle = json.loads((root / "shops/bustle.json").read_text())
    check("bustle 格子が焼かれる", bustle["w"] > 0 and bustle["h"] > 0 and len(bustle["data"]) > 0)

    # bustle 計算（空は None、単一点でもぼかしで格子になる）
    check("bustle 空は None", tp.compute_bustle([]) is None)
    grid = tp.compute_bustle([{"x": 0, "z": 0, "k": 0}] * 20)
    check("bustle 単一点でも格子になる", grid is not None and grid["cell"] == 40)

print("NG" if fail else "全て合格", f"fail={fail}")
sys.exit(1 if fail else 0)
