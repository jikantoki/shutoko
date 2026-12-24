/**
 * 日本の公共施設の詳細分類（R4 Muse52、2026-12-25）。
 *
 * 既存の用途クラス（0 不明 / 1 住宅 / 2 共同住宅 / 3 店舗 / 4 業務 / 5 宿泊 /
 * 6 文化厚生 / 7 教育 / 8 官公庁 / 9 運輸倉庫 / 10 工場 / 11 その他）は
 * 再採番せず、その上に publicFacilityKind を重ねる。コードは 5bit
 * （LOD1 用途フィールド bits11-15 / シェーダー seed2 bits6-10）に収める。
 *
 * 判定の優先順位（根拠が強い順）:
 *   1. 建物自身への直接タグ（OSM amenity / building / office / healthcare /
 *      leisure / operator:type 等）
 *   2. 施設名（「○○小学校」「○○消防署」「○○交番」等）
 *   3. 施設敷地ポリゴン内にあること（敷地の種別＋建物の規模で校舎/体育館/付属棟を分ける）
 *   4. PLATEAU 用途クラス 6/7/8（汎用公共施設へのフォールバック）
 * 近いという理由だけで隣接する住宅・マンションを公共施設に変えない。
 * 根拠が弱い場合は kind=none のまま元の用途を維持する。
 *
 * 商業広告の可否（allowCommercialAds）は詳細分類とは別に管理する。
 * 公共施設（kind!=none）は原則 false。Muse51 の屋外広告側はこの判定を参照する。
 */

export const PF_NONE = 0
export const PF_ELEMENTARY_SCHOOL = 1
export const PF_JUNIOR_HIGH_SCHOOL = 2
export const PF_HIGH_SCHOOL = 3
export const PF_UNIVERSITY = 4
export const PF_KINDERGARTEN = 5
export const PF_NURSERY = 6
export const PF_SCHOOL_GYM = 7
export const PF_SCHOOL_ANNEX = 8
export const PF_FIRE_STATION = 9
export const PF_FIRE_BRANCH = 10
export const PF_POLICE_STATION = 11
export const PF_POLICE_BOX = 12
export const PF_GOVERNMENT_OFFICE = 13
export const PF_CITY_HALL = 14
export const PF_WARD_OFFICE = 15
export const PF_PUBLIC_HOSPITAL = 16
export const PF_CLINIC = 17
export const PF_LIBRARY = 18
export const PF_COMMUNITY_CENTER = 19
export const PF_PUBLIC_SPORTS_CENTER = 20
export const PF_PUBLIC_HOUSING = 21
export const PF_OTHER_PUBLIC = 22
/** 学校だが校種不明（用途7のみ・名前が「学校」止まり等） */
export const PF_SCHOOL = 23
/** 病院だが公立かどうか未確認（未確認の公的所属を捏造しない） */
export const PF_HOSPITAL = 24

export const PUBLIC_FACILITY_NAMES = [
  'none', 'elementarySchool', 'juniorHighSchool', 'highSchool', 'university',
  'kindergarten', 'nursery', 'schoolGym', 'schoolAnnex', 'fireStation',
  'fireBranch', 'policeStation', 'policeBox', 'governmentOffice', 'cityHall',
  'wardOffice', 'publicHospital', 'clinic', 'library', 'communityCenter',
  'publicSportsCenter', 'publicHousing', 'otherPublic', 'school', 'hospital',
] as const

export type PublicFacilityKindName = (typeof PUBLIC_FACILITY_NAMES)[number]

/** 確信度: 2=直接タグ/名前で確定 / 1=敷地内・カテゴリ由来 / 0=用途クラスからの汎用フォールバック */
export type PublicFacilityConfidence = 0 | 1 | 2

export interface PublicFacilityResult {
  /** 0〜24（5bit） */
  kind: number
  kindName: PublicFacilityKindName
  confidence: PublicFacilityConfidence
  /** 判定根拠コード（検証・デバッグ用。例 'tag:amenity=fire_station' 'name:消防署' 'site:school+gym-shape' 'usage:7'） */
  reason: string
  /** 商業広告（企業広告・屋上広告塔・壁面広告・店舗看板）を出してよいか */
  allowCommercialAds: boolean
}

