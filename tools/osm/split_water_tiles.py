#!/usr/bin/env python3
"""
既存の water.json（旧・一括形式）をタイル分割形式へ変換する。

使い方:
  pip install shapely
  python3 tools/osm/split_water_tiles.py apps/client/public/data/water/water.json
  # 出力先は water.json のあるディレクトリ（manifest.json / coarse.json / tiles/）。
  # 変換後は旧 water.json を消す（write_water_tiles が行う）。

水面の高さ y が付いているポリゴンは、切り分けた断片へ引き継ぐ。
新規生成（extract_water.py）は最初からタイル形式で書くので、これは
既存データの移行用。
"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from shapely.geometry import Polygon  # noqa: E402

from extract_water import write_water_tiles  # noqa: E402
from progress import log, wrote  # noqa: E402


def main():
    if len(sys.argv) != 2:
        raise SystemExit("使い方: python3 tools/osm/split_water_tiles.py <water.json>")
    src = sys.argv[1]
    dst_dir = os.path.dirname(src) or "."
    log(f"水面データをタイル分割形式へ変換します → {dst_dir}（入力 {src}）")
    with open(src, encoding="utf-8") as f:
        data = json.load(f)
    parts = []
    ys = []
    for poly in data["polygons"]:
        outer = [(poly["outer"][i], poly["outer"][i + 1])
                 for i in range(0, len(poly["outer"]), 2)]
        holes = [[(h[i], h[i + 1]) for i in range(0, len(h), 2)] for h in poly["holes"]]
        p = Polygon(outer, holes)
        if not p.is_valid:
            p = p.buffer(0)
        # buffer(0) で MultiPolygon になったら面ごとに分ける（y は同じものを付ける）
        geoms = list(getattr(p, "geoms", [p]))
        for g in geoms:
            if isinstance(g, Polygon) and g.area > 0:
                parts.append(g)
                ys.append(poly.get("y"))
    tiles = write_water_tiles(dst_dir, parts, data.get("bbox", []), ys=ys)
    tile_polys = [q for polys in tiles.values() for q in polys]
    verts = sum(len(p["outer"]) // 2 + sum(len(h) // 2 for h in p["holes"])
                for p in tile_polys)
    area = sum(p.area for p in parts) / 1e6
    wrote(dst_dir, f"水面 {len(parts)} 面をタイル {len(tiles)} 枚へ分割、"
                   f"断片 {len(tile_polys)} 面、頂点 {verts}、面積 {area:.1f}km2")


if __name__ == "__main__":
    main()
