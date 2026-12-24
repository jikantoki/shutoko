/**
 * 土地利用の Worker 化（R4 Opus6）の回帰テスト。
 * - 実データ・合成データで world/LandUse.ts の形状・色・並び・配置と完全一致
 *   （接続差分を当てる前後どちらでも通る。合成データは変更前の値のハッシュも固定）
 * - 地形の写しから引く標高が Terrain.sample と同じ計算になる
 * - transfer の所有権、順序逆転、破棄、例外、Worker 不可・異常終了・無応答時の同期同値
 * - 共有 Pool の貸し出しと終了
 * 使い方: node --experimental-transform-types tools/test-r4-opus6-landuse-worker.ts [--synthetic]
 *   --synthetic … 実データ（landuse.json 35MB）を使わず合成データだけで確かめる
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import {
  buildLandUseMesh, packPolygons, snapshotGridTerrain, snapshotTiledTerrain, terrainSampler, unpackPolygons,
  type BuildLandUseResult, type TerrainSnapshot,
} from '../apps/client/src/game/workers/landUseMesh.ts'
import { LandUseRequester, loadLandUseMesh, submitLandUseMesh } from '../apps/client/src/game/workers/landUse.ts'
import { WorkerPool } from '../apps/client/src/game/workers/pool.ts'
import { createPoolLender, type PoolLease } from '../apps/client/src/game/workers/sharedPool.ts'
import { FakeWorker, fakeWorkerFactory } from '../apps/client/src/game/workers/fakeWorker.ts'
import { isDetached } from '../apps/client/src/game/workers/types.ts'
import {
  parseHeightmapBin, sampleTiledCm, terrainTileFileName, terrainTileKey, terrainTileRange, sampleGridCm,
  type TerrainTileData, type TerrainTilesManifest,
} from '../apps/client/src/game/world/terrainData.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const DATA = new URL('../apps/client/public/data/', import.meta.url)
const bufferOf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------- 入力 ----------
type Poly = { k: number; pts: number[] }
/** 決定的な合成データ。凹形・重複点・逆回り・閉じた輪郭・退化した面・大きな工業用地を含む */
function syntheticPolygons(count = 600): Poly[] {
  const out: Poly[] = []
  let s = 12345
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296)
  for (let i = 0; i < count; i++) {
    const cx = (rnd() - 0.5) * 9000, cz = (rnd() - 0.5) * 9000, n = 3 + Math.floor(rnd() * 14)
    const big = i % 7 === 0
    const pts: number[] = []
    for (let j = 0; j < n; j++) {
      const a = ((i % 2 ? j : n - j) / n) * Math.PI * 2, r = (big ? 260 : 30) * (big ? 0.85 + rnd() * 0.3 : 0.4 + rnd())
      const x = Math.round((cx + Math.cos(a) * r) * 10) / 10, z = Math.round((cz + Math.sin(a) * r) * 10) / 10
      pts.push(x, z)
      if (i % 5 === 0 && j === 1) pts.push(x, z)
    }
    if (i % 3 === 0) pts.push(pts[0], pts[1])
    out.push({ k: big ? 2 : i % 10, pts })
  }
  out.push({ k: 0, pts: [0, 0, 1, 1] }, { k: 1, pts: [0, 0, 10, 0, 20, 0] }, { k: 3, pts: [5, 5, 5, 5, 5, 5] }, { k: 4, pts: [] })
  return out
}
const encode = (polygons: Poly[]): ArrayBuffer => bufferOf(new TextEncoder().encode(JSON.stringify({ polygons })))

const synMeta = { originX: -5000, originZ: -5000, spacing: 100, cols: 101, rows: 101 }
const synGround = Int16Array.from({ length: 101 * 101 }, (_, i) => Math.round(Math.sin(i * 0.37) * 900 + (i % 101) * 11))

// ---------- world/LandUse.ts の出力を同じ形で取り出す ----------
// 質感の画像は比べないので、キャンバスは何もしない代役で足りる
const context: unknown = new Proxy(() => {}, {
  get: (_t, k) => k === 'getImageData' || k === 'createImageData'
    ? (a: number, b: number, w?: number, h?: number) => ({ data: new Uint8ClampedArray((w ?? a) * (h ?? b) * 4), width: w ?? a, height: h ?? b })
    : context,
  set: () => true,
  apply: () => context,
})
;(globalThis as { document?: unknown }).document = { createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => context }) }
const { LandUse } = await import('../apps/client/src/game/world/LandUse.ts')