export interface PublicFacilityInput {
  /** 既存用途クラス 0〜11 */
  usage?: number
  /** 施設名・建物名 */
  name?: string
  /** OSM タグ（amenity / building / office / healthcare / leisure / operator:type 等） */
  tags?: Record<string, string>
  /** Facilities.ts の施設カテゴリ k（extract_facilities.py の LABELS 並び） */
  facilityCategory?: number
  /** 建物が入っている施設敷地の種別（敷地ポリゴン内であることが確認済みの場合のみ） */
  siteKind?: number
  /** 足元面積 m² */
  area?: number
  /** 高さ m */
  height?: number
  /** 足元の縦横比（長辺/短辺。>=1） */
  aspect?: number
}

const result = (
  kind: number,
  confidence: PublicFacilityConfidence,
  reason: string,
): PublicFacilityResult => ({
  kind,
  kindName: PUBLIC_FACILITY_NAMES[kind] ?? 'otherPublic',
  confidence,
  reason,
  allowCommercialAds: kind === PF_NONE,
})

/** 学校系かどうか（校舎・体育館・付属棟含む） */
export function isSchoolKind(kind: number): boolean {
  return (
    kind === PF_ELEMENTARY_SCHOOL || kind === PF_JUNIOR_HIGH_SCHOOL ||
    kind === PF_HIGH_SCHOOL || kind === PF_UNIVERSITY ||
    kind === PF_KINDERGARTEN || kind === PF_NURSERY ||
    kind === PF_SCHOOL_GYM || kind === PF_SCHOOL_ANNEX || kind === PF_SCHOOL
  )
}

/** 商業広告を出してよいか。公共施設は原則不可（施設名看板・掲示板は別扱いで維持） */
export function allowCommercialAdsForKind(kind: number): boolean {
  return kind === PF_NONE
}

/**
 * 名前から種別を判定する。順序が重要（「消防出張所」を「消防署」より先に、
 * 「中学校」を「学校」より先に見る）。塾・予備校・自動車学校等の民間教育は
 * 公立校舎の外観にしないため対象外（null）。
 */
export function kindFromName(name: string): { kind: number; reason: string } | null {
  const n = name.replace(/[\s　]/g, '')
  if (!n) return null
  // 民間の教育・医療・商業で「学校」「病院」を含むものは公共施設にしない
  if (/自動車学校|教習所|予備校|学習塾|進学塾|英会話|音楽教室|ピアノ教室|スイミング|スポーツクラブ|フィットネス/.test(n)) return null
  if (/交番|駐在所/.test(n)) return { kind: PF_POLICE_BOX, reason: 'name:交番・駐在所' }
  if (/警察署|警察本部|警視庁|警察庁/.test(n)) return { kind: PF_POLICE_STATION, reason: 'name:警察署' }
  if (/消防出張所|消防分署|消防分遣所/.test(n) || (/消防/.test(n) && /出張所|分署/.test(n))) return { kind: PF_FIRE_BRANCH, reason: 'name:消防出張所' }
  if (/消防署|消防局|消防本部|消防団/.test(n)) return { kind: PF_FIRE_STATION, reason: 'name:消防署' }
  if (/体育館/.test(n)) return { kind: PF_SCHOOL_GYM, reason: 'name:体育館' }
  if (/スポーツセンター|総合体育|市民体育|区民体育|武道館/.test(n)) {
    return { kind: PF_PUBLIC_SPORTS_CENTER, reason: 'name:スポーツセンター' }
  }
  if (/小学校|初等学校/.test(n)) return { kind: PF_ELEMENTARY_SCHOOL, reason: 'name:小学校' }
  if (/中学校|中等学校/.test(n) && !/高等学校/.test(n)) return { kind: PF_JUNIOR_HIGH_SCHOOL, reason: 'name:中学校' }
  if (/高等学校|高校/.test(n)) return { kind: PF_HIGH_SCHOOL, reason: 'name:高等学校' }
  if (/大学院|大学|短期大学|高等専門学校|高専/.test(n)) return { kind: PF_UNIVERSITY, reason: 'name:大学' }
  if (/幼稚園/.test(n)) return { kind: PF_KINDERGARTEN, reason: 'name:幼稚園' }
  if (/保育園|保育所|こども園|認定こども園/.test(n)) return { kind: PF_NURSERY, reason: 'name:保育園' }
  if (/図書館/.test(n)) return { kind: PF_LIBRARY, reason: 'name:図書館' }
  if (/公民館|地域センター|コミュニティセンター|区民センター|市民センター|文化センター|生涯学習センター|集会所/.test(n)) {
    return { kind: PF_COMMUNITY_CENTER, reason: 'name:公民館・地域センター' }
  }
  if (/市役所|町役場|村役場/.test(n)) return { kind: PF_CITY_HALL, reason: 'name:市役所・役場' }
  if (/区役所|総合支所|支所|出張所/.test(n) && !/消防/.test(n)) return { kind: PF_WARD_OFFICE, reason: 'name:区役所' }
  if (/都庁|県庁|府庁|道庁|庁舎|合同庁舎|裁判所|検察庁|法務局|税務署|年金事務所|ハローワーク|労働基準監督署|保健所|土木事務所|水道局|下水道局|清掃事務所|区民事務所/.test(n)) {
    return { kind: PF_GOVERNMENT_OFFICE, reason: 'name:官公庁' }
  }
  if (/都営|県営|市営|区営|町営|村営|公営住宅|UR賃貸|住宅公社/.test(n)) {
    return { kind: PF_PUBLIC_HOUSING, reason: 'name:公営住宅' }
  }
  if (/診療所|クリニック|医院|歯科|眼科|内科|外科|小児科|整形外科|皮膚科|耳鼻/.test(n) && !/病院/.test(n)) {
    return { kind: PF_CLINIC, reason: 'name:診療所・クリニック' }
  }
  if (/病院|医療センター|メディカルセンター/.test(n)) {
    // 公立と分かる名前のときだけ publicHospital、それ以外は所属未確認の hospital
    if (/都立|県立|市立|区立|町立|村立|国立|公立|赤十字|済生会|厚生連/.test(n)) {
      return { kind: PF_PUBLIC_HOSPITAL, reason: 'name:公立病院' }
    }
    return { kind: PF_HOSPITAL, reason: 'name:病院（所属未確認）' }
  }
  if (/学校|学園|学院/.test(n)) return { kind: PF_SCHOOL, reason: 'name:学校（校種不明）' }
  if (/郵便局/.test(n)) return { kind: PF_OTHER_PUBLIC, reason: 'name:郵便局' }
  return null
}

