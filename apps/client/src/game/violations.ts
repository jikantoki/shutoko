/**
 * 違反履歴（サーバーDBが正。ここは表示用キャッシュで localStorage には保存しない）。
 * 種類ごとの累計（ランキング用）と、直近の履歴（日時・場所）を持つ。
 * 車どうしの衝突（交通事故）も同じ履歴に入れ、accident で見分ける（ランキングも事故は事故の種類ごとに並ぶ）。
 * 記録は account.ts が登録する送信フックでサーバーへ1件ずつ送る（追加のみ・削除不可）。
 */
import { reactive } from 'vue'

export interface ViolationEntry {
  kind: string
  /** 現実の日時（epoch ms） */
  at: number
  /** 場所（道路名など） */
  road: string
  /** 交通事故（車どうしの衝突）なら true */
  accident?: boolean
}

interface ViolationStore {
  counts: Record<string, number>
  history: ViolationEntry[]
  /** 事故の種類（counts のキーのうち事故のもの） */
  accidentKinds: string[]
}

const HISTORY_MAX = 500

/**
 * 一時不停止として数える最低速度（km/h）。
 * 一時停止は停止位置やクリープの判定が難しいため、停止線手前で時速10km以下まで
 * 落としていれば、完全には止まらなくても違反歴・法定遵守ボーナス減額に含めない。
 */
export const STOP_SIGN_VIOLATION_MIN_KMH = 10

/** 停止線手前の区間での最低速度（m/s）が一時不停止に当たるか（時速10kmちょうどは含めない） */
export function isStopSignViolation(minSpeedMps: number): boolean {
  return minSpeedMps * 3.6 > STOP_SIGN_VIOLATION_MIN_KMH + 1e-9
}

export const violationStore = reactive<ViolationStore>({ counts: {}, history: [], accidentKinds: [] })

/** サーバーへの記録フック（account.ts が登録する。循環importを避けるため） */
let recorder: ((kind: string, road: string, accident: boolean) => void) | null = null
export function setViolationRecorder(fn: typeof recorder): void {
  recorder = fn
}

/** チャット風表示の1行（違反・事故やコイン消費のときに左下へ出し、30秒で消える） */
export interface ViolationFeedEntry {
  id: number
  text: string
  accident: boolean
  /** 全プレイヤー向けチャットの行か（送信者名つきで色を変える） */
  chat?: boolean
  /** チャットの送信者名 */
  name?: string
  /** チャットの送信者の表示ID（名前の付近に @xxxxx と薄く小さく出す） */
  userId?: string
}

export const violationFeed = reactive<ViolationFeedEntry[]>([])
let feedSeq = 0
const FEED_MAX = 8
const FEED_MS = 30_000

function pushFeed(kind: string, road: string, accident: boolean): void {
  const id = ++feedSeq
  const text = road ? `${kind}（${road}）` : kind
  violationFeed.push({ id, text, accident })
  if (violationFeed.length > FEED_MAX) violationFeed.splice(0, violationFeed.length - FEED_MAX)
  setTimeout(() => {
    const i = violationFeed.findIndex((e) => e.id === id)
    if (i >= 0) violationFeed.splice(i, 1)
  }, FEED_MS)
}

/**
 * 違反・事故ではないお知らせ（コイン消費など）を、違反チャットと同じ場所に1行出す。
 * 違反履歴・累計には記録しない。
 */
export function pushFeedNotice(text: string): void {
  pushFeed(text, '', false)
}

/** 全プレイヤー向けチャットを、違反チャットと同じ場所に送信者名つきで1行出す */
export function pushFeedChat(name: string, userId: string | undefined, text: string): void {
  const id = ++feedSeq
  violationFeed.push({ id, text, accident: false, chat: true, name, userId })
  if (violationFeed.length > FEED_MAX) violationFeed.splice(0, violationFeed.length - FEED_MAX)
  setTimeout(() => {
    const i = violationFeed.findIndex((e) => e.id === id)
    if (i >= 0) violationFeed.splice(i, 1)
  }, FEED_MS)
}

/** 違反を1件記録する */
export function recordViolation(kind: string, road = ''): void {
  violationStore.counts[kind] = (violationStore.counts[kind] ?? 0) + 1
  violationStore.history.unshift({ kind, at: Date.now(), road })
  trim()
  recorder?.(kind, road, false)
  pushFeed(kind, road, false)
}

/** 交通事故（車どうしの衝突）を1件記録する。kind は「交通事故（追突）」など */
export function recordAccident(kind: string, road = ''): void {
  violationStore.counts[kind] = (violationStore.counts[kind] ?? 0) + 1
  if (!violationStore.accidentKinds.includes(kind)) violationStore.accidentKinds.push(kind)
  violationStore.history.unshift({ kind, at: Date.now(), road, accident: true })
  trim()
  recorder?.(kind, road, true)
  pushFeed(kind, road, true)
}

function trim(): void {
  if (violationStore.history.length > HISTORY_MAX) {
    violationStore.history.length = HISTORY_MAX
  }
}

/** 違反の累計（事故は含まない） */
export function totalViolations(): number {
  return Object.entries(violationStore.counts).reduce((a, [k, n]) => a + (isAccident(k) ? 0 : n), 0)
}

/** 交通事故の累計 */
export function totalAccidents(): number {
  return Object.entries(violationStore.counts).reduce((a, [k, n]) => a + (isAccident(k) ? n : 0), 0)
}

export function isAccident(kind: string): boolean {
  return violationStore.accidentKinds.includes(kind)
}
