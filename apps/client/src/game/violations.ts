/**
 * 違反履歴（端末に保存。再読み込みしても消えない）。
 * 種類ごとの累計（ランキング用）と、直近の履歴（日時・場所）を持つ。
 * 車どうしの衝突（交通事故）も同じ履歴に入れ、accident で見分ける（ランキングも事故は事故の種類ごとに並ぶ）。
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

const KEY = 'shutoko.violations.v1'
const HISTORY_MAX = 500

function load(): ViolationStore {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (saved && typeof saved === 'object') {
      return {
        counts: saved.counts && typeof saved.counts === 'object' ? saved.counts : {},
        history: Array.isArray(saved.history) ? saved.history.slice(0, HISTORY_MAX) : [],
        accidentKinds: Array.isArray(saved.accidentKinds) ? saved.accidentKinds : [],
      }
    }
  } catch {
    // 壊れた保存は無視
  }
  return { counts: {}, history: [], accidentKinds: [] }
}

export const violationStore = reactive<ViolationStore>(load())

/** チャット風表示の1行（違反・事故やコイン消費のときに左下へ出し、30秒で消える） */
export interface ViolationFeedEntry {
  id: number
  text: string
  accident: boolean
  /** 全プレイヤー向けチャットの行か（送信者名つきで色を変える） */
  chat?: boolean
  /** チャットの送信者名 */
  name?: string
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
export function pushFeedChat(name: string, text: string): void {
  const id = ++feedSeq
  violationFeed.push({ id, text, accident: false, chat: true, name })
  if (violationFeed.length > FEED_MAX) violationFeed.splice(0, violationFeed.length - FEED_MAX)
  setTimeout(() => {
    const i = violationFeed.findIndex((e) => e.id === id)
    if (i >= 0) violationFeed.splice(i, 1)
  }, FEED_MS)
}

function save(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(violationStore))
  } catch {
    // 保存できなくても遊べるようにする
  }
}

/** 違反を1件記録する */
export function recordViolation(kind: string, road = ''): void {
  violationStore.counts[kind] = (violationStore.counts[kind] ?? 0) + 1
  violationStore.history.unshift({ kind, at: Date.now(), road })
  trim()
  save()
  pushFeed(kind, road, false)
}

/** 交通事故（車どうしの衝突）を1件記録する。kind は「交通事故（追突）」など */
export function recordAccident(kind: string, road = ''): void {
  violationStore.counts[kind] = (violationStore.counts[kind] ?? 0) + 1
  if (!violationStore.accidentKinds.includes(kind)) violationStore.accidentKinds.push(kind)
  violationStore.history.unshift({ kind, at: Date.now(), road, accident: true })
  trim()
  save()
  pushFeed(kind, road, true)
}

function trim(): void {
  if (violationStore.history.length > HISTORY_MAX) {
    violationStore.history.length = HISTORY_MAX
  }
}

/** 履歴をすべて消す */
export function clearViolations(): void {
  violationStore.counts = {}
  violationStore.history = []
  violationStore.accidentKinds = []
  save()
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