/** OSM タグから種別を判定する（建物自身への直接タグ付けを最優先） */
export function kindFromTags(
  tags: Record<string, string>,
  name = '',
): { kind: number; reason: string } | null {
  const amenity = tags.amenity ?? ''
  const building = tags.building ?? ''
  const office = tags.office ?? ''
  const healthcare = tags.healthcare ?? ''
  const leisure = tags.leisure ?? ''
  const operatorType = tags['operator:type'] ?? ''
  const isPublicOperator = /^(public|government|municipal|national|prefectural)$/.test(operatorType)

  if (amenity === 'police' || building === 'police') {
    // 交番は amenity=police + 小規模/名前で分ける。名前が無ければ警察署扱い
    const byName = kindFromName(name)
    if (byName?.kind === PF_POLICE_BOX) return { kind: PF_POLICE_BOX, reason: 'tag:amenity=police+name:交番' }
    return { kind: PF_POLICE_STATION, reason: 'tag:amenity=police' }
  }
  if (amenity === 'fire_station' || building === 'fire_station') {
    const byName = kindFromName(name)
    if (byName?.kind === PF_FIRE_BRANCH) return { kind: PF_FIRE_BRANCH, reason: 'tag:amenity=fire_station+name:出張所' }
    return { kind: PF_FIRE_STATION, reason: 'tag:amenity=fire_station' }
  }
  if (amenity === 'townhall' || building === 'townhall' || office === 'government') {
    const byName = kindFromName(name)
    if (byName && (byName.kind === PF_CITY_HALL || byName.kind === PF_WARD_OFFICE)) {
      return { kind: byName.kind, reason: `tag:townhall/government+${byName.reason}` }
    }
    return { kind: PF_GOVERNMENT_OFFICE, reason: 'tag:amenity=townhall/office=government' }
  }
  if (amenity === 'library' || building === 'library') return { kind: PF_LIBRARY, reason: 'tag:amenity=library' }
  if (amenity === 'community_centre' || building === 'community_centre') {
    return { kind: PF_COMMUNITY_CENTER, reason: 'tag:amenity=community_centre' }
  }
  if (amenity === 'hospital' || healthcare === 'hospital' || building === 'hospital') {
    const byName = kindFromName(name)
    if (isPublicOperator || byName?.kind === PF_PUBLIC_HOSPITAL) {
      return { kind: PF_PUBLIC_HOSPITAL, reason: 'tag:amenity=hospital+public' }
    }
    return { kind: PF_HOSPITAL, reason: 'tag:amenity=hospital（所属未確認）' }
  }
  if (amenity === 'clinic' || amenity === 'doctors' || healthcare === 'clinic' || healthcare === 'doctor') {
    return { kind: PF_CLINIC, reason: 'tag:amenity=clinic' }
  }
  if (amenity === 'kindergarten' || building === 'kindergarten') {
    const byName = kindFromName(name)
    if (byName?.kind === PF_NURSERY) return { kind: PF_NURSERY, reason: 'tag:amenity=kindergarten+name:保育' }
    return { kind: PF_KINDERGARTEN, reason: 'tag:amenity=kindergarten' }
  }
  if (amenity === 'childcare' || building === 'nursery') return { kind: PF_NURSERY, reason: 'tag:amenity=childcare' }
  if (amenity === 'university' || building === 'university' || amenity === 'college' || building === 'college') {
    return { kind: PF_UNIVERSITY, reason: 'tag:amenity=university/college' }
  }
  if (amenity === 'school' || building === 'school') {
    const byName = kindFromName(name)
    if (byName && isSchoolKind(byName.kind)) return { kind: byName.kind, reason: `tag:amenity=school+${byName.reason}` }
    return { kind: PF_SCHOOL, reason: 'tag:amenity=school（校種不明）' }
  }
  if (building === 'sports_hall' || leisure === 'sports_centre' || leisure === 'sports_hall') {
    return { kind: PF_PUBLIC_SPORTS_CENTER, reason: 'tag:building=sports_hall' }
  }
  if (building === 'government' || building === 'public' || building === 'civic') {
    const byName = kindFromName(name)
    if (byName) return { kind: byName.kind, reason: `tag:building=${building}+${byName.reason}` }
    return { kind: PF_GOVERNMENT_OFFICE, reason: `tag:building=${building}` }
  }
  if (amenity === 'public_building' || amenity === 'courthouse' || amenity === 'prison') {
    return { kind: PF_GOVERNMENT_OFFICE, reason: `tag:amenity=${amenity}` }
  }
  if (amenity === 'post_office') return { kind: PF_OTHER_PUBLIC, reason: 'tag:amenity=post_office' }
  return null
}

