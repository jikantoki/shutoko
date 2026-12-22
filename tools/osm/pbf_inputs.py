#!/usr/bin/env python3
"""
関東PBF（Geofabrik の .osm.pbf）から、各抽出スクリプトの --input へ渡す
Overpass JSON 形式（{"elements": [...]}）の入力ファイルを作るスクリプト。

範囲拡大（metro-expanded 等）では Overpass 取得が区画数に比例して重くなり、
ミラー混雑で詰まることがある。道路（extract_osm.py）や住所
（extract_address.py --pbf）と同じく、手元の関東PBFからローカルに切り出す
経路を用意するためのもの。各ステップのタグ条件は、対応する抽出スクリプトの
Overpass クエリをそのまま写している（施設・小物POI はカテゴリ表そのものを
import し、extras はセレクタ文字列を解釈するので、条件がずれにくい）。

使い方:
  pip install osmium
  python3 tools/osm/pbf_inputs.py work/kanto-261207.osm.pbf work/pbf-inputs
  SHUTOKO_AREA=metro-expanded python3 tools/osm/pbf_inputs.py \\
      work/kanto-261207.osm.pbf work/metro-expanded/pbf-inputs
  python3 tools/osm/pbf_inputs.py work/kanto-261207.osm.pbf work/pbf-inputs \\
      --only shops,building-types,extras,exits

範囲は tools/area.py の context（SHUTOKO_AREA で切り替え、既定は現行範囲）。
対象ステップは全部 context 範囲で取得するものなので、bbox は1つで足りる。

出力（出力フォルダの中。ステップ名.json が既定）:
  shops.json            → extract_shops.py <出力> --input shops.json
  facilities.json       → extract_facilities.py <出力> --input facilities.json
  auto.json             → extract_auto.py <出力> --input auto.json
  poi.json              → extract_poi.py <出力> --input poi.json
  parking.json          → extract_parking.py <出力> --input parking.json
  building-types.json   → extract_building_types.py <出力> --input building-types.json
  building-names.json   → extract_building_names.py <出力> --input building-names.json
  extras-geom.json      → extract_extras.py <出力フォルダ> --input-geom extras-geom.json
  extras-center.json    → 同上 --input-center extras-center.json（両方同時に渡せる）
  exits.json            → extract_exits.py <出力> --input exits.json
  rail.json             → extract_rail.py <出力> --input rail.json
  water.json            → extract_water.py <出力> --input water.json
  landuse.json          → extract_landuse.py <出力> --input landuse.json
  stations.json         → extract_stations.py <出力> --input stations.json
  boundaries.json       → extract_boundaries.py <出力> --input boundaries.json
opening-hours は extras の attributes から切り出すだけなので入力は要らない。

要素の形は Overpass の応答に合わせる:
  - out center 系: node は lat/lon、way/relation は center（構成点の
    緯度経度それぞれの最小・最大の平均＝外接矩形の中心。Overpass の
    out center と同じ定義）
  - out geom 系: node は lat/lon、way は nodes（id列）＋ geometry（点列）、
    relation は members（way メンバーは geometry、node メンバーは lat/lon、
    relation メンバーは members を再帰的に含める）
  - exits（out;）: node の lat/lon
範囲判定も Overpass の bbox フィルタに合わせる: node は範囲内、way は
構成点のどれかが範囲内、relation はメンバー（再帰的）のどれかが範囲内。
形は範囲で切り取らず全体を出す（区画分割取得でも形は欠けないのと同じ）。

タグは、受け取る抽出スクリプトが読むキーだけに絞る（建物 way のように
件数が多いもので入力JSONとメモリを膨らませないため。出力は変わらない）。
Overpass 応答の全タグが要る用途には使えない。

走査は複数パスに分ける（1回の実行で全ステップ分を出す）:
  1. relation 候補パス: タグ条件に合う relation と、そのメンバー id を集める
     （relation の範囲判定・中心・形はメンバー座標が要るため先に集める。
      範囲外の候補も一旦集まるので、候補が多いステップだけ --only で分けて
      実行するとメモリを抑えられる）
  2. 入れ子 relation パス: メンバーになっている relation を辿る（必要な分だけ）
  3. node/way パス（座標付き）: node/way 要素を各ステップへ振り分けて
     ストリーミングで書き出す（建物 way 等は保持しない）
  4. メンバー座標パス: relation メンバーの way 形状と node 座標だけを集める
  5. relation 要素を範囲判定して書き出す
PBF に無い構成点・メンバー（抽出範囲の外で切れている等）は、その点・
メンバーを欠いた形で出し、件数を最後に警告として表示する。
"""
import argparse
import json
import re
import sys
from array import array
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from area import PROFILE_NAME, bbox as _area_bbox  # noqa: E402
from progress import log, source_file, wrote  # noqa: E402
# カテゴリ表・セレクタは抽出スクリプト側を正として import する（条件のずれ防止）
import extract_extras  # noqa: E402
import extract_facilities  # noqa: E402
import extract_poi  # noqa: E402

