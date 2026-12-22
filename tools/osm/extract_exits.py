#!/usr/bin/env python3
"""
OpenStreetMap の高速道路の出入口・JCT（highway=motorway_junction）から、
出口番号（ref）・名前・英語名（name:en）を取り出して exits.json を作る。
首都高の出口案内看板（「出口 502」「Iidabashi」）に使う。

道路ネットワーク（network.bin）の点には出口番号が入っていないため、
作り直しなしで足せるよう別ファイルにしている。

使い方:
  python3 tools/osm/extract_exits.py apps/client/public/data/extras/exits.json
  python3 tools/osm/extract_exits.py <出力> --input overpass.json
    （関東PBFから作った入力JSONでもよい。範囲拡大時はOverpass取得の代わりに使う。
      入力JSONの作り方は tools/osm/pbf_inputs.py）
"""
import json
import math
import sys

from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402
BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def main():
    if len(sys.argv) < 2:
        raise SystemExit("使い方: python3 tools/osm/extract_exits.py <出力 exits.json>")
    out = sys.argv[1]
    input_path = sys.argv[sys.argv.index('--input') + 1] if '--input' in sys.argv else None
    log(f"出口番号データを作ります → {out}" + (f"（入力 {input_path}）" if input_path else "（Overpass から取得）"))

    def query(bbox):
        return f"""
[out:json][timeout:120];
node["highway"="motorway_junction"]{bbox};
out;
"""
    # 出入口・JCT の点は範囲全体でも数百件なので、区画に分けず1回で取る
    # --input では Overpass へ一切アクセスしない（範囲拡大時のPBF入力経路）
    elements = (json.load(open(input_path, encoding='utf-8')).get('elements', []) if input_path
                else fetch_elements(query, BBOX, "shutoko-game/1.0", 1, 1, label="出入口・JCT"))
    exits = []
    seen = set()
    for el in elements:
        if el.get("type") != "node" or el.get("id") in seen:
            continue
        seen.add(el.get("id"))
        tags = el.get("tags", {})
        name = tags.get("name")
        ref = tags.get("ref")
        if not name and not ref:
            continue
        # node は lat/lon そのもの（--input で center 付きでも読めるようにする）
        center = el.get("center") or el
        if "lat" not in center or "lon" not in center:
            continue
        x, z = proj(center["lon"], center["lat"])
        row = {"x": round(x, 1), "z": round(z, 1)}
        if name:
            row["name"] = name
        if tags.get("name:en"):
            row["en"] = tags["name:en"]
        if ref:
            row["ref"] = ref
        exits.append(row)
    exits.sort(key=lambda r: (r.get("name", ""), r["x"]))
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"exits": exits}, f, ensure_ascii=False, separators=(",", ":"))
    with_ref = sum(1 for r in exits if "ref" in r)
    with_en = sum(1 for r in exits if "en" in r)
    wrote(out, f"出入口・JCT {len(exits)} 件（出口番号あり {with_ref} 件・英語名あり {with_en} 件）")


if __name__ == "__main__":
    main()
