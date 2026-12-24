/**
 * R3 Muse31 パフォーマンス回復の合成検証。
 * すべて合成条件であり実機・実GPU測定ではない
 * （docs/r3-muse-performance-recovery.md 参照）。
 * 使い方: node tools/test-r3-performance-recovery.ts
 */
import {
  MB,
  MemoryPressureController,
  adaptiveBudgetFor,
} from '../apps/client/src/game/memoryGuard.ts'
import {
  FrameSpikeRecorder,
  resolutionBreakdown,
} from '../apps/client/src/game/performance/frameDiagnostics.ts'
import { DynamicResolution, QUALITY } from '../apps/client/src/game/quality.ts'
import { PointTileResident, PointTileSource } from '../apps/client/src/game/world/pointTiles.ts'

let passed = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  passed++
  console.log(`OK: ${msg}`)
}

// ---- 診断: 長いフレームの内訳と未帰属分 ----
{
  const rec = new FrameSpikeRecorder()
  const parts = { stream: 40, region: 10, traffic: 5, reflect: 3, render: 2, otherCpu: 1 }
  rec.record(111, parts)
  rec.record(10, { stream: 1, region: 0, traffic: 1, reflect: 0, render: 2, otherCpu: 1 })
  const snap = rec.snapshot()
  assert(snap.worstMs === 111 && snap.dominantPart === 'stream', '最長フレームの主因を特定')
  assert(snap.worstUnattributedMs === 60, `未帰属分を隠さない (${snap.worstUnattributedMs}ms)`)
  assert(snap.over[4] === 1 && snap.over[5] === 0, '100ms超/200ms超の件数')
}

// ---- 診断: 解像度0.53の内訳（画素上限支配の再現） ----
{
  const bd = resolutionBreakdown({
    qualityPixelRatio: 1.25, renderScale: 1, dynamicScale: 1, memoryScale: 0.6,
    width: 2560, height: 1280, maxTextureSize: 16384, maxPixels: 1280 * 720,
  })
  assert(Math.abs(bd.effective - 0.53) < 0.005, `2560x1280・画素上限で×${bd.effective.toFixed(3)}`)
  assert(bd.limiter === 'pixel-cap', '要因は画素上限と表示できる')
  const bd2 = resolutionBreakdown({
    qualityPixelRatio: 1, renderScale: 1, dynamicScale: 0.85, memoryScale: 1,
    width: 1920, height: 1080, maxTextureSize: 16384, maxPixels: Infinity,
  })
  assert(bd2.limiter === 'dynamic' && bd2.effective === 0.85, '動的解像度が要因のケース')
}

// ---- 診断: メモリ判定の内訳（本件数値ケース） ----
// RAM32GB（deviceMemoryは8で頭打ち）/ 上限4192MB / 使用2547MB
for (const level of ['low', 'mid', 'high', 'ultra'] as const) {
  const budget = adaptiveBudgetFor({
    level, deviceMemoryGb: 8, heapLimitBytes: 4192 * MB, platform: 'desktop-browser',
  })
  const c = new MemoryPressureController()
  const d = c.update(
    { atMs: 0, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 },
    budget,
  )
  console.log(
    `  ${level}: 実効予算${Math.round(budget.heapBytes / MB)}MB ヒープ逼迫${d.heapPressure.toFixed(2)} 目標段階${d.targetStage} 主因${d.dominant}`,
  )
  assert(d.dominant === 'heap', `${level}: 主因はヒープと分かる`)
}
{
  const budget = adaptiveBudgetFor({
    level: 'high', deviceMemoryGb: 8, heapLimitBytes: 4192 * MB, platform: 'desktop-browser',
  })
  const c = new MemoryPressureController()
  const d = c.update(
    { atMs: 0, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 40000, textures: 0 },
    budget,
  )
  assert(d.dominant === 'geometries' && d.geometryPressure > 1.8, '個数主因も切り分けられる')
}