BBOX = _area_bbox("context")

NODE, WAY, RELATION = "node", "way", "relation"
NWR = (NODE, WAY, RELATION)
NW = (NODE, WAY)
WR = (WAY, RELATION)


# ---------------------------------------------------------------------------
# タグ条件（Overpass クエリの写し）
#   条件: ("has", key)            … ["key"]
#         ("eq", key, frozenset)  … ["key"="v"] / ["key"~"^(a|b)$"]
#         ("neq", key, value)     … ["key"!="v"]（タグが無い場合も含む。
#                                     Overpass の != は == の否定）
#   ルール: (要素種別の組, 条件の組) … 条件は AND、ルール同士は OR
#           （Overpass の union と同じく、複数ルールに合っても要素は1回だけ出す）
# ---------------------------------------------------------------------------

def has(key):
    return ("has", key)


def eq(key, *values):
    return ("eq", key, frozenset(values))


def neq(key, value):
    return ("neq", key, value)


def rule(types, *conds):
    return (types, conds)


def category_rules(category):
    """extract_facilities / extract_poi の CATEGORY 表からルールを作る。

    両スクリプトのクエリは「キーごとに値を並べた nwr[...]」なので、
    表そのものから作ればクエリと一致する。
    """
    by_key = {}
    for key, value in category:
        by_key.setdefault(key, []).append(value)
    return [rule(NWR, eq(key, *values)) for key, values in by_key.items()]


def category_keys(category):
    keys = []
    for key, _value in category:
        if key not in keys:
            keys.append(key)
    return keys


_SELECTOR_RE = re.compile(r"^(nwr|node|way|relation)((?:\[[^\]]+\])+)\{bbox\}$")
_COND_RE = re.compile(r'\["([^"]+)"(?:(~|=|!=)"([^"]*)")?\]')
_SELECTOR_TYPES = {"nwr": NWR, "node": (NODE,), "way": (WAY,), "relation": (RELATION,)}


def extras_rules():
    """extract_extras.CATEGORIES のセレクタ文字列を解釈してルールにする。

    セレクタの書き方が想定外になったら、黙って落とさずエラーで止める
    （その場合はこの解釈側を合わせて直すこと）。
    """
    geom_rules, center_rules = [], []
    for _key, mode, selectors, _kind in extract_extras.CATEGORIES:
        for selector in selectors:
            match = _SELECTOR_RE.match(selector)
            if not match:
                raise SystemExit(
                    f"extract_extras のセレクタを解釈できません: {selector!r}"
                    "（tools/osm/pbf_inputs.py の extras_rules を合わせて直してください）"
                )
            conds = []
            for cond_match in _COND_RE.finditer(match.group(2)):
                key, op, value = cond_match.groups()
                if op is None:
                    conds.append(has(key))
                elif op == "=":
                    conds.append(eq(key, value))
                elif op == "!=":
                    conds.append(neq(key, value))
                else:  # "~" は ^(a|b|c)$ 形の値の列挙だけを想定する
                    values_match = re.fullmatch(r"\^\(([^()]*)\)\$", value)
                    values = values_match.group(1).split("|") if values_match else []
                    if not values or any(not re.fullmatch(r"[\w:\-]+", v) for v in values):
                        raise SystemExit(
                            f"extract_extras の正規表現セレクタを解釈できません: {selector!r}"
                            "（tools/osm/pbf_inputs.py の extras_rules を合わせて直してください）"
                        )
                    conds.append(eq(key, *values))
            if not conds:
                raise SystemExit(f"extract_extras のセレクタに条件がありません: {selector!r}")
            target = geom_rules if mode == "geom" else center_rules
            target.append(rule(_SELECTOR_TYPES[match.group(1)], *conds))
    return geom_rules, center_rules


