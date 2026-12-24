/**
 * 広告の決定論的抽選（2026-12-25、Muse51）。
 *
 * Math.random() は使わず、枠ID・建物ID・座標から作る安定ハッシュで決める。
 * そのため再読み込み・タイル再生成・ジャンプ・昼夜・他プレイヤーの画面でも
 * 同じ枠には同じ広告が出て、タイルの読み込み順にも依存しない。
 *
 * 抽選順序:
 *   1. 公共施設判定（落ちたら商業広告自体を出さない）
 *   2. 登録広告にするか（config.rates）
 *   3. 対応広告主の抽選（weight）
 *   4. 対応クリエイティブの抽選（weight）
 *   5. 素材欠落・候補なしのときは架空広告へ戻す
 */
import { ADVERTISING_CONFIG, type AdvertisingConfig } from './config.ts'
import { allowCommercialAds, creativeFitsSlot } from './placement.ts'
import type { AdCreative, AdRegistry, AdSelection, AdSlotContext, Advertiser } from './types.ts'

/** FNV-1a 32bit。文字列から安定した種を作る */
export function hashString(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** splitmix32。種から偏りの少ない 0〜1 を作る */
export function hash01(seed: number): number {
  let z = (seed + 0x9e3779b9) >>> 0
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad)
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97)
  z = (z ^ (z >>> 15)) >>> 0
  return z / 4294967296
}

/** 枠の文脈と用途ラベルから 0〜1 の決定的な乱数を作る */
export function slotRandom(slot: AdSlotContext, label: string): number {
  const key = [
    slot.placement,
    slot.slotId,
    slot.buildingId ?? '',
    Math.round(slot.x * 10),
    Math.round(slot.z * 10),
    label,
  ].join('|')
  return hash01(hashString(key))
}

/** 重み付き抽選。roll は 0〜1。重みが不正な候補は除く */
export function pickWeighted<T>(items: readonly T[], weightOf: (item: T) => number, roll: number): T | null {
  let total = 0
  for (const item of items) {
    const w = weightOf(item)
    if (Number.isFinite(w) && w > 0) total += w
  }
  if (total <= 0) return null
  let cursor = Math.min(Math.max(roll, 0), 0.999999999) * total
  for (const item of items) {
    const w = weightOf(item)
    if (!Number.isFinite(w) || w <= 0) continue
    cursor -= w
    if (cursor < 0) return item
  }
  return items[items.length - 1] ?? null
}

export interface SelectAdOptions {
  config?: AdvertisingConfig
  /** 開発プレビュー用: 登録広告を強制する（本番では使わない） */
  forceRegistered?: boolean
  /**
   * 読み込めている素材IDの集合。指定された場合、素材が無いクリエイティブは
   * 候補から外れ、候補が無くなれば架空広告へ戻る。
   */
  availableAssetIds?: ReadonlySet<string>
}

export function selectAd(slot: AdSlotContext, registry: AdRegistry, options: SelectAdOptions = {}): AdSelection {
  const config = options.config ?? ADVERTISING_CONFIG
  if (!allowCommercialAds(slot)) return { kind: 'none', reason: 'public-facility' }
  if (!(slot.widthM > 0) || !(slot.heightM > 0)) return { kind: 'none', reason: 'ineligible-slot' }

  const fictionalIndex = Math.floor(slotRandom(slot, 'fictional') * config.fictionalCount) % config.fictionalCount
  const rate = Math.min(1, Math.max(0, config.rates[slot.placement] ?? 0))
  const registeredRoll = slotRandom(slot, 'registered')
  if (!options.forceRegistered && registeredRoll >= rate) {
    return { kind: 'fictional', index: fictionalIndex }
  }

  const advertisers = registry.advertisers.filter(
    (a) =>
      a.enabled &&
      a.registered &&
      Number.isFinite(a.weight) &&
      a.weight > 0 &&
      (!a.regions || a.regions.length === 0 || (slot.region !== undefined && a.regions.includes(slot.region))),
  )
  const creativesOf = (advertiser: Advertiser): AdCreative[] =>
    registry.creatives.filter(
      (c) =>
        c.advertiserId === advertiser.id &&
        creativeFitsSlot(c, slot) &&
        (!c.asset || !options.availableAssetIds || options.availableAssetIds.has(c.asset.id)),
    )
  const eligible = advertisers.filter((a) => creativesOf(a).length > 0)
  if (eligible.length === 0) {
    return { kind: 'fictional', index: fictionalIndex, fallbackReason: 'no-eligible-registered-creative' }
  }
  const advertiser = pickWeighted(eligible, (a) => a.weight, slotRandom(slot, 'advertiser'))
  if (!advertiser) {
    return { kind: 'fictional', index: fictionalIndex, fallbackReason: 'advertiser-pick-failed' }
  }
  const creative = pickWeighted(creativesOf(advertiser), (c) => c.weight, slotRandom(slot, 'creative'))
  if (!creative) {
    return { kind: 'fictional', index: fictionalIndex, fallbackReason: 'creative-pick-failed' }
  }
  return { kind: 'registered', advertiser, creative }
}

