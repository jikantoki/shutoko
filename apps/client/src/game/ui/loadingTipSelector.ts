/**
 * ローディングTipsの選択ロジック（Muse50）。
 *
 * - シャッフルバッグ方式: 対象Tipsを重み付きで並べ替えた袋から順に引くので偏らない
 * - 同じ文章の連続表示を避け、同じカテゴリの連続もなるべく避ける
 * - 直近の表示履歴を軽量に保存し、再起動直後も同じTipsばかりにならない
 * - 寄付案内は独立抽選: 1回の抽選で約5〜8%、1ローディング最大1回、
 *   1枚目には出さず、前回表示から一定時間は出さない
 * - localStorage が使えなくてもメモリ内だけで動作する
 *
 * 純粋ロジックとして切り出してあり、tools/test-r4-muse50-loading-tips.ts で検証する。
 */
import {
  DONATION_DISPLAY,
  DONATION_TIPS,
  LOADING_TIPS,
  type LoadingTip,
} from './loadingTips.ts'
import type { PlatformKind } from '../../platform.ts'

export interface LoadingTipContext {
  /** 主な入力がタッチか */
  touch: boolean
  /** ゲームパッドが接続されているか */
  gamepad: boolean
  /** オンライン接続中（接続試行中を含む）か。false のときオンライン専用Tipsを出さない */
  online: boolean
  platform: PlatformKind
  /** 寄付案内を出してよい環境か（配布形態・端末設定で判定済みの値） */
  donationAllowed: boolean
}

export interface LoadingTipStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const LOADING_TIP_HISTORY_KEY = 'shutoko.loadingTips.v1'
/** 履歴に残す直近の表示件数（軽量に保つ） */
const HISTORY_LIMIT = 24

interface HistoryData {
  recentIds: string[]
  totalShown: number
  lastDonationAt: number
}

export interface LoadingTipSelectorOptions {
  tips?: LoadingTip[]
  donationTips?: LoadingTip[]
  storage?: LoadingTipStorage | null
  random?: () => number
  now?: () => number
  donationProbability?: number
  donationCooldownMs?: number
}

function defaultStorage(): LoadingTipStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    // 使えるか軽く確かめる（プライベートモード等で例外になる環境がある）
    const probe = '__shutoko_tips_probe__'
    localStorage.setItem(probe, '1')
    localStorage.removeItem(probe)
    return localStorage
  } catch {
    return null
  }
}

/** そのTipsが今の環境で出せるか */
export function isTipEligible(tip: LoadingTip, ctx: LoadingTipContext): boolean {
  if (tip.platforms && !tip.platforms.includes(ctx.platform)) return false
  if (tip.onlineOnly && !ctx.online) return false
  switch (tip.device ?? 'all') {
    case 'keyboard':
      // タッチ専用端末にキーボード・マウス前提の操作を出さない
      // （ゲームパッド接続中は操作設定系の案内として出してよい）
      return !ctx.touch || ctx.gamepad
    case 'touch':
      return ctx.touch
    case 'gamepad':
      return ctx.gamepad
    case 'browser':
      return ctx.platform === 'browser'
    case 'native':
      return ctx.platform !== 'browser'
    default:
      return true
  }
}

/**
 * text 中の {key} を現在の割り当て表示に置き換える。
 * keyLabel が取れない（未割り当て・取得不可）ときは初期設定表示に落とす。
 */
export function resolveTipText(
  tip: LoadingTip,
  keyLabel: (tip: LoadingTip) => string | null,
): string {
  if (!tip.text.includes('{key}')) return tip.text
  const label = keyLabel(tip)
  const replacement = label ?? `初期設定では${tip.keyFallback ?? '未割り当て'}`
  return tip.text.replaceAll('{key}', replacement)
}

/** 表示時間（ms）。通常約7秒、長文は文字数に応じて最大12秒、寄付案内は12秒 */
export function tipDisplayMs(tip: LoadingTip, resolvedText?: string): number {
  if (tip.category === 'donation') return 12000
  const len = (resolvedText ?? tip.text).length
  return Math.min(12000, 7000 + Math.max(0, len - 42) * 90)
}

export class LoadingTipSelector {
  private readonly tips: LoadingTip[]
  private readonly donationTips: LoadingTip[]
  private readonly storage: LoadingTipStorage | null
  private readonly random: () => number
  private readonly now: () => number
  private readonly donationProbability: number
  private readonly donationCooldownMs: number

  private history: HistoryData = { recentIds: [], totalShown: 0, lastDonationAt: 0 }
  /** シャッフルバッグ（引く順に並んだTips） */
  private bag: LoadingTip[] = []
  private bagContextKey = ''
  /** このローディング（セッション）で表示した枚数 */
  private shownThisSession = 0
  private donationShownThisSession = false
  private lastShown: LoadingTip | null = null

  constructor(options: LoadingTipSelectorOptions = {}) {
    this.tips = options.tips ?? LOADING_TIPS
    this.donationTips = options.donationTips ?? DONATION_TIPS
    this.storage = options.storage === undefined ? defaultStorage() : options.storage
    this.random = options.random ?? Math.random
    this.now = options.now ?? Date.now
    this.donationProbability = options.donationProbability ?? DONATION_DISPLAY.probability
    this.donationCooldownMs = options.donationCooldownMs ?? DONATION_DISPLAY.cooldownMs
    this.loadHistory()
  }