# ---------------------------------------------------------------------------
# ステップ定義
#   form: "center"（out center）/ "geom"（out geom）/ "plain"（out;）
#   tags: 受け取る抽出スクリプトが読むタグキーだけ（順序は出力の並び）
# ---------------------------------------------------------------------------

class Step:
    def __init__(self, name, label, form, rules, tags):
        self.name = name
        self.label = label
        self.form = form
        self.rules = rules
        self.tags = tuple(tags)
        self.filename = f"{name}.json"

    def has_type(self, element_type):
        return any(element_type in types for types, _conds in self.rules)


def build_steps():
    extras_geom_rules, extras_center_rules = extras_rules()
    # extras の convert が残すタグ＋種別判定が読む healthcare
    # （kind_attributes の受け皿キー。KEEP_TAGS には入っていない）
    extras_tags = tuple(sorted(extract_extras.KEEP_TAGS | {"healthcare"}))
    steps = [
        # extract_shops.py: node/way["shop"]、nwr leisure=amusement_arcade/
        # adult_gaming_centre、node/way amenity=飲食・銀行・郵便局・薬局・gambling
        Step("shops", "店", "center", [
            rule(NW, has("shop")),
            rule(NWR, eq("leisure", "amusement_arcade", "adult_gaming_centre")),
            rule(NW, eq("amenity", "restaurant", "cafe", "fast_food", "bar", "pub",
                        "bank", "post_office", "pharmacy", "gambling")),
        ], ("shop", "amenity", "leisure", "gambling", "name", "cuisine")),
        # extract_facilities.py: CATEGORY 表の (キー, 値) を nwr で
        Step("facilities", "施設", "center",
             category_rules(extract_facilities.CATEGORY),
             category_keys(extract_facilities.CATEGORY) + ["name"]),
        # extract_auto.py: node/way amenity=fuel、node/way shop=car/car_repair/car_parts
        Step("auto", "ガソリンスタンド等", "center", [
            rule(NW, eq("amenity", "fuel")),
            rule(NW, eq("shop", "car", "car_repair", "car_parts")),
        ], ("amenity", "shop", "name", "brand", "operator")),
        # extract_poi.py: CATEGORY 表の (キー, 値) を nwr で
        Step("poi", "小物POI", "center",
             category_rules(extract_poi.CATEGORY),
             category_keys(extract_poi.CATEGORY)),
        # extract_parking.py: nwr amenity=parking、out geom
        Step("parking", "駐車場", "geom", [
            rule(NWR, eq("amenity", "parking")),
        ], ("amenity", "parking", "building", "name", "operator", "brand")),
        # extract_building_types.py: way["building"] のみ（node は含まない）
        Step("building-types", "建物種類", "center", [
            rule((WAY,), has("building")),
        ], ("building",)),
        # extract_building_names.py: way/node["building"]["name"]
        Step("building-names", "建物名", "center", [
            rule(NW, has("building"), has("name")),
        ], ("building", "name")),
        # extract_extras.py: 形状系（out geom）と中心点系（out center）
        Step("extras-geom", "追加候補(形状)", "geom", extras_geom_rules, extras_tags),
        Step("extras-center", "追加候補(中心点)", "center", extras_center_rules, extras_tags),
        # extract_exits.py: node highway=motorway_junction、out;
        Step("exits", "出入口・JCT", "plain", [
            rule((NODE,), eq("highway", "motorway_junction")),
        ], ("highway", "name", "name:en", "ref")),
        # extract_rail.py: way railway=rail/subway/light_rail/tram/monorail/
        # narrow_gauge、out geom（narrow_gauge は抽出側で落とされるが
        # クエリどおり含める）
        Step("rail", "鉄道", "geom", [
            rule((WAY,), eq("railway", "rail", "subway", "light_rail", "tram",
                            "monorail", "narrow_gauge")),
        ], ("railway", "tunnel", "location", "layer", "bridge", "embankment",
            "cutting", "electrified", "service", "gauge")),
        # extract_water.py: 海岸線・水域・水路、out geom
        Step("water", "水面", "geom", [
            rule((WAY,), eq("natural", "coastline")),
            rule(WR, eq("natural", "water")),
            rule(WR, eq("waterway", "riverbank")),
            rule((WAY,), eq("waterway", "river", "stream", "canal", "tidal_channel")),
        ], ("natural", "waterway", "width")),
        # extract_landuse.py: way/relation landuse=*、leisure/natural/amenity の
        # 一部、out geom（landuse は値によらず全部。抽出側でカテゴリ判定）
        Step("landuse", "土地利用", "geom", [
            rule(WR, has("landuse")),
            rule(WR, eq("leisure", "park", "garden", "nature_reserve", "pitch",
                        "golf_course", "common")),
            rule(WR, eq("natural", "wood", "grassland", "scrub", "heath",
                        "beach", "sand")),
            rule(WR, eq("amenity", "school", "hospital", "university", "college",
                        "kindergarten", "grave_yard")),
        ], ("landuse", "leisure", "natural", "amenity")),
        # extract_stations.py: node/way railway=station/halt かつ station!=subway
        # （station タグが無いものも含む）、out center tags
        Step("stations", "駅", "center", [
            rule(NW, eq("railway", "station", "halt"), neq("station", "subway")),
        ], ("railway", "station", "name")),
        # extract_boundaries.py: relation boundary=administrative かつ
        # admin_level=4/7/8、out geom
        Step("boundaries", "行政界", "geom", [
            rule((RELATION,), eq("boundary", "administrative"),
                 eq("admin_level", "4", "7", "8")),
        ], ("boundary", "admin_level", "name")),
    ]
    return steps


