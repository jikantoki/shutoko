/**
 * 建物・ワーカー担当（第二弾 Muse 03）の回帰テスト。
 * - 合成 LOD1/LOD2 タイルの建物数・形状・色(seed/seed2)・法線が変更前と一致
 * - 失敗タイルの再試行間隔（残件 pendingWork には数え続ける）
 * - Worker のタイル単位エラーで全体を無効化しない
 * - 取得中の滞留判定で Worker を誤って無効化しない／二重取得しない
 * - dispose 後の返答を捨てる
 * - BuildingCollider の差分セル更新（順序・削除・通信失敗リトライ）
 * 使い方: node --experimental-transform-types tools/test-r2-muse-buildings-worker.ts [--bench]
 */
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'
import { BuildingCollider } from '../apps/client/src/game/world/BuildingCollider.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)) }

// ---------- 合成タイル ----------
function makeLod1(count: number): ArrayBuffer {
  const parts: number[] = []
  const push32 = (v: number) => { const b = new ArrayBuffer(4); new DataView(b).setFloat32(0, v, true); parts.push(...new Uint8Array(b)) }
  const push16 = (v: number) => { parts.push(v & 255, (v >> 8) & 255) }
  parts.push(...new TextEncoder().encode('BLU1'))
  parts.push(count & 255, (count >> 8) & 255, (count >> 16) & 255, (count >> 24) & 255)
  for (let i = 0; i < count; i++) {
    const gx = (i % 50) * 40 - 1000, gz = Math.floor(i / 50) * 40 - 800
    const w = 8 + (i % 7) * 3, d = 7 + (i % 5) * 4
    const h = 3 + (i % 23) * 3.7
    let pts: [number, number][]
    if (i % 3 === 0) pts = [[gx, gz], [gx + w, gz], [gx + w, gz + d], [gx, gz + d]]
    else if (i % 3 === 1) pts = [[gx, gz], [gx + w, gz], [gx + w, gz + d / 2], [gx + w / 2, gz + d / 2], [gx + w / 2, gz + d], [gx, gz + d]]
    else pts = [[gx, gz], [gx + w, gz], [gx + w + 2, gz + d / 2], [gx + w / 2, gz + d + 2], [gx - 2, gz + d / 2]]
    push16(pts.length); push16(Math.round(h * 10)); push16((i % 12) | ((i % 4) << 4) | ((i % 4) << 7))
    for (const [x, z] of pts) { push32(x); push32(z) }
  }
  return new Uint8Array(parts).buffer
}

function makeLod2(boxes: number): ArrayBuffer {
  const vc = boxes * 24, ic = boxes * 36, bc = 3
  let o = 28 + vc * 8; if (o % 4) o += 4 - (o % 4)
  const buf = new ArrayBuffer(o + ic * 4 + bc * 12)
  const dv = new DataView(buf)
  new Uint8Array(buf, 0, 4).set(new TextEncoder().encode('BLU3'))
  dv.setUint32(4, boxes, true); dv.setFloat32(8, -1000, true); dv.setFloat32(12, -800, true)
  dv.setUint32(16, vc, true); dv.setUint32(20, ic, true); dv.setUint32(24, bc, true)
  const pos = new Uint16Array(buf, 28, vc * 3)
  const seed = new Uint16Array(buf, 28 + vc * 6, vc)
  const idx = new Uint32Array(buf, o, ic)
  new Float32Array(buf, o + ic * 4, bc * 3).set([0, 70, 0, 100, 80, 100, -100, 65, -100])
  const faces = [
    [0,0,0, 1,0,0, 1,1,0, 0,1,0], [1,0,1, 0,0,1, 0,1,1, 1,1,1],
    [0,0,1, 0,0,0, 0,1,0, 0,1,1], [1,0,0, 1,0,1, 1,1,1, 1,1,0],
    [0,1,0, 1,1,0, 1,1,1, 0,1,1], [0,0,1, 1,0,1, 1,0,0, 0,0,0],
  ]
  for (let b = 0; b < boxes; b++) {
    const gx = (b % 70) * 28, gz = Math.floor(b / 70) * 28
    const w = 600 + (b % 9) * 100, d = 500 + (b % 7) * 100, h = 250 + (b % 29) * 160
    const height = Math.floor(h * 0.02)
    for (let f = 0; f < 6; f++) {
      for (let v = 0; v < 4; v++) {
        const vi = b * 24 + f * 4 + v
        pos[vi * 3] = gx * 50 + faces[f][v * 3] * w
        pos[vi * 3 + 1] = faces[f][v * 3 + 1] * h
        pos[vi * 3 + 2] = gz * 50 + faces[f][v * 3 + 2] * d
        seed[vi] = height * 256 + ((b % 4) << 4) + (b % 12)
      }
      const base = b * 24 + f * 4, ii = b * 36 + f * 6
      idx.set([base, base + 1, base + 2, base, base + 2, base + 3], ii)
    }
  }
  return buf
}

