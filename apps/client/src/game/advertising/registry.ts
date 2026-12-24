/**
 * 広告主とクリエイティブの登録簿（2026-12-25、Muse51）。
 *
 * 新しい広告主・広告を足すときは、creatives/ に描画関数とデータを書き、
 * ここへ登録するだけでよい。RooftopBillboards.ts や buildingMaterial.ts を
 * 広告主ごとに書き換える必要はない（抽選・アトラス・シェーダーの候補一覧は
 * この登録簿から生成される）。
 */
import { ENOKI_CREATIVES } from './creatives/enoki.ts'
import { TOKIENOKI_CREATIVES } from './creatives/tokienoki.ts'
import { FICTIONAL_CREATIVES } from './creatives/fictional.ts'
import type { AdCreative, AdRegistry, Advertiser } from './types.ts'

export const ADVERTISERS: Advertiser[] = [
  {
    id: 'enoki-electronics',
    name: 'エノキ電気',
    enabled: true,
    registered: true,
    weight: 1,
    category: 'brand',
    source: 'https://enoki.xyz/（公式サイト。キャッチコピー「自由」をデザインする、SINCE 2019）',
    license: '権利者（エノキ電気代表）本人の指示による自社広告。公式アイコンは改変禁止',
  },
  {
    id: 'tokienoki',
    name: 'ときえのき（刻夏P）',
    enabled: true,
    registered: true,
    // エノキ電気と同 weight。登録広告枠の中で半々に分かれる
    // （枠全体に対する出現率は config の 8%/5%/4% のまま変わらない）
    weight: 1,
    category: 'music',
    source: 'ボカロP「ときえのき（刻夏P）」。カラオケ配信・CD販売・楽曲配信の活動実績（公式サイト https://enoki.xyz/）',
    license: '権利者（ときえのき本人）の指示による自社広告。アイコンは改変禁止',
  },
  {
    id: 'fictional',
    name: '架空広告',
    enabled: true,
    registered: false,
    weight: 0,
    category: 'fictional',
    source: 'ゲーム内手続き生成（実在の商品・作品・ロゴは使わない）',
    license: '自作',
  },
]

/** 登録広告のクリエイティブ。追加は末尾へ足す（既存のコマ番号をずらさない） */
export const REGISTERED_CREATIVES: AdCreative[] = [...ENOKI_CREATIVES, ...TOKIENOKI_CREATIVES]

/**
 * アトラスに載せる全クリエイティブ。先頭16件が架空広告で、
 * インデックスがそのまま架空広告番号（従来の seed % 16 と対応）になる。
 */
export const ALL_CREATIVES: AdCreative[] = [...FICTIONAL_CREATIVES, ...REGISTERED_CREATIVES]

export const AD_REGISTRY: AdRegistry = {
  advertisers: ADVERTISERS,
  creatives: ALL_CREATIVES,
}

export function creativeById(id: string): AdCreative | undefined {
  return ALL_CREATIVES.find((c) => c.id === id)
}

/** 登録簿の妥当性チェック（重複ID・未知の広告主・不正な重みや寸法など） */
export function validateRegistry(registry: AdRegistry): string[] {
  const errors: string[] = []
  const advertiserIds = new Set<string>()
  for (const a of registry.advertisers) {
    if (advertiserIds.has(a.id)) errors.push(`広告主IDが重複: ${a.id}`)
    advertiserIds.add(a.id)
    if (a.registered && a.enabled && !(Number.isFinite(a.weight) && a.weight > 0)) {
      errors.push(`広告主 ${a.id} の weight は正の数であること`)
    }
    if (!a.source || !a.license) errors.push(`広告主 ${a.id} には source と license が必要`)
  }
  const creativeIds = new Set<string>()
  for (const c of registry.creatives) {
    if (creativeIds.has(c.id)) errors.push(`クリエイティブIDが重複: ${c.id}`)
    creativeIds.add(c.id)
    if (!advertiserIds.has(c.advertiserId)) errors.push(`クリエイティブ ${c.id} の広告主が未登録: ${c.advertiserId}`)
    if (c.enabled && !(Number.isFinite(c.weight) && c.weight > 0)) {
      errors.push(`クリエイティブ ${c.id} の weight は正の数であること`)
    }
    if (c.placements.length === 0) errors.push(`クリエイティブ ${c.id} の placements が空`)
    if (!(c.cellWidth >= 64) || !(c.cellHeight >= 64)) {
      errors.push(`クリエイティブ ${c.id} のコマ寸法が小さすぎる: ${c.cellWidth}x${c.cellHeight}`)
    }
    if (!(c.minWidthM > 0) || !(c.minHeightM > 0)) {
      errors.push(`クリエイティブ ${c.id} の最小枠サイズは正の数であること`)
    }
    if (!(c.dayBrightness > 0) || !(c.nightGlow >= 0)) {
      errors.push(`クリエイティブ ${c.id} の明るさ倍率が不正`)
    }
    if (c.asset && (!c.asset.source || !c.asset.license)) {
      errors.push(`クリエイティブ ${c.id} の素材には source と license が必要`)
    }
  }
  return errors
}