# --only で使える名前（extras は形状・中心点の2ファイル分）
ONLY_ALIASES = {"extras": ("extras-geom", "extras-center")}


# ---------------------------------------------------------------------------
# 照合（ルールを最初の必須キーで引けるようにして、要素ごとの判定を軽くする）
# ---------------------------------------------------------------------------

def build_index(steps, element_type):
    """タグキー -> [(ステップ, 条件)]。ルールは最初の has/eq 条件のキーで引く。

    そのキーが無い要素はルールに合わないので、要素が持つキー分だけ見ればよい。
    """
    index = {}
    for step in steps:
        for types, conds in step.rules:
            if element_type not in types:
                continue
            first_key = next((c[1] for c in conds if c[0] in ("has", "eq")), None)
            if first_key is None:
                raise SystemExit(f"{step.name}: 必須キーの無いルールは扱えません {conds!r}")
            index.setdefault(first_key, []).append((step, conds))
    return index


def _cond_ok(cond, tags):
    if cond[0] == "has":
        return cond[1] in tags
    if cond[0] == "eq":
        return tags.get(cond[1]) in cond[2]
    return tags.get(cond[1]) != cond[2]  # neq（タグ無しも含む）


def match_steps(index, tags):
    """タグ条件に合うステップ一覧（ステップごとに1回だけ）。"""
    matched = {}
    for key in tags:
        for step, conds in index.get(key, ()):
            if step.name not in matched and all(_cond_ok(c, tags) for c in conds):
                matched[step.name] = step
    return list(matched.values())


def trim_tags(tags, keys):
    return {k: tags[k] for k in keys if k in tags}


def _round7(value):
    return round(value, 7)


class ElementWriter:
    """{"elements": [...]} をストリーミングで書く（全件をメモリに持たない）。"""

    def __init__(self, path):
        self.path = path
        self.count = 0
        self._file = open(path, "w", encoding="utf-8")
        self._file.write('{"elements":[')

    def write(self, element):
        if self.count:
            self._file.write(",")
        self._file.write(json.dumps(element, ensure_ascii=False, separators=(",", ":")))
        self.count += 1

    def close(self):
        self._file.write("]}")
        self._file.close()


def node_element(obj_id, lat, lon, tags):
    element = {"type": NODE, "id": obj_id, "lat": _round7(lat), "lon": _round7(lon)}
    if tags:
        element["tags"] = tags
    return element


def center_element(element_type, obj_id, center_lat, center_lon, tags):
    element = {"type": element_type, "id": obj_id,
               "center": {"lat": _round7(center_lat), "lon": _round7(center_lon)}}
    if tags:
        element["tags"] = tags
    return element


def way_geom_element(obj_id, node_ids, coords, tags):
    element = {"type": WAY, "id": obj_id, "nodes": node_ids,
               "geometry": [{"lat": _round7(lat), "lon": _round7(lon)}
                            for lat, lon in coords]}
    if tags:
        element["tags"] = tags
    return element


