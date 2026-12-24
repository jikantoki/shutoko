/**
 * R2 Muse 13 メモリ管理機構の合成検証。
 * すべて合成条件であり実機測定ではない（docs/r2-muse-memory.md 参照）。
 * 使い方: node tools/test-r2-memory-adaptive.ts
 */
import {
  MB,
  BufferPool,
  BoundedCache,
  GcStutterAnalyzer,
  LeakDetector,
  MemoryPressureController,
  ReclaimRegistry,
  ResourceLedger,
  adaptiveBudgetFor,
  effectiveHeapBudgetBytes,
  hardHeapBytes,
  measureUserAgentMemory,
  memoryBudgetFor,
  memoryPressure,
  memoryStageFor,
  platformKindFor,
  readHeap,
  renderTargetBytes,
  residualAfterRelease,
  textureBytes,
} from '../apps/client/src/game/memoryGuard.ts'

let passed = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  passed++
  console.log(`OK: ${msg}`)
}
const gb = (n: number) => n * 1024 * MB
const sample = (heapMb: number | null, limitMb: number | null = null, geometries = 0, textures = 0) => ({
  heapUsedBytes: heapMb === null ? null : heapMb * MB,
  heapLimitBytes: limitMb === null ? null : limitMb * MB,
  geometries,
  textures,
})

// ---- 1. 78%一律制約の解消（旧方式との比較・合成） ----
{
  // 上限2GB級・高画質・使用1.7GB: 旧=1700/(2048*0.78)=1.06→段階1、新=段階0
  const oldP = 1700 / (2048 * 0.78)
  const newP = memoryPressure(sample(1700, 2048), memoryBudgetFor('high', 8))
  assert(memoryStageFor(oldP) === 1 && memoryStageFor(newP) === 0, `上限2GB高画質1.7GB: 旧段階1→新段階0 (新逼迫度${newP.toFixed(2)})`)
  // 上限8GB級・高画質・使用4GB: 旧=4000/3400=1.18→段階1、新=実効予算引上げで段階0
  const newP2 = memoryPressure(sample(4000, 8192), memoryBudgetFor('high', 8))
  assert(memoryStageFor(4000 / 3400) === 1 && memoryStageFor(newP2) === 0, `上限8GB高画質4GB: 旧段階1→新段階0 (新逼迫度${newP2.toFixed(2)})`)
  // 小さい上限では守る: 上限700MB・使用600MBは劣化
  assert(memoryStageFor(memoryPressure(sample(600, 700), memoryBudgetFor('low', null))) >= 1, '上限700MB使用600MBは従来どおり劣化（保護維持）')
  // deviceMemory小さい端末では引き上げない
  const small = effectiveHeapBudgetBytes({ level: 'high', softHeapBytes: 3400 * MB, heapLimitBytes: gb(8), deviceMemoryGb: 4 })
  assert(small === 3400 * MB, '端末4GBでは実効予算を引き上げない')
  console.log(`  ハード上限: 700MB→${Math.round((hardHeapBytes(700 * MB) ?? 0) / MB)}MB / 2GB→${Math.round((hardHeapBytes(gb(2)) ?? 0) / MB)}MB / 4GB→${Math.round((hardHeapBytes(gb(4)) ?? 0) / MB)}MB / 8GB→${Math.round((hardHeapBytes(gb(8)) ?? 0) / MB)}MB`)
}

// ---- 2. RAM相当条件 2/4/8/16/32/64GB（合成: ヒープ上限を仮定） ----
// deviceMemoryは8で頭打ち、ヒープ上限はブラウザ依存。ここでは
// 「上限がRAMに比例して大きい環境」を仮定した合成であり実測ではない。
for (const ramGb of [2, 4, 8, 16, 32, 64]) {
  const heapLimit = gb(Math.min(ramGb / 2, 16)) // 合成仮定
  const devMem = Math.min(ramGb, 8)
  const b = adaptiveBudgetFor({ level: 'high', deviceMemoryGb: devMem, heapLimitBytes: heapLimit, platform: 'desktop-browser' })
  console.log(`  RAM${ramGb}GB相当(合成): ソフト${Math.round(b.softHeapBytes / MB)}MB 実効${Math.round(b.heapBytes / MB)}MB ハード${Math.round((b.hardHeapBytes ?? 0) / MB)}MB GPU推定予算${Math.round(b.gpuBytes / MB)}MB`)
  assert(b.heapBytes <= (b.hardHeapBytes ?? Infinity), `RAM${ramGb}GB相当: 実効予算がハード上限以下`)
  assert(b.heapBytes >= Math.min(b.softHeapBytes, b.hardHeapBytes ?? Infinity), `RAM${ramGb}GB相当: 実効予算が下限以上`)
}

