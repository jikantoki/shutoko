/**
 * R2 独立計測の純粋関数（マスク・最終処理判定・同条件チェック・比較・集計）。
 * ブラウザ計測（measure.mjs）と比較（compare.mjs）と合成テスト
 * （tools/test-r2-muse-qa-lib.ts）から使う。本体コードは変えない。
 *
 * 前提（実物で確認済み）:
 * - 最終処理の完了は apps/client/src/game/finalLoading.ts の判定
 *   （残作業0＋重いフレームが1.5秒出ない）。60秒で timedOut になり
 *   ダイアログは消えるが読み込みは続く。ダイアログ消失＝完了ではない。
 * - 残作業カウンタは Game.ts finalLoadingWorkRemaining() の系統別内訳。
 *   単位が系統ごとに違う（railway と pointTiles 系は実行中/キューあり=1 の
 *   二値、他はタイル/生成件数、deferred はタスク件数、streamQueue は
 *   初回キューの残り）。合計だけで主因を断定しないため、系統別に保持する。
 */
import { median, summarizeFrameTimes } from '../stats.mjs'

export { median, summarizeFrameTimes }

/** 残作業の系統（Game.ts finalLoadingWorkRemaining() の内訳と一致させる） */
export const WORK_SYSTEMS = [
  { key: 'deferred', unit: '遅延タスク件数' },
  { key: 'roads', unit: 'タイル/生成件数' },
  { key: 'terrain', unit: 'タイル/生成件数' },
  { key: 'buildings', unit: 'タイル/生成件数' },
  { key: 'props', unit: 'タイル/生成件数' },
  { key: 'env', unit: '読み込み件数' },
  { key: 'railway', unit: '二値（実行中=1）' },
  { key: 'shops', unit: 'タイル/生成件数＋二値' },
  { key: 'parking', unit: 'タイル/生成件数＋二値' },
  { key: 'facilities', unit: 'タイル/生成件数＋二値' },
  { key: 'autoFacilities', unit: 'タイル/生成件数＋二値' },
  { key: 'poiProps', unit: 'タイル/生成件数＋二値' },
  { key: 'busStops', unit: 'タイル/生成件数＋二値' },
  { key: 'buildingSigns', unit: 'タイル/生成件数＋二値' },
  { key: 'rooftopBillboards', unit: 'タイル/生成件数＋二値' },
  { key: 'largeFacilities', unit: '生成件数＋二値' },
  { key: 'streamQueue', unit: '初回キューの残り（firstStreamDone後は対象外）' },
]