/**
 * Facilities.ts の施設カテゴリ k（extract_facilities.py LABELS 並び）から種別へ。
 * 0 学校 / 1 大学 / 2 幼稚園・保育園 / 4 図書館 / 5 郵便局 / 6 警察署 /
 * 7 交番 / 8 役所 / 9 消防 / 10 病院 / 11 診療所 / 27 スポーツ施設 /
 * 31 公民館等 / 38 公共建築
 */
export function kindFromFacilityCategory(
  k: number,
  name = '',
): { kind: number; reason: string } | null {
  const byName = kindFromName(name)
  switch (k) {
    case 0:
      // 予備校・塾等（amenity=school に混ざる民間教育）は公立校舎にしない
      if (/予備校|学習塾|進学塾|自動車学校|教習所/.test(name)) return null
      return byName && isSchoolKind(byName.kind)
        ? { kind: byName.kind, reason: `facility-k:0+${byName.reason}` }
        : { kind: PF_SCHOOL, reason: 'facility-k:0 学校' }
    case 1: return { kind: PF_UNIVERSITY, reason: 'facility-k:1 大学' }
    case 2:
      return byName?.kind === PF_NURSERY
        ? { kind: PF_NURSERY, reason: 'facility-k:2+name:保育' }
        : { kind: PF_KINDERGARTEN, reason: 'facility-k:2 幼稚園・保育園' }
    case 3:
      // 専門学校・塾等が混ざるため、大学/高専と分かる名前のときだけ
      return byName?.kind === PF_UNIVERSITY
        ? { kind: PF_UNIVERSITY, reason: 'facility-k:3+name:大学' }
        : null
    case 4: return { kind: PF_LIBRARY, reason: 'facility-k:4 図書館' }
    case 5: return { kind: PF_OTHER_PUBLIC, reason: 'facility-k:5 郵便局' }
    case 6:
      return byName?.kind === PF_POLICE_BOX
        ? { kind: PF_POLICE_BOX, reason: 'facility-k:6+name:交番' }
        : { kind: PF_POLICE_STATION, reason: 'facility-k:6 警察' }
    case 7: return { kind: PF_POLICE_BOX, reason: 'facility-k:7 交番・派出所' }
    case 8:
      if (byName?.kind === PF_COMMUNITY_CENTER) {
        return { kind: PF_COMMUNITY_CENTER, reason: 'facility-k:8+name:地域センター' }
      }
      return byName && (byName.kind === PF_CITY_HALL || byName.kind === PF_WARD_OFFICE)
        ? { kind: byName.kind, reason: `facility-k:8+${byName.reason}` }
        : { kind: PF_GOVERNMENT_OFFICE, reason: 'facility-k:8 役所' }
    case 9:
      return byName?.kind === PF_FIRE_BRANCH
        ? { kind: PF_FIRE_BRANCH, reason: 'facility-k:9+name:出張所' }
        : { kind: PF_FIRE_STATION, reason: 'facility-k:9 消防' }
    case 10:
      // 病院カテゴリにクリニック・歯科が混ざるため、名前が診療所ならそちらを優先
      if (byName?.kind === PF_CLINIC) return { kind: PF_CLINIC, reason: 'facility-k:10+name:診療所' }
      return byName?.kind === PF_PUBLIC_HOSPITAL
        ? { kind: PF_PUBLIC_HOSPITAL, reason: 'facility-k:10+name:公立病院' }
        : { kind: PF_HOSPITAL, reason: 'facility-k:10 病院' }
    case 11:
      if (byName?.kind === PF_HOSPITAL || byName?.kind === PF_PUBLIC_HOSPITAL) {
        return { kind: byName.kind, reason: 'facility-k:11+name:病院' }
      }
      return { kind: PF_CLINIC, reason: 'facility-k:11 診療所' }
    case 27:
      // 民間ジム等が混ざるため、公共スポーツ施設と分かる名前のときだけ
      return byName?.kind === PF_PUBLIC_SPORTS_CENTER || byName?.kind === PF_SCHOOL_GYM
        ? { kind: PF_PUBLIC_SPORTS_CENTER, reason: 'facility-k:27+name:公共スポーツ' }
        : null
    case 31: return { kind: PF_COMMUNITY_CENTER, reason: 'facility-k:31 公民館等' }
    case 38: return { kind: PF_GOVERNMENT_OFFICE, reason: 'facility-k:38 公共建築' }
    default: return null
  }
}