// ---- 3. APIが情報を返さない環境 / 小ヒープ ----
{
  assert(readHeap({}).kind === 'unavailable', 'performance.memory無しはunavailable')
  const b = adaptiveBudgetFor({ level: 'mid', deviceMemoryGb: null, heapLimitBytes: null, platform: 'ios-safari' })
  assert(b.softHeapBytes < 1600 * MB, `上限不明+iOSは保守側予算 (${Math.round(b.softHeapBytes / MB)}MB)`)
  const m = await measureUserAgentMemory({})
  assert(m.total.kind === 'unavailable' && m.total.bytes === null, 'measureUserAgentSpecificMemory非対応はunavailable（0と混同しない）')
  const m2 = await measureUserAgentMemory({
    measureUserAgentSpecificMemory: async () => ({ bytes: 123 * MB, breakdown: [{ bytes: 100 * MB, types: ['JavaScript'] }] }),
  })
  assert(m2.total.bytes === 123 * MB && m2.total.kind === 'estimated', 'measureUserAgentSpecificMemory対応時はestimated総量（加算禁止）')
}

// ---- 4. プラットフォーム判定 ----
assert(platformKindFor('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605') === 'ios-safari', 'iPhone判定')
assert(platformKindFor('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit Chrome/120 Mobile') === 'android-chrome', 'Android Chrome判定')
assert(platformKindFor('Mozilla/5.0 (Linux; Android 13; SM-X710; wv) AppleWebKit Chrome/120') === 'android-webview', 'Android WebView判定')
assert(platformKindFor('Mozilla/5.0 Electron/45.0 Chrome/140') === 'electron', 'Electron判定')
assert(platformKindFor('Mozilla/5.0 (Windows NT 10.0) Chrome/140') === 'desktop-browser', 'PCブラウザ判定')

// ---- 5. 台帳（バイト量推定・Worker別・ピーク・冪等dispose） ----
{
  const ledger = new ResourceLedger()
  const d1 = ledger.register({ kind: 'texture', bytes: textureBytes(1024, 1024), label: 'bldg' })
  ledger.register({ kind: 'renderTarget', bytes: renderTargetBytes(1920, 1080, { samples: 4 }), label: 'main' })
  ledger.register({ kind: 'worker', bytes: 200 * MB, label: 'tile', owner: 'tile-worker' })
  ledger.register({ kind: 'worker', bytes: 50 * MB, label: 'net', owner: 'net-worker' })
  const snap = ledger.snapshot(0)
  assert(snap.gpuEstimatedBytes > 40 * MB, `GPU推定合計 ${Math.round(snap.gpuEstimatedBytes / MB)}MB（個数でなくバイト量）`)
  assert(snap.workers[0].owner === 'tile-worker', 'Worker別推定（大きい順）')
  assert(snap.byKind.canvas.kind === 'unavailable', '未登録種別はunavailable')
  d1()
  d1() // 冪等
  assert(ledger.snapshot(0).counts.texture === 0, 'dispose冪等・二重解放で負にならない')
  assert(snap.peakGpuBytes >= snap.gpuEstimatedBytes, 'ピーク記録')
}

// ---- 6. reclaimer（優先順・例外隔離・時間予算・冪等） ----
{
  const reg = new ReclaimRegistry()
  const order: string[] = []
  reg.register({ id: 'cache', category: 'cache', reclaim: () => { order.push('cache'); return 100 * MB } })
  reg.register({ id: 'expired', category: 'expired', reclaim: () => { order.push('expired'); return 50 * MB } })
  reg.register({ id: 'broken', category: 'regenerable', reclaim: () => { throw new Error('x') } })
  const r = reg.requestReclaim({ targetBytes: 120 * MB, level: 1 })
  assert(order[0] === 'expired', '安いもの（期限切れ）から解放')
  assert(r.failed.includes('broken') && r.freedBytes === 150 * MB, '例外隔離して継続')
}

