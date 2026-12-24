/**
 * 生フレーム間隔の集計（R4 Muse44）。定義はゲーム内
 * apps/client/src/game/frameStats.ts の summarizeRawFrames と同一で、
 * tools/test-r4-muse44-frame-pacing.ts が両者の一致を検証する。
 *
 * - 走行中は250ms超も残す（最遅1%・p95/p99・最大に入れる）
 * - 非表示・初期ロードは別バケット
 * - 固定解像度と動的解像度を分ける
 * - 取れなかった値は 0 で埋めず、呼び出し側で null/空欄+理由にする
 */
export const MAX_FRAME_MS = 250

function bucket(values) {
  const empty = {
    frames: 0, observedMs: 0, avgFps: 0, low1TailCount: 0, low1TailAvgMs: 0,
    low1Fps: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, over250: 0, over250MaxMs: 0,
  }
  if (!values.length) return empty
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length
  let total = 0
  for (const v of sorted) {
    total += v
    if (v > MAX_FRAME_MS) {
      empty.over250++
      if (v > empty.over250MaxMs) empty.over250MaxMs = v
    }
  }
  const tailCount = Math.max(1, Math.floor(n * 0.01))
  let tailTotal = 0
  for (let i = n - tailCount; i < n; i++) tailTotal += sorted[i]
  const tailAvg = tailTotal / tailCount
  return {
    frames: n, observedMs: total, avgFps: (n / total) * 1000,
    low1TailCount: tailCount, low1TailAvgMs: tailAvg, low1Fps: 1000 / tailAvg,
    p95Ms: sorted[Math.min(n - 1, Math.floor(n * 0.95))],
    p99Ms: sorted[Math.min(n - 1, Math.floor(n * 0.99))],
    maxMs: sorted[n - 1], over250: empty.over250, over250MaxMs: empty.over250MaxMs,
  }
}

/** samples: number[] または {frameMs, phase?, resolutionMode?}[] */
export function summarizeRawFrames(samples) {
  const driving = [], hidden = [], initial = [], fixed = [], dynamic = [], unknown = []
  for (const s of samples) {
    const ms = typeof s === 'number' ? s : s?.frameMs
    if (!Number.isFinite(ms) || ms <= 0) continue
    const phase = typeof s === 'number' ? 'driving' : (s.phase ?? 'driving')
    if (phase === 'hidden') { hidden.push(ms); continue }
    if (phase === 'initial-loading') { initial.push(ms); continue }
    driving.push(ms)
    const mode = typeof s === 'number' ? 'unknown' : (s.resolutionMode ?? 'unknown')
    if (mode === 'fixed') fixed.push(ms)
    else if (mode === 'dynamic') dynamic.push(ms)
    else unknown.push(ms)
  }
  return {
    driving: bucket(driving), hidden: bucket(hidden), initialLoading: bucket(initial),
    fixed: bucket(fixed), dynamic: bucket(dynamic), unknownResolution: bucket(unknown),
  }
}

/**
 * 2回計測の再現性（±5%）。比較対象は平均fps・1% LOW・p99・draw calls・
 * 三角形・ヒープ。どちらか欠けた項目は判定せず missing に残す
 * （欠測を再現成功にしない）。
 */
export const REPRO_FIELDS = ['avgFps', 'low1Fps', 'p99Ms', 'drawCalls', 'triangles', 'heapMb']
export function reproducibility(a, b, tolerancePct = 5) {
  const fields = {}
  const missing = []
  let ok = true
  for (const f of REPRO_FIELDS) {
    const va = a?.[f], vb = b?.[f]
    if (!Number.isFinite(va) || !Number.isFinite(vb) || va <= 0 || vb <= 0) {
      missing.push(f); fields[f] = null; continue
    }
    const diffPct = Math.abs(va - vb) / ((va + vb) / 2) * 100
    fields[f] = { a: va, b: vb, diffPct, ok: diffPct <= tolerancePct }
    if (diffPct > tolerancePct) ok = false
  }
  return { ok: ok && missing.length === 0, fields, missing, tolerancePct }
}

/**
 * 固定シーン回帰の閾値ゲート。閾値を超えたら止める（fail を返す）。
 * 基準値が無い項目は判定しないが unjudged に残す。
 * thresholds 例: { minAvgFps, minLow1Fps, maxP99Ms, maxOver250, minScale }
 */
export function thresholdGate(metrics, thresholds) {
  const failures = []
  const unjudged = []
  const check = (name, value, limit, pass) => {
    if (limit === null || limit === undefined) return
    if (!Number.isFinite(value)) { unjudged.push(name); return }
    if (!pass) failures.push({ name, value, limit })
  }
  check('avgFps', metrics?.avgFps, thresholds.minAvgFps, metrics?.avgFps >= thresholds.minAvgFps)
  check('low1Fps', metrics?.low1Fps, thresholds.minLow1Fps, metrics?.low1Fps >= thresholds.minLow1Fps)
  check('p99Ms', metrics?.p99Ms, thresholds.maxP99Ms, metrics?.p99Ms <= thresholds.maxP99Ms)
  check('over250', metrics?.over250, thresholds.maxOver250, metrics?.over250 <= thresholds.maxOver250)
  check('scale', metrics?.scale, thresholds.minScale, metrics?.scale >= thresholds.minScale)
  return { ok: failures.length === 0, failures, unjudged }
}

/**
 * 自動ベンチマーク採用結果の妥当性。手動最適 = 固定シーン計測で
 * 閾値を満たす一番上の画質。採用と一致するか、ずれたら何段ずれたかを返す。
 * 計測が無い画質は「満たさない」ではなく未判定として残す。
 */
export const QUALITY_LEVELS = ['low', 'mid', 'high', 'ultra']
export function autoBenchValidity({ adopted, manualByLevel }) {
  const judged = QUALITY_LEVELS.filter((l) => manualByLevel?.[l] && typeof manualByLevel[l].pass === 'boolean')
  const unjudged = QUALITY_LEVELS.filter((l) => !judged.includes(l))
  let manualBest = null
  for (const l of QUALITY_LEVELS) if (manualByLevel?.[l]?.pass) manualBest = l
  if (!adopted || manualBest === null) {
    return { ok: false, adopted: adopted ?? null, manualBest, stepsOff: null, unjudged, reason: '採用結果または手動計測が不足' }
  }
  const stepsOff = QUALITY_LEVELS.indexOf(adopted) - QUALITY_LEVELS.indexOf(manualBest)
  return { ok: stepsOff === 0 && unjudged.length === 0, adopted, manualBest, stepsOff, unjudged, reason: '' }
}

/** 初回既定画質（memoryGuard.initialQualityFor と同じ規則の表。テストで一致確認） */
export function initialQualityTable() {
  const rows = []
  for (const smartphone of [true, false]) {
    for (const touch of [true, false]) {
      for (const deviceMemoryGb of [null, 1, 2, 4, 8]) {
        const level = smartphone || touch ? 'low'
          : deviceMemoryGb !== null && deviceMemoryGb > 0 && deviceMemoryGb <= 2 ? 'low' : 'mid'
        rows.push({ smartphone, touch, deviceMemoryGb, level })
      }
    }
  }
  return rows
}