// ---- 回復: 本件ケースが段階4に張り付かない ----
{
  // 中画質・上限4192MB・使用2547MB: 実効予算が引き上がり目標段階1。
  // 段階4からでも目標へ向けて戻る（旧方式は300秒後も段階4だった）
  const budget = adaptiveBudgetFor({
    level: 'mid', deviceMemoryGb: 8, heapLimitBytes: 4192 * MB, platform: 'desktop-browser',
  })
  assert(Math.round(budget.heapBytes / MB) === 2515, `中画質・高性能PCの実効予算2515MB (${Math.round(budget.heapBytes / MB)}MB)`)
  const c = new MemoryPressureController()
  c.reset(4)
  let d = c.update(
    { atMs: 0, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 },
    budget,
  )
  for (let i = 1; i <= 12; i++) {
    d = c.update(
      { atMs: i * 7500, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 },
      budget,
    )
  }
  assert(d.stage === 1, `段階4から目標段階1へ回復 (${d.stage})`)
}
{
  // 高画質・ヒープ充足・ジオメトリ個数だけ多い: 個数上限で段階2まで。
  // 段階4からも段階2へ戻り、個数だけで張り付かない
  const budget = adaptiveBudgetFor({
    level: 'high', deviceMemoryGb: 8, heapLimitBytes: 4192 * MB, platform: 'desktop-browser',
  })
  const c = new MemoryPressureController()
  c.reset(4)
  let d = c.update(
    { atMs: 0, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 40000, textures: 0 },
    budget,
  )
  for (let i = 1; i <= 12; i++) {
    d = c.update(
      { atMs: i * 7500, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 40000, textures: 0 },
      budget,
    )
  }
  assert(d.stage === 2 && d.targetStage === 2, `個数主因は段階2で止まる (${d.stage})`)
}
{
  // 低画質・ヒープ2547MBは本当に逼迫（逼迫3.40）なので段階4を維持する
  // （メモリ保護を無効化していないことの確認）
  const budget = adaptiveBudgetFor({
    level: 'low', deviceMemoryGb: 8, heapLimitBytes: 4192 * MB, platform: 'desktop-browser',
  })
  const c = new MemoryPressureController()
  c.reset(4)
  let d = c.update(
    { atMs: 0, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 },
    budget,
  )
  for (let i = 1; i <= 12; i++) {
    d = c.update(
      { atMs: i * 7500, heapUsedBytes: 2547 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 },
      budget,
    )
  }
  assert(d.stage === 4, '真の逼迫では段階4を維持（保護維持）')
}
{
  // 危険域（ハード上限近傍）は持続判定なしで即劣化する
  const budget = adaptiveBudgetFor({
    level: 'mid', deviceMemoryGb: 8, heapLimitBytes: 4192 * MB, platform: 'desktop-browser',
  })
  const c = new MemoryPressureController()
  const d = c.update(
    { atMs: 0, heapUsedBytes: 3750 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 },
    budget,
  )
  assert(d.danger && d.action === 'degrade' && d.stage >= 3, `危険域は即劣化 (段階${d.stage})`)
}
{
  // ソフト予算超過だけでも解放アクションが出る（registry無しでも）
  const budget = adaptiveBudgetFor({
    level: 'high', deviceMemoryGb: 8, heapLimitBytes: 4192 * MB, platform: 'desktop-browser',
  })
  const c = new MemoryPressureController()
  const d = c.update(
    { atMs: 0, heapUsedBytes: 3500 * MB, heapLimitBytes: 4192 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 },
    budget,
  )
  assert(d.action === 'reclaim' && d.stage === 0, 'ソフト超過は解放のみで画質維持')
}

{
  // 単発100msスパイク（GPU計測なし）では下げない（旧: 即0.85）
  const d = new DynamicResolution()
  d.update(100, QUALITY.high, 1, null)
  for (let i = 0; i < 60; i++) d.update(16.7, QUALITY.high, 1, null)
  assert(d.scale === 1, `単発スパイクで下げない (${d.scale})`)
}
{
  // 50Hz（フレーム20ms張り付き）でもGPU余力があれば0.6→1.0へ回復する
  const d = new DynamicResolution()
  d.scale = 0.6
  for (let i = 0; i < 60 * 30; i++) d.update(20, QUALITY.high, 1, 4.8)
  assert(d.scale >= 0.99, `50Hzでも回復する (${d.scale})`)
}
{
  // freezeLower中はGPU律速でも下げない（anti-windup）
  const d = new DynamicResolution()
  for (let i = 0; i < 60 * 10; i++) d.update(33, QUALITY.high, 1, 30, { freezeLower: true })
  assert(d.scale === 1, `凍結中は下げない (${d.scale})`)
  for (let i = 0; i < 60 * 10; i++) d.update(33, QUALITY.high, 1, 30)
  assert(d.scale < 1, `凍結解除後は下げる (${d.scale})`)
}
{
  // CPU/GC律速（GPU余力あり）では下げない
  const d = new DynamicResolution()
  for (let i = 0; i < 60 * 10; i++) d.update(33, QUALITY.high, 1, 4.8)
  assert(d.scale === 1, `CPU律速では下げない (${d.scale})`)
}

{
  // 地点タイル配置が1マクロタスクを占有しない（4msごとに譲る）
  const tiles = Array.from({ length: 9 }, (_, i) => `${i % 3}_${Math.floor(i / 3)}`)
  const origFetch = globalThis.fetch
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/manifest.json')) {
      return Response.json({
        version: 2, tileSize: 1000, key: 'r3-yield', total: tiles.length,
        tiles: Object.fromEntries(tiles.map((k) => [k, 1])),
      })
    }
    return Response.json({ items: [1] })
  }
  try {
    const src = PointTileSource.for('data/r3-yield/items.json')
    let placed = 0
    let placedWhenTimerFired = -1
    const resident = new PointTileResident(src, () => {
      placed++
      const t0 = performance.now()
      while (performance.now() - t0 < 2) { /* 同期配置の模擬 */ }
    }, () => {})
    resident.update(1500, 1500, 1600, 3000)
    setTimeout(() => { placedWhenTimerFired = placed }, 0)
    const t0 = Date.now()
    while (resident.pendingWork > 0 && Date.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert(placed === tiles.length, `全タイル配置される (${placed})`)
    assert(placedWhenTimerFired >= 0 && placedWhenTimerFired < tiles.length,
      `配置途中でマクロタスクへ譲る (timer発火時 ${placedWhenTimerFired}/${tiles.length})`)
  } finally {
    globalThis.fetch = origFetch
  }
}

console.log(`\n全て合格（${passed}件・合成条件）`)
