#!/usr/bin/env python3
"""
OpenStreetMap から海・川・運河・池の形を取り出して、水面データ（water.json）を作るスクリプト。

使い方:
  pip install shapely
  python3 tools/osm/extract_water.py apps/client/public/data/water

  # Overpass API の応答を保存済みのファイルから作る場合
  python3 tools/osm/extract_water.py apps/client/public/data/water --input overpass.json

出力はタイル分割形式（2026-12-23、全域一括読み込みを避ける方針）:
  <dst>/manifest.json … タイル一覧（セル2km四方）
  <dst>/tiles/{tx}_{tz}.json … そのセルの水面ポリゴン（境界で切り分け済み。
      切られた断片には元の面積 area を付け、穏やかさの判定を従来どおりにする）
  <dst>/coarse.json … 地図の全体表示用に簡略化した全域ポリゴン
従来の water.json 一括形式は書かない（クライアントは旧データ用に
フォールバック読み込みだけ残している）。既存 water.json からの変換は
tools/osm/split_water_tiles.py を使う。

ポイント:
  - 海は OSM に面として入っていないので、海岸線（natural=coastline）と範囲の枠、
    川などの水域ポリゴンの境界で面を作り、海岸線の水側にある面を海として拾う。
    河口で海岸線が途切れる部分は、川のポリゴンが隙間を塞ぐ。
  - 川・運河は面（natural=water）で入っているものが大半だが、線（waterway=*）だけの
    ものもあるので、種類ごとの幅で膨らませて面にする。
  - 座標はゲーム内座標（メートル。x = 東、z = 南）に変換して保存する。
    変換式は packages/shared/src/geo.ts と同じ。
"""
import argparse
import json
import os
import math
import sys
import time
import urllib.parse
import urllib.request

from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import polygonize, unary_union
from shapely.strtree import STRtree

# 取り出す範囲（南, 西, 北, 東）。道路の範囲（extract_osm.py の BBOX）より広めに取る。
# 海や川が範囲の端で急に途切れないようにするため。
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON, bbox as _area_bbox  # noqa: E402
from overpass import divisions_for, fetch_elements  # noqa: E402
from progress import log, wrote  # noqa: E402
BBOX = _area_bbox("context")

# geo.ts と同じ原点・換算
M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

# 線でしか入っていない水路の幅（m）。width タグがあればそちらを使う
LINE_WIDTH = {"river": 24, "canal": 20, "stream": 5, "tidal_channel": 16}

# これより小さい水たまりは省く（m²）
MIN_AREA = 40
# これより小さい島・中州（穴）は省く（m²）。細長い穴が残ると
# クライアント側の三角分割が壊れるため。桟橋程度の大きさは水になっても目立たない
MIN_HOLE_AREA = 500
# 輪郭の簡略化（m）。海岸線の細かい凹凸を落としてデータ量を減らす
SIMPLIFY = 2.0
# タイル1辺（m）。道路・建物タイルと同じ2km四方にそろえる
TILE_CELL = 2000
# 地図の全体表示用 coarse の簡略化（m）と最小面積（m²）
COARSE_SIMPLIFY = 20.0
COARSE_MIN_AREA = 400


def proj(lon, lat):
    """緯度経度 → ゲーム内座標（x = 東、z = 南。単位はメートル）"""
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def fetch_overpass():
    def query(bbox):
        return f"""[out:json][timeout:180];
(
  way["natural"="coastline"]{bbox};
  way["natural"="water"]{bbox};
  relation["natural"="water"]{bbox};
  way["waterway"="riverbank"]{bbox};
  relation["waterway"="riverbank"]{bbox};
  way["waterway"~"^(river|stream|canal|tidal_channel)$"]{bbox};
);
out geom;
"""
    rows, cols = divisions_for(BBOX)
    return {"elements": fetch_elements(query, BBOX, "shutoko-water-extract/1.0 (github.com/jikantoki/shutoko)", rows, cols, label="水面")}

def member_lines(members, role):
    """リレーションのメンバー（way）を線のリストにする"""
    segs = []
    for m in members:
        if m.get("type") != "way" or (m.get("role") or "outer") != role:
            continue
        pts = [proj(g["lon"], g["lat"]) for g in m.get("geometry", [])]
        if len(pts) >= 2:
            segs.append(LineString(pts))
    if not segs:
        return []
    merged = unary_union(segs)
    return list(getattr(merged, "geoms", [merged]))