function resultHash(r: ReturnType<typeof buildTile>): string {
  let h = 2166136261
  const hashBytes = (u8: Uint8Array) => {
    for (let i = 0; i < u8.length; i++) { h ^= u8[i]; h = Math.imul(h, 16777619) }
    h >>>= 0
  }
  // 描画に使う頂点だけを見る（除外棟分の未使用尾は変更前後で長さが違う）
  let maxIdx = -1
  for (const v of r.index) if (v > maxIdx) maxIdx = v
  const vc = maxIdx + 1
  const trunc = (a: ArrayLike<number> & { subarray: (x: number, y: number) => any }, n: number) =>
    a.subarray(0, Math.min(n, a.length))
  for (const a of [trunc(r.position as any, vc * 3), trunc(r.normal as any, vc * 3),
    trunc(r.seed as any, vc), trunc(r.seed2 as any, vc), r.index, r.beacons, r.rooftops]) {
    hashBytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
  }
  return `${r.count}/${r.index.length}/${r.beacons.length}/${r.rooftops.length}/${h.toString(16)}`
}

// 変更前（共通起点 4655007）で記録した期待値
check('LOD1 合成2000棟: 数・形状・seed/seed2・法線が変更前と一致',
  resultHash(buildTile('0_0', makeLod1(2000))) === '2000/74601/1749/8745/149f9853',
  resultHash(buildTile('0_0', makeLod1(2000))))
check('LOD2 合成5000棟: 数・形状・seed/seed2・法線が変更前と一致',
  resultHash(buildTile('0_0@2', makeLod2(5000))) === '5000/173922/9/0/349c8a3f',
  resultHash(buildTile('0_0@2', makeLod2(5000))))
{
  const buf = new ArrayBuffer(8)
  new Uint8Array(buf, 0, 4).set(new TextEncoder().encode('BLU1'))
  const r = buildTile('0_0', buf)
  check('空タイル（count=0）は空ジオメトリで正常終了', r.count === 0 && r.index.length === 0 && r.position.length === 0)
}
{
  let threw = false
  try { buildTile('0_0', new ArrayBuffer(3)) } catch { threw = true }
  check('切り詰めタイルは例外（Worker側でタイル単位エラーに変換される）', threw)
}

// ---------- Worker のタイル単位エラー ----------
{
  const replies: any[] = []
  ;(globalThis as any).self = { postMessage: (m: any) => replies.push(m) }
  await import('../apps/client/src/game/world/buildingWorker.ts')
  const onmessage = (globalThis as any).self.onmessage
  onmessage({ data: { key: '9_9', buffer: new ArrayBuffer(3) } })
  check('Worker: 破損タイルは error 返答（例外を外へ出さない）',
    replies.length === 1 && replies[0].key === '9_9' && typeof replies[0].error === 'string')
  onmessage({ data: { key: '0_0', buffer: makeLod1(4) } })
  check('Worker: 次の正常タイルはそのまま処理できる',
    replies.length === 2 && replies[1].count === 4 && replies[1].index.length > 0)
}

// ---------- Buildings の状態管理 ----------
class FakeWorker {
  static last: FakeWorker | null = null
  onmessage: any = null; onerror: any = null; onmessageerror: any = null
  sent: any[] = []; terminated = false
  constructor() { FakeWorker.last = this }
  postMessage(m: any) { this.sent.push(m) }
  terminate() { this.terminated = true }
}
;(globalThis as any).Worker = FakeWorker
const { Buildings } = await import('../apps/client/src/game/world/Buildings.ts')

function makeBuildings(fetchImpl: (url: string) => Promise<any>) {
  let fetchCount = 0
  ;(globalThis as any).fetch = (url: string) => { fetchCount++; return fetchImpl(url) }
  const b: any = new Buildings('data/bldg', null)
  b.index = [{ x: 0, z: 0, count: 4 }]
  return { b, worker: FakeWorker.last!, fetches: () => fetchCount }
}
const okRes = (buf: ArrayBuffer) => Promise.resolve({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(buf) })

