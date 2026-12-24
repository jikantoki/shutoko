/**
 * QA 統計集計（tools/qa/stats.mjs）の検証。
 * フレーム時間の集計（平均fps・1% Low・中央値・95/99%点・長時間フレーム）と
 * 真っ黒判定が、既存 benchmark.ts / frameStats.ts と同じ基準で動くかを確認する。
 *
 * 使い方: node tools/test-muse-qa-stats.ts
 */
// @ts-expect-error 型定義のない .mjs をそのまま読む
import { analyzePixels, median, summarizeFrameTimes } from './qa/stats.mjs'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// 60fps 一定（16.7ms × 600）では平均も 1% Low も約60fps
{
  const s = summarizeFrameTimes(Array(600).fill(16.7))
  assert(s.samples === 600, `サンプル数が合う（${s.samples}）`)
  assert(Math.abs(s.avgFps - 59.88) < 0.1, `平均fpsが約60（${s.avgFps.toFixed(2)}）`)
  assert(Math.abs(s.low1Fps - 59.88) < 0.1, `1% Lowが約60（${s.low1Fps.toFixed(2)}）`)
  assert(s.medianMs === 16.7 && s.p95Ms === 16.7 && s.p99Ms === 16.7, '中央値・95・99%点が一致')
  assert(s.longFrames.over50ms === 0, '長時間フレームなし')
}

// 遅い側1%だけ 100ms なら 1% Low は 10fps、平均はほぼ影響を受けない
{
  const frames = [...Array(990).fill(16.7), ...Array(10).fill(100)]
  const s = summarizeFrameTimes(frames)
  assert(Math.abs(s.low1Fps - 10) < 0.01, `1% Lowが10fps（${s.low1Fps}）`)
  assert(s.avgFps > 55, `平均fpsは55超（${s.avgFps.toFixed(1)}）`)
  assert(s.longFrames.over50ms === 10 && s.longFrames.over100ms === 0, '長時間フレーム件数が合う')
}

// 250ms 超は fps 集計から外すが件数は残す（benchmark.ts と同じ基準）
{
  const s = summarizeFrameTimes([...Array(100).fill(16.7), 1000, 500])
  assert(s.samples === 100 && s.excludedOver250ms === 2, '250ms超を集計から除外')
  assert(s.longFrames.over250ms === 2, '250ms超の件数は記録される')
  assert(s.maxMs === 16.7, '最大値は集計対象内での最大')
}

// サンプルなしは null（未測定）。0 で埋めない
{
  const s = summarizeFrameTimes([])
  assert(s.avgFps === null && s.low1Fps === null && s.medianMs === null, '空入力は null')
  assert(median([]) === null && median([3, 1, 2]) === 2 && median([1, 2]) === 1.5, '中央値')
}

// 真っ黒・単色は描画停止疑い、分散のある画面は正常
{
  const black = new Uint8ClampedArray(100 * 100 * 4)
  assert(analyzePixels(black, 100, 100).suspectBlank, '真っ黒を検出')
  const gray = new Uint8ClampedArray(100 * 100 * 4)
  for (let i = 0; i < gray.length; i += 4) gray.set([128, 128, 128, 255], i)
  assert(analyzePixels(gray, 100, 100).suspectBlank, '単色を検出')
  const varied = new Uint8ClampedArray(100 * 100 * 4)
  for (let i = 0; i < varied.length; i += 4) {
    const v = (i / 4) % 256
    varied.set([v, 255 - v, v / 2, 255], i)
  }
  const a = analyzePixels(varied, 100, 100)
  assert(!a.suspectBlank && a.lumaStdDev > 10, `分散のある画面は正常（標準偏差${a.lumaStdDev.toFixed(1)}）`)
}

console.log('全て合格')
