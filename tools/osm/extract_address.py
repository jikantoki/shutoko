#!/usr/bin/env python3
"""座標→住所（都県＋市区町村＋町名）引き用の軽量ファイルを作る。

生成方法は2つある。

1. 一都三県（東京都・神奈川県・千葉県・埼玉県）全体。関東の .osm.pbf から
   行政界（boundary=administrative。都県=admin_level 4、郡=6、
   市区町村・特別区=7、政令指定都市の区=8）と地名点（place=neighbourhood /
   quarter / suburb / hamlet / city_block）を読み、地名点がどの行政界に
   入るか（内包判定）で都県・市区町村を焼き込む。Overpass は使わない
   （混雑で数時間かかることがあるため。関東PBFは Geofabrik から落とす）。

     pip install osmium
     python3 tools/osm/extract_address.py --pbf work/kanto-xxxx.osm.pbf

   以前は23区の地名点だけに近傍住所点の区名を多数決で付けていたため、
   県境の外にある地名点（西川口など）にも都内の区名が付いて
   「東京都北区西川口六丁目」のような誤表示になっていた。内包判定なら
   県境を正しく判定できる。

2. extras フォルダから（従来方式）。extras/place.json の地名点に、
   近傍の住所点（misc-*.json の address）の市区町村名を距離重み付き
   多数決で焼き込む。範囲は extras の取得範囲（23区＋近隣）までで、
   一都三県全体にはならない。data:extras で place / misc を作り直した
   あとに実行すると、一都三県版を狭い範囲で上書きしてしまうので注意。

     python3 tools/osm/extract_address.py [extrasフォルダ]

出力はどちらも extras/address.json で、形式は
  {"areas": [[都県, 市区町村], ...],
   "places": [[x, z, areasの番号, 町名], ...]}
市区町村名を地名点ごとに繰り返さないための辞書化で、一都三県でも
約1MBに収まる。クライアント（address.ts）は旧形式
（places が [x, z, 区名, 町名]）も読める。
"""
import argparse
import glob
import json
import math
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
try:
    from area import ORIGIN_LAT, ORIGIN_LON
except Exception:  # area.json が読めない環境でも既定値で動く
    ORIGIN_LAT, ORIGIN_LON = 35.6795, 139.7625
try:
    from progress import log, source_file, wrote
except Exception:
    def log(msg):
        print(msg, flush=True)

    def source_file(path, note=""):
        log(f"取得元: {path} {note}")

    def wrote(path, note=""):
        log(f"書き出し: {path} {note}")

M_PER_DEG_LAT = 110_950
M_PER_DEG_LON = 111_320 * math.cos(math.radians(ORIGIN_LAT))

PREFECTURES = ("東京都", "神奈川県", "千葉県", "埼玉県")
# 地名点として採用する place の値。city / town / village は市区町村そのもの
# なので町名としては使わない（「川口市川口市」になる）
PLACE_KINDS = {"neighbourhood", "quarter", "suburb", "hamlet", "city_block"}


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def write_address(out, rows):
    """rows: [(x, z, 都県, 市区町村, 町名)] を辞書化して書く。"""
    areas = []
    area_index = {}
    places = []
    for x, z, pref, muni, town in rows:
        key = (pref, muni)
        idx = area_index.get(key)
        if idx is None:
            idx = len(areas)
            area_index[key] = idx
            areas.append([pref, muni])
        places.append([round(x, 1), round(z, 1), idx, town])
    places.sort(key=lambda r: (areas[r[2]][0], areas[r[2]][1], r[3], r[0], r[1]))
    # areas の並びは places の出現順のまま（番号がずれるため並べ替えない）
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"areas": areas, "places": places}, f,
                  ensure_ascii=False, separators=(",", ":"))
    return areas, places


# ---------------------------------------------------------------------------
# 1. 関東PBFから一都三県全体を作る
# ---------------------------------------------------------------------------

def _assemble_rings(segments):
    """way の点列（セグメント）を端点でつないで閉じたリングにする。"""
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
        if len(ring) >= 4:
            if ring[0] != ring[-1]:
                ring.append(ring[0])
            rings.append(ring)
    return rings