def polygonal_parts(geom):
    """面（Polygon / MultiPolygon / GeometryCollection の中の面）だけを取り出す。

    線や点は落とす。面の集まりを polygonize に通すと、面の輪郭で囲まれた
    陸地の面まで「水面」として作り直してしまうため、面が入っている
    GeometryCollection には決して polygonize を使わないこと
    （2026-12-23 一都三県生成で、北千葉など陸地約2,100km²が海になった）。
    """
    if isinstance(geom, Polygon):
        return [geom] if geom.area > 0 else []
    if hasattr(geom, "geoms"):
        out = []
        for g in geom.geoms:
            out.extend(polygonal_parts(g))
        return out
    return []


def as_polygons(geoms):
    """閉じた線や面の集まりを Polygon のリストにする。

    線は全部まとめて polygonize する。リレーションの外形は複数 way の
    つなぎ合わせで、1本ずつでは閉じていないため、個別に polygonize すると
    霞ヶ浦のような大きな湖が丸ごと落ちる。
    """
    out = []
    linework = []
    for g in geoms:
        if isinstance(g, (Polygon, MultiPolygon)):
            out.extend(polygonal_parts(g))
        elif hasattr(g, "geoms"):
            # GeometryCollection: 中の面はそのまま取り、線だけ polygonize する
            out.extend(polygonal_parts(g))
            linework.extend(
                c for c in g.geoms if c.geom_type in ("LineString", "MultiLineString", "LinearRing")
            )
        else:
            linework.append(g)
    if linework:
        out.extend(polygonize(linework))
    return [p for p in out if p.area > 0]


def collect(elements):
    """OSM の要素を、海岸線・水域ポリゴン・水路線（幅で膨らませた面）に分ける"""
    coast, polys, lines = [], [], []
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] == "way":
            pts = [proj(g["lon"], g["lat"]) for g in el.get("geometry", [])]
            if len(pts) < 2:
                continue
            if tags.get("natural") == "coastline":
                coast.append(LineString(pts))
            elif tags.get("natural") == "water" or tags.get("waterway") == "riverbank":
                if len(pts) >= 4 and pts[0] == pts[-1]:
                    p = Polygon(pts)
                    if not p.is_valid:
                        p = p.buffer(0)
                    polys.extend(as_polygons([p]))
            elif tags.get("waterway") in LINE_WIDTH:
                width = LINE_WIDTH[tags["waterway"]]
                try:
                    width = float(str(tags.get("width", "")).split()[0])
                except (ValueError, IndexError):
                    pass
                width = max(2.0, min(width, 60.0))
                lines.append(LineString(pts).buffer(width / 2, cap_style=1, join_style=1))
        elif el["type"] == "relation":
            members = el.get("members", [])
            holes = as_polygons(member_lines(members, "inner"))
            for p in as_polygons(member_lines(members, "outer")):
                hs = [h.exterior.coords for h in holes if p.contains(h.representative_point())]
                pp = Polygon(p.exterior.coords, hs)
                if not pp.is_valid:
                    pp = pp.buffer(0)
                polys.extend(as_polygons([pp]))
    return coast, polys, lines


