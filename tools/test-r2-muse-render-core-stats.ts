/**
 * 第二弾 Muse 12（レンダリング基盤）の検証。
 * フレーム統計の詳細化、GPUタイマの区間合計、動的解像度の時間基準化、
 * アップロード予算、Long Task 集計、融合パスの構築を確認する。
 *
 * 使い方: node tools/test-r2-muse-render-core-stats.ts
 */
import assert from 'node:assert/strict'
import { RollingFrameStats } from '../apps/client/src/game/frameStats.ts'
import { GpuTimer } from '../apps/client/src/game/gpuTimer.ts'
import { BENCH_CASES, compareFrameSummaries, summarizeFrames } from '../apps/client/src/game/benchmark.ts'
import { DynamicResolution, QUALITY } from '../apps/client/src/game/quality.ts'
import { LongTaskMonitor } from '../apps/client/src/game/performance/longTasks.ts'
import { UploadBudgetQueue } from '../apps/client/src/game/performance/uploadBudget.ts'
import { OutputGradePass } from '../apps/client/src/game/rendering/outputGradePass.ts'
import { createGtaoComposite } from '../apps/client/src/game/rendering/gtaoComposite.ts'
import { prepareSceneForRender, useManualMatrixUpdate } from '../apps/client/src/game/rendering/frameRender.ts'
import { shadowMapTypeFor } from '../apps/client/src/game/rendering/shadowType.ts'
import * as THREE from 'three'

// ---- RollingFrameStats: 従来の 1% Low と詳細統計が一致する ----
{
  const s = new RollingFrameStats()
  let now = 0
  // 990フレーム 8ms + 10フレーム 100ms（10秒窓に収まり、遅い側1%が100ms）
  for (let i = 0; i < 990; i++) s.push((now += 8), 8)
  for (let i = 0; i < 10; i++) s.push((now += 100), 100)
  // 250ms超は fps 集計から外れるが件数と最大値が残る
  s.push(now, 1000)
  s.push(now, 500)
  const snap = s.snapshot(now)
  assert.equal(snap.samples, 1000)
  assert.ok(Math.abs(snap.low1Fps - 10) < 0.01, `1% Low ${snap.low1Fps}`)
  assert.ok(Math.abs(s.low1Fps(now) - snap.low1Fps) < 1e-9, '従来 low1Fps と snapshot が一致')
  // 0.1% は最遅1フレーム（100ms）→ 10fps
  assert.ok(Math.abs(snap.low01Fps - 10) < 0.01, `0.1% Low ${snap.low01Fps}`)
  assert.equal(snap.p50Ms, 8)
  assert.equal(snap.maxMs, 100)
  assert.equal(snap.stalls50, 10)
  assert.equal(snap.stalls100, 10)
  assert.equal(snap.excludedOver250, 2)
  assert.equal(snap.excludedMaxMs, 1000)
  assert.ok(snap.avgFps > 100 && snap.avgFps < 125, `平均fps ${snap.avgFps}`)
  console.log('OK: RollingFrameStats 詳細統計（1%/0.1% Low・除外記録）')
}

// ---- summarizeFrames: 全統計と前後比較 ----
{
  const before = summarizeFrames([...Array(990).fill(33.3), ...Array(10).fill(100), 800])
  const after = summarizeFrames([...Array(990).fill(16.7), ...Array(10).fill(40)])
  assert.ok(before && after)
  assert.equal(before.excludedOver250, 1)
  assert.equal(before.excludedMaxMs, 800)
  assert.equal(before.stalls100, 10)
  assert.equal(after.stalls100, 0)
  assert.ok(before.p999Ms >= before.p99Ms && before.p99Ms >= before.p95Ms)
  const cmp = compareFrameSummaries(before, after)
  assert.ok(cmp)
  assert.ok(cmp.fpsGainPct > 80, `平均fps改善 ${cmp.fpsGainPct.toFixed(1)}%`)
  assert.equal(cmp.stalls100ReductionPct, 100)
  assert.equal(BENCH_CASES.length, 10)
  assert.equal(new Set(BENCH_CASES.map((c) => c.id)).size, 10)
  console.log('OK: summarizeFrames 全統計・前後比較・10ケース定義')
}

// ---- GpuTimer: 区間合計・クエリ再利用・poll 1回/フレーム ----
{
  let created = 0
  let disjointChecks = 0
  const results = new Map<object, number>()
  let nextResult = 0
  const gl = {
    getExtension: () => ({ TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }),
    getParameter: () => {
      disjointChecks++
      return false
    },
    isContextLost: () => false,
    createQuery() {
      created++
      return {}
    },
    beginQuery(_t: number, q: object) {
      results.set(q, nextResult)
    },
    endQuery() {},
    QUERY_RESULT_AVAILABLE: 3,
    QUERY_RESULT: 4,
    getQueryParameter: (q: object, key: number) => (key === 3 ? true : results.get(q)),
    deleteQuery() {},
  }
  const timer = new GpuTimer({ getContext: () => gl } as never)
  // 反射2ms + 本描画7ms のフレーム → 合計9ms
  timer.beginFrame()
  nextResult = 2e6
  timer.begin()
  timer.end()
  nextResult = 7e6
  timer.begin()
  timer.end()
  timer.endFrame()
  assert.equal(timer.emaMs, 9)
  assert.equal(timer.lastMs, 9)
  assert.equal(disjointChecks, 1, 'poll（不連続チェック）は1フレーム1回')
  // 次フレームはプールのクエリを再利用する（createQuery が増えない）
  const createdAfterFirst = created
  timer.beginFrame()
  nextResult = 5e6
  timer.begin()
  timer.end()
  timer.endFrame()
  assert.equal(created, createdAfterFirst, 'クエリはプール再利用')
  assert.equal(timer.lastMs, 5)
  timer.dispose()
  console.log('OK: GpuTimer 区間合計・プール再利用・poll 1回')
}

