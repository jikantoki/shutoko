#!/usr/bin/env python3
"""
OpenStreetMap から土地利用（公園・農地・工業地帯など）の面を取り出して
landuse.json を作るスクリプト（標準ライブラリのみ）。

使い方:
  python3 tools/osm/extract_landuse.py apps/client/public/data/landuse/landuse.json
  python3 tools/osm/extract_landuse.py <出力> --input overpass.json

カテゴリ（k）:
  0 緑地（公園・庭園・森・草地） 1 農地 2 工業・倉庫 3 商業
  4 住宅地 5 学校・病院などの敷地 6 鉄道用地 7 墓地 8 砂浜・砂地 9 建設中・空き地
敷地が公共施設の場合は pk（publicFacilityKind、public_facility.py）も付ける。
学校敷地と病院敷地を分けるため（R4 Muse52。k は従来どおりで地面描画は不変）。
座標はゲーム内座標（x = 東、z = 南、メートル）。変換式は geo.ts と同じ。
"""
import argparse
import json
import math
import sys
import time
import urllib.parse
import urllib.request

from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from public_facility import kind_from_tags  # noqa: E402
BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))
MIN_AREA = 250
SIMPLIFY = 3.0

CATEGORY = {}
for v in ("grass", "forest", "meadow", "village_green", "recreation_ground", "flowerbed"):
    CATEGORY[("landuse", v)] = 0
for v in ("park", "garden", "nature_reserve", "pitch", "golf_course", "common"):
    CATEGORY[("leisure", v)] = 0
for v in ("wood", "grassland", "scrub", "heath"):
    CATEGORY[("natural", v)] = 0
for v in ("farmland", "orchard", "vineyard", "farmyard", "greenhouse_horticulture", "plant_nursery", "allotments"):
    CATEGORY[("landuse", v)] = 1
for v in ("industrial", "warehouse", "port", "depot"):
    CATEGORY[("landuse", v)] = 2
for v in ("commercial", "retail"):
    CATEGORY[("landuse", v)] = 3
CATEGORY[("landuse", "residential")] = 4
for v in ("school", "hospital", "university", "college", "kindergarten", "public", "institutional", "religious",
          "townhall", "fire_station", "police", "library", "community_centre", "education"):
    CATEGORY[("amenity", v)] = 5
    CATEGORY[("landuse", v)] = 5
CATEGORY[("landuse", "railway")] = 6
CATEGORY[("landuse", "cemetery")] = 7
CATEGORY[("amenity", "grave_yard")] = 7
CATEGORY[("natural", "beach")] = 8
CATEGORY[("natural", "sand")] = 8
for v in ("construction", "brownfield", "greenfield", "vacant"):
    CATEGORY[("landuse", v)] = 9


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    def query(bbox):
        return f"""[out:json][timeout:180];
(
  way["landuse"]{bbox};
  relation["landuse"]{bbox};
  way["leisure"~"^(park|garden|nature_reserve|pitch|golf_course|common)$"]{bbox};
  relation["leisure"~"^(park|garden|nature_reserve|pitch|golf_course|common)$"]{bbox};
  way["natural"~"^(wood|grassland|scrub|heath|beach|sand)$"]{bbox};
  relation["natural"~"^(wood|grassland|scrub|heath|beach|sand)$"]{bbox};
  way["amenity"~"^(school|hospital|university|college|kindergarten|grave_yard|townhall|fire_station|police|library|community_centre)$"]{bbox};
  relation["amenity"~"^(school|hospital|university|college|kindergarten|grave_yard|townhall|fire_station|police|library|community_centre)$"]{bbox};
);
out geom;"""
    rows, cols = divisions_for(BBOX)
    return {"elements": fetch_elements(query, BBOX, "shutoko-landuse-extract/1.0", rows, cols, label="土地利用")}

def category_of(tags):
    for key in ("landuse", "leisure", "natural", "amenity"):
        v = tags.get(key)
        if v and (key, v) in CATEGORY:
            return CATEGORY[(key, v)]
    return None


def simplify(pts, tol):
    if len(pts) <= 4:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, az = pts[a]
        bx, bz = pts[b]
        dx, dz = bx - ax, bz - az
        length = math.hypot(dx, dz) or 1
        worst, worst_i = tol, -1
        for i in range(a + 1, b):
            px, pz = pts[i]
            dist = abs((px - ax) * dz - (pz - az) * dx) / length
            if dist > worst:
                worst, worst_i = dist, i
        if worst_i >= 0:
            keep[worst_i] = True
            stack.append((a, worst_i))
            stack.append((worst_i, b))
    return [p for p, k in zip(pts, keep) if k]


def ring_area(pts):
    a = 0.0
    for i in range(len(pts)):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % len(pts)]
        a += x1 * z2 - x2 * z1
    return abs(a / 2)


def to_polygon(geometry):
    pts = [proj(g["lon"], g["lat"]) for g in geometry]
    if len(pts) < 4 or pts[0] != pts[-1]:
        return None
    pts = simplify(pts[:-1], SIMPLIFY)
    if len(pts) < 3 or ring_area(pts) < MIN_AREA:
        return None
    return [round(v, 1) for p in pts for v in p]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input")
    args = ap.parse_args()
    log(f"土地利用データを作ります → {args.output}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))
    data = json.load(open(args.input, encoding='utf-8')) if args.input else fetch_overpass()
    polygons = []
    counts = {}
    for el in data.get("elements", []):
        k = category_of(el.get("tags", {}))
        if k is None:
            continue
        geoms = []
        if el["type"] == "way" and el.get("geometry"):
            geoms.append(el["geometry"])
        elif el["type"] == "relation":
            # 外側の輪だけを面にする（穴は無視。公園の中の建物程度なら目立たない）
            for m in el.get("members", []):
                if m.get("role") in ("outer", "") and m.get("geometry"):
                    geoms.append(m["geometry"])
        pk = kind_from_tags(el.get("tags", {})) if k == 5 else 0
        for geom in geoms:
            poly = to_polygon(geom)
            if poly:
                entry = {"k": k, "pts": poly}
                if pk:
                    entry["pk"] = pk
                polygons.append(entry)
                counts[k] = counts.get(k, 0) + 1
    # 大きい面から描く（小さい面が上に来る）ため面積の降順に並べる
    polygons.sort(key=lambda p: -ring_area([(p["pts"][i], p["pts"][i + 1]) for i in range(0, len(p["pts"]), 2)]))
    out = {"polygons": polygons}
    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    wrote(args.output, f"{len(polygons)} 面")
    print("カテゴリ別:", dict(sorted(counts.items())))


if __name__ == "__main__":
    main()