// ---- 7. 圧迫コントローラ: 一時ピークでは劣化しない ----
{
  const budget = adaptiveBudgetFor({ level: 'high', deviceMemoryGb: 8, heapLimitBytes: gb(4), platform: 'desktop-browser' })
  const c = new MemoryPressureController()
  const mk = (t: number, heapMb: number) => ({ atMs: t, heapUsedBytes: heapMb * MB, heapLimitBytes: gb(4), gpuEstimatedBytes: null, geometries: 0, textures: 0 })
  // 実効予算超過が1回だけ（GC前ピーク想定）→ 段階0のまま
  let d = c.update(mk(0, 3550), budget)
  assert(d.stage === 0, '一時ピーク1回では劣化しない')
  d = c.update(mk(7500, 2400), budget)
  assert(d.stage === 0 && d.action !== 'degrade', 'ピーク解消後は通常')
  // 持続的超過（3連続）→ 劣化
  c.update(mk(15000, 3550), budget)
  c.update(mk(22500, 3560), budget)
  d = c.update(mk(30000, 3570), budget)
  assert(d.stage >= 1 && d.action === 'degrade', '持続的圧迫で段階劣化')
  // 回復: 圧迫が段階閾値を下回って持続＋クールダウン経過で復帰
  // （R3: 回復は2サンプル・15秒クールダウンで速くなったため途中で復帰する）
  let recovered = false
  for (let i = 0; i < 4; i++) {
    d = c.update(mk(100000 + i * 7500, 1800), budget)
    if (d.action === 'recover') recovered = true
  }
  assert(recovered && d.stage === 0, '回復持続＋クールダウンで復帰（単調増加の解消）')
}

// ---- 8. 危険域は即時劣化 / GPUのみ逼迫 ----
{
  const budget = adaptiveBudgetFor({ level: 'low', deviceMemoryGb: 2, heapLimitBytes: 700 * MB, platform: 'android-webview' })
  const c = new MemoryPressureController()
  const d = c.update({ atMs: 0, heapUsedBytes: 560 * MB, heapLimitBytes: 700 * MB, gpuEstimatedBytes: null, geometries: 0, textures: 0 }, budget)
  assert(d.danger && d.stage >= 1, 'ハード上限近傍は持続判定を待たず即劣化')
  const budget2 = adaptiveBudgetFor({ level: 'mid', deviceMemoryGb: 8, heapLimitBytes: gb(4), platform: 'desktop-browser' })
  const c2 = new MemoryPressureController()
  let d2 = c2.update({ atMs: 0, heapUsedBytes: 500 * MB, heapLimitBytes: gb(4), gpuEstimatedBytes: 1300 * MB, geometries: 0, textures: 0 }, budget2)
  assert(d2.cpuPressure < 1 && d2.gpuPressure > 1, 'GPUのみ逼迫を個別検出')
  c2.update({ atMs: 7500, heapUsedBytes: 500 * MB, heapLimitBytes: gb(4), gpuEstimatedBytes: 1300 * MB, geometries: 0, textures: 0 }, budget2)
  d2 = c2.update({ atMs: 15000, heapUsedBytes: 500 * MB, heapLimitBytes: gb(4), gpuEstimatedBytes: 1300 * MB, geometries: 0, textures: 0 }, budget2)
  assert(d2.stage >= 1, 'GPU逼迫の持続でも劣化（CPU/GPU個別予算）')
}

// ---- 9. 継続リーク検出と予測 / 長時間走行シミュレーション ----
{
  const budget = adaptiveBudgetFor({ level: 'mid', deviceMemoryGb: 8, heapLimitBytes: gb(2), platform: 'desktop-browser' })
  const c = new MemoryPressureController()
  let warned = false
  let last = null as ReturnType<MemoryPressureController['update']> | null
  // 2時間走行を7.5秒間隔で圧縮シミュレーション: 800MBから2MB/分で増加（リーク想定）
  for (let i = 0; i < 960; i++) {
    const heapMb = 800 + i * 0.25
    last = c.update({ atMs: i * 7500, heapUsedBytes: heapMb * MB, heapLimitBytes: gb(2), gpuEstimatedBytes: null, geometries: 0, textures: 0 }, budget)
    if (last.action === 'warn-leak') warned = true
  }
  console.log(`  長時間走行シミュレーション(合成): 最終段階${last?.stage} 増加率${((last?.growthBytesPerSec ?? 0) / MB).toFixed(3)}MB/秒 ハード到達予測${last?.secondsToHardLimit === null ? '不明' : `${Math.round(last?.secondsToHardLimit ?? 0)}秒`}`)
  assert(last !== null && last.growthBytesPerSec !== null && last.growthBytesPerSec > 0, '増加率を回帰推定')
  // 増加が止まれば段階が際限なく上がらない（安定走行）
  const c2 = new MemoryPressureController()
  let stable = null as ReturnType<MemoryPressureController['update']> | null
  for (let i = 0; i < 960; i++) {
    const heapMb = 900 + Math.sin(i / 20) * 80 // GCの上下を模した安定走行
    stable = c2.update({ atMs: i * 7500, heapUsedBytes: heapMb * MB, heapLimitBytes: gb(2), gpuEstimatedBytes: null, geometries: 0, textures: 0 }, budget)
  }
  assert(stable?.stage === 0, '安定走行2時間相当で劣化なし（際限ない増加なし）')
  assert(warned, '継続リーク（2MB/分）で警告')
}