// ---- DynamicResolution: 240Hz でも上げの待ちが時間基準になる ----
{
  const d = new DynamicResolution()
  let changes = 0
  // 240Hz（4.17ms）で余力がある最高画質。R3で上げクールダウンは
  // 7.5秒→2.5秒（回復高速化）。時間基準であることは変わらず、
  // 2400フレーム（10秒）で変更は4回まで（初回＋2.5秒ごと）
  for (let i = 0; i < 2400; i++) if (d.update(1000 / 240, QUALITY.ultra, 1.5, 2)) changes++
  assert.ok(changes <= 4, `240Hz 10秒で変更${changes}回`)
  assert.ok(d.scale > 1, `余力で上がる（倍率${d.scale}）`)
  // 画質プリセットの値自体は変えていない（下限・解像度・描画距離）
  assert.equal(QUALITY.high.minResolutionScale, 0.6)
  assert.equal(QUALITY.low.minResolutionScale, 0.85)
  assert.equal(QUALITY.ultra.viewDistance, 3800)
  console.log('OK: DynamicResolution 時間基準クールダウン（240Hz）')
}

// ---- UploadBudgetQueue: 予算で区切り、捨てずに次へ回す ----
{
  const q = new UploadBudgetQueue()
  const ran: number[] = []
  let clock = 0
  for (let i = 0; i < 10; i++) {
    const id = i
    q.enqueue({
      priority: 100 - i, // 後から入れた近い順が先
      bytes: 100,
      run: () => {
        ran.push(id)
        clock += 1
      },
    })
  }
  const r1 = q.drain(3, 0, () => clock)
  assert.equal(r1.ran, 3)
  assert.deepEqual(ran, [9, 8, 7], '優先度（近い順）で消化')
  assert.equal(r1.remaining, 7)
  const r2 = q.drain(100, 250, () => clock)
  assert.equal(r2.ran, 2, 'バイト予算で区切る（100B×2=200B、次は250B超過）')
  const r3 = q.drain(100, 0, () => clock)
  assert.equal(r3.remaining, 0)
  assert.equal(ran.length, 10, '作業は捨てられない')
  console.log('OK: UploadBudgetQueue 優先度・時間/バイト予算')
}

// ---- LongTaskMonitor: 集計だけ残す ----
{
  let cb: ((list: { getEntries(): { duration: number }[] }) => void) | null = null
  class FakeObserver {
    constructor(fn: typeof cb) {
      cb = fn
    }
    observe() {}
    disconnect() {}
  }
  const g = globalThis as { PerformanceObserver?: unknown }
  const saved = g.PerformanceObserver
  g.PerformanceObserver = FakeObserver
  try {
    const m = new LongTaskMonitor()
    assert.equal(m.start(), true)
    cb!({ getEntries: () => [{ duration: 60 }, { duration: 150 }, { duration: 55 }] })
    const s = m.snapshot()
    assert.equal(s.count, 3)
    assert.equal(s.maxMs, 150)
    assert.equal(s.over100, 1)
    m.reset()
    assert.equal(m.snapshot().count, 0)
    m.dispose()
  } finally {
    g.PerformanceObserver = saved
  }
  console.log('OK: LongTaskMonitor 集計')
}

// ---- 融合パスと行列更新の構築 ----
{
  const pass = new OutputGradePass()
  assert.ok(pass.uniforms.tDiffuse, 'tDiffuse がある')
  assert.ok(pass.uniforms.fxLevel && pass.uniforms.vignette, 'グレード uniform がある')
  assert.ok(pass.material.fragmentShader.includes('sampleOutput'), '融合シェーダー')
  assert.ok(pass.material.fragmentShader.includes('ACES_FILMIC_TONE_MAPPING'), 'トーンマッピング分岐')
  pass.dispose()

  const composite = createGtaoComposite()
  assert.ok(composite.material.fragmentShader.includes('tColor'))
  composite.dispose()

  let updates = 0
  const scene = {
    matrixWorldAutoUpdate: true,
    updateMatrixWorld() {
      updates++
    },
  }
  useManualMatrixUpdate(scene as never)
  assert.equal(scene.matrixWorldAutoUpdate, false)
  prepareSceneForRender(scene as never)
  assert.equal(updates, 1)
  // three 0.187 で PCFSoft は削除済み。希望値を実態（PCF）に合わせ、
  // 画質変更ごとの全マテリアル再コンパイルを避ける
  assert.equal(shadowMapTypeFor(QUALITY.ultra), THREE.PCFShadowMap)
  assert.equal(shadowMapTypeFor(QUALITY.low), THREE.PCFShadowMap)
  console.log('OK: OutputGradePass / GTAO合成 / 行列更新 / 影方式の構築')
}

console.log('全て合格')
