#!/usr/bin/env python3
"""PLATEAU が無い自治体の建物を OSM の足元形状で補完する入力を作る。

対象は、2026-12-23 時点で PLATEAU 建築物モデルが無い
市川・船橋・浦安・松戸・習志野・市原・袖ヶ浦・大和の8市と、
千葉市の中央区以外の5区（花見川・稲毛・若葉・緑・美浜）。
対象判定は extract_boundaries.py が作る boundaries.json の行政界リングで
行うため、PLATEAU がある自治体・千葉市中央区の建物は混ざらない。
境界をまたぐ建物は足元の重心が入る自治体で判定する。

使い方:
  py tools/osm/extract_osm_buildings.py work/kanto-261207.osm.pbf \
      work/metro-expanded/osm-building-supplement.json \
      --boundaries work/metro-expanded/boundaries.json

出力は convert-bldg.ts --osm-supplement が読む形式:
  {"buildings": [[高さm, 用途クラス, [x,z,x,z,...], 種類コード, 階数, 公共施設種別], ...],
   "stats": {...}}
種類コードは building=* の区別（0不明 / 1一戸建て系 / 2集合住宅 /
3 residential / 4長屋・二戸建て）で、建物分類（一軒家／アパート寄り／
マンション寄り）の判定に使う。階数は building:levels（無ければ0）。
座標はゲーム内座標（x=東、z=南、メートル、0.1m丸め）。
高さは height タグ、次に building:levels（用途別の階高）、
どちらも無ければ用途と足元面積からの推定。推定分には建物ID由来の
±10%のばらつきを付けて、同じ高さの箱が並ばないようにする。
中庭（inner ring）は LOD1 形式に穴が無いため外形だけを使う。
"""
import argparse
import hashlib
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from area import ORIGIN_LAT, ORIGIN_LON  # noqa: E402
from progress import log, source_file, wrote  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from public_facility import kind_from_tags  # noqa: E402

M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

# (都県, 市区町村, admin_level)。千葉市は中央区だけ PLATEAU があるため
# 市全体ではなく、中央区以外の区を対象にする。
TARGET_AREAS = {
    ("千葉県", "市川市", 7),
    ("千葉県", "船橋市", 7),
    ("千葉県", "浦安市", 7),
    ("千葉県", "松戸市", 7),
    ("千葉県", "習志野市", 7),
    ("千葉県", "市原市", 7),
    ("千葉県", "袖ヶ浦市", 7),
    ("神奈川県", "大和市", 7),
    ("千葉県", "千葉市花見川区", 8),
    ("千葉県", "千葉市稲毛区", 8),
    ("千葉県", "千葉市若葉区", 8),
    ("千葉県", "千葉市緑区", 8),
    ("千葉県", "千葉市美浜区", 8),
}

# building=* → 用途クラス（convert-bldg.ts と同じ 1〜11）
BUILDING_USAGE = {
    "house": 1, "detached": 1, "residential": 1, "terrace": 1,
    "bungalow": 1, "semidetached_house": 1, "farm": 1, "cabin": 1,
    "apartments": 2, "dormitory": 2,
    "commercial": 3, "retail": 3, "kiosk": 3, "supermarket": 3,
    "office": 4,
    "hotel": 5,
    "hospital": 6, "church": 6, "temple": 6, "shrine": 6, "chapel": 6,
    "mosque": 6, "cathedral": 6,
    "school": 7, "university": 7, "kindergarten": 7, "college": 7,
    "government": 8, "public": 8, "civic": 8, "fire_station": 8,
    "warehouse": 9, "train_station": 9, "transportation": 9, "hangar": 9,
    "industrial": 10, "factory": 10, "manufacture": 10,
    "garage": 11, "garages": 11, "shed": 11, "hut": 11, "roof": 11,
    "greenhouse": 11, "barn": 11, "stable": 11, "service": 11,
    "parking": 11, "carport": 11,
}
# 建物として出さない値（無い・壊れている・まだ建っていない）
SKIP_BUILDING = {
    "no", "demolished", "destroyed", "ruins", "abandoned", "construction",
    "proposed", "planned", "bridge", "collapsed",
}
# building=* → 種類コード（packages/shared/src/buildingClass.ts の OSM_KIND_* と共通。
# 用途クラスへ潰すと一戸建てと集合住宅の区別が消えるため別に保持する）
BUILDING_KIND = {
    "house": 1, "detached": 1, "bungalow": 1, "cabin": 1, "farm": 1,
    "apartments": 2, "dormitory": 2,
    "residential": 3,
    "terrace": 4, "semidetached_house": 4,
}


