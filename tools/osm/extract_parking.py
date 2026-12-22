#!/usr/bin/env python3
"""
OpenStreetMap からコインパーキング等の駐車場（amenity=parking）を取り出して
parking.json を作るスクリプト（標準ライブラリのみ）。

使い方:
  python3 tools/osm/extract_parking.py apps/client/public/data/parking/parking.json
  python3 tools/osm/extract_parking.py <出力> --input overpass.json

出力: {"lots": [{"x":.., "z":.., "name":.., "op":.., "pts":[x,z,...]?}, ...]}
  x, z は代表点（面の場合は重心）、pts は面の外形（点だけの場合は省略）。
  op は operator / brand タグ（会社判定用。なければ空文字）。
立体・地下・屋上の駐車場（parking=multi-storey / underground / rooftop）は
地面に描けないので除く。座標はゲーム内座標（x = 東、z = 南、メートル）。
"""
import argparse
import json
import math
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402

BBOX = _area_bbox("context")
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))
SIMPLIFY = 1.5
MIN_AREA = 40
SKIP_KINDS = {"multi-storey", "underground", "rooftop"}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    def query(bbox):
        return f"""[out:json][timeout:180];
(
  node["amenity"="parking"]{bbox};
  way["amenity"="parking"]{bbox};
  relation["amenity"="parking"]{bbox};
);
out geom;"""
    rows, cols = divisions_for(BBOX)
    return {"elements": fetch_elements(query, BBOX, "shutoko-parking-extract/1.0", rows, cols, label="駐車場")}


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


def centroid(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def to_ring(geometry):
    pts = [proj(g["lon"], g["lat"]) for g in geometry]
    if len(pts) < 4 or pts[0] != pts[-1]:
        return None
    pts = simplify(pts[:-1], SIMPLIFY)
    if len(pts) < 3 or ring_area(pts) < MIN_AREA:
        return None
    return pts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input")
    args = ap.parse_args()
    log(f"駐車場データを作ります → {args.output}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))
    data = json.load(open(args.input, encoding="utf-8")) if args.input else fetch_overpass()
    log(f"取得 {len(data.get('elements', []))} 件を変換します")
    lots = []
    skipped = Counter()
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        if tags.get("parking") in SKIP_KINDS or tags.get("building"):
            skipped[tags.get("parking") or "building"] += 1
            continue
        name = tags.get("name", "")
        op = tags.get("operator") or tags.get("brand") or ""
        rings = []
        if el["type"] == "way" and el.get("geometry"):
            ring = to_ring(el["geometry"])
            if ring:
                rings.append(ring)
        elif el["type"] == "relation":
            for mem in el.get("members", []):
                if mem.get("role") in ("outer", "") and mem.get("geometry"):
                    ring = to_ring(mem["geometry"])
                    if ring:
                        rings.append(ring)
        if rings:
            # 一番大きい面を代表にする（複数面はそれぞれ出す）
            for ring in rings:
                cx, cz = centroid(ring)
                lots.append({
                    "x": round(cx, 1), "z": round(cz, 1), "name": name, "op": op,
                    "pts": [round(v, 1) for p in ring for v in p],
                })
        elif el["type"] == "node":
            x, z = proj(el["lon"], el["lat"])
            lots.append({"x": round(x, 1), "z": round(z, 1), "name": name, "op": op})
        elif el.get("center"):
            x, z = proj(el["center"]["lon"], el["center"]["lat"])
            lots.append({"x": round(x, 1), "z": round(z, 1), "name": name, "op": op})
        else:
            skipped["no-geometry"] += 1
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"lots": lots}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    with_pts = sum(1 for lot in lots if "pts" in lot)
    print(f"駐車場 {len(lots)} 件（面 {with_pts} / 点 {len(lots) - with_pts}）、除外 {dict(skipped)}", file=sys.stderr)
    ops = Counter(lot["op"] or lot["name"] for lot in lots)
    for label, n in ops.most_common(20):
        print(f"  {label or '(名前なし)'}: {n}", file=sys.stderr)
    wrote(out, f"駐車場 {len(lots)} 件")


if __name__ == "__main__":
    main()