{
  // 失敗 → 即再取得しない／残件には数える／間隔後は再試行して成功
  let fail = true
  const { b, worker, fetches } = makeBuildings(() =>
    fail ? Promise.resolve({ ok: false, status: 404, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) })
         : okRes(makeLod1(4)))
  b.update(250, 250, 600, 0)
  await flush()
  check('取得失敗: pendingWork に残る（残件から除外しない）', b.pendingWork === 1 && b.loadedCount === 0)
  b.update(250, 250, 600, 0)
  await flush()
  check('取得失敗: 再試行間隔中は再取得しない', fetches() === 1, `fetch=${fetches()}`)
  fail = false
  b.failed.get('0_0').retryAt = 0 // 間隔経過を模擬
  b.update(250, 250, 600, 0)
  await flush()
  check('取得失敗: 間隔後は再試行して Worker へ送る', fetches() === 2 && worker.sent.length === 1)
  worker.onmessage({ data: buildTile('0_0', makeLod1(4)) })
  b.update(250, 250, 600, 0)
  check('再試行成功: loaded になり残件0', b.loadedCount === 1 && b.pendingWork === 0)
  b.dispose()
}
{
  // Worker のタイル単位エラー → 全体無効化せず再試行待ち
  const { b, worker, fetches } = makeBuildings(() => okRes(makeLod1(4)))
  b.update(250, 250, 600, 0)
  await flush()
  worker.onmessage({ data: { key: '0_0', error: 'RangeError: broken' } })
  check('Workerエラー返答: Worker は生きていて残件に残る',
    !worker.terminated && b.pendingWork === 1 && b.loadedCount === 0)
  b.update(250, 250, 600, 0)
  await flush()
  check('Workerエラー返答: 間隔中は再取得しない', fetches() === 1)
  b.dispose()
}
{
  // 取得が遅い（滞留判定の対象外）／二重取得しない
  let resolveFetch: (v: any) => void = () => {}
  const { b, worker, fetches } = makeBuildings(() => new Promise((r) => { resolveFetch = r }))
  b.update(250, 250, 600, 0)
  b.update(250, 250, 600, 0)
  check('取得中: update を繰り返しても二重取得しない', fetches() === 1)
  b.pending.get('0_0').since = performance.now() - 60000 // 取得に60秒かかっている状態
  b.update(250, 250, 600, 0)
  check('取得中: 8秒超でも Worker を無効化しない', !worker.terminated && fetches() === 1)
  resolveFetch({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(makeLod1(4)) })
  await flush()
  check('取得完了後は Worker へ1回だけ送る', worker.sent.length === 1)
  // Worker へ送ってから8秒超 → 無効化してメインで作り直す（取得は1回追加）
  b.pending.get('0_0').since = performance.now() - 60000
  ;(globalThis as any).fetch = () => okRes(makeLod1(4))
  b.update(250, 250, 600, 0)
  await flush()
  check('Worker滞留: 無効化してメイン生成に切り替わり loaded になる',
    worker.terminated && b.loadedCount === 1, `loaded=${b.loadedCount}`)
  b.dispose()
}
{
  // dispose 後の返答を捨てる
  let resolveFetch: (v: any) => void = () => {}
  const { b } = makeBuildings(() => new Promise((r) => { resolveFetch = r }))
  b.update(250, 250, 600, 0)
  const childrenBefore = b.root.children.length
  b.dispose()
  resolveFetch({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(makeLod1(4)) })
  await flush()
  check('dispose後: 遅れて届いた取得結果でメッシュを足さない',
    b.loadedCount === 0 && b.root.children.length === childrenBefore && b.pendingWork === 0)
}
{
  // 屋上設備: 型付き配列化後も行列・色が入る
  const { b } = makeBuildings(() => okRes(makeLod1(4)))
  const rooftops = new Float32Array([0, 30, 0, 0.5, 12, 100, 40, 100, 0.25, 9])
  const props = b.buildRooftopProps(rooftops)
  const total = props.reduce((n: number, m: any) => n + m.count, 0)
  const finite = props.every((m: any) =>
    [...m.instanceMatrix.array].every(Number.isFinite) &&
    m.instanceColor && [...m.instanceColor.array].every((v: number) => v >= 0 && v <= 1))
  check('屋上設備: インスタンス行列・色が生成される', total > 10 && finite, `count=${total}`)
  b.dispose()
}