export interface PlacedSelection {
  slot: AdSlotContext
  selection: AdSelection
}

/**
 * 近隣に同じ登録クリエイティブが並ばないよう、決定的にずらす。
 * 入力を座標順に並べてから処理するので、タイルの読み込み順に依存しない。
 * ずらす先は同じ広告主の別クリエイティブ（枠に収まるもの）で、
 * 無ければ架空広告へ戻す。元の配列は変更しない。
 */
export function dedupeNeighborCreatives(
  placed: readonly PlacedSelection[],
  registry: AdRegistry,
  radiusM: number = ADVERTISING_CONFIG.neighbor.radiusM,
): PlacedSelection[] {
  const sorted = [...placed].sort((a, b) => a.slot.x - b.slot.x || a.slot.z - b.slot.z || (a.slot.slotId < b.slot.slotId ? -1 : 1))
  const accepted: { x: number; z: number; key: string }[] = []
  const result = new Map<AdSlotContext, AdSelection>()
  for (const item of sorted) {
    let selection = item.selection
    if (selection.kind === 'registered') {
      const clash = accepted.some(
        (a) =>
          a.key === (selection as { creative: AdCreative }).creative.id &&
          Math.hypot(a.x - item.slot.x, a.z - item.slot.z) < radiusM,
      )
      if (clash) {
        const current = selection.creative
        const alternatives = registry.creatives
          .filter((c) => c.advertiserId === current.advertiserId && c.id !== current.id && creativeFitsSlot(c, item.slot))
          .filter((c) => !accepted.some((a) => a.key === c.id && Math.hypot(a.x - item.slot.x, a.z - item.slot.z) < radiusM))
          .sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1))
        const next = alternatives[0]
        selection = next
          ? { kind: 'registered', advertiser: selection.advertiser, creative: next }
          : { kind: 'fictional', index: Math.floor(slotRandom(item.slot, 'fictional') * ADVERTISING_CONFIG.fictionalCount), fallbackReason: 'neighbor-duplicate' }
      }
      if (selection.kind === 'registered') {
        accepted.push({ x: item.slot.x, z: item.slot.z, key: selection.creative.id })
      }
    } else if (selection.kind === 'fictional') {
      // 架空広告も近隣で同じ絵が並ばないよう番号をずらす
      let index = selection.index
      for (let tries = 0; tries < ADVERTISING_CONFIG.fictionalCount; tries++) {
        const clash = accepted.some(
          (a) => a.key === `fictional:${index}` && Math.hypot(a.x - item.slot.x, a.z - item.slot.z) < radiusM,
        )
        if (!clash) break
        index = (index + 1) % ADVERTISING_CONFIG.fictionalCount
      }
      selection = { ...selection, index }
      accepted.push({ x: item.slot.x, z: item.slot.z, key: `fictional:${index}` })
    }
    result.set(item.slot, selection)
  }
  return placed.map((item) => ({ slot: item.slot, selection: result.get(item.slot) ?? item.selection }))
}