class Polygon:
    """外側リングと穴（inner）を持つ行政界。内包判定用に bbox を持つ。"""

    __slots__ = ("name", "level", "outers", "inners", "bbox", "area2",
                 "_outer_bands", "_inner_bands")

    # 辺を緯度帯（0.02度≒2.2km）で引く。都県のリングは数万点あるため、
    # 全辺を毎回なめると地名点3万件で数分かかる
    BAND = 0.02

    def __init__(self, name, level, outers, inners):
        self.name = name
        self.level = level
        self.outers = outers
        self.inners = inners
        xs = [p[0] for r in outers for p in r]
        ys = [p[1] for r in outers for p in r]
        self.bbox = (min(ys), min(xs), max(ys), max(xs))  # 南, 西, 北, 東
        # 面積（重なり判定で小さい方を優先するため）
        self.area2 = sum(
            abs(sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(r, r[1:])))
            for r in outers
        )
        self._outer_bands = self._bands(outers)
        self._inner_bands = self._bands(inners)

    @classmethod
    def _bands(cls, rings):
        bands = defaultdict(list)
        for ring_id, ring in enumerate(rings):
            for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
                lo = int(min(y1, y2) / cls.BAND)
                hi = int(max(y1, y2) / cls.BAND)
                for band in range(lo, hi + 1):
                    bands[band].append((ring_id, x1, y1, x2, y2))
        return bands

    def _in_rings(self, lon, lat, bands):
        # リングごとに交差回数の偶奇を見る
        parity = {}
        for ring_id, x1, y1, x2, y2 in bands.get(int(lat / self.BAND), []):
            if (y1 > lat) != (y2 > lat):
                x = x1 + (lat - y1) * (x2 - x1) / (y2 - y1)
                if lon < x:
                    parity[ring_id] = not parity.get(ring_id, False)
        return any(parity.values())

    def contains(self, lon, lat):
        s, w, n, e = self.bbox
        if not (s <= lat <= n and w <= lon <= e):
            return False
        if not self._in_rings(lon, lat, self._outer_bands):
            return False
        return not self._in_rings(lon, lat, self._inner_bands)


class PolygonIndex:
    """bbox のグリッド索引。候補だけ内包判定する。"""

    CELL = 0.05  # 度（約5km）

    def __init__(self, polygons):
        self.grid = defaultdict(list)
        self.big = []
        for poly in polygons:
            s, w, n, e = poly.bbox
            cells = (int((n - s) / self.CELL) + 1) * (int((e - w) / self.CELL) + 1)
            if cells > 400:  # 都県など大きいものは常時候補
                self.big.append(poly)
                continue
            for a in range(int(s / self.CELL), int(n / self.CELL) + 1):
                for b in range(int(w / self.CELL), int(e / self.CELL) + 1):
                    self.grid[(a, b)].append(poly)

    def find(self, lon, lat):
        """点を含むポリゴンのうち面積が最小のもの（政令市区を市より優先）。"""
        key = (int(lat / self.CELL), int(lon / self.CELL))
        best = None
        for poly in self.grid.get(key, []) + self.big:
            if poly.contains(lon, lat) and (best is None or poly.area2 < best.area2):
                best = poly
        return best