/** 実物の Terrain の代役。差分適用後の LandUse.ts が使う sampleSnapshot も持つ */
const terrainStub = (snap: TerrainSnapshot | null) => {
  if (!snap) return null
  return { sample: terrainSampler(snap), sampleSnapshot: () => structuredClone(snap) }
}
async function viaLandUse(json: ArrayBuffer, snap: TerrainSnapshot | null) {
  const original = globalThis.fetch
  globalThis.fetch = (async () => new Response(json.slice(0))) as typeof fetch
  try {
    return await LandUse.load('landuse.json', terrainStub(snap) as never)
  } finally { globalThis.fetch = original }
}
const same = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i]) && a[i] !== b[i]) return false
  return true
}
/** 配置行列まで含めて比べる */
function yardMatrices(t: Float64Array, count: number): Float32Array {
  const mesh = new THREE.InstancedMesh(new THREE.BufferGeometry(), undefined, count)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler()
  for (let i = 0; i < count; i++) {
    const o = i * 7
    q.setFromEuler(e.set(0, t[o + 3], 0))
    m.compose(new THREE.Vector3(t[o], t[o + 1], t[o + 2]), q, new THREE.Vector3(t[o + 4], t[o + 5], t[o + 6]))
    mesh.setMatrixAt(i, m)
  }
  return mesh.instanceMatrix.array as Float32Array
}
function compareWithLandUse(label: string, group: THREE.Group, r: BuildLandUseResult): void {
  const all = group.children as THREE.Mesh[]
  const surfaces = all.filter((m) => !(m instanceof THREE.InstancedMesh))
  const yards = all.filter((m) => m instanceof THREE.InstancedMesh) as THREE.InstancedMesh[]
  check(`${label}: 色分け面の数`, surfaces.length === r.buckets.length, `${surfaces.length}`)
  check(`${label}: 頂点・法線・UV・色・添字が一致`, surfaces.every((m, i) => {
    const g = m.geometry, b = r.buckets[i]
    return same(g.attributes.position.array, b.position) && same(g.attributes.normal.array, b.normal) &&
      same(g.attributes.uv.array, b.uv) && same(g.attributes.color.array, b.color) &&
      g.index!.array.constructor === b.index.constructor && same(g.index!.array, b.index)
  }), `頂点 ${r.buckets.reduce((s, b) => s + b.position.length / 3, 0)} / 三角形 ${r.buckets.reduce((s, b) => s + b.index.length / 3, 0)}`)
  check(`${label}: 包み球・包み箱が一致`, surfaces.every((m, i) => {
    const s = m.geometry.boundingSphere!, x = m.geometry.boundingBox!, b = r.buckets[i]
    return same([...s.center.toArray(), s.radius], b.sphere) && same([...x.min.toArray(), ...x.max.toArray()], b.box)
  }))
  check(`${label}: コンテナ・クレーンの配置と色が一致`, yards.length === r.yards.length && yards.every((m, i) =>
    m.count === r.yards[i].count && same(m.instanceMatrix.array, yardMatrices(r.yards[i].transforms, r.yards[i].count)) &&
    same(m.instanceColor!.array, r.yards[i].colors)), `${r.yards.reduce((s, y) => s + y.count, 0)}個`)
}
function digest(r: BuildLandUseResult): string {
  const h = createHash('sha256')
  const add = (a: ArrayBufferView) => h.update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
  for (const b of r.buckets) { h.update(`${b.k}_${b.variant}`); for (const a of [b.position, b.normal, b.uv, b.color, b.index]) add(a) }
  for (const y of r.yards) { add(y.transforms); add(y.colors) }
  return h.digest('hex').slice(0, 16)
}