# ---------------------------------------------------------------------------
# relation の解決（メンバー座標から範囲判定・中心・members を作る）
# ---------------------------------------------------------------------------

class RelationStore:
    """タグ条件に合った relation 候補と、入れ子 relation、メンバー座標の置き場。

    candidates: id -> {"tags": 絞ったタグ, "members": [(種別文字, ref, role)],
                       "steps": [ステップ名]}
    subrelations: id -> {"members": [...]}（候補のメンバーになっている分だけ）
    member_way_geom: way id -> array('d') [lat, lon, lat, lon, ...]
    member_node_coord: node id -> (lat, lon)
    """

    def __init__(self, bbox):
        self.bbox = bbox  # (南, 西, 北, 東)
        self.candidates = {}
        self.subrelations = {}
        self.member_way_geom = {}
        self.member_node_coord = {}
        self._points_cache = {}

    def members_of(self, relation_id):
        entry = self.candidates.get(relation_id) or self.subrelations.get(relation_id)
        return entry["members"] if entry else None

    def points_summary(self, relation_id, visited=frozenset()):
        """(範囲内か, 最小緯度, 最小経度, 最大緯度, 最大経度) を返す。

        構成点が1つも解決できなければ None。入れ子 relation は再帰し、
        循環していたらその先は辿らない。
        """
        if relation_id in self._points_cache:
            return self._points_cache[relation_id]
        if relation_id in visited:
            return None
        members = self.members_of(relation_id)
        if members is None:
            return None
        south, west, north, east = self.bbox
        any_in = False
        min_lat = min_lon = float("inf")
        max_lat = max_lon = float("-inf")
        found = False
        for type_char, ref, _role in members:
            points = []
            if type_char == "n":
                coord = self.member_node_coord.get(ref)
                if coord:
                    points = [coord]
            elif type_char == "w":
                geom = self.member_way_geom.get(ref)
                if geom:
                    points = [(geom[i], geom[i + 1]) for i in range(0, len(geom), 2)]
            elif type_char == "r":
                sub = self.points_summary(ref, visited | {relation_id})
                if sub:
                    sub_any_in, sub_min_lat, sub_min_lon, sub_max_lat, sub_max_lon = sub
                    any_in = any_in or sub_any_in
                    min_lat, min_lon = min(min_lat, sub_min_lat), min(min_lon, sub_min_lon)
                    max_lat, max_lon = max(max_lat, sub_max_lat), max(max_lon, sub_max_lon)
                    found = True
                continue
            for lat, lon in points:
                found = True
                if south <= lat <= north and west <= lon <= east:
                    any_in = True
                min_lat, min_lon = min(min_lat, lat), min(min_lon, lon)
                max_lat, max_lon = max(max_lat, lat), max(max_lon, lon)
        summary = (any_in, min_lat, min_lon, max_lat, max_lon) if found else None
        if not visited:
            self._points_cache[relation_id] = summary
        return summary

    def build_members(self, relation_id, visited=frozenset()):
        """out geom 形式の members を作る（解決できないメンバーは形なしで残す）。"""
        out = []
        for type_char, ref, role in self.members_of(relation_id) or []:
            if type_char == "w":
                member = {"type": WAY, "ref": ref, "role": role}
                geom = self.member_way_geom.get(ref)
                if geom:
                    member["geometry"] = [
                        {"lat": _round7(geom[i]), "lon": _round7(geom[i + 1])}
                        for i in range(0, len(geom), 2)
                    ]
            elif type_char == "n":
                member = {"type": NODE, "ref": ref, "role": role}
                coord = self.member_node_coord.get(ref)
                if coord:
                    member["lat"], member["lon"] = _round7(coord[0]), _round7(coord[1])
            elif type_char == "r":
                member = {"type": RELATION, "ref": ref, "role": role}
                if ref not in visited and self.members_of(ref) is not None:
                    member["members"] = self.build_members(ref, visited | {relation_id})
            else:
                continue
            out.append(member)
        return out


# ---------------------------------------------------------------------------
# PBF 走査パス
# ---------------------------------------------------------------------------

def _members_of(obj):
    return [(m.type, m.ref, m.role) for m in obj.members]


