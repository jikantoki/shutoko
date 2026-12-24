/**
 * 共通フレーム予算（R4 Opus5）の検証。待ち行列・割り当て・フレーム外の計測・転送の先送り。
 * 使い方: node tools/test-r4-frame-budget.ts
 */
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { OffFrameMeter, STARVE_MS, UploadBudgetQueue, uploadFrameBudget } from '../apps/client/src/game/performance/uploadBudget.ts'
import { GpuUploader, UploadGate, UPLOAD_STEP_BYTES, nextUploadBytes } from '../apps/client/src/game/performance/gpuUpload.ts'
import { deferTiles } from '../apps/client/src/game/performance/deferTiles.ts'
import { ResourceLedger } from '../apps/client/src/game/memory/ledger.ts'

const MB = 1024 * 1024
const idle = { baseMs: 5, usedMs: 0, offFrameMs: 0, frameMs: 10, oldestWaitMs: 0, urgent: false, loading: false }

// ---- 重い先頭（分割あり）＋小さい後続: 1フレームが予算の近くで収まり、後続も待たされすぎない ----
{
  const q = new UploadBudgetQueue()
  let clock = 0
  const now = () => clock
  let left = 200 // 2ms × 200回 = 400ms。分割しなければ1フレームで400ms
  q.enqueue({ kind: '重い', priority: 0, bytes: 0, run: () => { clock += 2; return --left <= 0 } }, 0)
  const doneAt: number[] = []
  for (let i = 0; i < 5; i++) q.enqueue({ kind: '軽い', priority: 1000 + i, bytes: 10, run: () => { clock += 0.2; doneAt.push(clock) } }, 0)
  let worst = 0
  let frames = 0
  while (q.size && frames < 5000) {
    const r = q.drain(4, 0, now)
    worst = Math.max(worst, r.elapsedMs)
    clock += 16.7
    frames++
  }
  assert.equal(left, 0)
  assert.ok(worst <= 6.3, `1フレームの最大 ${worst}ms`)
  assert.ok(doneAt.length === 5 && doneAt[0] < STARVE_MS + 100, `後続の最初の完了 ${doneAt[0]}ms（重い先頭が終わる前）`)
  console.log(`OK: 重い先頭400ms＋小さい後続5件 → 1フレーム最大${worst.toFixed(1)}ms、後続の最初の完了${Math.round(doneAt[0])}ms、全${frames}フレーム`)
}

// ---- 予算0でも1回は進む。バイト上限で区切り、上限より大きい1件も止まらない ----
{
  const q = new UploadBudgetQueue()
  const ran: string[] = []
  q.enqueue({ priority: 1, bytes: 50 * MB, run: () => { ran.push('大') } }, 0)
  q.enqueue({ priority: 2, bytes: MB, run: () => { ran.push('小') } }, 0)
  assert.equal(q.drain(0, 4 * MB, () => 0).ran, 1)
  assert.deepEqual(ran, ['大'])
  q.drain(0, 4 * MB, () => 0)
  assert.deepEqual(ran, ['大', '小'])
  assert.equal(q.size, 0)
  console.log('OK: 予算0でも進む・上限を超える1件も通る')
}

// ---- 世代: ジャンプで要らなくなった分だけ取り消し、後始末は1回だけ ----
{
  const q = new UploadBudgetQueue()
  let center = 0
  let cancelled = 0
  const ran: number[] = []
  for (const at of [0, 100, 9000]) {
    q.enqueue({ priority: at, bytes: 0, relevant: () => Math.abs(at - center) < 1000, cancel: () => { cancelled++ }, run: () => { ran.push(at) } }, 0)
  }
  center = 9000
  assert.equal(q.advanceGeneration(), 2)
  assert.equal(q.advanceGeneration(), 0, '同じ世代で2度取り消さない')
  // 連続ジャンプ: 着く前にまた移る
  center = 50000
  assert.equal(q.advanceGeneration(), 1)
  assert.equal(cancelled, 3)
  q.drain(100, 0, () => 0)
  assert.deepEqual(ran, [], '取り消した作業は実行しない')
  q.enqueue({ priority: 0, bytes: 0, cancel: () => { cancelled++ }, run: () => {} }, 0)
  q.clear()
  assert.equal(cancelled, 4, 'clear でも後始末する')
  assert.equal(q.stats().cancelled, 4)
  console.log('OK: 世代キャンセル・解放')
}