// ---------- 1. 標高の写し ----------
{
  const manifest: TerrainTilesManifest = {
    version: 1, originX: -1000, originZ: -500, spacing: 20, cols: 121, rows: 81, tileCells: 50, tileCols: 3, tileRows: 2,
    coarse: { file: '', spacing: 80, cols: 31, rows: 21 }, coarseFactor: 4, minCm: 0, maxCm: 1,
  }
  const coarse = Int16Array.from({ length: 31 * 21 }, (_, i) => (i * 37) % 1500)
  const tiles = new Map<string, TerrainTileData>()
  for (const [tx, tz] of [[0, 0], [1, 1], [2, 0]]) {
    const r = terrainTileRange(manifest, tx, tz)
    const ground = Int16Array.from({ length: r.cols * r.rows }, (_, i) => (i * 13 + tx * 100) % 1200)
    tiles.set(terrainTileKey(tx, tz), { tx, tz, ...r, surfaceCm: ground, groundCm: ground })
  }
  const snap = snapshotTiledTerrain(manifest, coarse, tiles.values())
  const f = terrainSampler(snap)
  let ok = true
  for (let x = -1040; x <= 1440; x += 7.3) for (let z = -540; z <= 1140; z += 5.9) ok &&= f(x, z) === sampleTiledCm(manifest, coarse, tiles, x, z)
  for (const x of [-1000, 0, 1000, 1400]) for (const z of [-500, 500, 1100]) ok &&= f(x, z) === sampleTiledCm(manifest, coarse, tiles, x, z)
  check('標高: タイル形式の写しが一致（境界・範囲外・未読込タイル）', ok)
  check('標高: 写しは元のバッファと別', snap.kind === 'tiled' && snap.coarseCm.buffer !== coarse.buffer)
  const both = new Int16Array(synGround.length * 2)
  both.set(synGround, synGround.length)
  const g = snapshotGridTerrain(synMeta, both.subarray(synGround.length))
  check('標高: 従来形式は地面の1面だけを写す', g.kind === 'grid' && g.groundCm.buffer.byteLength === synGround.byteLength)
  check('標高: 従来形式の値が一致', terrainSampler(g)(123.4, -77.7) === sampleGridCm(synGround, synMeta, 123.4, -77.7))
}

// ---------- 2. 形状の一致 ----------
const synJson = encode(syntheticPolygons())
const synTerrain = (): TerrainSnapshot => snapshotGridTerrain(synMeta, synGround)
const synExpected = buildLandUseMesh({ json: synJson.slice(0), terrain: synTerrain(), wantPolygons: true })
const synDigest = digest(synExpected)
{
  const u = unpackPolygons(synExpected.polygons!)
  const src = syntheticPolygons()
  check('輪郭: 詰めて戻しても元のJSONと同じ', u.length === src.length && u.every((p, i) => p.k === src[i].k && same(p.pts, src[i].pts)))
  let threw = false
  try { packPolygons([{ k: 1.5, pts: [] }]) } catch { threw = true }
  check('輪郭: 不正なカテゴリは例外', threw)
}
if (process.argv.includes('--synthetic')) {
  compareWithLandUse('合成', (await viaLandUse(synJson, synTerrain()))!.group, synExpected)
} else {
  const manifest = JSON.parse(readFileSync(new URL('terrain/tiles/manifest.json', DATA), 'utf8')) as TerrainTilesManifest
  const bin = (f: string) => parseHeightmapBin(bufferOf(readFileSync(new URL(`terrain/tiles/${f}`, DATA)))).cm
  const n = manifest.coarse.cols * manifest.coarse.rows
  const tiles: TerrainTileData[] = []
  // 東京駅まわりの常駐に相当する詳細タイル
  for (const [tx, tz] of [[15, 7], [15, 8], [16, 7], [16, 8]]) {
    const r = terrainTileRange(manifest, tx, tz), cm = bin(terrainTileFileName(tx, tz)), c = r.cols * r.rows
    tiles.push({ tx, tz, ...r, surfaceCm: cm.subarray(0, c), groundCm: cm.subarray(c, c * 2) })
  }
  const snap = () => snapshotTiledTerrain(manifest, bin(manifest.coarse.file).subarray(0, n), tiles)
  const json = bufferOf(readFileSync(new URL('landuse/landuse.json', DATA)))
  const landUse = await viaLandUse(json, snap())
  compareWithLandUse('実データ', landUse!.group, buildLandUseMesh({ json, terrain: snap(), wantPolygons: false }))
}
check('合成データの出力が変更前の LandUse.ts と同じ（固定ハッシュ）', synDigest === '449c9b7fce12a30f', synDigest)

// ---------- 3. Pool 経由の実行 ----------
const lend = (factory: (() => FakeWorker) | null): (() => PoolLease) =>
  createPoolLender(() => new WorkerPool({ workerFactory: factory, hardwareConcurrency: 4, deviceMemoryGb: 8 }), 5)
