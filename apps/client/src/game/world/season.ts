/**
 * 季節（日付）とサクラの開花（2026-12-26、P1/P3）。
 *
 * 太陽の軌道は daynight/solar.ts が通日（day of year）を受け取る形に
 * なっていたが、渡す側が無く春分付近の代表日に固定されていた。
 * ここで「どの日付として描くか」を一元管理し、太陽・開花・花びら・
 * 街路樹の樹種抽選が同じ日付を見るようにする。
 *
 * 設定は3方式（設定画面・state.ts が setSeasonSetting で同期する）:
 * - 'real'   : 現実の日付に同期（既定）。開くたびにその日の季節になる
 * - 'spring' : 春（満開）に固定。いつ開いてもサクラ満開
 * - 'manual' : 通日を手で指定（1〜365）
 *
 * このモジュールは Three.js に依存しない純粋な計算だけを持つ
 * （tools/test-season-sakura.ts から直接検証できるようにするため）。
 * 現在設定の保持だけが状態で、描画側は毎フレーム currentDayOfYear() /
 * currentBloom() を読む。街路樹の配置計画や樹冠ジオメトリのように
 * 起動時に1回だけ作るものは、その時点の日付で決まる（設定を変えたら
 * 走り直しで反映。太陽と花びらは即時反映）。
 */

export type SeasonMode = 'real' | 'spring' | 'manual'

/** 春固定の通日（4月2日ごろ。東京のソメイヨシノ満開の目安） */
export const SPRING_FIXED_DAY = 92

/**
 * 開花の山（東京・ソメイヨシノの目安）。
 * 3月20日ごろ（通日79）から咲き始め、3月28日〜4月5日ごろ
 * （通日87〜95）が満開、4月12日ごろ（通日102）で散り終わる。
 * 年による前後はあるが、ゲームでは毎年同じ山を使う。
 */
export const BLOOM_START_DAY = 79
export const BLOOM_FULL_START_DAY = 87
export const BLOOM_FULL_END_DAY = 95
export const BLOOM_END_DAY = 102

/** 通日を 1〜365 に丸める（壊れた保存値・うるう年の366日目も吸収） */
export function sanitizeDayOfYear(v: unknown, fallback = SPRING_FIXED_DAY): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback
  return Math.min(365, Math.max(1, n))
}

export function sanitizeSeasonMode(v: unknown): SeasonMode {
  return v === 'spring' || v === 'manual' ? v : 'real'
}

/** 日付 → 通日（1月1日=1。うるう年は2月29日以降が1ずれるが、季節の目安として許容） */
export function dayOfYearOf(date: Date): number {
  const start = Date.UTC(date.getFullYear(), 0, 0)
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  return sanitizeDayOfYear(Math.round((day - start) / 86400000))
}

/** 通日 → 「4月2日」表示（うるう年でない年の暦） */
export function dayOfYearLabel(dayOfYear: number): string {
  const d = sanitizeDayOfYear(dayOfYear)
  const date = new Date(Date.UTC(2025, 0, d))
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`
}

/** 設定から通日を決める（now は検証用に差し替え可能） */
export function resolveDayOfYear(mode: SeasonMode, manualDay: number, now = new Date()): number {
  if (mode === 'spring') return SPRING_FIXED_DAY
  if (mode === 'manual') return sanitizeDayOfYear(manualDay)
  return dayOfYearOf(now)
}

const smootherstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/**
 * 開花度 0〜1（0=葉桜・つぼみ、1=満開）。
 * 咲き始めと散り際は滑らかに遷移し、満開の間は1に張り付く。
 * 花色・花びらの量・街路樹のサクラ率はすべてこの値に比例させるので、
 * 山の前後で見た目が跳ばない。
 */
export function bloomFactor(dayOfYear: number): number {
  const d = sanitizeDayOfYear(dayOfYear)
  if (d <= BLOOM_START_DAY || d >= BLOOM_END_DAY) return 0
  const rise = smootherstep(BLOOM_START_DAY, BLOOM_FULL_START_DAY, d)
  const fall = 1 - smootherstep(BLOOM_FULL_END_DAY, BLOOM_END_DAY, d)
  return Math.min(rise, fall)
}

/** 開花期か（花びら・サクラ抽選を出すか） */
export function isBloomSeason(dayOfYear: number): boolean {
  return bloomFactor(dayOfYear) > 0
}

// ---------------------------------------------------------------------------
// 現在設定（state.ts が起動時と設定変更時に同期する）
// ---------------------------------------------------------------------------

let currentMode: SeasonMode = 'real'
let currentManualDay = SPRING_FIXED_DAY

export function setSeasonSetting(mode: SeasonMode, manualDay: number): void {
  currentMode = sanitizeSeasonMode(mode)
  currentManualDay = sanitizeDayOfYear(manualDay)
}

export function seasonSetting(): { mode: SeasonMode; manualDay: number } {
  return { mode: currentMode, manualDay: currentManualDay }
}

/** 今描くべき通日（現実同期なら今日） */
export function currentDayOfYear(now = new Date()): number {
  return resolveDayOfYear(currentMode, currentManualDay, now)
}

/** 今の開花度 0〜1 */
export function currentBloom(now = new Date()): number {
  return bloomFactor(currentDayOfYear(now))
}
