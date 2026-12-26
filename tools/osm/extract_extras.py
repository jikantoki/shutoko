#!/usr/bin/env python3
"""
OpenStreetMap から「まだ取り込んでいない候補」をまとめて取り出し、
apps/client/public/data/extras/*.json を作るスクリプト（標準ライブラリのみ）。

対象（2026-12-13 の棚卸しで挙がった14カテゴリ全部）:
  1. power            送電鉄塔・送電線・変電所・アンテナ・タンク・桟橋
  2. bridge_tunnel    橋名・トンネル名（bridge:name / tunnel:name 等）
  3. rail_crossing    踏切・駅ホーム
  4. bus              バス停（名前・屋根）とバス路線 relation
  5. subway           地下鉄駅・地下鉄線・路線 relation
  6. place            地名ラベル（町名等）
  7. sports           スポーツ面（pitch / swimming_pool / playground）
  8. attributes       店・施設の属性（opening_hours / brand / operator /
                      name:en / wikidata）。中心点のみ
  9. parking_extra    駐車場の属性（capacity / fee）と駐車区画 parking_space
 10. cycle_ped        自転車・歩行者ネットワーク（cycleway / sidewalk タグ /
                      pedestrian / steps。footway 全件は重いので含めない）
 11. barrier          ガードレール・生垣・塀・擁壁・ボラード・門
 12. misc             小さい取りこぼし（ice_cream 等の店・施設、無名で
                      落としていた神社仏閣・公園・史跡・オフィス等、
                      広告物、ヘリポート、路上盤・監視カメラ、入口、住所）
 13. building_attrs   建物属性（building:part / colour / roof:shape / material）
 14. road_attrs       道路属性（surface / turn:lanes）

使い方:
  python3 tools/osm/extract_extras.py apps/client/public/data/extras
  python3 tools/osm/extract_extras.py <出力フォルダ> --only power,bus
  python3 tools/osm/extract_extras.py <出力フォルダ> --input-geom overpass.json
  python3 tools/osm/extract_extras.py <出力フォルダ> --input-center overpass.json

取得は2系統に分ける。形状が要るカテゴリは out geom、中心点で足りる
カテゴリ（attributes / misc / 駐車場属性）は out center で取得し、
応答を軽くする。どちらも tools/overpass.py の区画分割取得を使う
（進捗・取得URL表示・失敗時の即時エンドポイント切替つき）。

出力はカテゴリごとに1ファイル:
  {"items": [{"id": 123, "t": "w", "k": "tower", "x": .., "z": ..,
              "pts": [x, z, ...]?, "lines": [[x, z, ...], ...]?,
              "stops": [x, z, ...]?, "tags": {...}}, ...]}
  x, z は代表点（ゲーム内座標、x = 東、z = 南、メートル）。
  pts は線・面の外形（1.5m 簡略化）、lines は relation の構成線、
  stops は路線 relation の停留所の点列。tags は将来の描画・検索に
  使う分だけ残す（全タグは入れない）。
  あわせて extras/index.json にカテゴリごとの件数を書く。
  1.6MB を超えるカテゴリは {カテゴリ}-01.json, -02.json, ... に分割し、
  index.json の files に一覧を書く（大きい JSON は push が 413 になるため）。

描画側は未実装（データだけ先に用意する）。クライアントは読まないため、
データが増えてもゲームの読み込み・描画には影響しない。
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
ROUTE_SIMPLIFY = 5.0
# 1ファイルの上限目安。大きすぎると Muse 経由の push が 413 になるため分割する
MAX_FILE_BYTES = 1_600_000

# 将来の描画・検索に使うタグだけ残す
KEEP_TAGS = {
    "name", "name:en", "name:ja", "ref", "operator", "brand", "network",
    "opening_hours", "wikidata", "wikipedia", "website", "phone",
    "colour", "color", "height", "ele", "layer", "level", "covered",
    "lit", "access", "fee", "capacity", "shelter", "surface", "width",
    "sport", "religion", "denomination", "bridge", "tunnel", "bridge:name",
    "tunnel:name", "route", "from", "to", "via", "colour:back",
    "building", "building:part", "building:colour", "building:material",
    "building:levels", "building:height", "roof:shape", "roof:colour",
    "roof:material", "roof:height", "roof:levels", "min_height",
    "highway", "lanes", "maxspeed", "oneway", "turn:lanes", "cycleway",
    "cycleway:left", "cycleway:right", "cycleway:both", "sidewalk",
    "sidewalk:left", "sidewalk:right", "sidewalk:both", "foot", "bicycle",
    "power", "voltage", "cables", "generator:source", "plant:source",
    "man_made", "tower:type", "barrier", "railway", "station", "subway",
    "public_transport", "bus", "amenity", "shop", "leisure", "tourism",
    "historic", "office", "craft", "club", "advertising", "aeroway",
    "emergency", "entrance", "parking", "addr:housenumber", "addr:street",
    "addr:city", "addr:postcode", "place", "population", "wikidata",
    "direction", "material", "fence_type", "hedge", "guard_rail", "bollard",
}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def simplify(pts, tol):
    if len(pts) <= 2:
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


def flat(pts):
    return [round(v, 1) for p in pts for v in p]


# ---------------------------------------------------------------------------
# カテゴリ定義: (キー, 系統 geom/center, セレクタ一覧, 判定関数)
# 判定関数は tags を受け取り、対象なら種別文字列 k、対象外なら None を返す。
# ---------------------------------------------------------------------------

def _in(tags, key, values):
    return tags.get(key) in values


def kind_power(t):
    if _in(t, "power", {"tower", "line", "minor_line", "substation", "plant", "generator"}):
        return t["power"]
    if _in(t, "man_made", {"mast", "antenna", "storage_tank", "silo", "pier"}):
        return t["man_made"]
    return None


def kind_bridge_tunnel(t):
    if t.get("bridge:name"):
        return "bridge_name"
    if t.get("tunnel:name"):
        return "tunnel_name"
    if t.get("bridge") not in (None, "no") and t.get("name"):
        return "bridge_named"
    if t.get("tunnel") not in (None, "no") and t.get("name"):
        return "tunnel_named"
    return None


def kind_rail_crossing(t):
    if t.get("railway") == "level_crossing":
        return "level_crossing"
    if t.get("railway") == "platform" or t.get("public_transport") == "platform":
        return "platform"
    return None


def kind_bus(t):
    if t.get("route") == "bus":
        return "bus_route"
    if t.get("highway") == "bus_stop":
        return "bus_stop"
    return None


def kind_subway(t):
    if t.get("route") == "subway":
        return "subway_route"
    if t.get("railway") == "subway":
        return "subway_line"
    if t.get("station") == "subway" or t.get("subway") == "yes":
        return "subway_station"
    return None


def kind_place(t):
    if _in(t, "place", {"neighbourhood", "suburb", "quarter", "city_block",
                        "borough", "town", "village", "hamlet"}):
        return t["place"]
    return None


def kind_sports(t):
    if _in(t, "leisure", {"pitch", "swimming_pool", "playground"}):
        return t["leisure"]
    return None


_ATTR_KEYS = ("opening_hours", "brand", "operator", "name:en", "wikidata")
_ATTR_HOST_KEYS = ("shop", "amenity", "leisure", "tourism", "office", "craft", "healthcare")


def kind_attributes(t):
    if any(k in t for k in _ATTR_KEYS) and any(k in t for k in _ATTR_HOST_KEYS):
        return t.get("shop") or t.get("amenity") or t.get("leisure") or \
            t.get("tourism") or t.get("office") or t.get("craft") or "facility"
    return None


def kind_parking_extra(t):
    if t.get("amenity") == "parking_space":
        return "parking_space"
    if t.get("amenity") == "parking" and ("capacity" in t or "fee" in t):
        return "parking_attr"
    return None


def kind_cycle_ped(t):
    if _in(t, "highway", {"cycleway", "pedestrian", "steps"}):
        return t["highway"]
    if any(k in t for k in ("cycleway", "cycleway:left", "cycleway:right", "cycleway:both")):
        return "cycleway_tag"
    if any(k in t for k in ("sidewalk", "sidewalk:left", "sidewalk:right", "sidewalk:both")):
        return "sidewalk_tag"
    return None


def kind_barrier(t):
    if _in(t, "barrier", {"guard_rail", "hedge", "fence", "wall",
                          "retaining_wall", "bollard", "gate"}):
        return t["barrier"]
    return None


_MISC_AMENITY = {"ice_cream", "car_wash", "bicycle_repair_station",
                 "social_centre", "training", "waste_disposal",
                 "waste_transfer_station"}
# 名前ありは施設看板側で取り込み済みのため、無名分だけ拾う
_MISC_UNNAMED = (
    ("amenity", {"place_of_worship"}),
    ("leisure", {"park"}),
    ("tourism", {"artwork", "viewpoint"}),
)


def kind_misc(t):
    if t.get("amenity") in _MISC_AMENITY:
        return t["amenity"]
    if t.get("leisure") in {"fitness_station", "outdoor_seating"}:
        return t["leisure"]
    if "emergency" in t:
        return "emergency_" + t["emergency"]
    if "advertising" in t:
        return "advertising_" + t["advertising"]
    if t.get("aeroway") == "helipad":
        return "helipad"
    if _in(t, "man_made", {"street_cabinet", "surveillance"}):
        return t["man_made"]
    if "entrance" in t:
        return "entrance"
    if "addr:housenumber" in t:
        return "address"
    if not t.get("name"):
        for key, values in _MISC_UNNAMED:
            if t.get(key) in values:
                return t[key] + "_unnamed"
        if "historic" in t:
            return "historic_unnamed"
        if "office" in t:
            return "office_unnamed"
        if "craft" in t:
            return "craft_unnamed"
        if "club" in t:
            return "club_unnamed"
    return None


def kind_building_attrs(t):
    if "building:part" in t:
        return "building_part"
    if "building:colour" in t or "roof:shape" in t or "building:material" in t:
        return "building_attr"
    return None


def kind_road_attrs(t):
    if "highway" in t and ("surface" in t or "turn:lanes" in t):
        return "turn_lanes" if "turn:lanes" in t else "surface"
    return None


# セレクタは "{bbox}" を含む Overpass QL の断片
CATEGORIES = [
    ("power", "geom", [
        'nwr["power"~"^(tower|line|minor_line|substation|plant|generator)$"]{bbox}',
        'nwr["man_made"~"^(mast|antenna|storage_tank|silo|pier)$"]{bbox}',
    ], kind_power),
    ("bridge_tunnel", "geom", [
        'way["bridge:name"]{bbox}',
        'way["tunnel:name"]{bbox}',
        'way["bridge"]["bridge"!="no"]["name"]{bbox}',
        'way["tunnel"]["tunnel"!="no"]["name"]{bbox}',
    ], kind_bridge_tunnel),
    ("rail_crossing", "geom", [
        'node["railway"="level_crossing"]{bbox}',
        'nwr["railway"="platform"]{bbox}',
        'nwr["public_transport"="platform"]{bbox}',
    ], kind_rail_crossing),
    ("bus", "geom", [
        'node["highway"="bus_stop"]{bbox}',
        'relation["route"="bus"]{bbox}',
    ], kind_bus),
    ("subway", "geom", [
        'nwr["station"="subway"]{bbox}',
        'way["railway"="subway"]{bbox}',
        'relation["route"="subway"]{bbox}',
    ], kind_subway),
    ("place", "geom", [
        'node["place"~"^(neighbourhood|suburb|quarter|city_block|borough|town|village|hamlet)$"]{bbox}',
    ], kind_place),
    ("sports", "geom", [
        'nwr["leisure"~"^(pitch|swimming_pool|playground)$"]{bbox}',
    ], kind_sports),
    ("attributes", "center", [
        'nwr["opening_hours"]["shop"]{bbox}', 'nwr["opening_hours"]["amenity"]{bbox}',
        'nwr["brand"]["shop"]{bbox}', 'nwr["brand"]["amenity"]{bbox}',
        'nwr["operator"]["shop"]{bbox}', 'nwr["operator"]["amenity"]{bbox}',
        'nwr["name:en"]["shop"]{bbox}', 'nwr["name:en"]["amenity"]{bbox}',
        'nwr["wikidata"]["shop"]{bbox}', 'nwr["wikidata"]["amenity"]{bbox}',
        'nwr["opening_hours"]["leisure"]{bbox}', 'nwr["operator"]["leisure"]{bbox}',
        'nwr["name:en"]["tourism"]{bbox}', 'nwr["operator"]["tourism"]{bbox}',
        'nwr["operator"]["office"]{bbox}', 'nwr["name:en"]["office"]{bbox}',
    ], kind_attributes),
    ("parking_extra", "geom", [
        'nwr["amenity"="parking_space"]{bbox}',
        'nwr["amenity"="parking"]["capacity"]{bbox}',
        'nwr["amenity"="parking"]["fee"]{bbox}',
    ], kind_parking_extra),
    ("cycle_ped", "geom", [
        'way["highway"~"^(cycleway|pedestrian|steps)$"]{bbox}',
        'way["cycleway"]{bbox}', 'way["cycleway:left"]{bbox}',
        'way["cycleway:right"]{bbox}', 'way["cycleway:both"]{bbox}',
        'way["sidewalk"]{bbox}', 'way["sidewalk:left"]{bbox}',
        'way["sidewalk:right"]{bbox}', 'way["sidewalk:both"]{bbox}',
    ], kind_cycle_ped),
    ("barrier", "geom", [
        'nwr["barrier"~"^(guard_rail|hedge|fence|wall|retaining_wall|bollard|gate)$"]{bbox}',
    ], kind_barrier),
    ("misc", "center", [
        'nwr["amenity"~"^(ice_cream|car_wash|bicycle_repair_station|social_centre|training|waste_disposal|waste_transfer_station)$"]{bbox}',
        'nwr["leisure"~"^(fitness_station|outdoor_seating)$"]{bbox}',
        'nwr["emergency"]{bbox}',
        'nwr["advertising"]{bbox}',
        'nwr["aeroway"="helipad"]{bbox}',
        'nwr["man_made"~"^(street_cabinet|surveillance)$"]{bbox}',
        'node["entrance"]{bbox}',
        'nwr["addr:housenumber"]{bbox}',
        'nwr["amenity"="place_of_worship"]{bbox}',
        'nwr["leisure"="park"]{bbox}',
        'nwr["tourism"~"^(artwork|viewpoint)$"]{bbox}',
        'nwr["historic"]{bbox}',
        'nwr["office"]{bbox}',
        'nwr["craft"]{bbox}',
        'nwr["club"]{bbox}',
    ], kind_misc),
    ("building_attrs", "geom", [
        'nwr["building:part"]{bbox}',
        'nwr["building:colour"]{bbox}',
        'nwr["roof:shape"]{bbox}',
        'nwr["building:material"]{bbox}',
    ], kind_building_attrs),
    ("road_attrs", "geom", [
        'way["highway"]["surface"]{bbox}',
        'way["highway"]["turn:lanes"]{bbox}',
    ], kind_road_attrs),
]


def fetch(categories, mode):
    selectors = []
    for _key, cat_mode, sels, _fn in categories:
        if cat_mode == mode:
            selectors.extend(sels)
    if not selectors:
        return []
    out = "out geom;" if mode == "geom" else "out center;"

    def query(bbox):
        body = "\n".join("  " + s.format(bbox=bbox) + ";" for s in selectors)
        return f"[out:json][timeout:180];\n(\n{body}\n);\n{out}"

    rows, cols = divisions_for(BBOX)
    label = "追加候補(形状)" if mode == "geom" else "追加候補(中心点)"
    return fetch_elements(query, BBOX, "shutoko-extras-extract/1.0",
                          rows, cols, label=label)


def convert(el, kind):
    tags = {k: v for k, v in el.get("tags", {}).items() if k in KEEP_TAGS}
    item = {"id": el["id"], "t": el["type"][0], "k": kind}
    pts_all = []
    if el["type"] == "node" and "lat" in el:
        pts_all = [proj(el["lon"], el["lat"])]
    elif el.get("center"):
        pts_all = [proj(el["center"]["lon"], el["center"]["lat"])]
    elif el["type"] == "way" and el.get("geometry"):
        pts = simplify([proj(g["lon"], g["lat"]) for g in el["geometry"]], SIMPLIFY)
        if len(pts) >= 2:
            item["pts"] = flat(pts)
        pts_all = pts
    elif el["type"] == "relation":
        tol = ROUTE_SIMPLIFY if kind.endswith("_route") else SIMPLIFY
        lines, stops = [], []
        for mem in el.get("members", []):
            if mem.get("geometry"):
                pts = simplify([proj(g["lon"], g["lat"]) for g in mem["geometry"]], tol)
                if len(pts) >= 2:
                    lines.append(flat(pts))
                    pts_all.extend(pts)
            elif "lat" in mem:
                p = proj(mem["lon"], mem["lat"])
                stops.append(p)
                pts_all.append(p)
        if lines:
            item["lines"] = lines
        if stops:
            item["stops"] = flat(stops)
    if not pts_all:
        return None
    item["x"] = round(sum(p[0] for p in pts_all) / len(pts_all), 1)
    item["z"] = round(sum(p[1] for p in pts_all) / len(pts_all), 1)
    if tags:
        item["tags"] = tags
    return item


def write_category(out_dir, key, items):
    """カテゴリの items を書き、書いたファイル名一覧を返す（大きければ分割）。"""
    chunks, current, size = [], [], 0
    for item in items:
        n = len(json.dumps(item, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) + 1
        if current and size + n > MAX_FILE_BYTES:
            chunks.append(current)
            current, size = [], 0
        current.append(item)
        size += n
    chunks.append(current)
    names = []
    if len(chunks) == 1:
        names = [f"{key}.json"]
    else:
        names = [f"{key}-{i + 1:02d}.json" for i in range(len(chunks))]
        stale = out_dir / f"{key}.json"
        if stale.exists():
            stale.unlink()
    for name, chunk in zip(names, chunks):
        (out_dir / name).write_text(
            json.dumps({"items": chunk}, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
    return names


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output", help="出力フォルダ（extras/）")
    ap.add_argument("--only", help="カテゴリをカンマ区切りで指定（既定は全部）")
    ap.add_argument("--input-geom", help="形状系の Overpass JSON（取得の代わり）")
    ap.add_argument("--input-center", help="中心点系の Overpass JSON（取得の代わり）")
    args = ap.parse_args()

    categories = CATEGORIES
    if args.only:
        wanted = {s.strip() for s in args.only.split(",") if s.strip()}
        unknown = wanted - {c[0] for c in CATEGORIES}
        if unknown:
            raise SystemExit(f"不明なカテゴリ: {', '.join(sorted(unknown))}"
                             f"（使えるのは {', '.join(c[0] for c in CATEGORIES)}）")
        categories = [c for c in CATEGORIES if c[0] in wanted]

    out_dir = Path(args.output)
    out_dir.mkdir(parents=True, exist_ok=True)
    log(f"追加候補データを作ります → {out_dir}（カテゴリ {len(categories)} 件）")

    elements = {"geom": [], "center": []}
    for mode, input_path in (("geom", args.input_geom), ("center", args.input_center)):
        if not any(c[1] == mode for c in categories):
            continue
        if input_path:
            log(f"{mode} 系は入力ファイルから読みます: {input_path}")
            elements[mode] = json.load(open(input_path, encoding="utf-8")).get("elements", [])
        else:
            elements[mode] = fetch(categories, mode)
        log(f"{mode} 系 {len(elements[mode])} 件を変換します")

    summary = {}
    for key, mode, _sels, kind_fn in categories:
        items = []
        kinds = Counter()
        for el in elements[mode]:
            kind = kind_fn(el.get("tags", {}))
            if not kind:
                continue
            item = convert(el, kind)
            if item:
                items.append(item)
                kinds[kind] += 1
        names = write_category(out_dir, key, items)
        summary[key] = {"count": len(items), "kinds": dict(kinds.most_common()),
                        "files": names}
        log(f"{key}: {len(items)} 件 {dict(kinds.most_common(8))}")
        for name in names:
            wrote(out_dir / name, f"{key} {len(items)} 件")

    # index.json は既存分と合わせて全部のカテゴリを載せる（--only 実行でも欠けない）
    index_path = out_dir / "index.json"
    index = {}
    if index_path.exists():
        try:
            index = json.loads(index_path.read_text(encoding="utf-8")).get("categories", {})
        except (ValueError, AttributeError):
            index = {}
    index.update(summary)
    index_path.write_text(
        json.dumps({"categories": index}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    wrote(index_path, f"カテゴリ {len(index)} 件")
    total = sum(v["count"] for v in summary.values())
    log(f"完了: カテゴリ {len(summary)} 件、合計 {total} 件")


if __name__ == "__main__":
    main()
