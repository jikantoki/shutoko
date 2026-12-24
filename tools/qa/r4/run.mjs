#!/usr/bin/env node
/**
 * R4 Muse44 固定シーン計測の入口（軽量版）。
 *
 *   node tools/qa/r4/run.mjs --plan
 *     4シーン×画質4段階のマトリクスと、実機で実行する R3 QA コマンド一覧
 *   node tools/qa/r4/run.mjs --selftest
 *     合成データで集計・再現性・閾値ゲート・自動ベンチ妥当性を検証
 *   node tools/qa/r4/run.mjs --check result1.json [result2.json]
 *     計測結果JSON（{quality, avgFps, low1Fps, p99Ms, over250, scale,
 *     drawCalls, triangles, heapMb}）を閾値ゲートにかけ、2件あれば
 *     ±5%再現性も判定。閾値超え・再現不可は終了コード1で止める
 *
 * 実画面・実機の計測自体は R3 QA ハーネス（npm run qa:game）が行う。
 * ここは条件定義と判定だけを持ち、測れていない値を補わない。
 */
import { readFileSync } from 'node:fs'
import { autoBenchValidity, reproducibility, summarizeRawFrames, thresholdGate } from './analyze.mjs'
import { FIXED_CONDITIONS, REFERENCE_MACHINES, SCENES, THRESHOLDS, matrix } from './scenes.mjs'

const args = process.argv.slice(2)

if (args.includes('--plan')) {
  console.log('固定条件:', JSON.stringify(FIXED_CONDITIONS))
  console.log('基準機:', REFERENCE_MACHINES.map((m) => `${m.id}=${m.label}`).join(' / '))
  for (const scene of SCENES) console.log(`シーン ${scene.id} ${scene.label} route=${scene.route} ${scene.hour}時 ${scene.weather}（${scene.focus}）`)
  for (const cell of matrix()) console.log(`[${cell.scene} x ${cell.quality}] ${cell.command}`)
  process.exit(0)
}

if (args.includes('--selftest')) {
  let bad = 0
  const ok = (cond, msg) => { console.log(`${cond ? 'OK' : 'NG'}: ${msg}`); if (!cond) bad++ }
  // 16ms列に300msを注入: 生集計は検出し、最遅1%が300msになる
  const samples = [...Array(99)].map(() => ({ frameMs: 16, resolutionMode: 'fixed' }))
  samples.push({ frameMs: 300, resolutionMode: 'fixed' })
  samples.push({ frameMs: 5000, phase: 'hidden' })
  samples.push({ frameMs: 800, phase: 'initial-loading' })
  const s = summarizeRawFrames(samples)
  ok(s.driving.low1TailCount === 1 && s.driving.low1TailAvgMs === 300, '300ms注入を最遅1%で検出')
  ok(Math.abs(s.driving.low1Fps - 1000 / 300) < 1e-9, '1% LOWは最遅1%平均msから換算')
  ok(s.driving.p99Ms === 300 && s.driving.maxMs === 300 && s.driving.over250 === 1, 'p99/最大/250ms超件数に残る')
  ok(s.hidden.frames === 1 && s.initialLoading.frames === 1, '非表示・初期ロードは別集計')
  ok(s.fixed.frames === 100 && s.dynamic.frames === 0, '固定/動的解像度を分離')
  const a = { avgFps: 60, low1Fps: 45, p99Ms: 25, drawCalls: 800, triangles: 2_000_000, heapMb: 1500 }
  ok(reproducibility(a, { ...a, avgFps: 61 }).ok, '±5%以内の2回計測は再現')
  ok(!reproducibility(a, { ...a, low1Fps: 30 }).ok, '1% LOWが大きく違う2回計測は再現不可')
  ok(!reproducibility(a, { avgFps: 60 }).ok, '欠測項目があると再現成功にしない')
  ok(thresholdGate({ avgFps: 60, low1Fps: 45, p99Ms: 25, over250: 0, scale: 1 }, THRESHOLDS.high).ok, '閾値内は通過')
  ok(!thresholdGate({ avgFps: 60, low1Fps: 45, p99Ms: 25, over250: 1, scale: 1 }, THRESHOLDS.high).ok, '走行中250ms超があれば止める')
  const v = autoBenchValidity({ adopted: 'high', manualByLevel: { low: { pass: true }, mid: { pass: true }, high: { pass: true }, ultra: { pass: false } } })
  ok(v.ok && v.manualBest === 'high', '自動採用と手動最適が一致')
  const v2 = autoBenchValidity({ adopted: 'ultra', manualByLevel: { low: { pass: true }, mid: { pass: true }, high: { pass: true }, ultra: { pass: false } } })
  ok(!v2.ok && v2.stepsOff === 1, '自動採用が1段上なら不一致として出す')
  console.log(bad ? `selftest NG ${bad}件` : 'selftest 全件OK（合成試験。実機測定ではない）')
  process.exit(bad ? 1 : 0)
}

const checkAt = args.indexOf('--check')
if (checkAt >= 0) {
  const files = args.slice(checkAt + 1)
  if (!files.length) { console.error('--check には結果JSONが必要です'); process.exit(2) }
  const results = files.map((f) => JSON.parse(readFileSync(f, 'utf8')))
  let bad = 0
  for (const [i, r] of results.entries()) {
    const gate = thresholdGate(r, THRESHOLDS[r.quality] ?? {})
    console.log(`${files[i]} quality=${r.quality} gate=${gate.ok ? 'PASS' : 'FAIL'} failures=${JSON.stringify(gate.failures)} unjudged=${gate.unjudged.join(',') || 'なし'}`)
    if (!gate.ok) bad++
  }
  if (results.length >= 2) {
    const repro = reproducibility(results[0], results[1], FIXED_CONDITIONS.reproducibilityTolerancePct)
    console.log(`再現性(±${repro.tolerancePct}%): ${repro.ok ? 'OK' : 'NG'} missing=${repro.missing.join(',') || 'なし'}`)
    if (!repro.ok) bad++
  }
  process.exit(bad ? 1 : 0)
}

console.log('使い方: node tools/qa/r4/run.mjs --plan | --selftest | --check result.json [result2.json]')
process.exit(2)