/**
 * 施設敷地内の建物を校舎/体育館/付属棟などに分ける。
 * 敷地内であることが確認済みの場合だけ呼ぶこと（近接だけでは呼ばない）。
 */
export function kindWithinSite(input: PublicFacilityInput): { kind: number; reason: string } | null {
  const site = input.siteKind ?? PF_NONE
  if (site === PF_NONE) return null
  const area = input.area ?? 0
  const height = input.height ?? 0
  const aspect = input.aspect ?? 1
  const byName = input.name ? kindFromName(input.name) : null
  if (byName && byName.kind === PF_SCHOOL_GYM) return { kind: PF_SCHOOL_GYM, reason: 'site+name:体育館' }

  if (isSchoolKind(site)) {
    // 体育館: 大きな足元・低層（天井が高い1層）・横長。校舎は3〜5階で足元が細長い
    if (area >= 800 && height > 0 && height <= 12.5 && aspect >= 1.3) {
      return { kind: PF_SCHOOL_GYM, reason: 'site:school+gym-shape(大足元・低層・横長)' }
    }
    // 付属棟（倉庫・部室・給食棟・管理棟）: 小さい足元で低層
    if (area > 0 && area < 220 && height > 0 && height <= 7) {
      return { kind: PF_SCHOOL_ANNEX, reason: 'site:school+annex-shape(小足元・低層)' }
    }
    return { kind: site === PF_SCHOOL_GYM || site === PF_SCHOOL_ANNEX ? PF_SCHOOL : site, reason: 'site:school 校舎' }
  }
  if (site === PF_FIRE_STATION || site === PF_FIRE_BRANCH) {
    // 小さい付属棟（倉庫等）は汎用公共に寄せ、車庫のある本棟だけ消防署外観にする
    if (area > 0 && area < 120 && height > 0 && height <= 6) {
      return { kind: PF_OTHER_PUBLIC, reason: 'site:fire+small-annex' }
    }
    return { kind: site, reason: 'site:fire 本棟' }
  }
  return { kind: site, reason: 'site:敷地内' }
}

/**
 * 用途クラスだけからの汎用フォールバック（既存データでも改善するための最低限）。
 * 7 教育→学校（校種不明）/ 8 官公庁→官公庁 / 6 文化厚生→汎用公共。
 * 学校と病院を混同しないため、6 は病院にしない。
 */
