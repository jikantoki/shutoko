/**
 * 営業時間（OSM の opening_hours）で店・施設の明かりを点け消しするための解析と対応付け。
 *
 * データは extras/attributes-*.json から opening_hours を持つ分だけ切り出した
 * extras/opening-hours.json（tools/osm/extract_opening_hours.py、11,257件）。
 * attributes 全体（約11MB）をクライアントに読ませないための軽量版で、
 * 店看板・施設看板と同じアイドル時遅延読み込みで読む。
 *
 * opening_hours の形式は多様（曜日・休憩・深夜・祝日・季節）なので、
 * 解析できる範囲で対応し、解析できないものは「不明」として既定の営業時間にする。
 *   - 曜日指定（Mo-Fr / Sa,Su 等）、複数時間帯（11:30-15:00, 17:30-22:00）、
 *     深夜跨ぎ（18:00-02:00）、off / closed、24/7、開始のみ（10:30+）に対応
 *   - 祝日（PH）は日本の祝日カレンダーを持たないため無視する
 *     （Su,PH off の Su は効く。PH だけのルールは捨てる）
 *   - 季節・月指定（Jun-Sep 等）と第○曜日（Sa[1]）は捨てる
 *   - ゲーム内時計に曜日がないため、曜日は現実の今日の曜日を使う
 *     （日曜に銀行が暗い、といった現実の感覚に合わせる）
 *
 * 営業時間が不明な場所の既定（2026-12-13 ユーザー指定）:
 *   住宅 8:00-23:00 / 住宅以外 10:00-20:00
 * 建物の窓明かり（buildingMaterial.ts）も用途クラスで同じ既定を使う。
 */
import { loadJsonCached } from './dataCache.ts'

/** 1日の営業時間帯 [開始分, 終了分)。終了が1440を超える分は翌日へ跨ぐ */
export type DayRanges = [number, number][]

export interface OpeningSchedule {
  /** 月曜=0 〜 日曜=6 の7日分。空配列は定休日 */
  days: DayRanges[]
}

function daily(start: number, end: number): OpeningSchedule {
  return { days: Array.from({ length: 7 }, () => [[start, end]] as DayRanges) }
}

/** 不明な住宅の既定 8:00-23:00 */
export const DEFAULT_RESIDENTIAL = daily(8 * 60, 23 * 60)
/** 不明な住宅以外の既定 10:00-20:00 */
export const DEFAULT_NON_RESIDENTIAL = daily(10 * 60, 20 * 60)
/** 24時間（ホテル・警察・消防・病院等） */
export const ALWAYS_OPEN = daily(0, 24 * 60)

const DAY_INDEX: Record<string, number> = { Mo: 0, Tu: 1, We: 2, Th: 3, Fr: 4, Sa: 5, Su: 6 }
const DAY_TOKEN = '(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:\\[-?\\d+(?:,-?\\d+)*\\])?'
const SELECTOR_RE = new RegExp(
  `^(${DAY_TOKEN}(?:-${DAY_TOKEN})?(?:\\s*,\\s*${DAY_TOKEN}(?:-${DAY_TOKEN})?)*)\\s+(.+)$`,
)
const MONTH_RE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|\bweek\b|\b\d{4}\b/
const TIME_RANGE_RE = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/
const TIME_OPEN_RE = /^(\d{1,2}):(\d{2})\+$/

/** 曜日セレクタ（Mo-Fr,Sa 等）を曜日番号の集合にする。PH・第○曜日は捨てる */
function parseSelector(selector: string): number[] {
  const days = new Set<number>()
  for (const part of selector.split(',')) {
    const token = part.trim()
    if (!token || token.includes('[')) continue // 第○曜日は捨てる
    const range = token.split('-')
    if (range.length === 2) {
      const a = DAY_INDEX[range[0]]
      const b = DAY_INDEX[range[1]]
      if (a === undefined || b === undefined) continue // PH を含む範囲は捨てる
      for (let d = a; ; d = (d + 1) % 7) {
        days.add(d)
        if (d === b) break
      }
    } else {
      const d = DAY_INDEX[token]
      if (d !== undefined) days.add(d) // PH はここで落ちる
    }
  }
  return [...days]
}