// ---------- BuildingCollider ----------
function colliderTile(buildings: { pts: [number, number][]; h: number }[]): ArrayBuffer {
  const parts: number[] = []
  const push32 = (v: number) => { const b = new ArrayBuffer(4); new DataView(b).setFloat32(0, v, true); parts.push(...new Uint8Array(b)) }
  const push16 = (v: number) => { parts.push(v & 255, (v >> 8) & 255) }
  parts.push(...new TextEncoder().encode('BLU1'))
  parts.push(buildings.length & 255, 0, 0, 0)
  for (const b of buildings) {
    push16(b.pts.length); push16(Math.round(b.h * 10)); push16(1)
    for (const [x, z] of b.pts) { push32(x); push32(z) }
  }
  return new Uint8Array(parts).buffer
}
{
  const tile = colliderTile([{ pts: [[0, 0], [20, 0], [20, 20], [0, 20]], h: 10 }])
  ;(globalThis as any).fetch = () => okRes(tile.slice(0))
  const c = new BuildingCollider('data/bldg', () => [{ x: 0, z: 0, count: 1 }], 500)
  c.update(10, 10)
  await flush()
  const push = c.test(10, 10, 0)
  check('Collider: 建物の中では押し出しを返す', !!push && Math.abs(push.depth - 10) < 1e-6, JSON.stringify(push))
  check('Collider: 建物の外・屋上より上では返さない', c.test(100, 100, 0) === null && c.test(10, 10, 20) === null)
  c.update(10000, 10000)
  check('Collider: 遠くへ行くと差分削除されて判定が消える', c.test(10, 10, 0) === null)
}
{
  // 重なった2タイル: 完了順が逆でも読み込み開始順の判定結果になる
  const t0 = colliderTile([{ pts: [[490, 0], [514, 0], [514, 20], [490, 20]], h: 10 }])
  const t1 = colliderTile([{ pts: [[495, 0], [530, 0], [530, 20], [495, 20]], h: 10 }])
  ;(globalThis as any).fetch = (url: string) =>
    url.includes('0_0')
      ? new Promise((r) => setTimeout(() => r({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(t0.slice(0)) }), 30))
      : okRes(t1.slice(0))
  const c = new BuildingCollider('data/bldg',
    () => [{ x: 0, z: 0, count: 1 }, { x: 1, z: 0, count: 1 }], 500)
  c.update(505, 10)
  await new Promise((r) => setTimeout(r, 80))
  const push = c.test(505, 10, 0)
  check('Collider: 重なりは読み込み開始順（全再構築時と同じ）で返す',
    !!push && Math.abs(push.depth - 9) < 1e-6, JSON.stringify(push))
}
{
  // 通信失敗 → 間隔後に再試行して判定が戻る
  let fail = true
  const tile = colliderTile([{ pts: [[0, 0], [20, 0], [20, 20], [0, 20]], h: 10 }])
  ;(globalThis as any).fetch = () => fail ? Promise.reject(new Error('offline')) : okRes(tile.slice(0))
  const c: any = new BuildingCollider('data/bldg', () => [{ x: 0, z: 0, count: 1 }], 500)
  c.update(10, 10)
  await flush()
  check('Collider: 通信失敗中は判定なし（走行は止めない）', c.test(10, 10, 0) === null)
  fail = false
  c.retryAt.set('0_0', 0) // 間隔経過を模擬
  c.update(10, 10)
  await flush()
  check('Collider: 通信失敗は再試行で判定が戻る', c.test(10, 10, 0) !== null)
}

if (process.argv.includes('--bench')) {
  const bench = (name: string, buf: ArrayBuffer, key: string, reps: number) => {
    buildTile(key, buf.slice(0))
    const times: number[] = []
    for (let i = 0; i < reps; i++) {
      const copy = buf.slice(0)
      const c0 = process.cpuUsage()
      buildTile(key, copy)
      const c = process.cpuUsage(c0)
      times.push((c.user + c.system) / 1000)
    }
    times.sort((a, b) => a - b)
    console.log(`BENCH ${name} cpu median ${times[Math.floor(times.length / 2)].toFixed(2)}ms min ${times[0].toFixed(2)}ms reps ${reps}`)
  }
  bench('LOD1x2000', makeLod1(2000), '0_0', 30)
  bench('LOD2x5000box', makeLod2(5000), '0_0@2', 15)
}

console.log(failures === 0 ? '全て合格' : `${failures}件失敗`)
process.exit(failures === 0 ? 0 : 1)