// ---- 1件の失敗で残りを止めない。実行中に自分・他人を取り消しても壊れない ----
{
  const warn = console.warn
  console.warn = () => {}
  const q = new UploadBudgetQueue()
  let cleaned = 0
  const ran: string[] = []
  q.enqueue({ priority: 0, bytes: 0, run: () => { throw new Error('x') }, cancel: () => { cleaned++ } }, 0)
  const other = { priority: 2, bytes: 0, run: () => { ran.push('other') } }
  const self = { priority: 1, bytes: 0, run: (): boolean => { q.cancel(other); q.cancel(self); return false } }
  q.enqueue(self, 0)
  q.enqueue(other, 0)
  q.enqueue({ priority: 3, bytes: 0, run: () => { ran.push('last') } }, 0)
  q.drain(100, 0, () => 0)
  console.warn = warn
  assert.equal(cleaned, 1)
  assert.deepEqual(ran, ['last'])
  assert.equal(q.stats().failed, 1)
  console.log('OK: 失敗の隔離・実行中の取り消し')
}

// ---- 優先度の付け直しと、待ち時間による繰り上げ ----
{
  const q = new UploadBudgetQueue()
  const ran: string[] = []
  const far = { priority: 800, bytes: 0, run: () => { ran.push('far') } }
  q.enqueue(far, 0)
  q.enqueue({ priority: 100, bytes: 0, run: () => { ran.push('near') } }, 0)
  q.reprioritize(far, 10)
  q.drain(100, 0, () => 0)
  assert.deepEqual(ran, ['far', 'near'])
  ran.length = 0
  q.enqueue({ priority: 600, bytes: 0, run: () => { ran.push('old') } }, 0)
  q.enqueue({ priority: 0, bytes: 0, run: () => { ran.push('new') } }, 13000)
  q.drain(100, 0, () => 0)
  assert.deepEqual(ran, ['old', 'new'], '13秒待てば600m分より繰り上がる')
  console.log('OK: 優先度の付け直し・待ち時間の繰り上げ')
}

// ---- 割り当て: ふだんは残り時間だけ。滞留・足元・遅い端末では割合で増やし、上限を持つ ----
{
  assert.equal(uploadFrameBudget(idle).ms, 5)
  assert.equal(uploadFrameBudget({ ...idle, usedMs: 2, offFrameMs: 1 }).ms, 2, 'ほかの読み込みとフレーム外の分を引く')
  assert.equal(uploadFrameBudget({ ...idle, usedMs: 50 }).ms, 1, '使い切られても1msは進める')
  assert.ok(uploadFrameBudget({ ...idle, frameMs: 16, urgent: true }).ms <= 5)
  assert.equal(uploadFrameBudget({ ...idle, baseMs: 1.5, frameMs: 100, urgent: true }).ms, 30)
  assert.equal(uploadFrameBudget({ ...idle, baseMs: 1.5, frameMs: 5000, urgent: true }).ms, 60, '上限')
  assert.ok(uploadFrameBudget({ ...idle, baseMs: 1.5, frameMs: 100, oldestWaitMs: 5000 }).ms === 8)
  assert.equal(uploadFrameBudget({ ...idle, baseMs: 1.5, frameMs: 100, stale: true }).ms, 15)
  assert.ok(uploadFrameBudget({ ...idle, frameMs: 40 }).bytes < uploadFrameBudget(idle).bytes, '重いときは転送量も減らす')
  // 遅い端末（100ms/フレーム、300msの路面1枚）: 固定1.5msだと200フレーム=20秒、割合なら短くなる
  const frames = (budget: number) => Math.ceil(300 / budget)
  assert.ok(frames(uploadFrameBudget({ ...idle, baseMs: 1.5, frameMs: 100, urgent: true }).ms) * 0.1 <= 2.5)
  console.log('OK: フレームへの割り当て')
}

// ---- フレーム外の計測: ループ中・入れ子は二重に数えない ----
{
  const m = new OffFrameMeter()
  const spin = (ms: number) => { const t = performance.now(); while (performance.now() - t < ms) { /* 計測用 */ } }
  m.run('建物', () => { spin(3); m.run('標識', () => spin(3)) })
  m.inFrame = true
  m.run('建物', () => spin(20))
  const r = m.take()
  assert.ok(r.ms >= 5.9 && r.ms < 15, `${r.ms}ms`)
  assert.match(r.detail, /^建物/)
  assert.equal(m.take().ms, 0)
  console.log('OK: フレーム外の計測')
}

