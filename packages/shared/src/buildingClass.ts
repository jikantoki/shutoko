/**
 * 建物の規模と、マンション／アパート／一軒家の区切り（2026-12-23）。
 *
 * PLATEAU の用途・構造・階数は自治体で充足率が大きく違う
 * （実データ調査: 用途判明は多摩・埼玉・川崎・相模原で約84%、
 * 千葉・木更津73%、東京23区・横浜は用途・階数・構造とも無く高さのみ。
 * 構造は川崎・相模原で木造／非木造、埼玉は市別コード表、多摩は耐火区分のみ）。
 * そのため判定は確度3段階に分け、見た目も断定しすぎない範囲で分ける。
 *   確度2 (A) 用途＋構造／階数が揃う実データ判定
 *   確度1 (B) 用途＋高さ・面積の半推定
 *   確度0 (C) 用途自体が推定（23区・横浜・OSM不明分。高さ・面積・土地利用から）
 * 築年は埼玉8市でしか有効値が無いため、見た目分けには使わない。
 *
 * 分類コード（タイル形式とシェーダーで共通）:
 *   0 不明 / 1 一軒家 / 2 アパート寄り共同住宅 / 3 マンション寄り共同住宅 / 4 その他
 * 規模コード: 0 小（低層・小さい足元）/ 1 中 / 2 大 / 3 特大（高層・大足元）
 */

/** 用途クラス（0 不明 / 1 住宅 / 2 共同住宅 / 3 店舗 / 4 業務 / 5 宿泊 /
 *  6 文化厚生 / 7 教育 / 8 官公庁 / 9 運輸倉庫 / 10 工場 / 11 その他） */
export type UsageClass = number

export const BLDG_CLASS_UNKNOWN = 0
export const BLDG_CLASS_HOUSE = 1
export const BLDG_CLASS_APARTMENT = 2
export const BLDG_CLASS_MANSION = 3
export const BLDG_CLASS_OTHER = 4

export const BLDG_CLASS_NAMES = ['不明', '一軒家', 'アパート寄り共同住宅', 'マンション寄り共同住宅', 'その他']

/** 構造の粗い区切り。fireproof=耐火（RC系の代理）、semi=準耐火 */
export type StructureKind = 'wood' | 'nonwood' | 'fireproof' | 'semi' | 'unknown'

/** OSM building=* の種類コード（extract_osm_buildings.py と共通） */
export const OSM_KIND_UNKNOWN = 0
export const OSM_KIND_HOUSE = 1 // house / detached / bungalow / cabin / farm
export const OSM_KIND_APARTMENTS = 2 // apartments / dormitory
export const OSM_KIND_RESIDENTIAL = 3 // residential（戸建てか集合か不明）
export const OSM_KIND_TERRACE = 4 // terrace / semidetached_house（長屋・二戸建て）

export interface BuildingClassInput {
  /** 用途クラス（推定済みの値でもよい） */
  usage: UsageClass
  /** 用途が実データ由来か（false は土地利用・店・OSM推定） */
  usageKnown: boolean
  /** 高さ（m） */
  height: number
  /** 足元面積（m²）。不明なら 0 */
  area: number
  /** 地上階数。不明なら 0 */
  floors?: number
  structure?: StructureKind
  /** OSM building=* の種類コード（OSM補充分のみ） */
  osmKind?: number
}

export interface BuildingClass {
  /** 0 不明 / 1 一軒家 / 2 アパート寄り / 3 マンション寄り / 4 その他 */
  cls: number
  /** 規模 0 小 / 1 中 / 2 大 / 3 特大 */
  scale: number
  /** 確度 0=C推定 / 1=B半推定 / 2=A実データ */
  confidence: number
}

/** 高さと足元面積から規模コードを決める。高いか足元が大きければ大規模寄り */
export function buildingScale(height: number, area: number): number {
  if (height >= 45 || area >= 4000) return 3
  if (height >= 18 || area >= 1200) return 2
  if (height >= 9 || area >= 300) return 1
  return 0
}

/**
 * 共同住宅をアパート寄り／マンション寄りに分ける。
 * 日本の慣習（木造・軽量鉄骨の低層＝アパート、RC等の3階建て以上＝マンション）を
 * 構造・階数・高さ・足元面積のスコアで近似する。断定ではなく「寄り」。
 */
function apartmentOrMansion(input: BuildingClassInput): { cls: number; confidence: number } {
  const floors = input.floors ?? 0
  const structure = input.structure ?? 'unknown'
  const structureKnown = structure !== 'unknown'
  // マンション寄りスコア（正でマンション、負でアパート）
  let score = 0
  if (structure === 'nonwood' || structure === 'fireproof') score += 2
  else if (structure === 'semi') score += 0.5
  else if (structure === 'wood') score -= 2
  if (floors >= 5) score += 2.5
  else if (floors >= 4) score += 1.5
  else if (floors === 3) score += 0.5
  else if (floors > 0 && floors <= 2) score -= 1.5
  if (input.height >= 18) score += 2
  else if (input.height >= 12) score += 1
  else if (input.height >= 9.5) score += 0.25
  else if (input.height > 0 && input.height <= 7.5) score -= 1.5
  if (input.area >= 800) score += 1
  else if (input.area >= 400) score += 0.5
  else if (input.area > 0 && input.area < 150) score -= 0.5
  const cls = score >= 0 ? BLDG_CLASS_MANSION : BLDG_CLASS_APARTMENT
  // 確度: 用途が実データで、構造と階数の両方があればA、どちらかあればB寄りのA手前。
  // 用途自体が推定ならC、用途だけ実データならB。
  let confidence = 0
  if (input.usageKnown) {
    confidence = structureKnown && floors > 0 ? 2 : 1
  }
  return { cls, confidence }
}