const SECRET_PATTERNS = [
  [/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***'],
  [/((?:token|password|passwd|secret|api[_-]?key|authorization)\s*[:=]\s*)[^\s,;]+/gi, '$1***'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***'],
  [/\b[A-Za-z0-9_-]{40,}\b/g, '***'],
]

/** console 等の文字列から認証情報・個人データを伏せ、長さを制限する */
export function maskText(text, maxLen = 300) {
  let s = String(text ?? '')
  for (const [re, rep] of SECRET_PATTERNS) s = s.replace(re, rep)
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s
}

/** URL は origin＋path のみ残す（クエリ・フラグメント・認証情報は記録しない） */
export function sanitizeUrl(raw) {
  try {
    const u = new URL(String(raw))
    return maskText(`${u.origin}${u.pathname}`, 200)
  } catch {
    return maskText(String(raw).split(/[?#]/)[0], 200)
  }
}

/**
 * 最終処理のコンソール文言（Game.ts updateFinalLoading）を判定する。
 * 完了: 「[読み込み] 最終処理が完了しました」
 * 打ち切り: 「[読み込み] 最終処理は60秒で打ち切りました（残作業N件…）」
 */
export function parseFinalLoadingConsole(text) {
  const s = String(text ?? '')
  const timeout = s.match(/最終処理は60秒で打ち切りました（残作業(\d+)件/)
  if (timeout) return { kind: 'timeout', remaining: Number(timeout[1]) }
  if (s.includes('最終処理が完了しました')) return { kind: 'completed', remaining: 0 }
  return null
}

/**
 * 1回の計測結果の最終判定。タイムアウトを成功扱いしない。
 * status: completed（正規完了）/ timeout（60秒打ち切り、または観測上限まで
 * 未完了）/ error（起動失敗・未処理例外・コンテキスト喪失）/
 * incomplete（判定材料不足。成功ではない）
 */
export function classifyOutcome(run) {
  const events = run?.timeline?.console ?? []
  for (const e of events) {
    const parsed = parseFinalLoadingConsole(e.text)
    if (parsed?.kind === 'completed') {
      return { status: 'completed', finalLoadingMs: e.tMs, remainingAtEnd: 0, source: 'console' }
    }
    if (parsed?.kind === 'timeout') {
      return {
        status: 'timeout',
        finalLoadingMs: e.tMs,
        remainingAtEnd: parsed.remaining,
        source: 'console',
      }
    }
  }
  // コンソールが取れなかった場合の代替: finalLoading が active→inactive に
  // 遷移した時点の残作業で判定する（tracker が null になるのは完了か
  // 打ち切りのどちらかだけ。Game.ts updateFinalLoading）
  const samples = run?.timeline?.samples ?? []
  let sawActive = false
  for (const s of samples) {
    if (s.finalLoadingActive === true) sawActive = true
    else if (sawActive && s.finalLoadingActive === false) {
      const remaining = totalWork(s.work)
      if (remaining === 0) {
        return { status: 'completed', finalLoadingMs: s.tMs, remainingAtEnd: 0, source: 'sample-transition' }
      }
      if (remaining != null && remaining > 0) {
        return { status: 'timeout', finalLoadingMs: s.tMs, remainingAtEnd: remaining, source: 'sample-transition' }
      }
    }
  }
  if (run?.loadComplete !== true || (run?.pageErrors?.length ?? 0) > 0 || run?.contextLost) {
    return { status: 'error', finalLoadingMs: null, remainingAtEnd: null, source: 'load-or-page-error' }
  }
  if (run?.observationTimedOut) {
    return { status: 'timeout', finalLoadingMs: null, remainingAtEnd: lastRemaining(run), source: 'observation-limit' }
  }
  return { status: 'incomplete', finalLoadingMs: null, remainingAtEnd: lastRemaining(run), source: 'insufficient-evidence' }
}

/** 系統別残作業の合計（参考値。単位が違うため主因判定には使わない）。
 *  全系統が未取得なら null（0 と混同しない） */
export function totalWork(work) {
  if (!work || typeof work !== 'object') return null
  let sum = 0
  let any = false
  for (const { key } of WORK_SYSTEMS) {
    const v = work[key]
    if (Number.isFinite(v)) {
      sum += v
      any = true
    }
  }
  return any ? sum : null
}

function lastRemaining(run) {
  const samples = run?.timeline?.samples ?? []
  for (let i = samples.length - 1; i >= 0; i--) {
    const t = totalWork(samples[i].work)
    if (t != null) return t
  }
  return null
}

/** 系統ごとに「最後のサンプル値」と「観測中の最大値」を出す（未取得は null） */
export function workBreakdown(run) {
  const samples = run?.timeline?.samples ?? []
  const out = {}
  for (const { key, unit } of WORK_SYSTEMS) {
    let last = null
    let max = null
    let lastNonZeroAtMs = null
    for (const s of samples) {
      const v = s.work?.[key]
      if (!Number.isFinite(v)) continue
      last = v
      max = max == null ? v : Math.max(max, v)
      if (v > 0) lastNonZeroAtMs = s.tMs
    }
    out[key] = { unit, last, max, lastNonZeroAtMs }
  }
  return out
}

/** 比較に使う指標を1回の結果から取り出す（未測定は null のまま） */
export function summarizeRun(run) {
  const outcome = run?.outcome ?? classifyOutcome(run)
  const frames = run?.frames ?? null
  const samples = run?.timeline?.samples ?? []
  const heapValues = samples.map((s) => s.heapUsed).filter(Number.isFinite)
  const longTasks = run?.timeline?.longTasks ?? []
  return {
    label: run?.label ?? null,
    revision: run?.conditions?.revision ?? null,
    status: outcome.status,
    firstDisplayMs: run?.firstDisplayMs ?? null,
    loadCompleteMs: run?.loadCompleteMs ?? null,
    finalLoadingMs: outcome.finalLoadingMs,
    remainingAtEnd: outcome.remainingAtEnd,
    frameP95Ms: frames?.p95Ms ?? null,
    frameP99Ms: frames?.p99Ms ?? null,
    frameMedianMs: frames?.medianMs ?? null,
    avgFps: frames?.avgFps ?? null,
    longTaskCount: longTasks.length,
    longTaskTotalMs: longTasks.reduce((a, t) => a + (t.durationMs ?? 0), 0),
    longTaskMaxMs: longTasks.length ? Math.max(...longTasks.map((t) => t.durationMs ?? 0)) : null,
    networkBytes: run?.network?.totalBytes ?? null,
    networkRequests: run?.network?.requests ?? null,
    heapUsedMax: heapValues.length ? Math.max(...heapValues) : null,
    heapUsedLast: heapValues.length ? heapValues[heapValues.length - 1] : null,
    consoleErrors: run?.counts?.consoleErrors ?? null,
    webglErrors: run?.counts?.webglErrors ?? null,
    pageErrors: run?.counts?.pageErrors ?? run?.pageErrors?.length ?? null,
    work: workBreakdown(run),
  }
}

const CONDITION_FIELDS = [
  'scenario',
  'quality',
  'hour',
  'weather',
  'viewport',
  'cache',
  'locationNote',
  'spawnPos',
  'serverNote',
  'dataNote',
  'trafficNote',
  'webglRenderer',
]

function conditionValue(conditions, field) {
  const v = conditions?.[field]
  if (v == null) return null
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

/**
 * 同条件チェック。地点・時刻・天候・画質・viewport・サーバー条件等が
 * 一致するかを見る。片方でも未記録なら unknown（一致とは言わない）。
 */
export function checkConditions(a, b) {
  const mismatches = []
  const unknowns = []
  for (const field of CONDITION_FIELDS) {
    const va = conditionValue(a?.conditions, field)
    const vb = conditionValue(b?.conditions, field)
    if (va == null || vb == null) unknowns.push(field)
    else if (va !== vb) mismatches.push({ field, before: va, after: vb })
  }
  return {
    sameConditions: mismatches.length === 0 && unknowns.length === 0,
    mismatches,
    unknowns,
  }
}

const COMPARE_METRICS = [
  'firstDisplayMs',
  'loadCompleteMs',
  'finalLoadingMs',
  'remainingAtEnd',
  'frameMedianMs',
  'frameP95Ms',
  'frameP99Ms',
  'avgFps',
  'longTaskCount',
  'longTaskTotalMs',
  'longTaskMaxMs',
  'networkBytes',
  'networkRequests',
  'heapUsedMax',
  'consoleErrors',
  'webglErrors',
  'pageErrors',
]

/** 変更前後の比較。差は after-before。未測定が混ざる指標は差を null にする */
export function compareRuns(before, after) {
  const b = summarizeRun(before)
  const a = summarizeRun(after)
  const metrics = {}
  for (const key of COMPARE_METRICS) {
    const bv = b[key]
    const av = a[key]
    metrics[key] = {
      before: bv,
      after: av,
      diff: Number.isFinite(bv) && Number.isFinite(av) ? av - bv : null,
    }
  }
  const work = {}
  for (const { key, unit } of WORK_SYSTEMS) {
    work[key] = {
      unit,
      beforeLast: b.work[key].last,
      afterLast: a.work[key].last,
      beforeMax: b.work[key].max,
      afterMax: a.work[key].max,
      beforeLastNonZeroAtMs: b.work[key].lastNonZeroAtMs,
      afterLastNonZeroAtMs: a.work[key].lastNonZeroAtMs,
    }
  }
  return {
    conditions: checkConditions(before, after),
    status: { before: b.status, after: a.status },
    revision: { before: b.revision, after: a.revision },
    metrics,
    work,
    note: '残作業の合計は単位が系統ごとに違うため参考値。主因は系統別の last/max/lastNonZeroAtMs で見ること',
  }
}

/**
 * コールド/ウォーム各N回の集計。cache×scenario ごとに分け、指標は中央値。
 * status は件数で残す（timeout が混ざった集計を成功として扱わない）。
 */
export function aggregateRuns(runs) {
  const groups = new Map()
  for (const run of runs ?? []) {
    const cache = run?.conditions?.cache ?? 'unknown'
    const scenario = run?.conditions?.scenario ?? 'unknown'
    const key = `${cache}/${scenario}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(run)
  }
  const out = {}
  for (const [key, group] of groups) {
    const summaries = group.map(summarizeRun)
    const statusCounts = {}
    for (const s of summaries) statusCounts[s.status] = (statusCounts[s.status] ?? 0) + 1
    const medians = {}
    for (const metric of COMPARE_METRICS) {
      medians[metric] = median(summaries.map((s) => s[metric]).filter(Number.isFinite))
    }
    out[key] = { runs: group.length, statusCounts, medians }
  }
  return out
}

/** 結果ファイル（単体 or {runs:[...]}）から run 配列を取り出す */
export function extractRuns(data) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.runs)) return data.runs
  if (data && typeof data === 'object') return [data]
  return []
}

/** 終了コード: completed=0 / error=1 / timeout=2 / incomplete=3 */
export function exitCodeForStatus(status) {
  return { completed: 0, error: 1, timeout: 2, incomplete: 3 }[status] ?? 1
}

/** 複数 run のうち最も悪い終了コード（1つでも timeout なら成功にしない） */
export function worstExitCode(runs) {
  let worst = 0
  for (const run of runs ?? []) {
    const code = exitCodeForStatus((run?.outcome ?? classifyOutcome(run)).status)
    // 優先順位: error > timeout > incomplete > completed
    const rank = (c) => ({ 0: 0, 3: 1, 2: 2, 1: 3 })[c] ?? 3
    if (rank(code) > rank(worst)) worst = code
  }
  return worst
}
