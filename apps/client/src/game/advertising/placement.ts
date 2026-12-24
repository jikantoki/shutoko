/**
 * 広告枠の適格判定（2026-12-25、Muse51）。
 *
 * 公共施設（学校・消防・警察・官公庁・病院・宗教施設など）には、
 * 登録広告だけでなく架空の商業広告も出さない。施設名看板や公共案内板は
 * このモジュールの対象外で、従来どおり表示する。
 *
 * 判定の優先順位:
 *   1. slot.allowCommercialAds の明示指定（Muse52 の施設単位判定の受け口）
 *   2. slot.publicFacilityKind が公共施設の詳細分類に当たるか
 *   3. 既存の用途クラス 6（文化厚生）・7（教育）・8（官公庁）
 * Muse52 の分類が未統合でも 3 だけで独立して動く。
 */
import type { AdCreative, AdSlotContext, PublicFacilityKind } from './types.ts'

/** 商業広告の対象外にする既存用途クラス */
export const PUBLIC_USAGE_CLASSES: ReadonlySet<number> = new Set([6, 7, 8])

export const PUBLIC_FACILITY_KINDS: ReadonlySet<PublicFacilityKind> = new Set([
  'elementary-school',
  'junior-high-school',
  'high-school',
  'university',
  'kindergarten',
  'nursery',
  'fire-station',
  'fire-substation',
  'police-station',
  'police-box',
  'government-office',
  'ward-office',
  'city-office',
  'public-facility',
  'hospital',
  'religious-facility',
])

/** この枠に商業広告（登録・架空とも）を出してよいか */
export function allowCommercialAds(slot: AdSlotContext): boolean {
  if (slot.allowCommercialAds !== undefined) return slot.allowCommercialAds
  if (slot.publicFacilityKind && PUBLIC_FACILITY_KINDS.has(slot.publicFacilityKind as PublicFacilityKind)) {
    return false
  }
  if (slot.usageClass !== undefined && PUBLIC_USAGE_CLASSES.has(slot.usageClass)) return false
  return true
}

/**
 * クリエイティブがこの枠に収まるか。
 * 配置種別・最小サイズ・地域に加え、枠とコマの縦横比が離れすぎる場合は
 * 文字が潰れるため除く（比の比が 0.5〜2.0 の範囲を許容）。
 */
export function creativeFitsSlot(creative: AdCreative, slot: AdSlotContext): boolean {
  if (!creative.enabled) return false
  if (!creative.placements.includes(slot.placement)) return false
  if (slot.widthM < creative.minWidthM || slot.heightM < creative.minHeightM) return false
  if (creative.regions && creative.regions.length > 0) {
    if (!slot.region || !creative.regions.includes(slot.region)) return false
  }
  const slotAspect = slot.widthM / Math.max(slot.heightM, 0.01)
  const cellAspect = creative.cellWidth / creative.cellHeight
  const ratio = slotAspect / cellAspect
  return ratio >= 0.5 && ratio <= 2.0
}
