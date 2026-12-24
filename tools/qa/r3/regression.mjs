/** 既存テストの実行と、しきい値による判定 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EXIT, thresholdFor } from './config.mjs'
import { REPO_ROOT } from './paths.mjs'

/** tools/qa/run-existing-tests.mjs をそのまま使う。patterns はファイル名の一部（空文字は全部） */
export async function runUnitTests(patterns, outDir, log) {
  const results = new Map()
  for (const p of patterns) {
    const json = join(outDir, `unit-${p || 'all'}.json`)
    const args = [join(REPO_ROOT, 'tools', 'qa', 'run-existing-tests.mjs'), '--json', json, '--timeout', '180', ...(p ? ['--only', p] : [])]
    await new Promise((resolve) => spawn(process.execPath, args, { cwd: REPO_ROOT, stdio: 'ignore', windowsHide: true }).on('close', resolve).on('error', resolve))
    if (!existsSync(json)) { results.set(p, { file: p, verdict: 'not-run', tail: 'ランナーが結果を残さなかった' }); continue }
    const r = JSON.parse(readFileSync(json, 'utf8')).results
    if (!r.length) results.set(p, { file: `(${p})`, verdict: 'not-run', tail: '該当するテストが無い' })
    for (const t of r) results.set(t.file, { file: t.file, verdict: t.verdict, ms: t.ms, tail: t.verdict === 'pass' ? '' : t.tail.slice(0, 400) })
    log(`既存テスト ${p || '全部'}: ${r.filter((t) => t.verdict === 'pass').length}/${r.length} 合格`)
  }
  return [...results.values()]
}

const RANK = { PASS: 0, SKIP: 1, WARN: 2, INCONCLUSIVE: 3, FAIL: 4 }
export const worst = (list) => list.reduce((a, v) => (RANK[v] > RANK[a] ? v : a), 'PASS')

const fmt = (v, unit = '') => (typeof v === 'number' ? `${Math.round(v * 100) / 100}${unit}` : '取得できず')

/**
 * 判定の一覧を作る。
 * - ソフトウェア描画の速さは実機と比べられないので、性能のしきい値は SKIP（未判定）にする
 * - 測れなかったものは INCONCLUSIVE。PASS にはしない
 */
