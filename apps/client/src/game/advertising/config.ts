/**
 * 屋外広告の出現率・性能予算の設定（2026-12-25、Muse51）。
 * 確率を変えるときはここだけ触る。屋上・壁面・縦長の3系統とも
 * 「登録広告の割合」を表し、残りは従来の架空広告になる。
 */
import type { AdPlacementKind } from './types.ts'

export interface AdvertisingConfig {
  /** 枠の種類ごとの登録広告の出現率（0〜1） */
  rates: Record<AdPlacementKind, number>
  atlas: {
    /** コマ同士のすき間（px）。ミップマップでの色漏れ防止 */
    gutter: number
    /** アトラスの上限寸法（px）。これを超える登録は重みの低い順に落とす */
    maxWidth: number
    maxHeight: number
    /** 性能予算の目安（px）。現在の登録はこの範囲に収まることをテストで確認する */
    budgetWidth: number
    budgetHeight: number
  }
  neighbor: {
    /** 近隣で同じ登録クリエイティブを避ける半径（m。屋上広告の配置側で使う） */
    radiusM: number
  }
  /** 架空広告の種類数（creatives/fictional.ts と一致させる） */
  fictionalCount: number
}

export const ADVERTISING_CONFIG: AdvertisingConfig = {
  rates: {
    rooftop: 0.08,
    wall: 0.05,
    vertical: 0.04,
  },
  atlas: {
    gutter: 8,
    maxWidth: 4096,
    maxHeight: 4096,
    budgetWidth: 2128,
    // 広告主2件（エノキ電気16+ときえのき8エントリ）で 2072x2816。低画質は半解像度
    budgetHeight: 2880,
  },
  neighbor: {
    radiusM: 260,
  },
  fictionalCount: 16,
}

/** 設定値の妥当性チェック（不正値はエラーメッセージの配列で返す） */
export function validateAdvertisingConfig(config: AdvertisingConfig): string[] {
  const errors: string[] = []
  for (const [kind, rate] of Object.entries(config.rates)) {
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
      errors.push(`rates.${kind} は 0〜1 の数値であること（現在: ${rate}）`)
    }
  }
  if (!(config.atlas.gutter >= 0)) errors.push('atlas.gutter は 0 以上であること')
  if (!(config.atlas.maxWidth >= 256) || !(config.atlas.maxHeight >= 256)) {
    errors.push('atlas の上限寸法は 256px 以上であること')
  }
  if (!(config.neighbor.radiusM >= 0)) errors.push('neighbor.radiusM は 0 以上であること')
  if (!Number.isInteger(config.fictionalCount) || config.fictionalCount < 1) {
    errors.push('fictionalCount は 1 以上の整数であること')
  }
  return errors
}
