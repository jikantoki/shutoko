import assert from 'node:assert/strict'
import test from 'node:test'
import { autoBenchValidity, initialQualityTable, reproducibility, summarizeRawFrames, thresholdGate } from '../analyze.mjs'
import { SCENES, QUALITIES, THRESHOLDS, matrix } from '../scenes.mjs'

test('16ms列への300ms注入を生集計が検出する', () => {
  const samples = [...Array(99)].map(() => 16)
  samples.push(300)
  const s = summarizeRawFrames(samples)
  assert.equal(s.driving.frames, 100)
  assert.equal(s.driving.observedMs, 99 * 16 + 300)
  assert.equal(s.driving.low1TailCount, 1)
  assert.equal(s.driving.low1TailAvgMs, 300)
  assert.ok(Math.abs(s.driving.low1Fps - 1000 / 300) < 1e-9)
  assert.equal(s.driving.p95Ms, 16)
  assert.equal(s.driving.p99Ms, 300)
  assert.equal(s.driving.maxMs, 300)
  assert.equal(s.driving.over250, 1)
})

test('非表示・初期ロード・解像度モードを分ける', () => {
  const s = summarizeRawFrames([
    { frameMs: 16, resolutionMode: 'fixed' },
    { frameMs: 20, resolutionMode: 'dynamic' },
    { frameMs: 5000, phase: 'hidden' },
    { frameMs: 900, phase: 'initial-loading' },
  ])
  assert.equal(s.driving.frames, 2)
  assert.equal(s.hidden.maxMs, 5000)
  assert.equal(s.initialLoading.maxMs, 900)
  assert.equal(s.fixed.frames, 1)
  assert.equal(s.dynamic.frames, 1)
})

test('再現性は欠測を成功にしない', () => {
  const a = { avgFps: 60, low1Fps: 45, p99Ms: 25, drawCalls: 800, triangles: 2e6, heapMb: 1500 }
  assert.equal(reproducibility(a, { ...a }).ok, true)
  assert.equal(reproducibility(a, { avgFps: 60 }).ok, false)
  assert.equal(reproducibility(a, { ...a, p99Ms: 40 }).ok, false)
})

test('閾値ゲートは250ms超で止める', () => {
  const base = { avgFps: 60, low1Fps: 45, p99Ms: 25, over250: 0, scale: 1 }
  assert.equal(thresholdGate(base, THRESHOLDS.high).ok, true)
  assert.equal(thresholdGate({ ...base, over250: 1 }, THRESHOLDS.high).ok, false)
})

test('自動ベンチ採用と手動最適の一致判定', () => {
  const manual = { low: { pass: true }, mid: { pass: true }, high: { pass: false }, ultra: { pass: false } }
  assert.equal(autoBenchValidity({ adopted: 'mid', manualByLevel: manual }).ok, true)
  assert.equal(autoBenchValidity({ adopted: 'high', manualByLevel: manual }).stepsOff, 1)
})

test('初回既定画質はスマホ/タッチ/deviceMemory2GB以下で低、それ以外は中', () => {
  for (const row of initialQualityTable()) {
    const want = row.smartphone || row.touch || (row.deviceMemoryGb !== null && row.deviceMemoryGb <= 2) ? 'low' : 'mid'
    assert.equal(row.level, want)
  }
})

test('固定シーンは4シーン×画質4段階=16セル', () => {
  assert.equal(SCENES.length, 4)
  assert.equal(QUALITIES.length, 4)
  assert.equal(matrix().length, 16)
  assert.ok(matrix().every((c) => c.command.includes('qa:game')))
})
