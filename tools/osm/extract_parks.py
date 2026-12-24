#!/usr/bin/env python3
"""
OpenStreetMap から公園・緑地・運動場の「内部構造」を取り出して
1km タイル分割データ（data/parks/manifest.json + tiles/x_z.json）を作る。

土地利用（extract_landuse.py）は公園・森林・草地・運動場を全部カテゴリ0に
潰してしまうため、野球場の土と芝・園路・樹林・防球ネットのような公園内部の
構造は再現できない。このスクリプトは内部構造に必要な要素だけを別データにし、
クライアント（world/parks/）が近傍タイルだけ遅延読み込みして立体化する。
データが無い場所では従来の土地利用面へフォールバックする。

使い方:
  python3 tools/osm/extract_parks.py apps/client/public/data/parks
  python3 tools/osm/extract_parks.py <出力dir> --input overpass1.json --input overpass2.json
  python3 tools/osm/extract_parks.py <出力dir> --bbox 35.70 139.888 35.735 139.918

範囲は既定で tools/area.json の context（SHUTOKO_AREA で切替。本番範囲は
metro-expanded）。全域生成は Overpass 取得が長時間になるため、--bbox で
部分生成した場合は manifest に coverage=bbox と範囲を明記する（部分データを
全域データと誤認しないため）。既存 manifest より範囲が縮む上書きは
--allow-shrink なしでは止める（extract_rail.py と同じ事故防止）。

データ形式（座標はゲーム内座標 x=東, z=南、メートル。変換式は geo と同じ）:
  manifest.json: {version, tileSize, generatedAt, source, attribution,
                  coverage, bbox, counts, tiles: {"x_z": {parks, bytes}},
                  large: [{id, tile, bbox:[minX,minZ,maxX,maxZ]}]}
  tiles/x_z.json: {v, tx, tz, parks: [...], paths: [...], lines: [...], points: [...]}
  座標はタイル原点からの相対デシメートル整数（0.1m 精度）で持つ。
  公園は重心のタイルに1回だけ入れる（二重生成防止）。bbox が大きい公園は
  manifest.large に載せ、クライアントが重心タイルを先読みできるようにする。
  園路・フェンス等の線はタイル境界で分割して各タイルへ入れる（継ぎ目なし）。

種別コード（parks[].k）:
  0 公園 1 庭園 2 遊具広場 3 レクリエーション地 4 運動場(pitch)
  5 スポーツセンター 6 スタジアム 7 陸上トラック 8 樹林(wood/forest)
  9 草地(grass/meadow/grassland) 10 低木地(scrub/heath) 11 駐車場(公園内)
  12 水辺 13 フィットネス 14 ゴルフ 15 花壇・植栽
parks[].s: sport 文字列（baseball 等。無い場合は省略）
parks[].f: surface コード（下記。無い場合は省略）
paths[].k: 0 footway 1 path 2 pedestrian 3 cycleway 4 steps 5 service 6 track
lines[].k: 0 tree_row 1 fence 2 hedge 3 wall
points[].k: 0 tree 1 bench 2 toilets 3 drinking_water 4 waste_basket
            5 shelter 6 bicycle_parking 7 street_lamp 8 gate 9 bollard
surface コード: 0 grass 1 artificial_turf 2 dirt/clay/earth 3 gravel
                4 sand 5 asphalt/concrete/paved 6 paving_stones 7 wood
                8 rubber/acrylic(コート) 9 ground/unpaved
出典: OpenStreetMap contributors（ODbL）。帰属表示は manifest にも入れる。
"""
import argparse
import json
import math
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, PROFILE_NAME, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402

M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))
TILE = 1000
MIN_AREA = 60          # これ未満の面は捨てる（植栽帯の断片など）
SIMPLIFY = 1.2         # ポリゴン簡略化の許容誤差（m）
PATH_SIMPLIFY = 0.8
LARGE_BBOX = 420       # bbox の一辺がこれを超える公園は manifest.large へ