def building_kind(tags):
    return BUILDING_KIND.get(tags.get("building", ""), 0)


# building:levels を高さに直すときの階高（m）。用途で天井高が違う
FLOOR_HEIGHT = {1: 3.0, 2: 3.0, 3: 3.6, 4: 3.6, 5: 3.2, 6: 3.8,
                7: 3.6, 8: 3.6, 9: 5.0, 10: 5.0, 11: 3.0, 0: 3.2}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON,
            -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def usage_class(tags):
    usage = BUILDING_USAGE.get(tags.get("building", ""), 0)
    if usage:
        return usage
    if tags.get("shop"):
        return 3
    if tags.get("office"):
        return 4
    if tags.get("tourism") in ("hotel", "hostel", "guest_house"):
        return 5
    amenity = tags.get("amenity", "")
    if amenity in ("school", "university", "college", "kindergarten"):
        return 7
    if amenity in ("hospital", "clinic", "place_of_worship"):
        return 6
    if amenity in ("townhall", "courthouse", "police", "fire_station",
                   "post_office"):
        return 8
    if tags.get("industrial") or tags.get("landuse") == "industrial":
        return 10
    return 0


_NUMBER_RE = re.compile(r"-?\d+(?:\.\d+)?")


def parse_measure(value):
    """height 系タグをメートルに直す。読めなければ None。

    "12", "12 m", "12.5m", "40 ft", "12;15"（最大を取る）に対応する。
    """
    if not value:
        return None
    text = str(value).strip().lower()
    factor = 0.3048 if ("ft" in text or "feet" in text or "'" in text) else 1.0
    nums = [float(n) for n in _NUMBER_RE.findall(text)]
    nums = [n for n in nums if 0 < n < 1000]
    if not nums:
        return None
    return max(nums) * factor


def parse_levels(value):
    if not value:
        return None
    nums = [float(n) for n in _NUMBER_RE.findall(str(value))]
    nums = [n for n in nums if 0 < n <= 200]
    return max(nums) if nums else None


def _steps(area, table):
    for limit, height in table:
        if area < limit:
            return height
    return table[-1][1]


def estimate_height(usage, area, building_value=""):
    """height / levels が無い建物の高さ推定（用途と足元面積から）。

    PLATEAU 地域の低層住宅・中層ビルと大きく浮かない範囲に収める。
    大きな足元でも高層とは限らないため、面積だけで高くしすぎない。
    """
    if building_value in ("garage", "garages", "shed", "hut", "carport",
                          "roof", "greenhouse"):
        return 3.0
    if usage == 1:
        return _steps(area, [(60, 5.5), (120, 6.5), (float("inf"), 7.5)])
    if usage == 2:
        return _steps(area, [(200, 9.0), (500, 12.0), (1000, 15.0),
                             (float("inf"), 18.0)])
    if usage == 3:
        return _steps(area, [(200, 4.5), (1000, 6.0), (5000, 9.0),
                             (float("inf"), 12.0)])
    if usage == 4:
        return _steps(area, [(200, 9.0), (1000, 15.0), (5000, 24.0),
                             (float("inf"), 36.0)])
    if usage == 5:
        return _steps(area, [(500, 12.0), (2000, 18.0), (float("inf"), 27.0)])
    if usage == 6:
        return _steps(area, [(500, 9.0), (3000, 15.0), (float("inf"), 21.0)])
    if usage == 7:
        return _steps(area, [(1000, 7.2), (5000, 10.8), (float("inf"), 14.4)])
    if usage == 8:
        return _steps(area, [(500, 9.0), (3000, 12.0), (float("inf"), 18.0)])
    if usage in (9, 10):
        return _steps(area, [(500, 7.0), (5000, 9.0), (float("inf"), 12.0)])
    if usage == 11:
        return _steps(area, [(200, 4.0), (float("inf"), 6.0)])
    return _steps(area, [(50, 5.5), (100, 6.5), (200, 7.5), (500, 9.0),
                         (1000, 10.5), (3000, 12.0), (float("inf"), 15.0)])