// ---- 転送の先送り ----
/** three.js と同じ規則（初めて見た属性だけ送る）で数える描画器 */
function fakeRenderer() {
  const buffers = new Map<object, string>()
  const calls: number[] = []
  let target: unknown = 'main'
  return {
    buffers, calls,
    getRenderTarget: () => target as never,
    setRenderTarget: (t: unknown) => { target = t },
    render(scene: THREE.Object3D) {
      assert.notEqual(target, 'main', '画面には描かない')
      let bytes = 0
      const send = (a: THREE.BufferAttribute, type: string) => {
        if (buffers.has(a)) { assert.equal(buffers.get(a), type, '頂点とインデックスを取り違えない'); return }
        buffers.set(a, type)
        bytes += a.array.byteLength
        a.onUploadCallback()
      }
      for (const m of scene.children as THREE.Mesh[]) {
        assert.equal(m.geometry.drawRange.count, 0, '何も描かない')
        for (const a of Object.values(m.geometry.attributes)) send(a as THREE.BufferAttribute, 'array')
        if (m.geometry.index) send(m.geometry.index, 'index')
        m.geometry.addEventListener('dispose', (e) => {
          // 入れ物の破棄で、送った本物のバッファを道連れにしない
          const g = e.target as THREE.BufferGeometry
          assert.equal(Object.keys(g.attributes).length, 0)
          assert.equal(g.index, null)
        })
      }
      calls.push(bytes)
    },
  }
}
const bigMesh = (vertices: number) => {
  const g = new THREE.BufferGeometry()
  for (const n of ['position', 'normal']) g.setAttribute(n, new THREE.BufferAttribute(new Float32Array(vertices * 3), 3))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(vertices), 1))
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10)
  for (const a of [...Object.values(g.attributes), g.index!]) (a as THREE.BufferAttribute).onUpload(function (this: THREE.BufferAttribute) { (this as unknown as { array: unknown }).array = null })
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial())
}
{
  const r = fakeRenderer()
  const up = new GpuUploader(r as never)
  const mesh = bigMesh(60000) // 720KB ×2 ＋ 240KB
  const units = up.collect(mesh)
  assert.equal(units.length, 3)
  assert.equal(nextUploadBytes(units), 720000)
  while (units.length) up.upload(units)
  assert.equal(up.uploadedBytes, 1680000)
  assert.ok(Math.max(...r.calls) <= UPLOAD_STEP_BYTES)
  assert.equal(r.getRenderTarget(), 'main', '描画先を戻す')
  assert.equal(up.collect(mesh).length, 0, '2度送らない')
  assert.equal(Object.keys(mesh.geometry.attributes).length, 2, '元の形状は変えない')
  const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, 100)
  inst.setColorAt(0, new THREE.Color())
  assert.equal(up.collect(inst).length, 2, '共有形状は数えず、行列と色だけ')
  console.log('OK: 転送の分割（属性単位・重複なし・元の形状を壊さない）')
}
{
  const r = fakeRenderer()
  const q = new UploadBudgetQueue()
  const ledger = new ResourceLedger()
  const gate = new UploadGate(new GpuUploader(r as never), q, ledger)
  const root = new THREE.Group()
  gate.watch(root, '建物の転送', () => ({ x: 0, z: 0 }))
  const camera = new THREE.PerspectiveCamera()
  const near = bigMesh(60000)
  const far = bigMesh(60000)
  far.position.x = 900
  root.add(far, near)
  assert.equal(gate.heldCount, 2)
  assert.ok(!near.layers.test(camera.layers) && near.visible, 'visible は触らず、レイヤーで外す')
  // 2枚が同じフレームに来ても、1フレームの転送は予算以下
  let frames = 0
  let worst = 0
  let firstShown: string | null = null
  while (q.size) {
    r.calls.length = 0
    q.drain(100, MB, () => 0)
    worst = Math.max(worst, r.calls.reduce((a, b) => a + b, 0))
    if (!firstShown && (near.layers.test(camera.layers) || far.layers.test(camera.layers))) firstShown = near.layers.test(camera.layers) ? 'near' : 'far'
    frames++
  }
  assert.equal(firstShown, 'near', '近い方から出る')
  assert.ok(worst <= MB, `1フレーム ${worst}バイト`)
  assert.ok(far.layers.test(camera.layers))
  assert.equal(ledger.snapshot(0).gpuEstimatedBytes, 3360000)
  root.remove(far)
  assert.equal(ledger.snapshot(0).gpuEstimatedBytes, 1680000, '外したら台帳からも消える')
  const gone = bigMesh(10)
  root.add(gone)
  root.remove(gone)
  assert.equal(q.size, 0, '出る前に外れた分は取り消す')
  assert.ok(gone.layers.test(camera.layers))
  const kept = bigMesh(10)
  root.add(kept)
  gate.dispose()
  assert.ok(kept.layers.test(camera.layers) && q.size === 0, '破棄で隠れたままにしない')
  root.add(bigMesh(10))
  assert.equal(q.size, 0, '破棄後は見張らない')
  console.log(`OK: 描く前の転送（2枚3.4MB → ${frames}フレーム、1フレーム最大${(worst / MB).toFixed(2)}MB）`)
}
{
  const warn = console.warn
  console.warn = () => {}
  const q = new UploadBudgetQueue()
  const gate = new UploadGate(new GpuUploader({ getRenderTarget: () => null, setRenderTarget: () => {}, render: () => { throw new Error('失敗') } } as never), q)
  const root = new THREE.Group()
  gate.watch(root, 'x', () => ({ x: 0, z: 0 }))
  const m = bigMesh(10)
  root.add(m)
  q.drain(1, 0, () => 0)
  console.warn = warn
  assert.ok(m.layers.test(new THREE.PerspectiveCamera().layers), '転送に失敗しても見えないままにしない')
  console.log('OK: 転送失敗時は従来どおり描く')
}
// ---- タイルの先送り: 重複させず、捨てられた分は作らず、失敗は次の更新でやり直せる ----
{
  const warn = console.warn
  console.warn = () => {}
  const q = new UploadBudgetQueue()
  type T = { d: number; built: boolean; bad?: boolean }
  let tiles: T[] = [5, 1, 3].map((d) => ({ d, built: false }))
  const order: number[] = []
  let discarded = 0
  const request = deferTiles<T>({
    queue: q, kind: '店', alive: (t) => !t.built && tiles.includes(t), distance: (t) => t.d, discard: () => { discarded++ },
    build: (t) => { if (t.bad) { t.bad = false; throw new Error('x') } order.push(t.d); t.built = true },
  })
  const update = () => { for (const t of tiles) if (!t.built) request(t) }
  update(); update()
  assert.equal(q.size, 3, '2度頼んでも1件')
  tiles[0].bad = true
  tiles = tiles.filter((t) => t.d !== 3)
  assert.equal(q.advanceGeneration(), 1, '捨てられたタイルは作らない')
  let frames = 0
  while (q.size) { q.drain(0, 0, () => 0); frames++ }
  assert.equal(frames, 2, '1フレーム1枚')
  assert.deepEqual(order, [1])
  assert.equal(discarded, 1)
  update()
  q.drain(0, 0, () => 0)
  assert.deepEqual(order, [1, 5], '失敗した分は次の更新で作れる')
  console.warn = warn
  console.log('OK: タイルの先送り')
}
// ---- 看板の絵: 1回で描く量を区切り、描けた絵は持ち越し、貸し借りの数は元どおりになる ----
{
  const q = new UploadBudgetQueue()
  const refs = new Map<string, number>()
  let draws = 0
  const layers = {
    index: refs,
    acquire(key: string, make: () => void) { if (!refs.has(key)) { make(); refs.set(key, 0) } refs.set(key, refs.get(key)! + 1); return {} },
    release(key: string) { const n = refs.get(key)! - 1; if (n) refs.set(key, n); else refs.delete(key) },
  }
  const original = layers.acquire
  const spin = () => { draws++; const t = performance.now(); while (performance.now() - t < 2) { /* 絵を描く時間 */ } }
  const tile = { built: false, keys: [] as string[] }
  const dispose = (t: typeof tile) => { for (const k of t.keys) layers.release(k); t.keys = []; t.built = false }
  const request = deferTiles<typeof tile>({
    queue: q, kind: '店', layers: [layers as never], alive: (t) => !t.built, distance: () => 0, discard: dispose,
    build: (t) => { for (let i = 0; i < 10; i++) { layers.acquire(`k${i % 8}`, spin); t.keys.push(`k${i % 8}`) } t.built = true },
  })
  request(tile)
  let frames = 0
  while (q.size && frames < 50) { q.drain(0, 0); frames++ }
  assert.ok(tile.built && frames >= 4, `${frames}フレームに分かれる`)
  assert.equal(draws, 8, '同じ絵を描き直さない')
  assert.equal([...refs.values()].reduce((a, b) => a + b, 0), 10, '借りた数はタイルの分だけ')
  assert.equal(layers.acquire, original, '差し替えを戻す')
  dispose(tile)
  assert.equal(refs.size, 0)
  request(tile)
  q.drain(0, 0)
  assert.ok(refs.size > 0)
  q.clear()
  assert.equal(refs.size, 0, '途中で取り消したら、借りた絵を返す')
  console.log(`OK: 看板の絵の分割（8枚 → ${frames}フレーム）`)
}
console.log('全て合格')