def build_from_pbf(pbf_path, out):
    try:
        import osmium
    except ImportError:
        raise SystemExit(
            "osmium が必要です: pip install osmium してから再実行してください"
        )
    source_file(pbf_path, "Geofabrik の関東 .osm.pbf。外部URLからは取得しません")
    log("住所データ（一都三県）: 行政界 relation を読みます")
    relations = {}  # id -> (level, name, [(role, way_id)], [subrelation_id])
    fp = osmium.FileProcessor(pbf_path).with_filter(
        osmium.filter.TagFilter(("boundary", "administrative"))
    )
    for obj in fp:
        if not obj.is_relation():
            continue
        level = obj.tags.get("admin_level")
        name = obj.tags.get("name")
        if level not in ("4", "6", "7", "8") or not name:
            continue
        if level == "4" and name not in PREFECTURES:
            continue
        ways = []
        subs = []
        for m in obj.members:
            if m.type == "w":
                ways.append((m.role, m.ref))
            elif m.type == "r" and m.role in ("", "outer", "inner"):
                # subarea（市区町村・政令市区の子relation）や seat は
                # 親の境界ではないので展開しない。混ぜるとリングが壊れる
                subs.append(m.ref)
        relations[obj.id] = (int(level), name, ways, subs)
    log(f"住所データ: 行政界 {len(relations)} 件"
        f"（都県 {sum(1 for v in relations.values() if v[0] == 4)}、"
        f"郡 {sum(1 for v in relations.values() if v[0] == 6)}、"
        f"市区町村 {sum(1 for v in relations.values() if v[0] == 7)}、"
        f"政令市区 {sum(1 for v in relations.values() if v[0] == 8)}）")

    def expand(rid, seen=None):
        seen = seen or set()
        if rid in seen or rid not in relations:
            return []
        seen.add(rid)
        _, _, ways, subs = relations[rid]
        out_ways = list(ways)
        for sub in subs:
            out_ways.extend(expand(sub, seen))
        return out_ways

    needed_ways = set()
    rel_ways = {}
    for rid in relations:
        ways = expand(rid)
        rel_ways[rid] = ways
        needed_ways.update(ref for _, ref in ways)
    log(f"住所データ: 行政界の構成 way {len(needed_ways)} 本の座標を読みます")
    way_pts = {}
    fp = (osmium.FileProcessor(pbf_path)
          .with_locations()
          .with_filter(osmium.filter.IdFilter(needed_ways)))
    for obj in fp:
        if obj.is_way() and obj.id in needed_ways:
            pts = [(nd.location.lon, nd.location.lat)
                   for nd in obj.nodes if nd.location.valid()]
            if len(pts) >= 2:
                way_pts[obj.id] = pts
    log(f"住所データ: way 座標 {len(way_pts)} 本取得")

    by_level = defaultdict(list)
    broken = []
    for rid, (level, name, _, _) in relations.items():
        outer_segs = [way_pts[ref] for role, ref in rel_ways[rid]
                      if role != "inner" and ref in way_pts]
        inner_segs = [way_pts[ref] for role, ref in rel_ways[rid]
                      if role == "inner" and ref in way_pts]
        outers = _assemble_rings(outer_segs)
        if not outers:
            broken.append(name)
            continue
        by_level[level].append(
            Polygon(name, level, outers, _assemble_rings(inner_segs)))
    if broken:
        log(f"住所データ: リングを組めなかった行政界 {len(broken)} 件: {broken[:10]}")
    pref_index = PolygonIndex(by_level[4])
    county_index = PolygonIndex(by_level[6])
    muni_index = PolygonIndex(by_level[7] + by_level[8])
    city_index = PolygonIndex(by_level[7])  # 政令市名を引くため

    log("住所データ: 地名点を読み、行政界で都県・市区町村を判定します")
    rows = []
    skipped = Counter()
    scanned = 0
    fp = osmium.FileProcessor(pbf_path).with_filter(osmium.filter.KeyFilter("place"))
    for obj in fp:
        scanned += 1
        if scanned % 10000 == 0:
            log(f"住所データ: 地名点 {scanned} 件走査、採用 {len(rows)} 件")
        if not obj.is_node() or not obj.location.valid():
            continue
        if obj.tags.get("place") not in PLACE_KINDS:
            continue
        name = obj.tags.get("name")
        if not name:
            skipped["名前なし"] += 1
            continue
        lon, lat = obj.location.lon, obj.location.lat
        pref = pref_index.find(lon, lat)
        if pref is None:
            skipped["一都三県の外"] += 1
            continue
        muni = muni_index.find(lon, lat)
        if muni is None:
            skipped["市区町村なし"] += 1
            continue
        if muni.level == 8:
            # 政令指定都市の区: 市名＋区名（例: 横浜市都筑区）
            city = city_index.find(lon, lat)
            muni_name = f"{city.name}{muni.name}" if city else muni.name
        elif muni.name.endswith(("町", "村")):
            county = county_index.find(lon, lat)
            muni_name = f"{county.name}{muni.name}" if county else muni.name
        else:
            muni_name = muni.name
        if name == muni_name or name == muni.name:
            skipped["市区町村名そのもの"] += 1
            continue
        x, z = proj(lon, lat)
        rows.append((x, z, pref.name, muni_name, name))
    areas, places = write_address(out, rows)
    by_pref = Counter(r[2] for r in rows)
    wrote(out, f"地名 {len(places)} 件・市区町村 {len(areas)} 件"
               f"（{dict(by_pref)}、除外 {dict(skipped)}）")
    return 0


# ---------------------------------------------------------------------------
# 2. extras フォルダから（従来方式、範囲は extras の取得範囲まで）
# ---------------------------------------------------------------------------

# addr:city の市区町村名 → 都県。23区と、23区の context 範囲にかかる近隣市。
# 一都三県全体は PBF 方式で作ること（こちらは近隣までしか分からない）
MUNICIPALITY_PREFECTURE = {}
for _ward in (
    "千代田区", "中央区", "港区", "新宿区", "文京区", "台東区", "墨田区",
    "江東区", "品川区", "目黒区", "大田区", "世田谷区", "渋谷区", "中野区",
    "杉並区", "豊島区", "北区", "荒川区", "板橋区", "練馬区", "足立区",
    "葛飾区", "江戸川区",
    "三鷹市", "武蔵野市", "調布市", "西東京市", "狛江市",
):
    MUNICIPALITY_PREFECTURE[_ward] = "東京都"
