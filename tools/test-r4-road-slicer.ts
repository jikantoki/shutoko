/**
 * 路面タイルの分割生成（performance/roadTileSlicer.ts）の検証。実際の道路データを使う。
 * 分割しても元の buildTile と同じ形状になること、作り直し中に路面が消えないこと、
 * ジャンプの取り消し・保護・破棄を確かめ、1フレームの停止時間を前後で比べる。
 *
 * 使い方: node --experimental-transform-types tools/test-r4-road-slicer.ts [--bench]
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as THREE from 'three'

// Node には canvas が無い。絵は比べないので、描いても何も起きない物で代える
const ctx: unknown = new Proxy(function () {} as object, {
  get: (_t, k) => (k === 'getImageData' || k === 'createImageData'
    ? (...a: number[]) => { const [w, h] = a.length > 2 ? [a[2], a[3]] : a; return { data: new Uint8ClampedArray(Math.max(4, w * h * 4)), width: w, height: h } }
    : k === 'measureText' ? () => ({ width: 10 }) : k === Symbol.toPrimitive ? () => 0 : ctx),
  set: () => true,
  apply: () => ctx,
})
const canvas = () => ({ width: 1, height: 1, style: {}, getContext: () => ctx, addEventListener() {} })
Object.assign(globalThis, { document: { createElement: canvas, createElementNS: canvas }, OffscreenCanvas: class { width = 1; height = 1; getContext() { return ctx } } })

const { loadPartialNetwork } = await import('./qa/r3/network.mjs')
const { RoadBuilder } = await import('../apps/client/src/game/world/RoadBuilder.ts')
const { RoadTileSlicer } = await import('../apps/client/src/game/performance/roadTileSlicer.ts')
const { UploadBudgetQueue } = await import('../apps/client/src/game/performance/uploadBudget.ts')
type Builder = InstanceType<typeof RoadBuilder>

const PLACES = [
  { name: '東京駅', x: 0, z: 0 },
  { name: '渋谷', x: -5540, z: 2290 },
  { name: '世田谷', x: -9800, z: 4000 },
]
const RADIUS = 1500
const log = console.log
const nets = PLACES.map((p) => loadPartialNetwork([{ x: p.x, z: p.z, radius: 3200 }]))

/** タイルの中身の指紋。並び順は描画結果に関わらない（順番は renderOrder で決まる）ので揃える */
function fingerprint(roads: Builder): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const t of roads.tiles) {
    out.set(t.key, t.group.children.map((c) => {
      const m = c as THREE.InstancedMesh
      const h = createHash('sha1')
      const put = (a?: { array: ArrayBufferView } | null) => { if (a) h.update(new Uint8Array(a.array.buffer, a.array.byteOffset, a.array.byteLength)) }
      for (const [k, a] of Object.entries(m.geometry.attributes).sort()) { h.update(k); put(a as never) }
      put(m.geometry.index)
      put(m.instanceMatrix)
      put(m.instanceColor)
      return `${c.name}|${m.renderOrder}|${m.castShadow}|${m.receiveShadow}|${m.geometry.userData.gpuOnly ?? false}|${h.digest('hex')}`
    }).sort())
  }
  return out
}

const make = (i: number) => new RoadBuilder(nets[i], { lightPools: true })
const sliced = (i: number) => {
  const roads = make(i)
  const queue = new UploadBudgetQueue()
  const p = PLACES[i]
  const at = { x: p.x, z: p.z }
  const slicer = new RoadTileSlicer({ roads, queue, onTile: () => roads.update(at.x, at.z, RADIUS) })
  return { roads, queue, slicer, at }
}

