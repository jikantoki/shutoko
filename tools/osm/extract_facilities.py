#!/usr/bin/env python3
"""
OpenStreetMap から施設（学校・郵便局・警察・病院・銭湯・映画館・公園など）を
取り出して facilities.json を作るスクリプト（標準ライブラリのみ）。

使い方:
  python3 tools/osm/extract_facilities.py apps/client/public/data/facilities/facilities.json
  python3 tools/osm/extract_facilities.py <出力> --input overpass.json

カテゴリ（k）:
  0 学校 1 大学 2 幼稚園・保育園 3 専門学校等（college・予備校・語学/音楽/自動車学校）
  4 図書館 5 郵便局（両替含む） 6 警察署 7 交番・派出所 8 役所 9 消防署
  10 病院 11 診療所・クリニック（healthcare 含む）
  12〜15 ホテル・神社・寺・教会（クライアント側で建物名データから補う分）
  16〜18 ガソリンスタンド・ディーラー・整備工場（extract_auto.py の auto.json）
  19 公衆トイレ 20 銭湯・サウナ・温泉 21 カラオケ 22 映画館 23 劇場・ホール
  24 美術館・博物館 25 ホテル・宿泊（tourism / love_hotel）
  26 神社・寺・教会（amenity=place_of_worship。名前ありのみ）
  27 スポーツ施設 28 ボウリング場 29 公園（名前ありのみ） 30 墓地
  31 地域・福祉施設 32 動物病院 33 歯科 34 地下鉄入口
  35 バスターミナル・船着場 36 観光施設（動物園・水族館・テーマパーク・展望・芸術作品等）
  37 史跡（名前ありのみ） 38 公共施設（裁判所・公共建物等） 39 市場
  40 ナイトクラブ 41 研究・会議・スタジオ等 42 葬祭施設
  43 レジャー施設（遊園地系・ダンス・釣り等） 44 レンタカー・カーシェア
  45 オフィス・事業所（office=* 名前あり） 46 工房・職人（craft=* 名前あり）
  47 塔・工場等（man_made=tower/lighthouse/works 等 名前あり）

OSM で取れるものはできるだけ取り込む方針（2026-12-12）。ただし件数が膨大で
看板として出すと散らかるもの（tourism=information の案内板 4,149件、
無名の公園・グラウンド・プール等）は名前ありに絞るか見送る。
小物（ポスト・ベンチ・自販機等）は extract_poi.py が poi.json に分ける。
座標はゲーム内座標（x = 東、z = 南、メートル）。面の場合は中心点。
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

# (タグキー, 値) -> カテゴリ
CATEGORY = {}
def _add(k, key, values):
    for v in values:
        CATEGORY[(key, v)] = k

_add(0, "amenity", ["school"])
_add(1, "amenity", ["university"])
_add(2, "amenity", ["kindergarten", "childcare"])
_add(3, "amenity", ["college", "prep_school", "language_school", "music_school", "driving_school"])
_add(4, "amenity", ["library"])
_add(5, "amenity", ["post_office", "bureau_de_change", "money_transfer"])
_add(6, "amenity", ["police"])
_add(8, "amenity", ["townhall"])
_add(9, "amenity", ["fire_station"])
_add(10, "amenity", ["hospital"])
_add(10, "healthcare", ["hospital"])
_add(11, "amenity", ["clinic", "doctors"])
_add(11, "healthcare", ["clinic", "doctor", "physiotherapist", "alternative", "audiologist",
                        "birthing_centre", "blood_donation", "counselling", "laboratory",
                        "midwife", "nurse", "occupational_therapist", "optometrist",
                        "podiatrist", "psychotherapist", "rehabilitation", "sample_collection",
                        "speech_therapist", "vaccination_centre", "centre"])
_add(19, "amenity", ["toilets"])
_add(20, "amenity", ["public_bath", "spa", "sauna"])
_add(20, "leisure", ["sauna", "spa"])
_add(21, "amenity", ["karaoke_box"])
_add(22, "amenity", ["cinema"])
_add(23, "amenity", ["theatre", "arts_centre", "events_venue", "planetarium"])
_add(24, "tourism", ["museum", "gallery"])
_add(25, "tourism", ["hotel", "hostel", "guest_house", "motel", "apartment", "chalet"])
_add(25, "amenity", ["love_hotel"])
_add(26, "amenity", ["place_of_worship", "monastery"])
_add(27, "leisure", ["sports_centre", "stadium", "sports_hall", "fitness_centre",
                      "swimming_pool", "ice_rink", "golf_course", "marina", "track", "pitch"])
_add(28, "leisure", ["bowling_alley"])
_add(29, "leisure", ["park", "garden", "nature_reserve", "dog_park", "playground", "common"])
_add(30, "amenity", ["grave_yard"])
_add(30, "landuse", ["cemetery"])
_add(31, "amenity", ["community_centre", "social_facility", "nursing_home", "animal_shelter",
                      "animal_boarding"])
_add(32, "amenity", ["veterinary"])
_add(33, "amenity", ["dentist"])
_add(33, "healthcare", ["dentist"])
_add(34, "railway", ["subway_entrance"])
_add(35, "amenity", ["bus_station", "ferry_terminal", "boat_rental", "boat_sharing"])
_add(36, "tourism", ["attraction", "zoo", "aquarium", "theme_park", "viewpoint", "artwork",
                      "picnic_site", "camp_site", "caravan_site"])
_add(37, "historic", ["castle", "memorial", "monument", "wayside_shrine", "wayside_cross",
                       "ruins", "archaeological_site", "battlefield", "fort", "tomb", "church",
                       "manor", "palace", "city_gate", "tower", "bridge", "milestone",
                       "boundary_stone", "tank", "aircraft", "ship", "wreck", "locomotive",
                       "cannon", "farm", "house", "industrial", "mine", "building"])
_add(38, "amenity", ["public_building", "courthouse", "embassy", "prison", "ranger_station"])
_add(38, "office", ["government", "diplomatic"])
_add(39, "amenity", ["marketplace"])
_add(40, "amenity", ["nightclub"])
_add(41, "amenity", ["research_institute", "conference_centre", "exhibition_centre",
                      "coworking_space", "internet_cafe", "studio"])
_add(42, "amenity", ["funeral_hall", "crematorium", "mortuary"])
_add(43, "leisure", ["water_park", "miniature_golf", "escape_game", "dance", "horse_riding",
                      "fishing", "hackerspace", "resort", "disc_golf_course", "climbing",
                      "trampoline_park", "amusement_ride", "carousel", "ferris_wheel",
                      "roller_coaster"])
_add(44, "amenity", ["car_rental", "car_sharing"])
_add(45, "office", ["company", "estate_agent", "yes", "association", "lawyer", "foundation",
                    "accountant", "insurance", "tax_advisor", "religion", "architect",
                    "coworking", "educational_institution", "research", "it", "newspaper",
                    "telecommunication", "employment_agency", "publisher", "ngo",
                    "political_party", "logistics", "security", "consulting", "notary",
                    "financial", "therapist", "energy_supplier", "property_management",
                    "travel_agent", "water_utility", "graphic_design", "guide", "politician",
                    "union", "moving_company", "surveyor", "private_investigator"])
_add(46, "craft", ["confectionery", "carpenter", "handicraft", "photographer", "jeweller",
                   "shoemaker", "key_cutter", "electrician", "yes", "brewery",
                   "metal_construction", "watchmaker", "stonemason", "painter", "tailor",
                   "electronics_repair", "pottery", "plasterer", "dressmaker", "carpet_layer",
                   "locksmith", "cleaning", "window_construction", "bookbinder", "optician",
                   "plumber", "gardener", "sawmill", "signmaker", "winery", "joiner",
                   "blacksmith", "turner", "upholsterer", "engraver"])
_add(47, "man_made", ["tower", "lighthouse", "water_tower", "chimney", "observatory",
                      "windmill", "watermill", "communications_tower", "crane", "works",
                      "wastewater_plant", "water_works", "ceremonial_gate"])
_add(31, "club", ["sport", "music", "yes", "culture"])
_add(38, "emergency", ["assembly_point", "ambulance_station", "disaster_response"])
_add(35, "highway", ["rest_area"])
_add(37, "natural", ["peak", "spring", "stone", "rock", "bay", "beach"])

# 名前があるものだけ出すカテゴリ（無名だと看板が散らかる・数が多い）
NAMED_ONLY = {26, 29, 36, 37, 45, 46, 47}
# カテゴリ内でも名前必須の値（無名のグラウンド・プール等は出さない）
NAMED_ONLY_VALUES = {("leisure", "pitch"), ("leisure", "swimming_pool"), ("leisure", "track"),
                     ("leisure", "playground"), ("leisure", "garden"), ("tourism", "artwork"),
                     ("tourism", "viewpoint"), ("tourism", "picnic_site")}

LABELS = ["学校", "大学", "幼稚園・保育園", "専門学校等", "図書館", "郵便局",
          "警察署", "交番・派出所", "役所", "消防署", "病院", "診療所・クリニック",
          "ホテル（建物名）", "神社（建物名）", "寺（建物名）", "教会（建物名）",
          "ガソリンスタンド", "自動車ディーラー", "整備工場",
          "公衆トイレ", "銭湯・サウナ", "カラオケ", "映画館", "劇場・ホール",
          "美術館・博物館", "ホテル・宿泊", "神社・寺・教会", "スポーツ施設",
          "ボウリング場", "公園", "墓地", "地域・福祉施設", "動物病院", "歯科",
          "地下鉄入口", "バスターミナル・船着場", "観光施設", "史跡", "公共施設",
          "市場", "ナイトクラブ", "研究・会議・スタジオ", "葬祭施設", "レジャー施設",
          "レンタカー・カーシェア", "オフィス・事業所", "工房・職人", "塔・工場等"]


def proj(lon, lat):
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def category_of(tags):
    for key in ("amenity", "leisure", "tourism", "historic", "healthcare", "railway",
                "landuse", "office", "craft", "club", "man_made", "emergency", "highway",
                "natural"):
        v = tags.get(key)
        if v and (key, v) in CATEGORY:
            return CATEGORY[(key, v)], (key, v)
    return None, None


def fetch_overpass():
    # キーごとに分けて取得する（まとめたクエリは重くて失敗しやすい）
    by_key = {}
    for key, v in CATEGORY:
        by_key.setdefault(key, []).append(v)
    rows, cols = divisions_for(BBOX)
    elements = []
    log(f"施設データ: キー {len(by_key)} 種類を順に取得します（{', '.join(by_key)}）")
    for index, (key, values) in enumerate(by_key.items(), 1):
        def query(bbox, key=key, values=values):
            parts = "".join(
                f'{t}["{key}"="{v}"]{bbox};' for v in values for t in ("node", "way", "relation")
            )
            return f"[out:json][timeout:180];({parts});out center;"
        elements += fetch_elements(query, BBOX, "shutoko-facilities-extract/1.0", rows, cols, label=f"施設 {index}/{len(by_key)} {key}")
    return {"elements": elements}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("output")
    ap.add_argument("--input", nargs="*", help="Overpass JSON（複数可。elements を結合する）")
    args = ap.parse_args()
    log(f"施設名看板データを作ります → {args.output}" + (f"（入力 {args.input}）" if args.input else "（Overpass から取得）"))
    if args.input:
        elements = []
        for path in args.input:
            data = json.load(open(path, encoding="utf-8"))
            if isinstance(data, dict) and "elements" in data:
                elements += data["elements"]
            elif isinstance(data, dict):
                for v in data.values():
                    if isinstance(v, list):
                        elements += v
        data = {"elements": elements}
    else:
        data = fetch_overpass()
    facilities = []
    seen = set()
    seen_ids = set()
    for el in data.get("elements", []):
        if (el["type"], el["id"]) in seen_ids:
            continue
        seen_ids.add((el["type"], el["id"]))
        tags = el.get("tags", {})
        k, kv = category_of(tags)
        if k is None:
            continue
        name = (tags.get("name") or "")[:32]
        if (k in NAMED_ONLY or kv in NAMED_ONLY_VALUES) and not name:
            continue
        if el["type"] == "node":
            lon, lat = el["lon"], el["lat"]
        elif el.get("center"):
            lon, lat = el["center"]["lon"], el["center"]["lat"]
        else:
            continue
        x, z = proj(lon, lat)
        if k == 6 and ("交番" in name or "派出所" in name):
            k = 7
        # 同じ施設の node と way が両方ある場合は名前と近さで重複を除く
        key = (k, name, round(x / 50), round(z / 50))
        if name and key in seen:
            continue
        seen.add(key)
        facilities.append({"x": round(x, 1), "z": round(z, 1), "k": k, "name": name})
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps({"facilities": facilities}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    counts = Counter(f["k"] for f in facilities)
    named = Counter(f["k"] for f in facilities if f["name"])
    for k, label in enumerate(LABELS):
        if counts[k]:
            print(f"{k} {label}: {counts[k]} 件（名前あり {named[k]}）", file=sys.stderr)
    wrote(out, f"合計 {len(facilities)} 件")


if __name__ == "__main__":
    main()
