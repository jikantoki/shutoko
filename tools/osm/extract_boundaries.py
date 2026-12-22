#!/usr/bin/env python3
"""行政界（都県・市区町村・政令市区）のポリゴンを軽量ファイルにする。

カントリーサイン（区界・市界・県境の標識）と、東京都道だけ歩道
ガードレールを緑色にする判定に使う。住所引き（extract_address.py）は
地名点に所属を焼き込むだけで境界の位置自体は持たないため、境界を
またぐ場所を正確に出すには行政界ポリゴンが要る。

OpenStreetMap の boundary=administrative relation
（都県=admin_level 4、市区町村・特別区=7、政令指定都市の区=8）を
Overpass から取得し、構成 way をリングに組み立てて、6m 簡略化＋
取得範囲（context）へのクリップ＋1m 丸めをして書き出す。
政令市区（8）は親の市名を頭に付けて「横浜市都筑区」の形にする
（住所データの市区町村名と揃える）。都県は市区町村の代表点
（label / admin_centre）が入る都県ポリゴンで決める。

使い方:
  SHUTOKO_AREA=tokyo23 python3 tools/osm/extract_boundaries.py \
      apps/client/public/data/extras/boundaries.json

範囲は tools/area.py の context（SHUTOKO_AREA で切り替え）。
道路データと同じ範囲で生成すること。範囲を広げたとき（metro12 等）は
このファイルも作り直す。埼玉・神奈川・千葉の県道は緑にしないため、
都県の判定は将来の拡大でもこのデータで足りる。

出力形式:
  {"areas": [[都県, 市区町村, admin_level], ...],
   "rings": [[areasの番号, [x, z, x, z, ...]], ...]}
rings は外側・内側（穴）を区別せず並べ、実行時は偶奇判定で内包を
見る（穴はその分だけ抜ける）。x, z はゲーム内座標（メートル、整数）。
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
# 簡略化の許容誤差（m）。標識の位置が数mずれる程度に収め、点数を減らす
SIMPLIFY_M = 6.0
# クリップ範囲の余白（m）。道路の端でも境界判定が欠けないように
CLIP_MARGIN_M = 1000.0


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def assemble_rings(segments):
    """way の点列（セグメント）を端点でつないでリングにする。"""
    segs = [list(s) for s in segments if len(s) >= 2]
    rings = []
    while segs:
        ring = segs.pop()
        changed = True
        while changed and ring[0] != ring[-1]:
            changed = False
            for i, seg in enumerate(segs):
                if seg[0] == ring[-1]:
                    ring.extend(seg[1:])
                elif seg[-1] == ring[-1]:
                    ring.extend(reversed(seg[:-1]))
                elif seg[-1] == ring[0]:
                    ring = seg[:-1] + ring
                elif seg[0] == ring[0]:
                    ring = list(reversed(seg[1:])) + ring
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        rings.append(ring)
    return rings


def simplify(pts, tol):
    """Douglas-Peucker。閉じたリングは始点=終点のまま渡す。"""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, az = pts[a]
        bx, bz = pts[b]
        dx, dz = bx - ax, bz - az
        length = math.hypot(dx, dz)
        dmax, idx = -1.0, -1
        for i in range(a + 1, b):
            px, pz = pts[i]
            if length:
                d = abs(dz * px - dx * pz + bx * az - bz * ax) / length
            else:
                d = math.hypot(px - ax, pz - az)
            if d > dmax:
                dmax, idx = d, i
        if dmax > tol:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [p for p, k in zip(pts, keep) if k]


def clip_ring(pts, rect):
    """Sutherland-Hodgman で矩形へクリップする（閉じていない点列を返す）。"""
    x0, z0, x1, z1 = rect
    poly = pts[:-1] if len(pts) > 1 and pts[0] == pts[-1] else list(pts)

    def intersect(a, b, axis, val):
        t = (val - a[axis]) / (b[axis] - a[axis]) if b[axis] != a[axis] else 0.0
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

    for axis, val, keep_le in ((0, x0, False), (0, x1, True), (1, z0, False), (1, z1, True)):
        if not poly:
            break
        out = []
        for i, cur in enumerate(poly):
            prev = poly[i - 1]
            cur_in = cur[axis] <= val if keep_le else cur[axis] >= val
            prev_in = prev[axis] <= val if keep_le else prev[axis] >= val
            if cur_in:
                if not prev_in:
                    out.append(intersect(prev, cur, axis, val))
                out.append(cur)
            elif prev_in:
                out.append(intersect(prev, cur, axis, val))
        poly = out
    return poly


def point_in_rings(rings, x, z):
    """偶奇判定（外側リングと穴を一緒に数える）。"""
    inside = False
    for ring in rings:
        n = len(ring)
        for i in range(n):
            x1, z1 = ring[i]
            x2, z2 = ring[(i + 1) % n]
            if (z1 > z) != (z2 > z):
                if x < x1 + (z - z1) * (x2 - x1) / (z2 - z1):
                    inside = not inside
    return inside


def main():
    if len(sys.argv) < 2:
        raise SystemExit("使い方: python3 tools/osm/extract_boundaries.py <出力 boundaries.json>")
    out = sys.argv[1]
    input_path = sys.argv[sys.argv.index('--input') + 1] if '--input' in sys.argv else None
    log(f"行政界データを作ります → {out}" + (f"（入力 {input_path}、範囲 {BBOX}）" if input_path else f"（Overpass から取得、範囲 {BBOX}）"))

    def query(bbox):
        return f"""