def building_height(tags, usage, area, element_key):
    """(高さm, 根拠) を返す。根拠は height / levels / estimate。"""
    height = parse_measure(tags.get("height"))
    if height is not None:
        min_height = parse_measure(tags.get("min_height")) or 0.0
        height -= min_height
        if height >= 2.0:
            return min(height, 300.0), "height"
    levels = parse_levels(tags.get("building:levels"))
    if levels is not None:
        roof_levels = parse_levels(tags.get("roof:levels")) or 0.0
        height = (levels + roof_levels * 0.5) * FLOOR_HEIGHT.get(usage, 3.2)
        return max(2.5, min(height, 300.0)), "levels"
    base = estimate_height(usage, area, tags.get("building", ""))
    # 同じ推定高さの箱が並ばないよう、ID 由来で ±10% 散らす（再現性あり）
    digest = hashlib.md5(element_key.encode()).digest()
    ratio = 0.9 + (digest[0] / 255.0) * 0.2
    return max(2.5, base * ratio), "estimate"


def polygon_area_centroid(pts):
    """足元ポリゴン（x,z の並び）の面積と重心。"""
    twice_area = 0.0
    cx = cz = 0.0
    n = len(pts) // 2
    for i in range(n):
        j = (i + 1) % n
        x1, z1 = pts[i * 2], pts[i * 2 + 1]
        x2, z2 = pts[j * 2], pts[j * 2 + 1]
        cross = x1 * z2 - x2 * z1
        twice_area += cross
        cx += (x1 + x2) * cross
        cz += (z1 + z2) * cross
    if abs(twice_area) < 1e-9:
        return 0.0, (sum(pts[0::2]) / n, sum(pts[1::2]) / n)
    return abs(twice_area) / 2.0, (cx / (3 * twice_area), cz / (3 * twice_area))


def clean_ring(coords):
    """緯度経度の点列をゲーム内座標の足元にする（重複点・閉じ点を除く）。"""
    pts = []
    for lat, lon in coords:
        x, z = proj(lon, lat)
        if pts and math.hypot(x - pts[-2], z - pts[-1]) < 0.3:
            continue
        pts.extend((round(x, 1), round(z, 1)))
    if len(pts) >= 4 and math.hypot(pts[0] - pts[-2], pts[1] - pts[-1]) < 0.3:
        pts = pts[:-2]
    return pts if len(pts) >= 6 else None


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


