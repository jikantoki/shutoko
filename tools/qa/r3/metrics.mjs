/** 記録から、判定・比較・レポートに使う数値をまとめる */
import { audioAnalysis, environmentFindings, finding, logFindings, physicsFindings, populationFindings, qualityFindings } from './diagnostics.mjs'
import { longFrames, median, summarizeFrames } from './frameAnalysis.mjs'
import { inspectShot } from './imageCompare.mjs'
import { analyzeHeap, analyzeVisits } from './memoryAnalysis.mjs'

const between = (list, a, b) => list.filter((e) => e.t >= a && e.t < b)
const framesBetween = (list, a, b) => list.filter((r) => r[0] - r[1] >= a && r[0] < b)

/** 比較に使う平たい指標。better は「大きいほど良い(1)・小さいほど良い(-1)・良し悪しなし(0)」 */
export const METRICS = {
  avgFps: ['平均FPS', 1], medianFps: ['中央値FPS', 1], low1Fps: ['1% LOW', 1], gameLow1Fps: ['1% LOW（ゲーム内と同じ定義）', 1], low01Fps: ['0.1% LOW', 1],
  p50Ms: ['フレーム p50 (ms)', -1], p90Ms: ['フレーム p90 (ms)', -1], p95Ms: ['フレーム p95 (ms)', -1], p99Ms: ['フレーム p99 (ms)', -1], p999Ms: ['フレーム p99.9 (ms)', -1], maxMs: ['最大フレーム (ms)', -1],
  cpuMs: ['CPU時間 (ms)', -1], renderMs: ['描画提出 (ms)', -1], gpuMs: ['GPU時間 (ms)', -1], longTasksPerMin: ['Long Task（件/分）', -1], stalls50: ['50ms超（件/分）', -1],
  drawCalls: ['Draw Call', -1], triangles: ['三角形数', -1], geometries: ['Geometry数', -1], textures: ['Texture数', -1], heapPeakMb: ['JSヒープのピーク (MB)', -1],
  scale: ['内部解像度倍率', 1], memoryStage: ['メモリ劣化段階（最大）', -1], buildings: ['建物表示数', 0], mob: ['MOB表示数', 0],
}

function segmentMetrics(sess, seg) {
  const frames = framesBetween(sess.frames, seg.t0, seg.t1)
  const samples = between(sess.samples, seg.t0, seg.t1)
  const longTasks = between(sess.longTasks, seg.t0, seg.t1)
  const f = summarizeFrames(frames)
  const min = f.frames ? f.seconds / 60 : null
  const col = (k) => samples.map((s) => s[k]).filter((v) => typeof v === 'number')
  const max = (v) => (v.length ? Math.max(...v) : null)
  return {
    name: seg.name, kind: seg.kind, t0: seg.t0, t1: seg.t1, frames: f, longTasks: longTasks.length,
    long: longFrames(frames, { events: sess.events, longTasks: sess.longTasks, resources: sess.resources }),
    metrics: f.frames < 10 ? null : {
      avgFps: f.avgFps, medianFps: f.medianFps, low1Fps: f.low1Fps, gameLow1Fps: f.game.low1Fps, low01Fps: f.low01Fps,
      p50Ms: f.p50, p90Ms: f.p90, p95Ms: f.p95, p99Ms: f.p99, p999Ms: f.p999, maxMs: f.max, cpuMs: f.cpu.median, renderMs: f.render.median, gpuMs: f.gpu.median,
      longTasksPerMin: sess.totals?.longTasksUnsupported ? null : longTasks.length / min, stalls50: f.over['50'] / min,
      drawCalls: f.drawCalls.median, triangles: f.triangles.median, geometries: median(col('geometries')), textures: median(col('textures')),
      heapPeakMb: max(col('heap')) === null ? null : max(col('heap')) / 1048576, scale: f.scale.median, memoryStage: max(col('memoryStage')),
      buildings: median(col('buildings')), mob: median(col('mob')),
    },
  }
}

/** 1セッションぶんの分析。scenarioRecords はそのセッションで動いたシナリオ */
export function analyzeSession(sess, cfg) {
  const segments = sess.segments.filter((g) => g.t1 !== null).map((g) => segmentMetrics(sess, g))
  // 起動の間は画質・物理の判定に使わない（読み込みの一時的な状態のため）
  const ready = sess.boots[0]?.timeline?.finalEnd ?? sess.boots[0]?.timeline?.loadingScreenGone ?? 0
  const live = sess.samples.filter((s) => s.t >= ready)
  // 画質変更の試験中は、指定と違って当然なので外し、その前後を別々に見る
  const changes = (s) => s.seg === 'quality-change' || (s.seg ?? '').startsWith('memory-quality')
  const chunks = []
  for (const s of live) {
    if (changes(s)) { if (chunks[chunks.length - 1]?.length) chunks.push([]); continue }
    if (!chunks.length) chunks.push([])
    chunks[chunks.length - 1].push(s)
  }
  // 一番悪かった区切りを代表にする（段階 → 続いた時間の順）
  const quality = chunks.filter((c) => c.length).map((c) => qualityFindings(c, cfg.quality, cfg.thresholds)).filter((q) => q.quality)
    .sort((a, b) => (b.quality.stage?.worst ?? 0) - (a.quality.stage?.worst ?? 0) || (b.quality.stage?.degradedMs ?? 0) - (a.quality.stage?.degradedMs ?? 0))[0] ?? { quality: null, findings: [] }
  const audio = cfg.audio ? audioAnalysis(sess.audio, sess.totals) : { available: false, findings: [] }
  const findings = [
    ...quality.findings, ...audio.findings, ...physicsFindings(sess.physics.filter((p) => p.t >= ready), live), ...environmentFindings(live),
    ...populationFindings(live, { trafficMode: cfg.traffic }),
    ...logFindings({ console: sess.console, errors: sess.errors, totals: sess.totals, failedRequests: sess.failedRequests, serverErrors: sess.serverErrors, trafficMode: cfg.traffic }),
    ...sess.shots.flatMap(inspectShot),
  ]
  if (sess.overlays) findings.push(finding('ui-overlap', 'WARN', `メモリ警告が画面上部のボタン（${sess.overlays.covered.join('・')}）に重なり、閉じるまで押せない（画面 ${sess.overlays.width}×${sess.overlays.height}）`))
  if (sess.crashed) {
    findings.push(sess.lowMemoryCrash
      ? finding('crash', 'INCONCLUSIVE', `ブラウザのページが落ちた。直前にPC全体の空きメモリが${Math.round(sess.minFreeMb)}MBまで減っており、環境の不足かゲームの使いすぎかは、空きの多いPCで確かめる必要がある`, { kind: 'env' })
      : finding('crash', 'FAIL', `ブラウザのページが落ちた（PC全体の空きメモリは${sess.minFreeMb === null ? '不明' : `${Math.round(sess.minFreeMb)}MB以上`}）`))
  }
  const t = sess.totals
  return {
    id: sess.name, segments, quality: quality.quality, audio, heap: analyzeHeap(live), findings,
    probe: t ? { hook: t.hook, perFrameMs: t.overheadFrames ? t.overheadMs / t.overheadFrames : null, perSampleMs: t.sampleCount ? t.sampleMs / t.sampleCount : null, droppedFrames: t.droppedFrames } : null,
    workers: t?.workers ?? null, contextLost: t?.contextLost ?? null,
  }
}