/** 時間帯の並び（11:30-15:00, 17:30-22:00 / off）を解析する。解析できなければ null */
function parseRanges(rest: string): DayRanges | null {
  const s = rest.trim()
  if (/^(off|closed)$/i.test(s)) return []
  const ranges: DayRanges = []
  for (const part of s.split(',')) {
    const token = part.trim()
    if (!token) continue
    const m = TIME_RANGE_RE.exec(token)
    if (m) {
      const start = Number(m[1]) * 60 + Number(m[2])
      let end = Number(m[3]) * 60 + Number(m[4])
      if (start >= 48 * 60 || end > 48 * 60) return null
      if (end <= start) end += 24 * 60 // 深夜跨ぎ（18:00-02:00）。00:00-00:00 は24時間扱い
      ranges.push([start, end])
      continue
    }
    const open = TIME_OPEN_RE.exec(token)
    if (open) {
      const start = Number(open[1]) * 60 + Number(open[2])
      if (start >= 24 * 60) return null
      ranges.push([start, 24 * 60]) // 「売り切れまで」等。とりあえず24時まで
      continue
    }
    return null
  }
  return ranges.length ? ranges : null
}

/**
 * opening_hours 文字列を週間スケジュールにする。解析できなければ null（不明扱い）。
 * ルールは後ろが前を上書きする（曜日指定のあるルールはその曜日を置き換える）。
 * 曜日指定のないルールが2つ目以降にある場合は全曜日に足す
 * （例: Mo-Su 00:00-02:00; 03:00-24:00）。
 */
export function parseOpeningHours(text: string): OpeningSchedule | null {
  if (!text) return null
  let s = text
    .replace(/：/g, ':')
    .replace(/[～〜]/g, '-')
    .replace(/"[^"]*"/g, ' ') // コメント
    .replace(/\([^)]*\)/g, ' ') // 括弧内（休憩の注記等）は捨てる
    .split('||')[0] // 代替表記は前半だけ使う
    // 曜日名の長い表記（Mo-Sun 等）を短い表記へ
    .replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/g, (m) => m.slice(0, 2))
    // セミコロンの代わりにカンマでルールを区切る書き方
    // （Mo-Fr 11:00-22:00,Sa-Su 11:00-21:00）。時刻の直後のカンマだけを区切りにする
    // （曜日セレクタ内のカンマ Mo,We-Fr や時間帯のカンマ 11:30-15:00, 17:30-20:00 は残す）
    .replace(/(\d{1,2}:\d{2}(?:\s*-\s*\d{1,2}:\d{2})?)\s*,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:\s|,|-))/g, '$1;')
    .trim()
  if (!s) return null
  if (s === '24/7') return ALWAYS_OPEN
  const days: DayRanges[] = Array.from({ length: 7 }, () => [])
  let applied = 0
  for (const rawRule of s.split(';')) {
    const rule = rawRule.trim()
    if (!rule || MONTH_RE.test(rule)) continue // 季節・期間指定は捨てる
    const sel = SELECTOR_RE.exec(rule)
    let targets: number[] | null = null
    let rest = rule
    if (sel) {
      targets = parseSelector(sel[1])
      rest = sel[2]
      if (!targets.length) continue // PH だけ・第○曜日だけのルール
    }
    const ranges = parseRanges(rest)
    if (!ranges) continue
    if (targets) {
      for (const d of targets) days[d] = ranges.map((r) => [...r] as [number, number])
    } else if (applied === 0) {
      for (let d = 0; d < 7; d++) days[d] = ranges.map((r) => [...r] as [number, number])
    } else {
      for (let d = 0; d < 7; d++) days[d].push(...ranges.map((r) => [...r] as [number, number]))
    }
    applied++
  }
  return applied ? { days } : null
}