class TargetAreas:
    """boundaries.json の対象自治体リングで内包判定する（格子索引つき）。"""

    CELL = 2000.0

    def __init__(self, boundaries_path):
        with open(boundaries_path, encoding="utf-8") as f:
            data = json.load(f)
        areas = data["areas"]
        # OSM の行政界名は表記ゆれがある（例: 袖ケ浦市）。ヶ/ケ を寄せて照合し、
        # 出力の自治体名は TARGET_AREAS 側の表記にそろえる
        def normalize(name):
            return name.replace("ヶ", "ケ")

        wanted = {(p, normalize(m), level): (p, m)
                  for p, m, level in TARGET_AREAS}
        self.rings = {}  # (pref, muni) -> [ring, ...]
        for area_index, pts in data["rings"]:
            pref, muni, level = areas[area_index]
            key = wanted.get((pref, normalize(muni), level))
            if key:
                self.rings.setdefault(key, []).append(pts)
        missing = {(p, m) for p, m, _ in TARGET_AREAS} - set(self.rings)
        if missing:
            raise SystemExit(
                f"行政界データに対象自治体がありません: {sorted(missing)}"
                "（metro-expanded 範囲の boundaries.json を渡してください）")
        self.grid = {}
        self.big = []
        for key, rings in self.rings.items():
            for ring in rings:
                xs, zs = ring[0::2], ring[1::2]
                gx0, gx1 = int(min(xs) // self.CELL), int(max(xs) // self.CELL)
                gz0, gz1 = int(min(zs) // self.CELL), int(max(zs) // self.CELL)
                if (gx1 - gx0 + 1) * (gz1 - gz0 + 1) > 400:
                    self.big.append((key, ring))
                    continue
                for gx in range(gx0, gx1 + 1):
                    for gz in range(gz0, gz1 + 1):
                        self.grid.setdefault((gx, gz), []).append((key, ring))

    @staticmethod
    def _inside(ring, x, z):
        inside = False
        n = len(ring) // 2
        for i in range(n):
            j = (i + 1) % n
            x1, z1 = ring[i * 2], ring[i * 2 + 1]
            x2, z2 = ring[j * 2], ring[j * 2 + 1]
            if (z1 > z) != (z2 > z) and x < x1 + (z - z1) * (x2 - x1) / (z2 - z1):
                inside = not inside
        return inside

    def find(self, x, z):
        """重心が入る対象自治体名。対象外（PLATEAU 地域含む）は None。

        外側リングと穴を偶奇で数えるため、同じ自治体の全リングを見る。
        """
        cell = (int(x // self.CELL), int(z // self.CELL))
        candidates = {key for key, _ in self.grid.get(cell, [])}
        candidates.update(key for key, _ in self.big)
        for key in candidates:
            inside = False
            for ring in self.rings[key]:
                if self._inside(ring, x, z):
                    inside = not inside
            if inside:
                return key[1]
        return None


def is_building(tags):
    value = tags.get("building")
    return bool(value) and value not in SKIP_BUILDING


def main():
    ap = argparse.ArgumentParser(
        description="PLATEAU が無い自治体の OSM 建物補完入力を作る")
    ap.add_argument("pbf", help="関東 .osm.pbf（Geofabrik）")
    ap.add_argument("output", help="出力 JSON（convert-bldg.ts --osm-supplement 用）")
    ap.add_argument("--boundaries", required=True,
                    help="metro-expanded 範囲の boundaries.json")
    args = ap.parse_args()

    try:
        import osmium
    except ImportError:
        raise SystemExit("osmium が必要です: pip install osmium してから再実行してください")
    source_file(args.pbf, "Geofabrik の関東 .osm.pbf。外部URLからは取得しません")
    targets = TargetAreas(args.boundaries)
    log(f"OSM建物補完を作ります → {args.output}"
        f"（対象 {len(TARGET_AREAS)} 自治体・区、行政界 {args.boundaries}）")

    # パス1: building relation（multipolygon）を集める
    relations = {}
    member_way_ids = set()
    processor = (osmium.FileProcessor(args.pbf, osmium.osm.RELATION)
                 .with_filter(osmium.filter.KeyFilter("building")))
    for obj in processor:
        tags = dict(obj.tags)
        if not is_building(tags):
            continue
        outer, inner = [], []
        for m in obj.members:
            if m.type != "w":
                continue
            if m.role == "inner":
                inner.append(m.ref)
            elif m.role in ("outer", ""):
                outer.append(m.ref)
            else:
                continue
            member_way_ids.add(m.ref)
        if outer:
            relations[obj.id] = {"tags": tags, "outer": outer, "inner": inner}
    log(f"OSM建物補完: building relation {len(relations):,} 件"
        f"（構成 way {len(member_way_ids):,} 本）")

    buildings = []
    stats = Counter()
    by_city = Counter()
    by_basis = Counter()
    by_usage = Counter()
    by_kind = Counter()
    heights = []

    def accept(element_key, tags, coords_list):
        """足元リング群（複数 outer は棟ごとに分ける）を対象判定して足す。"""
        usage = usage_class(tags)
        for coords in coords_list:
            pts = clean_ring(coords)
            if not pts:
                stats["ring_too_small"] += 1
                continue
            area, (cx, cz) = polygon_area_centroid(pts)
            if area < 4.0:
                stats["area_too_small"] += 1
                continue
            city = targets.find(cx, cz)
            if city is None:
                stats["outside_target"] += 1
                continue
            height, basis = building_height(tags, usage, area, element_key)
            levels = parse_levels(tags.get("building:levels")) or 0
            kind = building_kind(tags)
            buildings.append([round(height, 1), usage, pts, kind,
                              int(levels) if levels <= 200 else 0,
                              kind_from_tags(tags)])
            by_kind[kind] += 1
            by_city[city] += 1
            by_basis[basis] += 1
            by_usage[usage] += 1
            heights.append(height)

    # パス2: building way（relation 構成 way は後段で使うため形状だけ保持）
    member_geom = {}
    processor = (osmium.FileProcessor(args.pbf, osmium.osm.NODE | osmium.osm.WAY)
                 .with_locations()
                 .with_filter(osmium.filter.KeyFilter("building")))
    scanned = 0
    for obj in processor:
        if not obj.is_way():
            continue
        scanned += 1
        if scanned % 1_000_000 == 0:
            log(f"OSM建物補完: building way 走査中 {scanned:,} 件"
                f"（採用 {len(buildings):,} 棟）")
        tags = dict(obj.tags)
        if not is_building(tags):
            continue
        coords = [(nd.location.lat, nd.location.lon)
                  for nd in obj.nodes if nd.location.valid()]
        if len(coords) < 4 or coords[0] != coords[-1]:
            stats["way_not_closed"] += 1
            continue
        if obj.id in member_way_ids:
            # relation 側で出すので二重にしない。形状は relation 用に残す
            member_geom[obj.id] = coords
            continue
        accept(f"w{obj.id}", tags, [coords])
    log(f"OSM建物補完: building way 走査完了 {scanned:,} 件"
        f"（採用 {len(buildings):,} 棟）")

    # relation 構成 way のうち building タグが無いものは別途座標を取る
    missing = member_way_ids - set(member_geom)
    if missing:
        processor = (osmium.FileProcessor(args.pbf, osmium.osm.NODE | osmium.osm.WAY)
                     .with_locations()
                     .with_filter(osmium.filter.IdFilter(missing)))
        for obj in processor:
            if obj.is_way() and obj.id in missing:
                coords = [(nd.location.lat, nd.location.lon)
                          for nd in obj.nodes if nd.location.valid()]
                if len(coords) >= 2:
                    member_geom[obj.id] = coords
        log(f"OSM建物補完: relation 構成 way 座標 {len(member_geom):,}"
            f"/{len(member_way_ids):,} 本取得")

    for rel_id, rel in relations.items():
        outer_segs = [member_geom[ref] for ref in rel["outer"]
                      if ref in member_geom]
        if not outer_segs:
            stats["relation_no_outer"] += 1
            continue
        if rel["inner"]:
            stats["relation_with_inner"] += 1
        rings = [r for r in assemble_rings(outer_segs)
                 if len(r) >= 4 and r[0] == r[-1]]
        if not rings:
            stats["relation_ring_broken"] += 1
            continue
        accept(f"r{rel_id}", rel["tags"], rings)

    heights.sort()
    def pct(p):
        return round(heights[min(len(heights) - 1, int(len(heights) * p))], 1) \
            if heights else None

    summary = {
        "buildings": len(buildings),
        "by_city": dict(sorted(by_city.items())),
        "by_height_basis": dict(sorted(by_basis.items())),
        "by_usage": {str(k): v for k, v in sorted(by_usage.items())},
        "by_kind": {str(k): v for k, v in sorted(by_kind.items())},
        "height_m": {
            "min": pct(0), "p25": pct(0.25), "median": pct(0.5),
            "p75": pct(0.75), "p95": pct(0.95), "max": pct(1),
        },
        "skipped": dict(sorted(stats.items())),
    }
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"buildings": buildings, "stats": summary}, f,
                  ensure_ascii=False, separators=(",", ":"))
    wrote(args.output, f"補完建物 {len(buildings):,} 棟")
    log(f"OSM建物補完: 自治体別 {summary['by_city']}")
    log(f"OSM建物補完: 高さ根拠 {summary['by_height_basis']} / "
        f"高さ分布 {summary['height_m']}")
    log(f"OSM建物補完: 除外 {summary['skipped']}")


if __name__ == "__main__":
    main()