def collect_relation_candidates(osmium, pbf_path, steps, store):
    """パス1: タグ条件に合う relation を集める（範囲判定は座標が揃ってから）。"""
    index = build_index(steps, RELATION)
    if not index:
        return
    log(f"PBF入力: relation 候補を集めます（対象キー {len(index)} 種）")
    processor = (osmium.FileProcessor(pbf_path, osmium.osm.RELATION)
                 .with_filter(osmium.filter.KeyFilter(*index)))
    scanned = 0
    for obj in processor:
        scanned += 1
        if scanned % 500_000 == 0:
            log(f"PBF入力: relation 走査中 {scanned:,} 件（候補 {len(store.candidates):,} 件）")
        tags = dict(obj.tags)
        matched = match_steps(index, tags)
        if not matched:
            continue
        # 候補のタグは、合ったステップが読むキーの和集合だけ保持する
        keys = []
        for step in matched:
            for key in step.tags:
                if key not in keys:
                    keys.append(key)
        store.candidates[obj.id] = {
            "tags": trim_tags(tags, keys),
            "members": _members_of(obj),
            "steps": [step.name for step in matched],
        }
    by_step = {}
    for entry in store.candidates.values():
        for name in entry["steps"]:
            by_step[name] = by_step.get(name, 0) + 1
    log(f"PBF入力: relation 候補 {len(store.candidates):,} 件"
        f"（ステップ別 {dict(sorted(by_step.items()))}、範囲判定前）")


def collect_subrelations(osmium, pbf_path, store, stats):
    """パス2: 候補のメンバーになっている relation を辿って集める。"""
    missing = set()
    for _ in range(10):
        referenced = {
            ref
            for entry in list(store.candidates.values()) + list(store.subrelations.values())
            for type_char, ref, _role in entry["members"] if type_char == "r"
        }
        wanted = referenced - set(store.candidates) - set(store.subrelations) - missing
        if not wanted:
            break
        log(f"PBF入力: 入れ子 relation {len(wanted):,} 件を集めます")
        processor = (osmium.FileProcessor(pbf_path, osmium.osm.RELATION)
                     .with_filter(osmium.filter.IdFilter(wanted)))
        found = 0
        for obj in processor:
            if obj.id in wanted and obj.id not in store.subrelations:
                store.subrelations[obj.id] = {"members": _members_of(obj)}
                found += 1
        missing |= wanted - set(store.subrelations)
        log(f"PBF入力: 入れ子 relation {found:,} 件取得（累計 {len(store.subrelations):,} 件）")
        if not found:
            break
    stats["missing_relations"] = len(missing)


def needed_member_ids(store):
    ways, nodes = set(), set()
    for entry in list(store.candidates.values()) + list(store.subrelations.values()):
        for type_char, ref, _role in entry["members"]:
            if type_char == "w":
                ways.add(ref)
            elif type_char == "n":
                nodes.add(ref)
    return ways, nodes