def sea_faces(coast, poly_union, rect):
    """
    海岸線と水域ポリゴンの境界と範囲の枠で範囲全体を面に分け、
    海岸線の水側にある面を海として返す。

    OSM の海岸線は「陸が左、水が右」向きに描かれている（北が上の地図で見て）。
    下の計算の (dz, -dx) は、ゲーム内座標（x = 東、z = 南）を北が上の地図として見たときの
    進行方向の右に当たるので、こちらが水側になる。
    （以前は左を水側としていて、東京湾の点の確認に有明・東雲の陸地の点を使っていたため、
     豊洲・有明・台場などの埋立地が海になっていた）
    """
    coast_clip = []
    for line in coast:
        for g in getattr(line.intersection(rect), "geoms", [line.intersection(rect)]):
            if g.geom_type == "LineString" and g.length > 0:
                coast_clip.append(g)
    bounds = [rect.boundary, *coast_clip]
    for g in polygonal_parts(poly_union):
        bounds.append(g.boundary)
    faces = list(polygonize(unary_union(bounds)))

    tree = STRtree(faces)
    # 海岸線の区間ごとに、すぐ左（水側）と右（陸側）の点がどの面に入るかで投票する。
    # 左に来た回数が右に来た回数より多い面を海にする。
    # （以前は左に 8m ずらした1点で決めていたが、海岸線が細い運河に沿う所では 8m 先が運河を越えて
    #  向こう岸の島に入り、豊洲・有明・台場などの埋立地がまるごと海になっていた）
    votes = {}

    def vote(pt, v):
        for i in tree.query(pt):
            if faces[i].contains(pt):
                votes[i] = votes.get(i, 0) + v
                return

    for line in coast_clip:
        coords = list(line.coords)
        for (ax, az), (bx, bz) in zip(coords, coords[1:]):
            dx, dz = bx - ax, bz - az
            length = math.hypot(dx, dz)
            if length < 2:
                continue
            mx, mz = (ax + bx) / 2, (az + bz) / 2
            ox, oz = dz / length * 1.0, -dx / length * 1.0  # 1m 横（陸側）
            vote(Point(mx + ox, mz + oz), -1)  # 陸側
            vote(Point(mx - ox, mz - oz), 1)  # 水側
    sea = [faces[i] for i, v in votes.items() if v > 0]

    # 向きを取り違えると陸と海が入れ替わるので、既知の2点で確かめる
    sea_union = unary_union(sea) if sea else Polygon()
    if sea_union.contains(Point(0, 0)):
        raise SystemExit("東京駅（原点）が海になってしまいました。海岸線の向きの判定を確認してください")
    # 東京湾の真ん中（有明・東雲の沖）。以前の確認点 (139.80, 35.64) は有明の陸地だった
    if not sea_union.contains(Point(*proj(139.80, 35.62))):
        raise SystemExit("東京湾が海になっていません。海岸線の向きの判定を確認してください")
    return sea


def ring_coords(ring):
    """輪郭を [x, z, x, z, ...] の平らな配列にする（閉じと連続の重複点は落とす）"""
    pts = [(round(x, 1), round(z, 1)) for x, z in ring.coords]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    pts = [pt for i, pt in enumerate(pts) if i == 0 or pt != pts[i - 1]]
    return [v for xy in pts for v in xy]


def polygon_json(p, area=None, y=None):
    """Polygon をクライアント形式の dict にする"""
    out = {
        "outer": ring_coords(p.exterior),
        "holes": [ring_coords(h) for h in p.interiors if Polygon(h).area >= MIN_HOLE_AREA],
    }
    if area is not None:
        out["area"] = round(area)
    if y is not None:
        out["y"] = y
    return out


def split_tiles(parts, ys=None):
    """水面ポリゴン群を TILE_CELL 四方のタイルへ切り分ける。

    戻り値は {(tx, tz): [ポリゴンdict, ...]}。境界で切られた断片には
    元ポリゴンの面積 area を付ける（クライアントの穏やかさ・泡帯判定が
    断片の面積で変わらないようにするため）。ys は parts と同じ並びの
    水面の高さ（省略可。既存データ変換で y を引き継ぐ場合に使う）。
    """
    tiles = {}
    for i, p in enumerate(parts):
        y = ys[i] if ys else None
        minx, minz, maxx, maxz = p.bounds
        for tx in range(math.floor(minx / TILE_CELL), math.floor(maxx / TILE_CELL) + 1):
            for tz in range(math.floor(minz / TILE_CELL), math.floor(maxz / TILE_CELL) + 1):
                cell = box(tx * TILE_CELL, tz * TILE_CELL,
                           (tx + 1) * TILE_CELL, (tz + 1) * TILE_CELL)
                inter = p.intersection(cell)
                for part in polygonal_parts(inter):
                    if part.area < 1:
                        continue
                    area = p.area if abs(part.area - p.area) > 1 else None
                    tiles.setdefault((tx, tz), []).append(polygon_json(part, area=area, y=y))
    return tiles


def coarse_polygons(parts):
    """地図の全体表示用に簡略化したポリゴン群"""
    out = []
    for p in parts:
        for part in polygonal_parts(p.simplify(COARSE_SIMPLIFY, preserve_topology=True)):
            if part.area >= COARSE_MIN_AREA:
                out.append(polygon_json(part))
    return out