export function kindFromUsage(usage: number): { kind: number; reason: string } | null {
  if (usage === 7) return { kind: PF_SCHOOL, reason: 'usage:7 教育' }
  if (usage === 8) return { kind: PF_GOVERNMENT_OFFICE, reason: 'usage:8 官公庁' }
  if (usage === 6) return { kind: PF_OTHER_PUBLIC, reason: 'usage:6 文化厚生' }
  return null
}

/** 詳細分類の入口。根拠の強い順に判定し、弱ければ元の用途を維持する（kind=none） */
export function classifyPublicFacility(input: PublicFacilityInput): PublicFacilityResult {
  const name = input.name ?? ''
  if (input.tags) {
    const byTag = kindFromTags(input.tags, name)
    if (byTag) return result(byTag.kind, 2, byTag.reason)
  }
  if (name) {
    const byName = kindFromName(name)
    if (byName) {
      // 名前だけでは、住宅・店舗用途の建物を公共施設に変えない
      // （「○○小学校前マンション」等の誤変換防止。用途が公共系/不明のときだけ採用）
      const usage = input.usage ?? 0
      if (usage === 0 || usage === 6 || usage === 7 || usage === 8 || usage === 11) {
        return result(byName.kind, 2, byName.reason)
      }
      return result(PF_NONE, 0, `name-only-but-usage:${usage}（元の用途を維持）`)
    }
  }
  if (input.facilityCategory !== undefined) {
    const byCat = kindFromFacilityCategory(input.facilityCategory, name)
    if (byCat) return result(byCat.kind, 1, byCat.reason)
  }
  if (input.siteKind !== undefined && input.siteKind !== PF_NONE) {
    const inSite = kindWithinSite(input)
    if (inSite) return result(inSite.kind, 1, inSite.reason)
  }
  if (input.usage !== undefined) {
    const byUsage = kindFromUsage(input.usage)
    if (byUsage) return result(byUsage.kind, 0, byUsage.reason)
  }
  return result(PF_NONE, 0, 'no-evidence（元の用途を維持）')
}

/** 夜間の点灯プロファイル（Muse35 の発光系統へ供給する係数。シェーダー側と対応） */
export interface PublicNightProfile {
  /** 深夜に残る点灯率の上限（0〜1） */
  residual: number
  /** 職員室・事務室など「一部の階だけ」点く偏りの強さ（0=均一 / 1=階単位で強い） */
  staffFloorBias: number
  /** 玄関まわりの常夜灯の強さ（0〜1） */
  entranceGlow: number
}

export function publicNightProfile(kind: number): PublicNightProfile {
  if (isSchoolKind(kind)) return { residual: 0.05, staffFloorBias: 0.9, entranceGlow: 0.35 }
  switch (kind) {
    case PF_FIRE_STATION:
    case PF_FIRE_BRANCH:
      return { residual: 0.34, staffFloorBias: 0.6, entranceGlow: 0.8 }
    case PF_POLICE_STATION:
      return { residual: 0.3, staffFloorBias: 0.55, entranceGlow: 0.85 }
    case PF_POLICE_BOX:
      return { residual: 0.85, staffFloorBias: 0.2, entranceGlow: 1.0 }
    case PF_CITY_HALL:
    case PF_WARD_OFFICE:
    case PF_GOVERNMENT_OFFICE:
      return { residual: 0.07, staffFloorBias: 0.85, entranceGlow: 0.4 }
    case PF_PUBLIC_HOSPITAL:
    case PF_HOSPITAL:
      return { residual: 0.42, staffFloorBias: 0.45, entranceGlow: 0.9 }
    case PF_CLINIC:
      return { residual: 0.08, staffFloorBias: 0.5, entranceGlow: 0.45 }
    case PF_LIBRARY:
    case PF_COMMUNITY_CENTER:
    case PF_PUBLIC_SPORTS_CENTER:
      return { residual: 0.06, staffFloorBias: 0.7, entranceGlow: 0.4 }
    case PF_PUBLIC_HOUSING:
      return { residual: 0.18, staffFloorBias: 0.25, entranceGlow: 0.3 }
    case PF_OTHER_PUBLIC:
      return { residual: 0.1, staffFloorBias: 0.6, entranceGlow: 0.45 }
    default:
      return { residual: 0.1, staffFloorBias: 0, entranceGlow: 0 }
  }
}