def node_way_pass(osmium, pbf_path, steps, writers, bbox, stats):
    """パス3: node/way 要素を各ステップへ振り分けて書き出す（保持しない）。"""
    node_index = build_index(steps, NODE)
    way_index = build_index(steps, WAY)
    keys = sorted(set(node_index) | set(way_index))
    if not keys:
        return
    south, west, north, east = bbox
    log(f"PBF入力: node/way を振り分けます（対象キー {len(keys)} 種、範囲 {bbox}）")
    processor = (osmium.FileProcessor(pbf_path, osmium.osm.NODE | osmium.osm.WAY)
                 .with_locations()
                 .with_filter(osmium.filter.KeyFilter(*keys)))
    scanned = 0
    for obj in processor:
        scanned += 1
        if scanned % 1_000_000 == 0:
            emitted = sum(w.count for w in writers.values())
            log(f"PBF入力: node/way 走査中 {scanned:,} 件（書き出し累計 {emitted:,} 件）")
        if obj.is_node():
            if not node_index or not obj.location.valid():
                continue
            lat, lon = obj.location.lat, obj.location.lon
            if not (south <= lat <= north and west <= lon <= east):
                continue
            tags = dict(obj.tags)
            for step in match_steps(node_index, tags):
                writers[step.name].write(
                    node_element(obj.id, lat, lon, trim_tags(tags, step.tags)))
        elif obj.is_way():
            if not way_index:
                continue
            tags = dict(obj.tags)
            matched = match_steps(way_index, tags)
            if not matched:
                continue
            need_geom = any(step.form == "geom" for step in matched)
            need_refs = any(step.form in ("geom", "plain") for step in matched)
            refs, coords = [], []
            any_in = False
            min_lat = min_lon = float("inf")
            max_lat = max_lon = float("-inf")
            found = missing = 0
            for nd in obj.nodes:
                if need_refs:
                    refs.append(nd.ref)
                loc = nd.location
                if not loc.valid():
                    missing += 1
                    continue
                lat, lon = loc.lat, loc.lon
                found += 1
                if south <= lat <= north and west <= lon <= east:
                    any_in = True
                min_lat, min_lon = min(min_lat, lat), min(min_lon, lon)
                max_lat, max_lon = max(max_lat, lat), max(max_lon, lon)
                if need_geom:
                    coords.append((lat, lon))
            if not found:
                stats["way_no_coords"] += 1
                continue
            if not any_in:
                continue
            stats["way_missing_nodes"] += missing
            for step in matched:
                trimmed = trim_tags(tags, step.tags)
                if step.form == "geom":
                    element = way_geom_element(obj.id, refs, coords, trimmed)
                elif step.form == "center":
                    element = center_element(
                        WAY, obj.id, (min_lat + max_lat) / 2,
                        (min_lon + max_lon) / 2, trimmed)
                else:  # plain（out; の way は nodes とタグだけ）
                    element = {"type": WAY, "id": obj.id, "nodes": refs}
                    if trimmed:
                        element["tags"] = trimmed
                writers[step.name].write(element)
    emitted = sum(w.count for w in writers.values())
    log(f"PBF入力: node/way 走査完了 {scanned:,} 件（書き出し累計 {emitted:,} 件）")


def member_pass(osmium, pbf_path, store, needed_ways, needed_nodes, stats):
    """パス4: relation メンバーの way 形状と node 座標だけを集める。"""
    if not needed_ways and not needed_nodes:
        stats["missing_member_ways"] = stats["missing_member_nodes"] = 0
        return
    log(f"PBF入力: relation メンバーの座標を集めます"
        f"（way {len(needed_ways):,} 本・node {len(needed_nodes):,} 個）")
    processor = (osmium.FileProcessor(pbf_path, osmium.osm.NODE | osmium.osm.WAY)
                 .with_locations()
                 .with_filter(osmium.filter.IdFilter(needed_ways | needed_nodes)))
    for obj in processor:
        if obj.is_way() and obj.id in needed_ways:
            geom = array("d")
            for nd in obj.nodes:
                if nd.location.valid():
                    geom.extend((nd.location.lat, nd.location.lon))
                else:
                    stats["member_way_missing_nodes"] += 1
            if geom:
                store.member_way_geom[obj.id] = geom
        elif obj.is_node() and obj.id in needed_nodes and obj.location.valid():
            store.member_node_coord[obj.id] = (obj.location.lat, obj.location.lon)
    stats["missing_member_ways"] = len(needed_ways - set(store.member_way_geom))
    stats["missing_member_nodes"] = len(needed_nodes - set(store.member_node_coord))
    log(f"PBF入力: メンバー座標 way {len(store.member_way_geom):,} 本・"
        f"node {len(store.member_node_coord):,} 個取得")


def emit_relations(steps_by_name, writers, store, stats):
    """パス5: relation 候補を範囲判定して各ステップへ書き出す。"""
    for relation_id, entry in store.candidates.items():
        summary = store.points_summary(relation_id)
        if summary is None:
            stats["relation_no_points"] += 1
            continue
        any_in, min_lat, min_lon, max_lat, max_lon = summary
        if not any_in:
            stats["relation_outside"] += 1
            continue
        for step_name in entry["steps"]:
            step = steps_by_name[step_name]
            trimmed = trim_tags(entry["tags"], step.tags)
            if step.form == "geom":
                element = {"type": RELATION, "id": relation_id,
                           "members": store.build_members(relation_id)}
                if trimmed:
                    element["tags"] = trimmed
            elif step.form == "center":
                element = center_element(
                    RELATION, relation_id, (min_lat + max_lat) / 2,
                    (min_lon + max_lon) / 2, trimmed)
            else:  # plain（out; の relation は members の参照だけ）
                element = {"type": RELATION, "id": relation_id,
                           "members": [{"type": {"n": NODE, "w": WAY, "r": RELATION}[t],
                                        "ref": ref, "role": role}
                                       for t, ref, role in entry["members"]
                                       if t in ("n", "w", "r")]}
                if trimmed:
                    element["tags"] = trimmed
            writers[step_name].write(element)