PARK_KIND = {
    ("leisure", "park"): 0, ("leisure", "common"): 0, ("leisure", "nature_reserve"): 0,
    ("leisure", "garden"): 1,
    ("leisure", "playground"): 2,
    ("leisure", "recreation_ground"): 3, ("landuse", "recreation_ground"): 3,
    ("leisure", "pitch"): 4, ("leisure", "practice_pitch"): 4,
    ("leisure", "sports_centre"): 5,
    ("leisure", "stadium"): 6,
    ("leisure", "track"): 7,
    ("natural", "wood"): 8, ("landuse", "forest"): 8,
    ("landuse", "grass"): 9, ("landuse", "meadow"): 9, ("landuse", "village_green"): 9,
    ("natural", "grassland"): 9,
    ("natural", "scrub"): 10, ("natural", "heath"): 10,
    ("amenity", "parking"): 11,
    ("natural", "water"): 12, ("leisure", "swimming_pool"): 12,
    ("leisure", "fitness_station"): 13,
    ("leisure", "golf_course"): 14,
    ("landuse", "flowerbed"): 15,
}
PATH_KIND = {"footway": 0, "path": 1, "pedestrian": 2, "cycleway": 3,
             "steps": 4, "service": 5, "track": 6}
LINE_KIND = {("natural", "tree_row"): 0, ("barrier", "fence"): 1,
             ("barrier", "hedge"): 2, ("barrier", "wall"): 3}
POINT_KIND = {
    ("natural", "tree"): 0, ("amenity", "bench"): 1, ("amenity", "toilets"): 2,
    ("amenity", "drinking_water"): 3, ("amenity", "waste_basket"): 4,
    ("amenity", "shelter"): 5, ("amenity", "bicycle_parking"): 6,
    ("highway", "street_lamp"): 7, ("barrier", "gate"): 8, ("barrier", "bollard"): 9,
}
SURFACE = {
    "grass": 0, "artificial_turf": 1, "dirt": 2, "clay": 2, "earth": 2,
    "gravel": 3, "fine_gravel": 3, "sand": 4, "asphalt": 5, "concrete": 5,
    "paved": 5, "paving_stones": 6, "sett": 6, "wood": 7, "rubber": 8,
    "acrylic": 8, "tartan": 8, "ground": 9, "unpaved": 9, "compacted": 3,
}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def simplify(pts, tol):
    if len(pts) <= 3:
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
    a = cx = cz = 0.0
    for i in range(len(pts)):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % len(pts)]
        cross = x1 * z2 - x2 * z1
        a += cross
        cx += (x1 + x2) * cross
        cz += (z1 + z2) * cross
    if abs(a) < 1e-6:
        return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    return (cx / (3 * a), cz / (3 * a))


