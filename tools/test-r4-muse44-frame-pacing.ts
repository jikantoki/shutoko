/**
 * R4 Muse44 共通ベンチと1% LOWの信頼性の合成検証。
 * すべて合成条件であり実機・実GPU測定ではない（docs/r4-muse44.md）。
 * 使い方: node tools/test-r4-muse44-frame-pacing.ts
 */
import { RollingFrameStats, summarizeRawFrames } from '../apps/client/src/game/frameStats.ts'
import {
  RawFrameClockHook,
  heapCapabilityFor,
  resolutionModeFor,
} from '../apps/client/src/game/performance/frameDiagnostics.ts'
import { initialQualityFor } from '../apps/client/src/game/memoryGuard.ts'
// @ts-expect-error QA側は素の .mjs（型定義なし）。定義の一致をここで検証する
import { summarizeRawFrames as summarizeQa, initialQualityTable } from './qa/r4/analyze.mjs'

let passed = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  passed++
  console.log(`OK: ${msg}`)
}

// ---- 16ms列に300ms注入: 従来表示は隠すが raw は検出する ----
{
  const s = new RollingFrameStats()
  let t = 0
  for (let i = 0; i < 99; i++) { t += 16; s.push(t, 16, { resolutionMode: 'fixed' }) }
  t += 300
  s.push(t, 300, { resolutionMode: 'fixed' })
  const snap = s.snapshot(t)
  assert(snap.maxMs === 16 && snap.excludedOver250 === 1, '従来表示は250ms超を除外し件数だけ残す（従来どおり）')
  assert(snap.raw.driving.frames === 100, 'rawは走行中100件すべて保持')
  assert(snap.raw.driving.observedMs === 99 * 16 + 300, '観測時間は生間隔の合計')
  assert(snap.raw.driving.low1TailCount === 1 && snap.raw.driving.low1TailAvgMs === 300, '最遅1%は該当1件・平均300ms')
  assert(Math.abs(snap.raw.driving.low1Fps - 1000 / 300) < 1e-9, '1% LOWは最遅1%平均msから換算（約3.3fps）')
  assert(snap.raw.driving.p95Ms === 16 && snap.raw.driving.p99Ms === 300 && snap.raw.driving.maxMs === 300, 'p95/p99/最大に300msが残る')
  assert(snap.raw.fixed.frames === 100 && snap.raw.dynamic.frames === 0, '固定解像度として分離')
}

// ---- 非表示・初期ロードは別集計で、従来表示の窓を汚さない ----
{
  const s = new RollingFrameStats()
  let t = 0
  for (let i = 0; i < 120; i++) { t += 16; s.push(t, 16, { resolutionMode: 'dynamic' }) }
  t += 5000; s.push(t, 5000, { phase: 'hidden' })
  t += 900; s.push(t, 900, { phase: 'initial-loading' })
  const snap = s.snapshot(t)
  assert(snap.raw.hidden.frames === 1 && snap.raw.hidden.maxMs === 5000, '非表示は別バケット')
  assert(snap.raw.initialLoading.frames === 1 && snap.raw.initialLoading.maxMs === 900, '初期ロードは別バケット')
  assert(snap.raw.driving.over250 === 0 && snap.excludedOver250 === 0, '非表示・初期ロードを走行中の停止に数えない')
  assert(snap.raw.dynamic.frames === 120 && snap.raw.fixed.frames === 0, '動的解像度として分離')
  assert(snap.low1Fps > 60, `従来表示の1% Lowは走行中だけで算出 (${snap.low1Fps.toFixed(1)}fps)`)
}

// ---- 純粋関数とQA側実装の一致 ----
{
  const samples = [
    ...Array.from({ length: 199 }, () => ({ frameMs: 16, resolutionMode: 'fixed' as const })),
    { frameMs: 300, resolutionMode: 'fixed' as const },
    { frameMs: 40, resolutionMode: 'dynamic' as const },
    { frameMs: 5000, phase: 'hidden' as const },
  ]
  const a = summarizeRawFrames(samples)
  const b = summarizeQa(samples)
  assert(JSON.stringify(a) === JSON.stringify(b), 'frameStats.ts と tools/qa/r4/analyze.mjs の定義が一致')
  assert(a.driving.low1TailCount === 2, '201件の最遅1%は2件（切り捨て）')
}

// ---- 生時刻フック（Opus5接続用）: 初回無記録・reset・dispose ----
{
  const got: { nowMs: number; frameMs: number; phase?: string }[] = []
  const hook = new RawFrameClockHook(
    { push: (nowMs, frameMs, ctx) => got.push({ nowMs, frameMs, phase: ctx?.phase }) },
    () => ({ phase: 'driving', resolutionMode: 'fixed' }),
  )
  hook.frame(1000)
  hook.frame(1016)
  hook.frame(1316) // 300ms停止も生のまま渡る
  assert(got.length === 2 && got[1].frameMs === 300, '生間隔を頭打ちせず渡す')
  hook.reset()
  hook.frame(5000)
  assert(got.length === 2, 'reset直後の間隔は捨てる（タブ復帰対策）')
  hook.dispose()
  hook.frame(5016)
  assert(got.length === 2, 'dispose後は記録しない')
  assert(resolutionModeFor({ dynamicResolution: true, dynamicScale: 1 }) === 'dynamic', '動的有効なら倍率1でもdynamic')
  assert(resolutionModeFor({ dynamicResolution: false }) === 'fixed', '動的無効はfixed')
}

// ---- ヒープ上限の確認可否 ----
{
  assert(heapCapabilityFor({ platformKind: 'electron', heapLimitBytes: 4 * 1024 ** 3 }).measurable, 'Electronで上限が取れれば実測扱い')
  const ios = heapCapabilityFor({ platformKind: 'ios-safari', heapLimitBytes: null })
  assert(!ios.measurable && ios.note.includes('低画質'), 'iOS Safariは測れないことを明示し代替を返す')
  const el = heapCapabilityFor({ platformKind: 'electron', heapLimitBytes: null })
  assert(!el.measurable && el.note.includes('max-old-space'), 'Electronで取れない場合は上限緩和を前提にしない')
}

// ---- 初回既定画質（deviceMemory別）がQA側の表と一致 ----
{
  for (const row of initialQualityTable()) {
    const level = initialQualityFor({
      smartphone: row.smartphone, touch: row.touch, deviceMemoryGb: row.deviceMemoryGb,
    })
    assert(level === row.level, `初回画質 smartphone=${row.smartphone} touch=${row.touch} mem=${row.deviceMemoryGb} -> ${level}`)
  }
}

console.log(`\n全${passed}件OK（合成試験。実機・実GPU測定ではない）`)