// ---- 10. 連続ジャンプのリーク差分 ----
{
  const det = new LeakDetector()
  const keep = det.track('listener', 'resize')
  for (let jump = 0; jump < 5; jump++) {
    const before = det.snapshot(`jump${jump}-before`, jump * 1000)
    const offs = [det.track('geometry', 'tile'), det.track('texture', 'tile'), det.track('timer', 'stream')]
    // ジャンプ先で作り直し、旧分を解放（正常系）
    offs.forEach((f) => f())
    const after = det.snapshot(`jump${jump}-after`, jump * 1000 + 500)
    assert(det.diff(before, after).length === 0, `連続ジャンプ${jump + 1}回目: 残存なし`)
  }
  const before = det.snapshot('leak-before', 10000)
  det.track('geometry', 'tile') // 解放漏れを模擬
  det.reportSize('map', 'tileCache', 5000)
  const after = det.snapshot('leak-after', 11000)
  const warnings = det.diff(before, after)
  assert(warnings.length >= 2, `解放漏れを検出: ${warnings.map((w) => w.key).join(', ')}`)
  keep()
  const r = residualAfterRelease({ heapBeforeBytes: 1000 * MB, heapAfterBytes: 980 * MB, expectedFreedBytes: 100 * MB })
  assert(r.residualBytes === 80 * MB, '解放後残存の推定')
}

// ---- 11. バッファプール: 確保削減（合成測定） ----
{
  const pool = new BufferPool(8 * MB)
  // タイル統合を模擬: 毎フレーム複数サイズを確保→返却 ×600フレーム
  for (let frame = 0; frame < 600; frame++) {
    const a = pool.acquireFloat32(4096)
    const b = pool.acquireUint32(2048)
    const c = pool.acquireFloat32(16384)
    a[0] = frame
    pool.release(a)
    pool.release(b)
    pool.release(c)
  }
  const s = pool.stats()
  console.log(`  プール合成測定: 確保要求${s.acquires} 実確保${s.allocations} 再利用率${(s.reuseRate * 100).toFixed(1)}% 保持${Math.round(s.retainedBytes / 1024)}KB`)
  assert(s.reuseRate > 0.99, '再利用率99%超（確保回数=GC圧を大幅削減）')
  assert(s.retainedBytes <= 8 * MB, '保持量が上限内')
  const freed = pool.trim(3)
  assert(freed > 0 && pool.stats().retainedBytes === 0, 'trimで全解放（reclaimer接続）')
  // BoundedCache: 件数・バイト・TTL上限
  const cache = new BoundedCache<string>({ maxEntries: 3, maxBytes: 300, ttlMs: 1000 })
  cache.set('a', 'A', 100, 0)
  cache.set('b', 'B', 100, 0)
  cache.set('c', 'C', 100, 0)
  cache.set('d', 'D', 100, 0)
  assert(cache.stats().entries === 3 && cache.get('a', 0) === undefined, 'BoundedCacheは古い順に捨てる（際限ない増加防止）')
  assert(cache.get('d', 2000) === undefined, 'BoundedCache TTL期限切れ')
}

// ---- 12. GC疑い分析 ----
{
  const gc = new GcStutterAnalyzer()
  for (let i = 0; i < 600; i++) {
    const isGc = i % 60 === 59
    gc.push({ atMs: i * 16.7, frameMs: isGc ? 55 : 16.7, heapUsedBytes: (1000 + (i % 60) * 2 - (isGc ? 120 : 0)) * MB })
  }
  const a = gc.analyze()
  console.log(`  GC疑い分析(合成): ${a.suspectedGcFrames}回 合計${a.suspectedGcMs}ms p95=${a.frameP95Ms}ms`)
  assert(a.suspectedGcFrames > 0, 'フレーム跳ね＋ヒープ急落をGC疑いとして検出（推定）')
}

console.log(`\n全て合格（${passed}件・合成条件）`)