const base = { terrain: synTerrain, wantPolygons: true, fetchBytes: async () => synJson.slice(0) }
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory(), hardwareConcurrency: 4 })
  const json = synJson.slice(0), terrain = synTerrain()
  const p = submitLandUseMesh(pool, { json, terrain, wantPolygons: false })
  check('所有権: 投入すると json と地形の写しは手元から消える', isDetached(json) && terrain.kind === 'grid' && terrain.groundCm.length === 0)
  check('Worker 経由と同期実行が一致', digest(await p) === synDigest)
  let msg = ''
  await submitLandUseMesh(pool, { json, terrain: null, wantPolygons: false }).catch((e: Error) => { msg = e.message })
  check('所有権: 同じバッファの再投入は拒否', /転送済み/.test(msg))
  check('所有権: 地形の常駐データは残る', synGround.length === 101 * 101 && !isDetached(synGround.buffer as ArrayBuffer))
  await pool.shutdown()
}
{
  check('Worker 不可（inline）でも一致', digest((await loadLandUseMesh('u', { ...base, borrow: lend(null) }))!) === synDigest)
  check('Worker の生成に失敗しても一致', digest((await loadLandUseMesh('u', { ...base, borrow: lend(() => { throw new Error('不可') }) }))!) === synDigest)
  check('既定無効（useWorker: false）でも一致', digest((await loadLandUseMesh('u', { ...base, useWorker: false }))!) === synDigest)
}
{
  const warn = console.warn
  console.warn = () => {}
  let fetches = 0
  const fetchBytes = async () => { fetches++; return synJson.slice(0) }
  const crashing = () => { const w = new FakeWorker({ latencyMs: 50 }); setTimeout(() => w.crash(), 5); return w }
  check('異常終了: 取り直して同期実行し、結果は一致', digest((await loadLandUseMesh('u', { ...base, fetchBytes, borrow: lend(crashing) }))!) === synDigest && fetches === 2)
  fetches = 0
  check('無応答: 時間切れのあと同期実行し、結果は一致',
    digest((await loadLandUseMesh('u', { ...base, fetchBytes, timeoutMs: 20, borrow: lend(fakeWorkerFactory({ latencyMs: 60_000 })) }))!) === synDigest && fetches === 2)
  console.warn = warn
}
{
  let fetches = 0
  let error = ''
  const broken = bufferOf(new TextEncoder().encode('{"polygons": 1}'))
  await loadLandUseMesh('u', { ...base, fetchBytes: async () => { fetches++; return broken.slice(0) }, borrow: lend(fakeWorkerFactory()) }).catch((e: Error) => { error = e.message })
  check('例外: 壊れたデータは作り直さず例外で返す', /polygons/.test(error) && fetches === 1)
  check('データなしは null', (await loadLandUseMesh('u', { ...base, fetchBytes: async () => null, borrow: lend(fakeWorkerFactory()) })) === null)
}
{
  // 順序逆転: 先に頼んだ方の取得が後から終わる
  const small = encode([{ k: 5, pts: [0, 0, 10, 0, 10, 10, 0, 10] }])
  const borrow = lend(fakeWorkerFactory({ latencyMs: 5 }))
  const req = new LandUseRequester()
  const first = req.request('old', { ...base, borrow, fetchBytes: async () => { await sleep(60); return synJson.slice(0) } })
  const second = req.request('new', { ...base, borrow, fetchBytes: async () => small.slice(0) })
  const [a, b] = await Promise.all([first, second])
  check('順序逆転: 古い依頼の結果は捨てる', a === null && b?.buckets.length === 1 && b.buckets[0].k === 5)
  // 計算中の破棄
  const slow = lend(fakeWorkerFactory({ latencyMs: 40 }))
  const pending = req.request('x', { ...base, borrow: slow })
  await sleep(15)
  req.dispose()
  check('破棄: 計算中に dispose したら null', (await pending) === null)
  check('破棄: dispose 後の依頼は取得もしない', (await req.request('y', { ...base, fetchBytes: async () => { throw new Error('呼ばれた') } })) === null)
}
{
  let made = 0
  const pools: WorkerPool[] = []
  const borrow = createPoolLender(() => { made++; const p = new WorkerPool({ workerFactory: fakeWorkerFactory(), hardwareConcurrency: 4 }); pools.push(p); return p }, 20)
  const a = borrow(), b = borrow()
  check('共有Pool: 同時に借りても1つ', a.pool === b.pool && made === 1)
  await submitLandUseMesh(a.pool, { json: synJson.slice(0), terrain: null, wantPolygons: false })
  a.release(); a.release()
  await sleep(40)
  check('共有Pool: 二重返却しても他の借り手の分は残る', pools[0].stats.workersAlive === 1)
  b.release()
  const c = borrow()
  check('共有Pool: 猶予中に借り直すと同じもの', c.pool === a.pool)
  c.release()
  await sleep(40)
  check('共有Pool: 全員返すと Worker を止める', pools[0].stats.workersAlive === 0)
  const d = borrow()
  check('共有Pool: 終了後に借りると新しいもの', d.pool !== a.pool && made === 2)
  d.release()
  await sleep(40)
}

console.log(failures === 0 ? '全て合格' : `${failures}件失敗`)
if (failures > 0) process.exitCode = 1