/** weekday は月曜=0、minutes は0:00からの分。前日の深夜跨ぎも見る */
export function isOpenAt(schedule: OpeningSchedule, weekday: number, minutes: number): boolean {
  for (const [start, end] of schedule.days[weekday]) {
    if (minutes >= start && minutes < end) return true
  }
  const yesterday = schedule.days[(weekday + 6) % 7]
  for (const [start, end] of yesterday) {
    if (end > 24 * 60 && minutes + 24 * 60 >= start && minutes + 24 * 60 < end) return true
  }
  return false
}

/** 現実の今日の曜日（月曜=0）。ゲーム内時計に曜日がないため */
export function realWeekday(): number {
  return (new Date().getDay() + 6) % 7
}

interface HoursItem {
  x: number
  z: number
  name: string
  schedule: OpeningSchedule | null
  parsed: boolean
  raw: string
}

const CELL = 50
const normName = (n: string) => n.replace(/[\s　]/g, '')

/**
 * opening-hours.json の索引。店・施設の位置と名前から営業時間を引く。
 * 対応付けは「40m以内で名前が一致（包含含む）する一番近いもの」、
 * なければ「10m以内の一番近いもの」。どちらもなければ null（不明＝既定の営業時間）。
 * 同じ建物の別テナントに誤って当たらないよう、名前なしの近接は10mまでに絞る。
 */
export class OpeningHoursIndex {
  /** 解析できた件数 / 全件数（検証・報告用） */
  parsedCount = 0
  totalCount = 0
  private grid = new Map<string, HoursItem[]>()

  private constructor(rows: [number, number, string, string][]) {
    this.totalCount = rows.length
    for (const [x, z, name, raw] of rows) {
      const item: HoursItem = { x, z, name: normName(name), schedule: null, parsed: false, raw }
      const key = `${Math.floor(x / CELL)}_${Math.floor(z / CELL)}`
      let list = this.grid.get(key)
      if (!list) this.grid.set(key, (list = []))
      list.push(item)
    }
  }

  private scheduleOf(item: HoursItem): OpeningSchedule | null {
    if (!item.parsed) {
      item.parsed = true
      item.schedule = parseOpeningHours(item.raw)
      if (item.schedule) this.parsedCount++
    }
    return item.schedule
  }

  /** 全件を解析して解析率を数える（検証用。通常は引いた分だけ遅延解析） */
  parseAll(): number {
    for (const list of this.grid.values()) for (const item of list) this.scheduleOf(item)
    return this.parsedCount
  }

  scheduleFor(x: number, z: number, name: string): OpeningSchedule | null {
    const gx = Math.floor(x / CELL)
    const gz = Math.floor(z / CELL)
    const n = normName(name ?? '')
    let bestNamed: HoursItem | null = null
    let bestNamedD = Infinity
    let bestNear: HoursItem | null = null
    let bestNearD = Infinity
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const item of this.grid.get(`${gx + i}_${gz + j}`) ?? []) {
          const d = Math.hypot(item.x - x, item.z - z)
          if (d > 40) continue
          if (d < bestNearD) {
            bestNearD = d
            bestNear = item
          }
          if (
            n.length >= 2 &&
            item.name.length >= 2 &&
            (item.name === n || item.name.includes(n) || n.includes(item.name)) &&
            d < bestNamedD
          ) {
            bestNamedD = d
            bestNamed = item
          }
        }
      }
    }
    const hit = bestNamed ?? (bestNearD <= 10 ? bestNear : null)
    return hit ? this.scheduleOf(hit) : null
  }

  private static cache = new Map<string, Promise<OpeningHoursIndex | null>>()

  static load(url: string): Promise<OpeningHoursIndex | null> {
    let p = OpeningHoursIndex.cache.get(url)
    if (!p) {
      p = loadJsonCached<{ hours: [number, number, string, string][] }>(url)
        .then((data) => (data?.hours?.length ? new OpeningHoursIndex(data.hours) : null))
        .catch(() => null)
      OpeningHoursIndex.cache.set(url, p)
    }
    return p
  }
}