def main():
    ap = argparse.ArgumentParser(
        description="関東PBFから各抽出スクリプトの --input 用JSONを作る")
    ap.add_argument("pbf", help="関東 .osm.pbf（Geofabrik）")
    ap.add_argument("outdir", help="入力JSONの出力フォルダ（例 work/pbf-inputs）")
    ap.add_argument("--only", help="ステップをカンマ区切りで指定（既定は全部。"
                                   "extras は extras-geom と extras-center の両方）")
    args = ap.parse_args()

    all_steps = build_steps()
    steps_by_name = {step.name: step for step in all_steps}
    if args.only:
        wanted = []
        for name in (s.strip() for s in args.only.split(",")):
            if not name:
                continue
            wanted.extend(ONLY_ALIASES.get(name, (name,)))
        unknown = [name for name in wanted if name not in steps_by_name]
        if unknown:
            raise SystemExit(
                f"不明なステップ: {', '.join(unknown)}"
                f"（使えるのは {', '.join(steps_by_name)} と extras）")
        steps = [steps_by_name[name] for name in dict.fromkeys(wanted)]
    else:
        steps = all_steps
    selected_by_name = {step.name: step for step in steps}

    pbf_path = Path(args.pbf)
    if not pbf_path.is_file():
        raise SystemExit(f"PBFファイルがありません: {pbf_path}")
    try:
        import osmium
    except ImportError:
        raise SystemExit("osmium が必要です: pip install osmium してから再実行してください")
    out_dir = Path(args.outdir)
    out_dir.mkdir(parents=True, exist_ok=True)

    log(f"PBF入力JSONを作ります → {out_dir}"
        f"（範囲プロファイル {PROFILE_NAME}、context {BBOX}、"
        f"ステップ {', '.join(step.name for step in steps)}）")
    source_file(str(pbf_path), "Geofabrik の関東 .osm.pbf。外部URLからは取得しません")

    stats = {
        "way_no_coords": 0, "way_missing_nodes": 0,
        "member_way_missing_nodes": 0, "missing_member_ways": 0,
        "missing_member_nodes": 0, "missing_relations": 0,
        "relation_no_points": 0, "relation_outside": 0,
    }
    store = RelationStore(BBOX)
    writers = {step.name: ElementWriter(out_dir / step.filename) for step in steps}
    try:
        if any(step.has_type(RELATION) for step in steps):
            collect_relation_candidates(osmium, str(pbf_path), steps, store)
            if store.candidates:
                collect_subrelations(osmium, str(pbf_path), store, stats)
        node_way_pass(osmium, str(pbf_path), steps, writers, BBOX, stats)
        if store.candidates:
            needed_ways, needed_nodes = needed_member_ids(store)
            member_pass(osmium, str(pbf_path), store, needed_ways, needed_nodes, stats)
            emit_relations(selected_by_name, writers, store, stats)
    finally:
        for writer in writers.values():
            writer.close()

    for step in steps:
        writer = writers[step.name]
        wrote(writer.path, f"{step.label} {writer.count:,} 件")
    # PBF から取れなかった分の理由（件数は最後にまとめて出す）
    warnings = [
        ("way_no_coords", "構成点の座標がPBFに無く出せなかった way"),
        ("way_missing_nodes", "出した way のうち PBF に無かった構成点"),
        ("member_way_missing_nodes", "relation メンバー way のうち PBF に無かった構成点"),
        ("missing_member_ways", "PBF に無かった relation メンバー way（形なしで出した）"),
        ("missing_member_nodes", "PBF に無かった relation メンバー node（座標なしで出した）"),
        ("missing_relations", "PBF に無かった入れ子 relation（中身なしで出した）"),
        ("relation_no_points", "構成点が1つも解決できず出せなかった relation"),
    ]
    for key, label in warnings:
        if stats[key]:
            log(f"PBF入力: 注意: {label}: {stats[key]:,} 件")
    log(f"PBF入力: 完了（範囲外で出さなかった relation 候補 {stats['relation_outside']:,} 件）")


if __name__ == "__main__":
    main()