[out:json][timeout:180];
relation["boundary"="administrative"]["admin_level"~"^(4|7|8)$"]{bbox};
out geom;
"""

    # relation は範囲と交わるものが丸ごと返るので、区画に分けず1回で取る
    # --input では関東PBFから作った入力JSONを使う（範囲拡大時のOverpass代替）
    elements = (json.load(open(input_path, encoding='utf-8'))['elements'] if input_path
                else fetch_elements(query, BBOX, "shutoko-game/1.0", 1, 1, label="行政界"))

    # クリップ矩形（context 範囲＋余白をゲーム内座標へ）
    south, west, north, east = BBOX
    cx0, cz1 = proj(west, south)
    cx1, cz0 = proj(east, north)
    rect = (cx0 - CLIP_MARGIN_M, cz0 - CLIP_MARGIN_M,
            cx1 + CLIP_MARGIN_M, cz1 + CLIP_MARGIN_M)

    # まず全 relation のリングを組む（簡略化・クリップ前。所属判定にも使う）
    rels = []
    for el in elements:
        if el.get("type") != "relation":
            continue
        tags = el.get("tags", {})
        name = tags.get("name")
        try:
            level = int(tags.get("admin_level", ""))
        except ValueError:
            continue
        if not name or level not in (4, 7, 8):
            continue
        outer, inner = [], []
        label = None
        for m in el.get("members", []):
            role = m.get("role")
            if role in ("label", "admin_centre") and "lat" in m:
                label = proj(m["lon"], m["lat"])
            elif role in ("outer", "inner") and m.get("geometry"):
                seg = [proj(g["lon"], g["lat"]) for g in m["geometry"]]
                (outer if role == "outer" else inner).append(seg)
        rings = assemble_rings(outer) + assemble_rings(inner)
        rings = [r for r in rings if len(r) >= 3]
        if not rings:
            continue
        if label is None:
            # 代表点が無ければ一番長いリングの頂点平均で代用する
            ring = max(rings, key=len)
            label = (sum(p[0] for p in ring) / len(ring),
                     sum(p[1] for p in ring) / len(ring))
        rels.append({"name": name, "level": level, "rings": rings, "label": label})

    prefectures = [r for r in rels if r["level"] == 4]
    cities = [r for r in rels if r["level"] == 7]

    def containing(cands, x, z):
        for r in cands:
            if point_in_rings(r["rings"], x, z):
                return r["name"]
        return None

    areas = []
    rings_out = []
    skipped = []
    # 都県 → 市区町村 → 政令市区の順（実行時の重ね塗り順と揃える）
    for rel in sorted(rels, key=lambda r: (r["level"], r["name"])):
        lx, lz = rel["label"]
        if rel["level"] == 4:
            pref, muni = rel["name"], ""
        else:
            pref = containing(prefectures, lx, lz)
            if pref is None:
                skipped.append(rel["name"])
                continue
            muni = rel["name"]
            if rel["level"] == 8:
                city = containing(cities, lx, lz)
                if city and not muni.startswith(city):
                    muni = city + muni
        clipped = []
        for ring in rel["rings"]:
            r = clip_ring(simplify(ring, SIMPLIFY_M), rect)
            if len(r) >= 3:
                clipped.append(r)
        if not clipped:
            continue
        idx = len(areas)
        areas.append([pref, muni, rel["level"]])
        for ring in clipped:
            flat = []
            for x, z in ring:
                flat.append(round(x))
                flat.append(round(z))
            # 丸めで重なった連続点を落とす
            dedup = []
            for i in range(0, len(flat), 2):
                if not dedup or dedup[-2] != flat[i] or dedup[-1] != flat[i + 1]:
                    dedup.extend((flat[i], flat[i + 1]))
            if len(dedup) >= 6:
                rings_out.append([idx, dedup])

    with open(out, "w", encoding="utf-8") as f:
        json.dump({"areas": areas, "rings": rings_out}, f,
                  ensure_ascii=False, separators=(",", ":"))
    pts = sum(len(r[1]) // 2 for r in rings_out)
    by_level = {}
    for _, _, level in areas:
        by_level[level] = by_level.get(level, 0) + 1
    log(f"行政界: {len(areas)} 件（都県 {by_level.get(4, 0)}・市区町村 "
        f"{by_level.get(7, 0)}・政令市区 {by_level.get(8, 0)}）、"
        f"リング {len(rings_out)} 本・点 {pts} 個")
    if skipped:
        log(f"都県を判定できず落とした市区町村: {skipped}")
    wrote(out)


if __name__ == "__main__":
    main()