export function classifyBuilding(input: BuildingClassInput): BuildingClass {
  const scale = buildingScale(input.height, input.area)
  const floors = input.floors ?? 0
  const osmKind = input.osmKind ?? OSM_KIND_UNKNOWN

  // OSM の種類タグがはっきりしているものはそれを優先する（確度B。
  // タグ付けの正確さは地域でばらつくためAにはしない）
  if (osmKind === OSM_KIND_HOUSE || osmKind === OSM_KIND_TERRACE) {
    // 一戸建てタグでも高層・大足元なら集合住宅の誤タグを疑って規模で寄せる
    if (input.height >= 15 || floors >= 5) {
      const r = apartmentOrMansion({ ...input, usage: 2, usageKnown: false })
      return { cls: r.cls, scale, confidence: 0 }
    }
    return { cls: BLDG_CLASS_HOUSE, scale, confidence: 1 }
  }
  if (osmKind === OSM_KIND_APARTMENTS) {
    const r = apartmentOrMansion({ ...input, usageKnown: true })
    return { cls: r.cls, scale, confidence: Math.min(r.confidence, 1) }
  }

  if (input.usage === 1) {
    // 住宅。ただし高層・多階・大足元は共同住宅の可能性が高いので寄せる
    // （店舗等併用住宅の高層棟など。用途が実データでも見た目は集合住宅寄りが自然）
    if (input.height >= 15 || floors >= 5 || (input.height >= 12 && input.area >= 400)) {
      const r = apartmentOrMansion({ ...input, usage: 2 })
      return { cls: r.cls, scale, confidence: Math.min(r.confidence, 1) }
    }
    return { cls: BLDG_CLASS_HOUSE, scale, confidence: input.usageKnown ? 2 : 0 }
  }
  if (input.usage === 2) {
    const r = apartmentOrMansion(input)
    return { cls: r.cls, scale, confidence: r.confidence }
  }
  if (input.usage >= 3) {
    return { cls: BLDG_CLASS_OTHER, scale, confidence: input.usageKnown ? 2 : 0 }
  }
  // 用途不明（推定も付かなかった分）。高さ・面積だけで粗く分ける（確度C）
  if (input.height >= 20 || input.area >= 1500) {
    // 高層・大足元は業務かマンションか決められないため「その他」に寄せる
    return { cls: BLDG_CLASS_OTHER, scale, confidence: 0 }
  }
  if (input.height >= 9.5 || input.area >= 350) {
    const r = apartmentOrMansion({ ...input, usage: 2, usageKnown: false })
    return { cls: r.cls, scale, confidence: 0 }
  }
  if (input.height > 0 && input.height <= 8.5 && (input.area === 0 || input.area < 350)) {
    return { cls: BLDG_CLASS_HOUSE, scale, confidence: 0 }
  }
  return { cls: BLDG_CLASS_UNKNOWN, scale, confidence: 0 }
}

/**
 * LOD1 タイルの用途フィールド（u16）への詰め込み。
 * 下位4bitは従来の用途クラスのままなので、旧クライアント（&15 で読む）でも壊れない。
 *   bits 0-3 用途 / bits 4-6 分類 / bits 7-8 規模 / bits 9-10 確度 /
 *   bits 11-15 公共施設詳細分類 publicFacilityKind（R4 Muse52。旧データは0=none）
 */
export function packUsageField(usage: number, c: BuildingClass, publicKind = 0): number {
  return (
    (usage & 15) | ((c.cls & 7) << 4) | ((c.scale & 3) << 7) |
    ((c.confidence & 3) << 9) | ((publicKind & 31) << 11)
  )
}

export function unpackUsageField(
  field: number,
): { usage: number; publicKind: number } & BuildingClass {
  return {
    usage: field & 15,
    cls: (field >> 4) & 7,
    scale: (field >> 7) & 3,
    confidence: (field >> 9) & 3,
    publicKind: (field >> 11) & 31,
  }
}

/**
 * シェーダーへ渡す seed2（16bit）への詰め込み。
 * 上位3bit=分類、次の2bit=規模、次の5bit=公共施設詳細分類（R4 Muse52）、
 * 残り6bit=建物ごとの乱数。乱数は11bit→6bitに減るが、seed側の4bit乱数と
 * 合わせて壁色・格子位相の繰り返しは実用上目立たない（公共施設の識別を優先）。
 */
export function packSeed2(random: number, cls: number, scale: number, publicKind = 0): number {
  return ((cls & 7) << 13) | ((scale & 3) << 11) | ((publicKind & 31) << 6) | (random & 0x3f)
}

/** seed2 から公共施設詳細分類を取り出す（シェーダー側の復号と対応） */
export function publicKindFromSeed2(seed2: number): number {
  return (seed2 >> 6) & 31
}
