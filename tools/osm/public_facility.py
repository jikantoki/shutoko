#!/usr/bin/env python3
"""公共施設詳細分類（publicFacilityKind）の Python 側ミラー（R4 Muse52）。

正は packages/shared/src/publicFacility.ts。コード:
 0 none / 1 小学校 / 2 中学校 / 3 高校 / 4 大学 / 5 幼稚園 / 6 保育園 /
 7 体育館 / 8 学校付属棟 / 9 消防署 / 10 消防出張所 / 11 警察署 / 12 交番 /
 13 官公庁 / 14 市役所 / 15 区役所 / 16 公立病院 / 17 診療所 / 18 図書館 /
 19 公民館 / 20 公共スポーツ / 21 公営住宅 / 22 汎用公共 / 23 学校 / 24 病院
抽出スクリプトは pk としてこのコードを出力し、convert-bldg.ts が使う。
"""
import re

_NAME_RULES = [
    (12, r"交番|駐在所"),
    (11, r"警察署|警察本部|警視庁|警察庁"),
    (10, r"消防出張所|消防分署|消防分遣所|消防.*(出張所|分署)"),
    (9, r"消防署|消防局|消防本部|消防団"),
    (20, r"スポーツセンター|総合体育|市民体育|区民体育|武道館"),
    (7, r"体育館"),
    (1, r"小学校|初等学校"),
    (3, r"高等学校|高校"),
    (2, r"中学校|中等学校"),
    (4, r"大学院|大学|短期大学|高等専門学校|高専"),
    (5, r"幼稚園"),
    (6, r"保育園|保育所|こども園"),
    (18, r"図書館"),
    (19, r"公民館|地域センター|コミュニティセンター|区民センター|市民センター|文化センター|生涯学習センター|集会所"),
    (14, r"市役所|町役場|村役場"),
    (15, r"区役所|総合支所|支所|出張所"),
    (13, r"都庁|県庁|府庁|道庁|庁舎|合同庁舎|裁判所|検察庁|法務局|税務署|年金事務所|ハローワーク|保健所|土木事務所|水道局|下水道局|清掃事務所|区民事務所"),
    (21, r"都営|県営|市営|区営|町営|村営|公営住宅|UR賃貸|住宅公社"),
    (17, r"診療所|クリニック|医院"),
    (24, r"病院|医療センター|メディカルセンター"),
    (23, r"学校|学園|学院"),
    (22, r"郵便局"),
]
_PRIVATE_EDU = re.compile(r"自動車学校|教習所|予備校|学習塾|進学塾|英会話|音楽教室|ピアノ教室|スイミング|スポーツクラブ|フィットネス")
_PUBLIC_HOSPITAL = re.compile(r"都立|県立|市立|区立|町立|村立|国立|公立|赤十字|済生会|厚生連")


def kind_from_name(name):
    n = re.sub(r"[\s　]", "", name or "")
    if not n or _PRIVATE_EDU.search(n):
        return 0
    for kind, pat in _NAME_RULES:
        if re.search(pat, n):
            if kind == 24 and _PUBLIC_HOSPITAL.search(n):
                return 16
            if kind == 15 and "消防" in n:
                continue
            return kind
    return 0


def kind_from_tags(tags):
    """OSM タグ（建物自身への直接タグ付け）から種別。無ければ 0。"""
    tags = tags or {}
    amenity = tags.get("amenity", "")
    building = tags.get("building", "")
    office = tags.get("office", "")
    healthcare = tags.get("healthcare", "")
    leisure = tags.get("leisure", "")
    name = tags.get("name", "")
    by_name = kind_from_name(name)
    if amenity == "police" or building == "police":
        return 12 if by_name == 12 else 11
    if amenity == "fire_station" or building == "fire_station":
        return 10 if by_name == 10 else 9
    if amenity == "townhall" or building == "townhall" or office == "government":
        return by_name if by_name in (14, 15) else 13
    if amenity == "library" or building == "library":
        return 18
    if amenity == "community_centre" or building == "community_centre":
        return 19
    if amenity == "hospital" or healthcare == "hospital" or building == "hospital":
        public = tags.get("operator:type", "") in ("public", "government", "municipal", "national", "prefectural")
        return 16 if (public or by_name == 16) else 24
    if amenity in ("clinic", "doctors") or healthcare in ("clinic", "doctor"):
        return 17
    if amenity == "kindergarten" or building == "kindergarten":
        return 6 if by_name == 6 else 5
    if amenity == "childcare" or building == "nursery":
        return 6
    if amenity in ("university", "college") or building in ("university", "college"):
        return 4
    if amenity == "school" or building == "school":
        return by_name if by_name in (1, 2, 3, 4, 5, 6, 7, 8, 23) else 23
    if building == "sports_hall" or leisure in ("sports_centre", "sports_hall"):
        return 20
    if building in ("government", "public", "civic"):
        return by_name or 13
    if amenity in ("public_building", "courthouse", "prison"):
        return 13
    if amenity == "post_office":
        return 22
    # 敷地タグ（landuse=education 等は新しいOSMで使われる）
    landuse = tags.get("landuse", "")
    if landuse == "education":
        return by_name if by_name in (1, 2, 3, 4, 5, 6, 23) else 23
    if landuse in ("institutional", "public"):
        return by_name or 22
    return by_name