for _city in ("川崎市", "横浜市"):
    MUNICIPALITY_PREFECTURE[_city] = "神奈川県"
for _city in ("松戸市", "市川市", "浦安市", "船橋市"):
    MUNICIPALITY_PREFECTURE[_city] = "千葉県"
for _city in ("朝霞市", "戸田市", "川口市", "新座市", "和光市", "志木市",
              "三郷市", "蕨市", "草加市", "八潮市"):
    MUNICIPALITY_PREFECTURE[_city] = "埼玉県"

VOTE_RADIUS = 300.0
CELL = 300.0


def municipality_of(city):
    """addr:city のゴミ値（「上野」「Koto」等）を除き、市区町村名だけ返す。

    「品川区東大井」「埼玉県川口市朝日」のような前置き・後置きは剥がす。
    政令市区（「川崎市中原区」）はそのまま市区町村名として扱う。
    """
    if not city:
        return None
    for pref in PREFECTURES:
        if city.startswith(pref):
            city = city[len(pref):]
            break
    # 長い名前から先に見る（川崎市中原区 を 川崎市 より優先するため、
    # 市名で始まり残りが区名の形も拾う）
    for name in sorted(MUNICIPALITY_PREFECTURE, key=len, reverse=True):
        if city.startswith(name):
            rest = city[len(name):]
            if rest.endswith("区") and len(rest) <= 5 and name.endswith("市"):
                return name + rest
            return name
    return None


def build_from_extras(base, out):
    with open(os.path.join(base, "place.json"), encoding="utf-8") as f:
        places_in = json.load(f).get("items", [])

    grid = defaultdict(list)
    n_addr = 0
    for path in sorted(glob.glob(os.path.join(base, "misc-*.json"))):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        for item in data.get("items", []):
            if item.get("k") != "address":
                continue
            muni = municipality_of((item.get("tags") or {}).get("addr:city") or "")
            if not muni or "x" not in item or "z" not in item:
                continue
            grid[(math.floor(item["x"] / CELL), math.floor(item["z"] / CELL))].append(
                (item["x"], item["z"], muni)
            )
            n_addr += 1

    def vote(x, z, radius):
        scores = Counter()
        gx, gz = math.floor(x / CELL), math.floor(z / CELL)
        span = math.ceil(radius / CELL)
        for a in range(gx - span, gx + span + 1):
            for b in range(gz - span, gz + span + 1):
                for px, pz, muni in grid.get((a, b), []):
                    d = math.hypot(px - x, pz - z)
                    if d <= radius:
                        scores[muni] += 1.0 / (d + 20.0) ** 2
        return scores.most_common(1)[0][0] if scores else None

    rows = []
    no_muni = 0
    for item in places_in:
        name = (item.get("tags") or {}).get("name") or ""
        if not name or "x" not in item or "z" not in item:
            continue
        muni = None
        for radius in (VOTE_RADIUS, 600.0, 1200.0, 2400.0, 4800.0):
            muni = vote(item["x"], item["z"], radius)
            if muni:
                break
        if not muni:
            no_muni += 1
            continue
        # 政令市区は市名で都県を引く
        pref = MUNICIPALITY_PREFECTURE.get(muni)
        if pref is None:
            for city, p in MUNICIPALITY_PREFECTURE.items():
                if muni.startswith(city):
                    pref = p
                    break
        if pref is None or name == muni:
            no_muni += 1
            continue
        rows.append((item["x"], item["z"], pref, muni, name))
    areas, places = write_address(out, rows)
    wrote(out, f"地名 {len(places)} 件・市区町村 {len(areas)} 件"
               f"（市区町村が付かなかった地名 {no_muni} 件、"
               f"市区町村名つき住所点 {n_addr} 件）。"
               "注意: extras 方式は取得範囲までで、一都三県全体は --pbf で作ること")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extras", nargs="?", default="apps/client/public/data/extras",
                        help="extras フォルダ（従来方式）")
    parser.add_argument("--pbf", help="関東 .osm.pbf（一都三県全体を内包判定で作る）")
    parser.add_argument("--out", default="apps/client/public/data/extras/address.json",
                        help="出力先")
    args = parser.parse_args()
    if args.pbf:
        return build_from_pbf(args.pbf, args.out)
    return build_from_extras(args.extras, args.out)


if __name__ == "__main__":
    raise SystemExit(main())