def write_water_tiles(dst_dir, parts, bbox, ys=None):
    """タイル分割形式で書き出す。古いタイル・旧 water.json は消す。"""
    tiles = split_tiles(parts, ys=ys)
    tiles_dir = os.path.join(dst_dir, "tiles")
    os.makedirs(tiles_dir, exist_ok=True)
    keys = sorted(f"{tx}_{tz}" for tx, tz in tiles)
    for (tx, tz), polys in tiles.items():
        with open(os.path.join(tiles_dir, f"{tx}_{tz}.json"), "w", encoding="utf-8") as f:
            json.dump({"polygons": polys}, f, ensure_ascii=False, separators=(",", ":"))
    # 今回無いタイルと旧形式 water.json が残ると古い水面が混ざるので消す
    for name in os.listdir(tiles_dir):
        if name.endswith(".json") and name[:-5] not in keys:
            os.remove(os.path.join(tiles_dir, name))
    legacy = os.path.join(dst_dir, "water.json")
    if os.path.exists(legacy):
        os.remove(legacy)
    with open(os.path.join(dst_dir, "coarse.json"), "w", encoding="utf-8") as f:
        json.dump({"polygons": coarse_polygons(parts)}, f,
                  ensure_ascii=False, separators=(",", ":"))
    manifest = {
        "version": 1,
        "source": "OpenStreetMap contributors",
        "license": "ODbL",
        "bbox": list(bbox),
        "cell": TILE_CELL,
        "tiles": keys,
    }
    with open(os.path.join(dst_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))
    return tiles



def main():
    ap = argparse.ArgumentParser(description="OSM から海・川の水面データを作る")
    ap.add_argument("dst", help="出力先ディレクトリ（data/water。water.json を渡したらその親）")
    ap.add_argument("--input", help="Overpass API の応答 JSON（省略時は取得する）")
    args = ap.parse_args()
    t0 = time.time()
    log(f"水面データを作ります → {args.dst}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))

    if args.input:
        with open(args.input, encoding="utf-8") as f:
            data = json.load(f)
    else:
        data = fetch_overpass()

    coast, polys, lines = collect(data["elements"])
    s, w, n, e = BBOX
    x0, z_south = proj(w, s)
    x1, z_north = proj(e, n)
    rect = box(x0, z_north, x1, z_south)

    poly_union = unary_union([p.intersection(rect) for p in polys + lines])
    sea = sea_faces(coast, poly_union, rect)

    water = unary_union([poly_union, *sea]).intersection(rect)
    # poly_union が線・点を含む GeometryCollection だと water もそうなる。
    # そのまま polygonize すると輪郭に囲まれた陸地まで水面になるため、
    # 面だけを取り出してから簡略化する（polygonal_parts の注記参照）。
    water = unary_union(polygonal_parts(water))
    water = water.simplify(SIMPLIFY, preserve_topology=True)
    parts = sorted(
        (p for p in polygonal_parts(water) if p.area >= MIN_AREA),
        key=lambda p: -p.area,
    )

    # 陸地の既知の点が水面に入っていないか確かめる（範囲内にある点だけ）。
    # 海判定の投票だけでは、出力段階で陸地が混ざる事故を止められなかったため。
    land_points = [
        ("東京駅", 139.767, 35.681),
        ("さいたま市", 139.65, 35.86),
        ("柏市", 139.97, 35.86),
        ("横浜駅", 139.622, 35.466),
        ("八王子市", 139.32, 35.66),
        ("千葉駅", 140.11, 35.61),
        ("船橋駅", 139.985, 35.701),
    ]
    parts_union = unary_union(parts) if parts else Polygon()
    for name, lon, lat in land_points:
        if w <= lon <= e and s <= lat <= n and parts_union.contains(Point(*proj(lon, lat))):
            raise SystemExit(f"{name}が水面になってしまいました。水面の組み立てを確認してください")

    dst_dir = os.path.dirname(args.dst) if args.dst.endswith(".json") else args.dst
    tiles = write_water_tiles(dst_dir, parts, BBOX)
    tile_polys = [q for polys in tiles.values() for q in polys]
    verts = sum(len(p["outer"]) // 2 + sum(len(h) // 2 for h in p["holes"]) for p in tile_polys)
    area = sum(p.area for p in parts) / 1e6
    wrote(dst_dir, f"水面 {len(parts)} 面をタイル {len(tiles)} 枚へ分割、"
                   f"断片 {len(tile_polys)} 面、頂点 {verts}、面積 {area:.1f}km2")


if __name__ == "__main__":
    main()