const rows: string[] = []
for (let i = 0; i < PLACES.length; i++) {
  const { x, z, name } = PLACES[i]
  // 道路全体の索引と路面の絵は最初の1回だけ作られる。先に済ませ、前後2回ずつ交互に比べる
  make(i)['buildTile'](`${Math.floor(x / 1000)}_${Math.floor(z / 1000)}`)
  const before: number[] = []
  const after: number[] = []
  let a = make(i)
  let b = sliced(i)
  let step = 0
  for (let run = 0; run < 2; run++) {
    a = make(i)
    for (let n = 0; n < 60; n++) {
      const t = performance.now()
      a.update(x, z, RADIUS)
      before.push(performance.now() - t)
      if (!a.pendingWork) break
    }
    b = sliced(i)
    for (let n = 0; n < 40000 && (b.queue.size || n === 0 || b.roads.pendingWork); n++) {
      const t = performance.now()
      if (n % 30 === 0) b.roads.update(x, z, RADIUS)
      b.queue.drain(4, 0)
      after.push(performance.now() - t)
    }
    step = Math.max(step, b.queue.stats().maxStepMs)
  }
  assert.equal(b.roads.pendingWork, 0)
  const fa = fingerprint(a)
  const fb = fingerprint(b.roads)
  assert.deepEqual([...fb.keys()].sort(), [...fa.keys()].sort(), `${name}: タイルの顔ぶれ`)
  for (const [key, list] of fa) assert.deepEqual(fb.get(key), list, `${name} ${key}: 形状・行列・色・名前・描画順・影が同じ`)
  // 表示・LOD も同じ状態に落ち着く
  a.update(x, z, RADIUS)
  b.roads.update(x, z, RADIUS)
  const state = (r: Builder) => r.tiles.map((t) => `${t.key}:${t.group.visible}:${t.lod}:${t.group.children.filter((c) => c.visible).length}`).sort()
  assert.deepEqual(state(b.roads), state(a), `${name}: 表示とLOD`)
  const p99 = (v: number[]) => [...v].sort((m, n) => m - n)[Math.floor((v.length - 1) * 0.99)]
  rows.push(`${name}: ${fa.size}枚 1回の最大 ${Math.max(...before).toFixed(0)}ms → ${Math.max(...after).toFixed(1)}ms、p99 ${p99(before).toFixed(0)} → ${p99(after).toFixed(1)}ms、合計 ${before.reduce((m, n) => m + n, 0).toFixed(0)} → ${after.reduce((m, n) => m + n, 0).toFixed(0)}ms（各2回の計、${after.length}フレーム）、最長の1回 ${step.toFixed(1)}ms`)
  log(`OK: ${name} 分割しても同じ路面`)
  if (i !== 0) continue

  // ---- 道路の統合で作り直す間、古い路面を出し続ける ----
  const here = '0_0'
  const drainAll = () => { for (let n = 0; b.queue.size && n < 40000; n++) b.queue.drain(20, 0) }
  const oldTile = b.roads.tiles.find((t) => t.key === here)!
  const touched = new Set([b.roads['tileEdges'].get(here)![0].id])
  b.slicer.addStreamed([], [], [], touched, 0, 0)
  assert.ok(b.roads.tiles.includes(oldTile) && oldTile.group.parent, '古い路面が残る')
  assert.ok(b.roads.pendingWork > 0, '残作業には数える')
  assert.equal(b.slicer.missingAt(x, z), false, '古い路面があれば穴ではない')
  b.roads.update(x, z, RADIUS)
  b.queue.drain(1, 0)
  assert.ok(b.roads.tiles.includes(oldTile), '作りかけの間も残る')
  assert.ok(b.slicer.busyAt(x, z), '作り直し中と分かる')
  drainAll()
  assert.ok(!b.roads.tiles.includes(oldTile) && !oldTile.group.parent, '新しい路面と入れ替わる')
  assert.equal(b.roads.tiles.filter((t) => t.key === here).length, 1, '二重に出さない')
  assert.equal(b.roads.pendingWork, 0)
  log('OK: 作り直しの間も路面が消えない')

  // ---- 統合が続いて何度も変わっても、いつかは路面が出る ----
  b.slicer.addStreamed([], [], [], touched, 0, 0)
  b.roads.update(x, z, RADIUS)
  const n0 = b.slicer.built
  let steps = 0
  while (b.slicer.built === n0 && steps++ < 5000) {
    b.queue.drain(0, 0)
    b.slicer.addStreamed([], [], [], touched, 0, 0)
  }
  assert.ok(steps < 5000, '更新が続いても作り切る')
  b.roads.update(x, z, RADIUS)
  drainAll()
  assert.equal(b.roads.pendingWork, 0)
  assert.deepEqual(fingerprint(b.roads).get(here), fa.get(here), '最後は最新の内容になる')
  log(`OK: 統合が続いても ${steps} 回で路面が出る（やり直し ${b.slicer.restarts} 回）`)

  // ---- ジャンプ: 先に作った移動先を、元の場所の更新から守る。古い仕事は取り消す ----
  const far = { x: 2500, z: 0 }
  b.slicer.protect({ ...far, radius: 800 })
  b.roads.update(far.x, far.z, 800)
  assert.ok(b.queue.size > 0 && b.slicer.missingAt(far.x, far.z))
  b.roads.setLite(true) // 低画質は保持が +300m と短く、すぐ捨てられる
  b.roads.update(x, z, 300)
  assert.equal(b.queue.advanceGeneration(), 0, '移動先の仕事は残る')
  drainAll()
  b.roads.update(x, z, 300)
  assert.ok(b.roads.tiles.some((t) => t.key === '2_0'), '移動先のタイルが残る')
  b.slicer.releaseGuardAt(x, z)
  b.roads.update(x, z, 300)
  assert.ok(b.roads.tiles.some((t) => t.key === '2_0'), '移った直後（中心がまだ元の場所）は守り続ける')
  b.slicer.releaseGuardAt(far.x + 10, far.z)
  for (let n = 0; n < 5; n++) b.roads.update(x, z, 300)
  assert.ok(!b.roads.tiles.some((t) => t.key === '2_0'), '守りを外せば従来どおり捨てる')
  b.roads.update(far.x, far.z, 800)
  assert.ok(b.queue.size > 0)
  b.queue.drain(0, 0) // 作りかけにする
  b.roads.update(x, z, 300)
  b.queue.advanceGeneration()
  assert.equal(b.slicer.missingAt(far.x, far.z), false)
  assert.equal([...b.slicer['jobs'].keys()].some((k) => k.startsWith('3_')), false, '遠くの仕事は取り消す')
  log('OK: ジャンプ先の保護・古い仕事の取り消し')

  // ---- 破棄: 途中の仕事を残さず、差し替えを戻す ----
  b.roads.update(far.x, far.z, 800)
  b.slicer.dispose()
  assert.equal(b.queue.size, 0)
  assert.equal(b.slicer.pending, 0)
  const c = b.roads.tiles.length
  b.roads.update(far.x, far.z, 800)
  assert.ok(b.roads.tiles.length > c, '戻したあとは元の作り方で動く')
  log('OK: 破棄')
}
for (const r of rows) log(r)
log('全て合格')