def point_in_ring(pts, x, z):
    inside = False
    j = len(pts) - 1
    for i in range(len(pts)):
        xi, zi = pts[i]
        xj, zj = pts[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def fetch_overpass(bbox):
    """公園の面と、内部の線・点の2系統に分けて取得する（1クエリに全部入れると重い）"""
    def q_parks(b):
        return f"""[out:json][timeout:180];
(
  way["leisure"~"^(park|garden|playground|recreation_ground|pitch|practice_pitch|sports_centre|stadium|track|fitness_station|common|nature_reserve|golf_course|swimming_pool)$"]{b};
  relation["leisure"~"^(park|garden|recreation_ground|sports_centre|stadium|nature_reserve|golf_course)$"]{b};
  way["landuse"~"^(recreation_ground|grass|forest|meadow|village_green|flowerbed)$"]{b};
  relation["landuse"~"^(recreation_ground|forest|meadow)$"]{b};
  way["natural"~"^(wood|grassland|scrub|heath|water)$"]{b};
  relation["natural"~"^(wood|water)$"]{b};
);
out geom;"""
    def q_detail(b):
        return f"""[out:json][timeout:180];
(
  way["highway"~"^(footway|path|pedestrian|cycleway|steps|service|track)$"]{b};
  way["natural"="tree_row"]{b};
  way["barrier"~"^(fence|hedge|wall)$"]{b};
  way["amenity"="parking"]{b};
  node["natural"="tree"]{b};
  node["amenity"~"^(bench|toilets|drinking_water|waste_basket|shelter|bicycle_parking)$"]{b};
  node["highway"="street_lamp"]{b};
  node["barrier"~"^(gate|bollard)$"]{b};
);
out geom;"""
    rows, cols = divisions_for(bbox)
    els = fetch_elements(q_parks, bbox, "shutoko-parks-extract/1.0", rows, cols, label="公園・運動場")
    els += fetch_elements(q_detail, bbox, "shutoko-parks-extract/1.0", rows, cols, label="園路・設備")
    return els


def kind_of(tags):
    for key in ("leisure", "landuse", "natural", "amenity"):
        v = tags.get(key)
        if v and (key, v) in PARK_KIND:
            return PARK_KIND[(key, v)]
    return None


def to_ring(geometry):
    pts = [proj(g["lon"], g["lat"]) for g in geometry]
    if len(pts) < 4 or pts[0] != pts[-1]:
        return None
    pts = simplify(pts[:-1], SIMPLIFY)
    if len(pts) < 3 or ring_area(pts) < MIN_AREA:
        return None
    return pts


def encode_pts(pts, tx, tz):
    ox, oz = tx * TILE, tz * TILE
    return [int(round((v - o) * 10)) for p in pts for v, o in ((p[0], ox), (p[1], oz))]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output", help="出力ディレクトリ（data/parks）")
    ap.add_argument("--input", action="append", default=[], help="Overpass JSON（複数可）")
    ap.add_argument("--bbox", nargs=4, type=float, metavar=("S", "W", "N", "E"),
                    help="部分生成の範囲（南 西 北 東）")
    ap.add_argument("--allow-shrink", action="store_true",
                    help="既存 manifest より狭い範囲での上書きを許す")
    args = ap.parse_args()
    out_dir = Path(args.output)
    bbox = tuple(args.bbox) if args.bbox else _area_bbox("context")
    coverage = "bbox" if args.bbox else f"area:{PROFILE_NAME}"

    manifest_path = out_dir / "manifest.json"
    if manifest_path.exists() and not args.allow_shrink:
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
            ob = old.get("bbox")
            if ob and (bbox[0] > ob[0] + 1e-9 or bbox[1] > ob[1] + 1e-9
                       or bbox[2] < ob[2] - 1e-9 or bbox[3] < ob[3] - 1e-9):
                raise SystemExit(
                    f"既存 manifest の範囲 {ob} より狭い {list(bbox)} では上書きしません。"
                    "意図して狭める場合は --allow-shrink を付けてください")
        except (ValueError, KeyError):
            pass

    log(f"公園データを作ります → {out_dir}（範囲 {coverage} {bbox}）")
    if args.input:
        elements = []
        for path in args.input:
            elements += json.load(open(path, encoding="utf-8")).get("elements", [])
    else:
        elements = fetch_overpass(bbox)
    # (type, id) で重複除去（区画・系統の重なり）
    seen = set()
    uniq = []
    for el in elements:
        key = (el.get("type"), el.get("id"))
        if key in seen:
            continue
        seen.add(key)
        uniq.append(el)
    elements = uniq
    log(f"要素 {len(elements)} 件")

    # ---- 公園・運動場の面 ----
    parks = []          # dict: id,k,name,sport,surface,pts,holes,area,centroid,bbox
    for el in elements:
        tags = el.get("tags", {})
        k = kind_of(tags)
        if k is None:
            continue
        rings = []      # (role, pts)
        if el["type"] == "way" and el.get("geometry"):
            ring = to_ring(el["geometry"])
            if ring:
                rings.append(("outer", ring))
        elif el["type"] == "relation":
            for m in el.get("members", []):
                if not m.get("geometry"):
                    continue
                ring = to_ring(m["geometry"])
                if ring:
                    rings.append((m.get("role") or "outer", ring))
        outers = [r for role, r in rings if role != "inner"]
        inners = [r for role, r in rings if role == "inner"]
        for idx, pts in enumerate(outers):
            holes = [h for h in inners
                     if point_in_ring(pts, *centroid(h))]
            area = ring_area(pts) - sum(ring_area(h) for h in holes)
            if area < MIN_AREA:
                continue
            xs = [p[0] for p in pts]
            zs = [p[1] for p in pts]
            parks.append({
                "id": f"{el['type'][0]}{el['id']}" + (f"_{idx}" if len(outers) > 1 else ""),
                "k": k,
                "name": tags.get("name"),
                "sport": (tags.get("sport") or "").split(";")[0] or None,
                "surface": SURFACE.get(tags.get("surface", "")),
                "pts": pts, "holes": holes, "area": area,
                "c": centroid(pts),
                "bbox": (min(xs), min(zs), max(xs), max(zs)),
            })

    # 駐車場は公園・スポーツ施設の中にあるものだけ残す（一般の駐車場は
    # parking データ側が描くので二重にしない）。水辺も公園内だけ。
    hosts = [p for p in parks if p["k"] in (0, 1, 3, 5, 6, 14)]
    host_grid = {}
    for p in hosts:
        for gx in range(int(p["bbox"][0] // 500), int(p["bbox"][2] // 500) + 1):
            for gz in range(int(p["bbox"][1] // 500), int(p["bbox"][3] // 500) + 1):
                host_grid.setdefault((gx, gz), []).append(p)

    def inside_host(x, z, margin=0.0):
        for p in host_grid.get((int(x // 500), int(z // 500)), []):
            b = p["bbox"]
            if b[0] - margin <= x <= b[2] + margin and b[1] - margin <= z <= b[3] + margin:
                if point_in_ring(p["pts"], x, z):
                    return True
        return False

    parks = [p for p in parks if p["k"] not in (11, 12) or inside_host(*p["c"], 5)]

    # 園路・設備は公園（運動場含む）の内側か縁の近くにあるものだけ。
    # 公園外の歩道は道路ネットワーク側の担当で、ここへ入れると二重になる。
    all_hosts = [p for p in parks if p["k"] != 11]
    host_grid = {}
    for p in all_hosts:
        for gx in range(int(p["bbox"][0] // 500), int(p["bbox"][2] // 500) + 1):
            for gz in range(int(p["bbox"][1] // 500), int(p["bbox"][3] // 500) + 1):
                host_grid.setdefault((gx, gz), []).append(p)

    def near_park(x, z, margin):
        for p in host_grid.get((int(x // 500), int(z // 500)), []):
            b = p["bbox"]
            if b[0] - margin <= x <= b[2] + margin and b[1] - margin <= z <= b[3] + margin:
                if point_in_ring(p["pts"], x, z):
                    return True
                # 縁から margin 以内か（辺までの距離）
                pts = p["pts"]
                for i in range(len(pts)):
                    ax, az = pts[i]
                    bx, bz = pts[(i + 1) % len(pts)]
                    dx, dz = bx - ax, bz - az
                    t = max(0.0, min(1.0, ((x - ax) * dx + (z - az) * dz)
                                     / max(dx * dx + dz * dz, 1e-6)))
                    if math.hypot(x - (ax + dx * t), z - (az + dz * t)) <= margin:
                        return True
        return False

    # ---- タイルへ振り分け ----
    tiles = {}

    def tile_of(x, z):
        return (math.floor(x / TILE), math.floor(z / TILE))

    def get_tile(tx, tz):
        key = (tx, tz)
        if key not in tiles:
            tiles[key] = {"v": 1, "tx": tx, "tz": tz,
                          "parks": [], "paths": [], "lines": [], "points": []}
        return tiles[key]

    large = []
    for p in parks:
        tx, tz = tile_of(*p["c"])
        entry = {"id": p["id"], "k": p["k"], "a": int(round(p["area"])),
                 "pts": encode_pts(p["pts"], tx, tz)}
        if p["name"]:
            entry["n"] = p["name"]
        if p["sport"]:
            entry["s"] = p["sport"]
        if p["surface"] is not None:
            entry["f"] = p["surface"]
        if p["holes"]:
            entry["holes"] = [encode_pts(h, tx, tz) for h in p["holes"]]
        get_tile(tx, tz)["parks"].append(entry)
        b = p["bbox"]
        if max(b[2] - b[0], b[3] - b[1]) > LARGE_BBOX:
            large.append({"id": p["id"], "tile": f"{tx}_{tz}",
                          "bbox": [round(v) for v in b]})

    def add_line(bucket, entry_base, pts):
        """線をタイル境界で分割して入れる（区間の中点のタイルへ、継ぎ目は共有）"""
        run = [pts[0]]
        run_tile = None
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            t = tile_of((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            if run_tile is None:
                run_tile = t
            if t != run_tile:
                if len(run) >= 2:
                    e = dict(entry_base)
                    e["pts"] = encode_pts(run, *run_tile)
                    get_tile(*run_tile)[bucket].append(e)
                run = [a]
                run_tile = t
            run.append(b)
        if len(run) >= 2 and run_tile is not None:
            e = dict(entry_base)
            e["pts"] = encode_pts(run, *run_tile)
            get_tile(*run_tile)[bucket].append(e)

    counts = {"parks": len(parks), "paths": 0, "lines": 0, "points": 0}
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] == "way" and el.get("geometry"):
            pts = [proj(g["lon"], g["lat"]) for g in el["geometry"]]
            if len(pts) < 2:
                continue
            hw = tags.get("highway")
            if hw in PATH_KIND:
                # 園路は公園内（縁から12m以内）だけ。service は公園内のみ
                margin = 0 if hw == "service" else 12
                mid = pts[len(pts) // 2]
                if not (near_park(mid[0], mid[1], margin)
                        or near_park(pts[0][0], pts[0][1], margin)
                        or near_park(pts[-1][0], pts[-1][1], margin)):
                    continue
                pts = simplify(pts, PATH_SIMPLIFY)
                if len(pts) < 2:
                    continue
                entry = {"k": PATH_KIND[hw]}
                surf = SURFACE.get(tags.get("surface", ""))
                if surf is not None:
                    entry["f"] = surf
                try:
                    w = float(str(tags.get("width", "")).split()[0])
                    if 0.5 <= w <= 30:
                        entry["w"] = round(w, 1)
                except (ValueError, IndexError):
                    pass
                add_line("paths", entry, pts)
                counts["paths"] += 1
                continue
            for key in ("natural", "barrier"):
                v = tags.get(key)
                if v and (key, v) in LINE_KIND:
                    mid = pts[len(pts) // 2]
                    if not near_park(mid[0], mid[1], 15):
                        break
                    pts = simplify(pts, PATH_SIMPLIFY)
                    if len(pts) >= 2:
                        add_line("lines", {"k": LINE_KIND[(key, v)]}, pts)
                        counts["lines"] += 1
                    break
        elif el["type"] == "node":
            kind = None
            for key in ("natural", "amenity", "highway", "barrier"):
                v = tags.get(key)
                if v and (key, v) in POINT_KIND:
                    kind = POINT_KIND[(key, v)]
                    break
            if kind is None or "lon" not in el:
                continue
            x, z = proj(el["lon"], el["lat"])
            # 樹木・街灯は公園の縁の近くまで、それ以外は公園内
            margin = 18 if kind in (0, 7) else 8
            if not near_park(x, z, margin):
                continue
            tx, tz = tile_of(x, z)
            entry = {"k": kind,
                     "x": int(round((x - tx * TILE) * 10)),
                     "z": int(round((z - tz * TILE) * 10))}
            get_tile(tx, tz)["points"].append(entry)
            counts["points"] += 1

    # ---- 書き出し（古いタイルは消す） ----
    tiles_dir = out_dir / "tiles"
    tiles_dir.mkdir(parents=True, exist_ok=True)
    for old in tiles_dir.glob("*.json"):
        old.unlink()
    manifest_tiles = {}
    total_bytes = 0
    for (tx, tz), tile in sorted(tiles.items()):
        if not (tile["parks"] or tile["paths"] or tile["lines"] or tile["points"]):
            continue
        text = json.dumps(tile, separators=(",", ":"), ensure_ascii=False)
        path = tiles_dir / f"{tx}_{tz}.json"
        path.write_text(text, encoding="utf-8")
        manifest_tiles[f"{tx}_{tz}"] = {"parks": len(tile["parks"]),
                                        "bytes": len(text.encode("utf-8"))}
        total_bytes += len(text.encode("utf-8"))
    manifest = {
        "version": 1,
        "tileSize": TILE,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "OpenStreetMap (Overpass API)",
        "attribution": "© OpenStreetMap contributors (ODbL)",
        "coverage": coverage,
        "bbox": list(bbox),
        "counts": counts,
        "tiles": manifest_tiles,
        "large": large,
    }
    manifest_path.write_text(
        json.dumps(manifest, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8")
    wrote(str(out_dir), f"公園等 {counts['parks']} 面・園路 {counts['paths']}・"
          f"線 {counts['lines']}・点 {counts['points']}、タイル {len(manifest_tiles)} 枚"
          f"・合計 {total_bytes / 1e6:.2f}MB")
    kinds = {}
    for p in parks:
        kinds[p["k"]] = kinds.get(p["k"], 0) + 1
    print("種別別:", dict(sorted(kinds.items())))
    sports = {}
    for p in parks:
        if p["sport"]:
            sports[p["sport"]] = sports.get(p["sport"], 0) + 1
    print("競技別:", dict(sorted(sports.items(), key=lambda kv: -kv[1])))


if __name__ == "__main__":
    main()
