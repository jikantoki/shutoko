/**
 * Muse 08「交通車両・描画負荷」の検証。
 *
 * - 遠方LOD生成（clusterSimplify）が従来アルゴリズムとまったく同じ形状を出すこと
 * - ナンバー判定（plateIndexFor）が同じ車・同じ車種で安定し、車種変更で引き直されること
 * - TrafficRenderer が、止まっている車列ではインスタンス転送をほぼ0にし、
 *   動いているときも容量全量ではなく変わった区間だけ送ること
 * - 急旋回（前方優先の向きが回る）・再接続（tick が大きく戻る）・車種変更で壊れないこと
 *
 * 実画面・実機のfpsは測れないため、ここでは転送バイト数（updateRanges の合計）と
 * 台数・障害物・音候補の一致で代替する。計測値の記録は docs/r2-muse-traffic.md。
 *
 * 使い方: node --experimental-transform-types tools/test-r2-muse-traffic-upload.ts
 */
import { readFileSync } from 'node:fs'
import * as THREE from 'three'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// --- clusterSimplify: 従来アルゴリズム（文字列キー＋toNonIndexed）との一致 ---
const { clusterSimplify } = await import('../apps/client/src/game/vehicles/lodGeometry.ts')

function clusterSimplifyReference(src: THREE.BufferGeometry, cell: number): THREE.BufferGeometry {
  const geo = src.index ? src.toNonIndexed() : src
  const pos = geo.attributes.position as THREE.BufferAttribute
  const n = pos.count
  const names = Object.keys(geo.attributes)
  const attrs = names.map((k) => geo.attributes[k] as THREE.BufferAttribute)
  const clusterOf = new Int32Array(n)
  const keyMap = new Map<string, number>()
  let clusters = 0
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos.getX(i) / cell)},${Math.round(pos.getY(i) / cell)},${Math.round(pos.getZ(i) / cell)}`
    let c = keyMap.get(k)
    if (c === undefined) keyMap.set(k, (c = clusters++))
    clusterOf[i] = c
  }
  const sums = attrs.map((a) => new Float64Array(clusters * a.itemSize))
  const counts = new Uint32Array(clusters)
  for (let i = 0; i < n; i++) {
    const c = clusterOf[i]
    counts[c]++
    for (let ai = 0; ai < attrs.length; ai++) {
      const a = attrs[ai]
      const s = sums[ai]
      for (let j = 0; j < a.itemSize; j++) s[c * a.itemSize + j] += a.array[i * a.itemSize + j]
    }
  }
  for (let ai = 0; ai < attrs.length; ai++) {
    const size = attrs[ai].itemSize
    const s = sums[ai]
    for (let c = 0; c < clusters; c++) for (let j = 0; j < size; j++) s[c * size + j] /= counts[c] || 1
    if (names[ai] === 'normal') {
      for (let c = 0; c < clusters; c++) {
        const l = Math.hypot(s[c * 3], s[c * 3 + 1], s[c * 3 + 2]) || 1
        s[c * 3] /= l; s[c * 3 + 1] /= l; s[c * 3 + 2] /= l
      }
    }
  }
  const tris: number[] = []
  const seen = new Set<string>()
  for (let i = 0; i + 2 < n; i += 3) {
    const a = clusterOf[i], b = clusterOf[i + 1], c = clusterOf[i + 2]
    if (a === b || b === c || a === c) continue
    const m = Math.min(a, b, c)
    const k = m === a ? `${a},${b},${c}` : m === b ? `${b},${c},${a}` : `${c},${a},${b}`
    if (seen.has(k)) continue
    seen.add(k)
    tris.push(a, b, c)
  }
  const remap = new Int32Array(clusters).fill(-1)
  let used = 0
  for (const c of tris) if (remap[c] < 0) remap[c] = used++
  const out = new THREE.BufferGeometry()
  for (let ai = 0; ai < attrs.length; ai++) {
    const size = attrs[ai].itemSize
    const arr = new Float32Array(used * size)
    const s = sums[ai]
    for (let c = 0; c < clusters; c++) {
      const r = remap[c]
      if (r < 0) continue
      for (let j = 0; j < size; j++) arr[r * size + j] = s[c * size + j]
    }
    out.setAttribute(names[ai], new THREE.BufferAttribute(arr, size))
  }
  out.setIndex(tris.map((c) => remap[c]))
  out.computeBoundingSphere()
  return out
}

function sameGeometry(a: THREE.BufferGeometry, b: THREE.BufferGeometry): boolean {
  for (const name of Object.keys(a.attributes)) {
    const aa = a.attributes[name].array
    const bb = b.attributes[name]?.array
    if (!bb || aa.length !== bb.length) return false
    for (let i = 0; i < aa.length; i++) if (aa[i] !== bb[i]) return false
  }
  const ai = a.index!.array
  const bi = b.index!.array
  if (ai.length !== bi.length) return false
  for (let i = 0; i < ai.length; i++) if (ai[i] !== bi[i]) return false
  return true
}

{
  // 箱をたくさん並べた形状（インデックス付き・頂点共有あり）
  const parts: THREE.BufferGeometry[] = []
  for (let i = 0; i < 40; i++) {
    const g = new THREE.BoxGeometry(1.8, 1.4, 4.6, 3, 2, 5)
    g.translate((i % 8) * 0.31, Math.floor(i / 8) * 0.17, (i % 5) * 0.23)
    const n = g.attributes.position.count
    const color = new Float32Array(n * 3)
    for (let v = 0; v < n; v++) { color[v * 3] = (i % 7) / 7; color[v * 3 + 1] = 0.5; color[v * 3 + 2] = 0.25 }
    g.setAttribute('color', new THREE.BufferAttribute(color, 3))
    parts.push(g)
  }
  // 手でつなぐ（mergeGeometries 相当の最小限: 位置・法線・色・uv を連結）
  const merge = (gs: THREE.BufferGeometry[]): THREE.BufferGeometry => {
    const out = new THREE.BufferGeometry()
    for (const name of ['position', 'normal', 'color', 'uv']) {
      const itemSize = gs[0].attributes[name].itemSize
      const total = gs.reduce((a, g) => a + g.attributes[name].count, 0)
      const arr = new Float32Array(total * itemSize)
      let o = 0
      for (const g of gs) { arr.set(g.attributes[name].array as Float32Array, o); o += g.attributes[name].array.length }
      out.setAttribute(name, new THREE.BufferAttribute(arr, itemSize))
    }
    const idx: number[] = []
    let base = 0
    for (const g of gs) {
      for (const i of g.index!.array) idx.push(i + base)
      base += g.attributes.position.count
    }
    out.setIndex(idx)
    return out
  }
  const merged = merge(parts)
  assert(sameGeometry(clusterSimplify(merged, 0.12), clusterSimplifyReference(merged, 0.12)), 'clusterSimplify は従来と同じ形状（インデックス付き）')
  assert(sameGeometry(clusterSimplify(merged, 0.05), clusterSimplifyReference(merged, 0.05)), 'clusterSimplify は従来と同じ形状（細かい格子）')
  const nonIndexed = merged.toNonIndexed()
  assert(sameGeometry(clusterSimplify(nonIndexed, 0.12), clusterSimplifyReference(nonIndexed, 0.12)), 'clusterSimplify は従来と同じ形状（インデックスなし）')
  // 格子座標が数キー範囲を外れる大きな座標でも従来どおり
  const far = merge(parts)
  far.translate(100000, 0, -100000)
  assert(sameGeometry(clusterSimplify(far, 0.12), clusterSimplifyReference(far, 0.12)), 'clusterSimplify は大きな座標でも従来と同じ形状')
}

// --- plateIndexFor: 安定性と車種変更 ---
const { plateIndexFor } = await import('../apps/client/src/game/vehicles/plateAtlas.ts')
{
  let stable = true
  let inRange = true
  for (let id = 0; id < 5000; id++) {
    const a = plateIndexFor(id, 'sedan')
    if (a !== plateIndexFor(id, 'sedan')) stable = false
    if (a < 0 || a >= 128) inRange = false
  }
  assert(stable, 'plateIndexFor は同じ車・同じ車種で安定')
  assert(inRange, 'plateIndexFor はアトラスの範囲内')
  // 車種変更（同じ番号で別車種）→ 引き直され、戻すと元の番号に戻る
  let changed = 0
  for (let id = 0; id < 5000; id++) {
    const sedan = plateIndexFor(id, 'sedan')
    const truck = plateIndexFor(id, 'truck')
    if (truck !== sedan) changed++
    if (plateIndexFor(id, 'sedan') !== sedan) stable = false
  }
  assert(changed > 4000, 'plateIndexFor は車種変更で引き直される')
  assert(stable, 'plateIndexFor は車種を戻すと元の番号に戻る')
}

// --- TrafficRenderer: 転送量と急旋回・再接続・車種変更 ---
const ctxProxy = (): any =>
  new Proxy(
    {},
    {
      get: (_t, k) =>
        k === 'measureText'
          ? () => ({ width: 40 })
          : k === 'createLinearGradient' || k === 'createRadialGradient'
            ? () => ({ addColorStop() {} })
            : () => {},
      set: () => true,
    },
  )
;(globalThis as any).document = {
  createElement: () => ({ width: 0, height: 0, getContext: () => ctxProxy(), style: {} }),
}
;(globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
;(globalThis as any).window = globalThis

const { TrafficRenderer } = await import('../apps/client/src/game/vehicles/TrafficRenderer.ts')

function makeScene(n: number, stopped: boolean) {
  const edges: any[] = []
  const snap: any = {
    tick: 1000, time: 100, count: n,
    id: new Uint32Array(n), edge: new Uint32Array(n), next: new Int32Array(n).fill(-1),
    s: new Float32Array(n), v: new Float32Array(n), lanePos: new Float32Array(n),
    type: new Uint8Array(n), braking: new Uint8Array(n), indicator: new Uint8Array(n),
  }
  for (let i = 0; i < n; i++) {
    const ring = i < 150 ? 20 + (i % 80) : i < 550 ? 120 + (i % 380) : 520 + (i % 880)
    const ang = (i * 2.399963) % (Math.PI * 2)
    edges.push({ id: i, cx: Math.cos(ang) * ring, cz: Math.sin(ang) * ring, radius: 5, length: 100, simLanes: 2, width: 7, prev: [] })
    snap.id[i] = 10000 + i
    snap.edge[i] = i
    snap.s[i] = 10
    snap.v[i] = stopped ? 0 : i % 3 === 0 ? 0 : 8
    snap.type[i] = i % 22 === 21 ? 23 : i % 21 // 自転車は交差点判定に実ネットワークが要るので除く
    snap.braking[i] = i % 4 === 0 ? 1 : 0
  }
  const net: any = {
    allEdgeById: (id: number) => edges[id],
    sample: (e: any, s: number, lateral: number, out: any) => {
      out.x = e.cx + (s - 10); out.y = 0; out.z = e.cz + lateral
      out.dx = 1; out.dz = 0; out.grade = 0
      return out
    },
  }
  return { edges, snap, net }
}

/** updateRanges の合計バイト数（GPUへ送る分）。数えたら消して「送信済み」にする */
function uploadBytes(tr: any): { total: number; batched: number } {
  let total = 0
  let batched = 0
  const seen = new Set<any>()
  tr.root.traverse((o: any) => {
    if (!o.isInstancedMesh) return
    for (const attr of [o.instanceMatrix, o.instanceColor, o.geometry?.attributes?.instanceCaliper, o.geometry?.attributes?.aPlate]) {
      if (!attr || seen.has(attr)) continue
      seen.add(attr)
      for (const r of attr.updateRanges) total += r.count * 4
      attr.clearUpdateRanges()
    }
  })
  for (const key of ['farBody', 'farLights']) {
    const bm = tr[key]
    if (!bm) continue
    for (const tk of ['_matricesTexture', '_colorsTexture']) {
      const tex = bm[tk]
      if (!tex) continue
      if (tex.updateRanges?.length) {
        for (const r of tex.updateRanges) batched += r.count * 4
        tex.clearUpdateRanges()
      } else if (tex.version > (tex.__seenVersion ?? -1)) {
        batched += tex.image.data.byteLength
      }
      tex.__seenVersion = tex.version
    }
  }
  return { total: total + batched, batched }
}

{
  const { edges, snap, net } = makeScene(800, true)
  const tr = new TrafficRenderer(net as any)
  tr.setNight(1)
  let tick = 1000
  const feed = () => { tick += 2; tr.setSnapshot({ ...snap, tick, time: tick / 10 }, tick / 10) }
  feed(); feed()
  for (let f = 0; f < 10; f++) { tr.update(f / 60, 0, 0, 0, 1500, { x: 1, z: 0 }); uploadBytes(tr) }
  assert(tr.visibleCount > 400, `密集シーンで車が描かれる（visible=${tr.visibleCount}）`)
  assert(tr.obstacles.length > 50 && tr.audioVehicles.length > 50, '障害物と音候補が集まる')
  // 止まっている車列: 行列も色も変わらないので転送はほぼ0（従来は約823KiB/フレーム）
  let stoppedBytes = 0
  for (let f = 0; f < 30; f++) {
    tr.update(10 + f / 60, 0, 0, 0, 1500, { x: 1, z: 0 })
    stoppedBytes += uploadBytes(tr).total
    if (f % 10 === 9) feed()
  }
  assert(stoppedBytes < 4096, `止まっている車列の転送がほぼ0（30フレーム合計 ${stoppedBytes} B）`)
  // 動き出すと転送されるが、容量全量（遠方テクスチャだけで562.5KiB）よりずっと少ない
  for (let i = 0; i < snap.count; i++) snap.v[i] = 8
  let movingBytes = 0
  let movingBatched = 0
  for (let f = 0; f < 30; f++) {
    for (const e of edges) e.cx += 0.13
    tr.update(20 + f / 60, 0, 0, 0, 1500, { x: 1, z: 0 })
    const u = uploadBytes(tr)
    movingBytes += u.total
    movingBatched += u.batched
    if (f % 10 === 9) feed()
  }
  assert(movingBytes > 0, '動いている車は転送される')
  assert(movingBatched / 30 < 200 * 1024, `遠方モデルの転送が容量全量より少ない（平均 ${(movingBatched / 30 / 1024).toFixed(1)} KiB/フレーム）`)
  // 急旋回: 前方優先の向きを高速で回しても台数が崩れない
  const beforeTurn = tr.visibleCount
  for (let f = 0; f < 60; f++) {
    const a = f * 0.2
    tr.update(30 + f / 60, 0, 0, 0, 1500, { x: Math.cos(a), z: Math.sin(a) })
    uploadBytes(tr)
  }
  assert(Math.abs(tr.visibleCount - beforeTurn) < beforeTurn * 0.2, `急旋回後も表示台数が保たれる（${beforeTurn} → ${tr.visibleCount}）`)
  // 車種変更: 近くの車の車種を変えても描けて、ナンバー番号が範囲内
  for (let i = 0; i < 150; i++) snap.type[i] = (snap.type[i] + 5) % 21
  feed()
  tr.update(40, 0, 0, 0, 1500, { x: 1, z: 0 })
  uploadBytes(tr)
  assert(tr.visibleCount > 400, '車種変更後も描かれる')
  // 再接続: tick が大きく戻ったら最初から受け付け直す
  tick = 10
  tr.setSnapshot({ ...snap, tick, time: 1 }, 41)
  tick = 12
  tr.setSnapshot({ ...snap, tick, time: 1.2 }, 41.2)
  tr.update(41.3, 0, 0, 0, 1500, { x: 1, z: 0 })
  assert(tr.visibleCount > 400, `再接続（tick巻き戻し）後も描かれる（visible=${tr.visibleCount}）`)
  // ブレーキの切り替えだけなら転送は小さい
  // （描く時刻が、ためたデータの間に入るまで待つ。再接続の直後は、出てきた車を速度でさかのぼって
  //   動かしているので、位置の転送が混ざる。2026-12-24 R3 の補間に合わせて追加）
  for (let f = 0; f < 5; f++) { feed(); await new Promise((r) => setTimeout(r, 200)); tr.update(41.5 + f / 60, 0, 0, 0, 1500, { x: 1, z: 0 }) }
  for (let f = 0; f < 5; f++) { tr.update(42 + f / 60, 0, 0, 0, 1500, { x: 1, z: 0 }); uploadBytes(tr) }
  for (let i = 0; i < snap.count; i++) snap.braking[i] = snap.braking[i] ? 0 : 1
  feed()
  tr.update(43, 0, 0, 0, 1500, { x: 1, z: 0 })
  const brakeBytes = uploadBytes(tr).total
  assert(brakeBytes > 0 && brakeBytes < 64 * 1024, `ブレーキ切り替えの転送が小さい（${brakeBytes} B）`)
}

// --- RemotePlayers: 毎tickの JSON 化と解放漏れが無いこと（audio の worklet import で Node では読めないためソース確認） ---
{
  const src = readFileSync(new URL('../apps/client/src/game/vehicles/RemotePlayers.ts', import.meta.url), 'utf8')
  assert(!src.includes('JSON.stringify(p.opts') && !src.includes('JSON.stringify(p.plate)'), 'RemotePlayers は毎tick JSON 化しない')
  assert(src.includes('disposePlates'), 'RemotePlayers はナンバーの板とテクスチャを解放する')
  assert(src.includes('e.indMat.dispose()'), 'RemotePlayers はウィンカーのマテリアルを解放する')
}

console.log('all OK')