/** シナリオ固有の結果から findings を作る */
export function scenarioFindings(rec, cfg) {
  const out = []
  for (const c of rec.controls ?? []) if (c.verdict === 'FAIL') out.push(finding('control', 'FAIL', `操作「${c.name}」が効かない（${c.detail}）`))
  for (const d of rec.drives ?? []) {
    const at = d.lastPos ? `（${d.lastPos.road ?? '道路外'} x=${d.lastPos.x} z=${d.lastPos.z}）` : ''
    if (d.result === 'stuck') out.push(finding('autopilot-stuck', 'WARN', `${d.route}: 自動運転が進まなくなった${at}`))
    if (d.result === 'cancelled') out.push(finding('autopilot-cancelled', 'WARN', `${d.route}: 自動運転が途中で終わった: ${d.reason}${at}`))
    if (d.result === 'refused') out.push(finding('autopilot-refused', 'FAIL', `${d.route}: 自動運転・経路探索を始められない: ${d.reason}`))
    if (d.result === 'jump-failed') out.push(finding('jump-failed', 'FAIL', `${d.route}: ${d.reason}`))
    if (d.impacts > 0) out.push(finding('autopilot-impact', 'WARN', `${d.route}: 自動運転中に${d.impacts}回ぶつかった${at}`))
  }
  for (const j of rec.jumps ?? []) if (!j.ok) out.push(finding('jump-failed', 'FAIL', `${j.route}: ジャンプが終わらない`))
  if (rec.visits?.length) {
    rec.leak = analyzeVisits(rec.visits, { heapTolMb: cfg.thresholds.maxHeapGrowthMb === null ? Infinity : Math.min(60, cfg.thresholds.maxHeapGrowthMb) })
    const names = { heapMb: 'JSヒープ', geometries: 'Geometry数', textures: 'Texture数', programs: 'シェーダー数', workers: 'Worker数', audioLive: 'AudioNode数', domNodes: 'DOM要素数', gpuMb: 'GPU推定使用量' }
    for (const [k, v] of Object.entries(rec.leak)) if (v.verdict === 'WARN') out.push(finding(`leak-${k}`, k === 'heapMb' && cfg.thresholds.maxHeapGrowthMb !== null && v.growth > cfg.thresholds.maxHeapGrowthMb ? 'FAIL' : 'WARN', `${rec.title}: ${names[k]}が${v.reason}`))
  }
  return out.map((f) => ({ ...f, scenario: rec.id }))
}

/** 起動1回ぶんの平たい指標 */
export const BOOT_METRICS = {
  bootMs: ['起動時間 (ms)', -1], finalMs: ['最終処理 (ms)', -1], loginMs: ['ログイン (ms)', -1], bytes: ['ダウンロード量 (byte)', -1], requests: ['要求数', -1],
}
export function bootMetrics(b) {
  const start = b.timeline.gameInitStart
  return {
    bootMs: b.timeline.loadingScreenGone !== null && start !== null ? b.timeline.loadingScreenGone - start : null, finalMs: b.finalMs, loginMs: b.loginMs,
    bytes: b.network.bytes, requests: b.network.requests,
  }
}

/** 同じ区間を複数回測ったぶんを、中央値とばらつきにまとめる（drive-urban#1, #2 → drive-urban） */
export function aggregate(segments) {
  const groups = new Map()
  for (const s of segments) {
    if (!s.metrics || !['drive', 'idle'].includes(s.kind)) continue
    const key = s.name.replace(/#\d+$/, '')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(s.metrics)
  }
  return Object.fromEntries([...groups].map(([k, list]) => [k, spread(list, Object.keys(METRICS))]))
}
export function spread(list, keys) {
  return { runs: list.length, values: Object.fromEntries(keys.map((m) => {
    const v = list.map((x) => x[m]).filter((x) => typeof x === 'number' && Number.isFinite(x))
    return [m, v.length ? { median: median(v), min: Math.min(...v), max: Math.max(...v), n: v.length } : null]
  })) }
}