export function judge({ cfg, browser, sessions, scenarios, unit, images }) {
  const checks = []
  const add = (id, group, title, verdict, detail, extra = {}) => checks.push({ id, group, title, verdict, detail, ...extra })
  const T = cfg.thresholds
  const software = browser?.softwareRendering !== false
  const quality = cfg.quality

  for (const s of scenarios) {
    if (s.status === 'skip') add(`scenario-${s.id}`, 'シナリオ', s.title, 'SKIP', s.reason)
    else if (s.status === 'env') add(`scenario-${s.id}`, 'シナリオ', s.title, 'INCONCLUSIVE', s.reason, { kind: 'env' })
    else if (s.status === 'error') add(`scenario-${s.id}`, 'シナリオ', s.title, s.kind === 'game' ? 'FAIL' : 'INCONCLUSIVE', s.reason, { kind: s.kind })
    else {
      const limited = (s.drives ?? []).filter((d) => ['wall-limit', 'no-move', 'refused'].includes(d.result))
      if (limited.length) add(`scenario-${s.id}`, 'シナリオ', s.title, 'INCONCLUSIVE', `${limited.map((d) => d.route).join('・')} は予定どおり走れていない（${limited[0].reason}）`)
      else if (s.stopped) add(`scenario-${s.id}`, 'シナリオ', s.title, 'INCONCLUSIVE', s.stopped)
      else add(`scenario-${s.id}`, 'シナリオ', s.title, 'PASS', '最後まで実行した')
    }
    for (const c of s.controls ?? []) add(`control-${c.name}`, '操作', c.name, c.verdict, c.detail)
    if (s.leak) for (const [k, v] of Object.entries(s.leak)) add(`leak-${s.id}-${k}`, 'メモリ', `${s.title}: ${k}`, v.verdict, v.reason)
  }

  for (const sess of sessions) for (const b of sess.boots) {
    const label = `${sess.id}（${b.cache === 'cold' ? 'コールド' : 'ウォーム'}）`
    const kind = b.verdict.kind
    // 60秒の打ち切りは、極端に遅い描画でも起きる。実GPUで起きたときだけ FAIL にする
    add(`loading-${sess.id}`, '起動', `${label}: 最終読み込み`, kind === 'complete' ? 'PASS' : kind === 'timeout60' && software ? 'WARN' : kind === 'observation-limit' ? 'INCONCLUSIVE' : 'FAIL', `${b.verdict.label}: ${b.verdict.reason}`)
    const perf = (id, title, value, limit, unit) => {
      if (limit === null) return
      if (value === null || value === undefined) return add(id, '起動', title, 'INCONCLUSIVE', '測れなかった')
      if (software) return add(id, '起動', title, 'SKIP', `${fmt(value, unit)}（ソフトウェア描画のため判定しない。設定の上限 ${limit}${unit}）`)
      add(id, '起動', title, value <= limit ? 'PASS' : 'FAIL', `${fmt(value, unit)}（上限 ${limit}${unit}）`)
    }
    const t = b.timeline
    perf(`boot-${sess.id}`, `${label}: 起動時間`, t.loadingScreenGone !== null && t.gameInitStart !== null ? (t.loadingScreenGone - t.gameInitStart) / 1000 : null, T.maxBootSec, '秒')
    perf(`final-${sess.id}`, `${label}: 最終処理`, b.finalMs === null ? null : b.finalMs / 1000, T.maxFinalLoadingSec, '秒')
  }

  for (const sess of sessions) for (const seg of sess.segments) {
    if (!['drive', 'idle'].includes(seg.kind)) continue
    const m = seg.metrics
    const min = (id, title, value, limit) => {
      if (limit === null) return
      if (!m || value === null || value === undefined) return add(`${id}-${seg.name}`, '性能', `${seg.name}: ${title}`, 'INCONCLUSIVE', 'フレームが足りず測れなかった')
      if (software) return add(`${id}-${seg.name}`, '性能', `${seg.name}: ${title}`, 'SKIP', `${fmt(value)}（ソフトウェア描画のため判定しない）`)
      add(`${id}-${seg.name}`, '性能', `${seg.name}: ${title}`, value >= limit ? 'PASS' : value >= limit * 0.9 ? 'WARN' : 'FAIL', `${fmt(value)}（下限 ${limit}）`)
    }
    min('avg', '平均FPS', m?.avgFps, thresholdFor(T, 'minAvgFps', quality))
    min('low1', '1% LOW', m?.low1Fps, thresholdFor(T, 'minLow1Fps', quality))
    const max = (id, title, value, limit, unit = '') => {
      if (limit === null || !m) return
      if (value === null || value === undefined) return add(`${id}-${seg.name}`, '性能', `${seg.name}: ${title}`, 'INCONCLUSIVE', '取得できず')
      if (software) return add(`${id}-${seg.name}`, '性能', `${seg.name}: ${title}`, 'SKIP', `${fmt(value, unit)}（ソフトウェア描画のため判定しない）`)
      add(`${id}-${seg.name}`, '性能', `${seg.name}: ${title}`, value <= limit ? 'PASS' : 'WARN', `${fmt(value, unit)}（上限 ${limit}${unit}）`)
    }
    max('longtask', 'Long Task', m?.longTasksPerMin, T.maxLongTasksPerMin, '件/分')
    max('maxframe', '最大フレーム', m?.maxMs, T.maxFrameMs, 'ms')
  }

  for (const sess of sessions) {
    const js = sess.findings.filter((f) => f.id === 'js-error').reduce((a, f) => a + Number(/（(\d+)件/.exec(f.message)?.[1] ?? 1), 0)
    if (T.maxJsErrors !== null) add(`js-${sess.id}`, 'エラー', `${sess.id}: JavaScript の例外`, js <= T.maxJsErrors ? 'PASS' : 'FAIL', `${js}件（上限 ${T.maxJsErrors}件）`)
    if (cfg.audio) add(`audio-${sess.id}`, '音響', `${sess.id}: 音の出力`, sess.audio.available ? worst(sess.audio.findings.map((f) => f.severity)) : 'INCONCLUSIVE', sess.audio.available ? [...sess.audio.findings.map((f) => f.message), `最大 ${sess.audio.peakMax > 1000 ? sess.audio.peakMax.toExponential(1) : fmt(sess.audio.peakMax)}・トンネル通過${sess.audio.tunnels.length}回`].join('。') : `標本が足りない（${sess.audio.measured ?? 0}回、状態 ${sess.audio.states?.join(',') || 'なし'}）`)
  }

  for (const u of unit) add(`unit-${u.file}`, '既存テスト', u.file, u.verdict === 'pass' ? 'PASS' : u.verdict === 'fail' || u.verdict === 'timeout' ? 'FAIL' : 'INCONCLUSIVE', u.verdict === 'pass' ? `${u.ms}ms` : `${u.verdict}: ${u.tail}`)

  if (images === null) { if (sessions.some((x) => x.shots.some((h) => h.stats))) add('image-baseline', '画像', '基準画像との比較', 'SKIP', '基準の指定なし（--baseline 名前）') }
  else for (const i of images) {
    if (!i.comparable) add(`image-${i.id}`, '画像', i.id, 'INCONCLUSIVE', i.reason)
    else if (T.maxImageDiff !== null) add(`image-${i.id}`, '画像', i.id, i.changedRatio <= T.maxImageDiff ? 'PASS' : 'WARN', `変化した画素 ${(i.changedRatio * 100).toFixed(1)}%（許容 ${(T.maxImageDiff * 100).toFixed(0)}%）、SSIM ${fmt(i.ssim)}`)
  }

  const findings = [...sessions.flatMap((x) => x.findings.map((f) => ({ ...f, session: x.id }))), ...scenarios.flatMap((x) => x.findings ?? [])]
  for (const f of findings) {
    if (f.severity === 'INFO' || f.id === 'js-error' || f.id.startsWith('audio-') || f.id === 'control' || f.id.startsWith('leak-')) continue
    add(`finding-${f.session ?? f.scenario}-${f.id}${f.shot ? `-${f.shot}` : ''}`, '異常検出', `${f.session ? `${f.session}: ` : ''}${f.message}`, f.severity, f.session ?? f.scenario, { kind: f.kind })
  }

  const counts = { PASS: 0, WARN: 0, FAIL: 0, SKIP: 0, INCONCLUSIVE: 0 }
  for (const c of checks) counts[c.verdict]++
  // SKIP だけ・何も実行していない結果を合格にしない
  let verdict = worst(checks.map((c) => c.verdict).filter((v) => v !== 'SKIP'))
  if (!counts.PASS && verdict === 'PASS') verdict = 'INCONCLUSIVE'
  return { verdict, counts, checks, findings, performanceJudged: !software }
}

/** 総合判定 → 終了コード。環境の不足は、ゲームの不具合（1）と分ける */
export function exitCode(verdict, { strict = false } = {}) {
  if (verdict === 'FAIL') return EXIT.FAIL
  if (verdict === 'INCONCLUSIVE') return EXIT.INCONCLUSIVE
  if (verdict === 'WARN' && strict) return EXIT.WARN_STRICT
  return EXIT.PASS
}