  /** まだ一度もTipsを見ていない（初回起動）か */
  get isFirstLaunch(): boolean {
    return this.history.totalShown === 0
  }

  /** 新しいローディングの開始（枚数と寄付案内の1回制限を戻す） */
  resetSession(): void {
    this.shownThisSession = 0
    this.donationShownThisSession = false
  }

  private loadHistory(): void {
    try {
      const raw = this.storage?.getItem(LOADING_TIP_HISTORY_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as Partial<HistoryData>
      this.history = {
        recentIds: Array.isArray(parsed.recentIds)
          ? parsed.recentIds.filter((v): v is string => typeof v === 'string').slice(-HISTORY_LIMIT)
          : [],
        totalShown: typeof parsed.totalShown === 'number' && parsed.totalShown >= 0 ? parsed.totalShown : 0,
        lastDonationAt: typeof parsed.lastDonationAt === 'number' ? parsed.lastDonationAt : 0,
      }
    } catch {
      // 壊れた履歴・保存不可でも動作を止めない
      this.history = { recentIds: [], totalShown: 0, lastDonationAt: 0 }
    }
  }

  private saveHistory(): void {
    try {
      this.storage?.setItem(LOADING_TIP_HISTORY_KEY, JSON.stringify(this.history))
    } catch {
      // 保存できなくても表示は続ける
    }
  }

  private record(tip: LoadingTip): void {
    this.history.recentIds = [...this.history.recentIds, tip.id].slice(-HISTORY_LIMIT)
    this.history.totalShown++
    if (tip.category === 'donation') {
      this.history.lastDonationAt = this.now()
      this.donationShownThisSession = true
    }
    this.shownThisSession++
    this.lastShown = tip
    this.saveHistory()
  }

  private contextKey(ctx: LoadingTipContext): string {
    return [ctx.touch, ctx.gamepad, ctx.online, ctx.platform].join('|')
  }

  /** 重み付きシャッフル（Efraimidis-Spirakis: key = rand^(1/w) の降順） */
  private refillBag(ctx: LoadingTipContext): void {
    const firstLaunch = this.isFirstLaunch
    const eligible = this.tips.filter((tip) => isTipEligible(tip, ctx))
    const weighted = eligible.map((tip) => {
      let weight = tip.weight ?? 1
      if (firstLaunch && tip.beginner) weight *= 3
      if (ctx.gamepad && tip.device === 'gamepad') weight *= 3
      return { tip, key: Math.pow(Math.max(this.random(), 1e-9), 1 / Math.max(weight, 0.01)) }
    })
    weighted.sort((a, b) => b.key - a.key)
    this.bag = weighted.map((w) => w.tip)
    this.bagContextKey = this.contextKey(ctx)
  }

  private drawFromBag(ctx: LoadingTipContext, beginnerOnly: boolean): LoadingTip | null {
    if (this.bag.length === 0 || this.bagContextKey !== this.contextKey(ctx)) {
      this.refillBag(ctx)
    }
    const recent = new Set(this.history.recentIds.slice(-8))
    // 候補の優先順位: 初心者条件 → 直近に出ていない → 前回と違うカテゴリ → 前回と違う文章
    const passes: ((tip: LoadingTip) => boolean)[] = [
      (tip) => (!beginnerOnly || !!tip.beginner) && !recent.has(tip.id) && tip.category !== this.lastShown?.category && tip.id !== this.lastShown?.id,
      (tip) => (!beginnerOnly || !!tip.beginner) && !recent.has(tip.id) && tip.id !== this.lastShown?.id,
      (tip) => (!beginnerOnly || !!tip.beginner) && tip.id !== this.lastShown?.id,
      (tip) => tip.id !== this.lastShown?.id,
      () => true,
    ]
    for (const pass of passes) {
      const index = this.bag.findIndex(pass)
      if (index >= 0) {
        const [tip] = this.bag.splice(index, 1)
        return tip
      }
    }
    return null
  }

  private donationEligible(ctx: LoadingTipContext): boolean {
    if (!ctx.donationAllowed || this.donationTips.length === 0) return false
    if (this.shownThisSession === 0) return false // 1枚目には出さない
    if (this.donationShownThisSession) return false // 1ローディング最大1回
    if (this.now() - this.history.lastDonationAt < this.donationCooldownMs) return false
    return true
  }

  /**
   * 次の1枚を選ぶ。1枚目は必ずゲームに関するTips
   * （初回起動なら初心者向けを優先）。寄付案内は2枚目以降の抽選でのみ出る。
   */
  next(ctx: LoadingTipContext): LoadingTip | null {
    const firstCard = this.shownThisSession === 0
    if (!firstCard && this.donationEligible(ctx) && this.random() < this.donationProbability) {
      const pool = this.donationTips.filter((tip) => tip.id !== this.lastShown?.id)
      const tip = pool[Math.floor(this.random() * pool.length)] ?? this.donationTips[0]
      this.record(tip)
      return tip
    }
    const beginnerOnly = firstCard && this.isFirstLaunch
    const tip = this.drawFromBag(ctx, beginnerOnly) ?? this.drawFromBag(ctx, false)
    if (!tip) return null
    this.record(tip)
    return tip
  }
}
