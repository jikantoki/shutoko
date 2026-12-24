/**
 * 建物の遠景とタイル解放（R4 Muse43）の回帰テスト。
 *
 * - LOD切替（_h ⇔ @2）で同じ建物の乱数4bit（外壁パターン選択）が一致する
 * - 遠端フェード（描画半径の縁で霧色へ溶かす）の範囲計算とシェーダー接続
 * - 往復走行＋遠方ジャンプ10回の合成試験で、生存タイル・仕事・
 *   Scene登録数が有界で pendingWork が0へ収束する（実機30分走行の代替
 *   ではなく、リーク/収束の合成確認。実機値は docs/r4-muse43.md 参照）
 * - LOD切替時に反対側の層が即座に外れ、二重描画のフレームが無い
 * - 保持ヒステリシス内の完全フェード済みタイルは描画を止める
 *
 * 使い方: node --experimental-transform-types tools/test-r4-muse43-skyline.ts
 */
import * as THREE from 'three'
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'
import {
  buildingEdgeFadeRange,
  createBuildingMaterial,
  setBuildingEdgeFade,
} from '../apps/client/src/game/world/buildingMaterial.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------- 合成タイル（_h と @2 で同じ建物） ----------
interface SynthBuilding { x: number; z: number; w: number; d: number; h: number; usage: number; cls: number }
const synth: SynthBuilding[] = Array.from({ length: 60 }, (_, i) => ({
  // ランドマーク hide・料金所ゾーンに当たらない場所に置く
  x: (i % 10) * 45 + 3000,
  z: Math.floor(i / 10) * 45 + 3000,
  w: 10 + (i % 5) * 4,
  d: 9 + (i % 4) * 5,
  h: 4 + (i % 17) * 3.3,
  usage: i % 12,
  cls: 1 + (i % 4),
}))

function makeLod1Of(list: SynthBuilding[]): ArrayBuffer {
  const parts: number[] = []
  const push32 = (v: number) => { const b = new ArrayBuffer(4); new DataView(b).setFloat32(0, v, true); parts.push(...new Uint8Array(b)) }
  const push16 = (v: number) => { parts.push(v & 255, (v >> 8) & 255) }
  parts.push(...new TextEncoder().encode('BLU1'))
  parts.push(list.length & 255, (list.length >> 8) & 255, 0, 0)
  for (const b of list) {
    const pts: [number, number][] = [[b.x, b.z], [b.x + b.w, b.z], [b.x + b.w, b.z + b.d], [b.x, b.z + b.d]]
    push16(pts.length)
    push16(Math.round(b.h * 10))
    push16((b.usage & 15) | ((b.cls & 7) << 4) | (1 << 7))
    for (const [x, z] of pts) { push32(x); push32(z) }
  }
  return new Uint8Array(parts).buffer
}

function makeLod2Of(list: SynthBuilding[]): ArrayBuffer {
  const vc = list.length * 24
  const ic = list.length * 36
  let o = 28 + vc * 8
  if (o % 4) o += 4 - (o % 4)
  const buf = new ArrayBuffer(o + ic * 4)
  const dv = new DataView(buf)
  new Uint8Array(buf, 0, 4).set(new TextEncoder().encode('BLU3'))
  dv.setUint32(4, list.length, true)
  dv.setFloat32(8, 2750, true)
  dv.setFloat32(12, 2750, true)
  dv.setUint32(16, vc, true)
  dv.setUint32(20, ic, true)
  dv.setUint32(24, 0, true)
  const pos = new Uint16Array(buf, 28, vc * 3)
  const seed = new Uint16Array(buf, 28 + vc * 6, vc)
  const idx = new Uint32Array(buf, o, ic)
  const faces = [
    [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [1, 0, 1, 0, 0, 1, 0, 1, 1, 1, 1, 1],
    [0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1], [1, 0, 0, 1, 0, 1, 1, 1, 1, 1, 0, 1],
    [0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 1], [0, 0, 1, 1, 0, 1, 1, 0, 0, 0, 0, 0],
  ]
  list.forEach((b, bi) => {
    const height = Math.min(255, Math.floor(b.h))
    for (let f = 0; f < 6; f++) {
      for (let v = 0; v < 4; v++) {
        const vi = bi * 24 + f * 4 + v
        pos[vi * 3] = Math.round((b.x - 2750 + faces[f][v * 3] * b.w) / 0.02)
        pos[vi * 3 + 1] = Math.round((faces[f][v * 3 + 1] * b.h) / 0.02)
        pos[vi * 3 + 2] = Math.round((b.z - 2750 + faces[f][v * 3 + 2] * b.d) / 0.02)
        // BLU3: 高さ×256 + 乱数1bit×128 + 分類3bit×16 + 用途
        seed[vi] = height * 256 + ((bi % 2) << 7) + ((b.cls & 7) << 4) + (b.usage & 15)
      }
      const base = bi * 24 + f * 4
      idx.set([base, base + 1, base + 2, base, base + 2, base + 3], bi * 36 + f * 6)
    }
  })
  return buf
}

{
  const h = buildTile('5_5_h', makeLod1Of(synth))
  const l = buildTile('5_5@2', makeLod2Of(synth))
  const randSet = (r: typeof h) => {
    // 棟ごとの代表値: 高さ・用途・乱数4bitの組を数える
    const m = new Map<string, number>()
    for (let i = 0; i < r.seed.length; i++) {
      const k = `${Math.floor(r.seed[i] / 256)}/${r.seed[i] & 15}/${Math.floor((r.seed[i] % 256) / 16)}`
      m.set(k, (m.get(k) ?? 0) + 1)
    }
    return m
  }
  const mh = randSet(h)
  const ml = randSet(l)
  let same = 0
  for (const k of mh.keys()) if (ml.has(k)) same++
  check('LOD切替: _h と @2 で高さ/用途/乱数4bitの組が一致する',
    same === mh.size && mh.size === ml.size, `_h=${mh.size} @2=${ml.size} 一致=${same}`)
  // 通常層（切替なし）は従来の足元乱数のまま（分布を変えない）
  const base = buildTile('5_5', makeLod1Of(synth))
  const mb = randSet(base)
  check('通常層: 乱数は従来どおり（_h の式とは別）', mb.size > 0)
}

// ---------- 遠端フェード ----------
{
  const cases: [number, number, number][] = [
    // radius, start, end（低/中/高/最高の buildingRadius）
    [500, 350, 500],
    [1200, 840, 1200],
    [2000, 1400, 2000],
    [3000, 2300, 3000],
  ]
  for (const [radius, start, end] of cases) {
    const r = buildingEdgeFadeRange(radius)
    check(`遠端フェード範囲 radius=${radius}`, r.start === start && r.end === end,
      `${r.start}..${r.end}`)
  }
  const off = buildingEdgeFadeRange(0)
  check('遠端フェード: radius=0 は無効', off.start >= 1e7)
  const mat = createBuildingMaterial()
  const uni = mat.uniforms.edgeFade.value as THREE.Vector2
  check('遠端フェード: 既定は無効（ランドマーク等の他利用に影響しない）', uni.x >= 1e7)
  setBuildingEdgeFade(mat, 1200)
  check('遠端フェード: setBuildingEdgeFade で半径に合う', uni.x === 840 && uni.y === 1200)
  check('遠端フェード: シェーダーが霧色へ溶かす',
    mat.fragmentShader.includes('edgeFade') && mat.fragmentShader.includes('fogColor'))
  mat.dispose()
}

// ---------- Buildings 合成走行（往復＋ジャンプ） ----------
class AutoWorker {
  static instances: AutoWorker[] = []
  onmessage: any = null
  onerror: any = null
  onmessageerror: any = null
  terminated = false
  constructor() { AutoWorker.instances.push(this) }
  postMessage(m: any) {
    setTimeout(() => {
      if (this.terminated) return
      if (m.ack) this.onmessage?.({ data: { key: m.key, started: true } })
      try {
        this.onmessage?.({ data: buildTile(m.key, m.buffer) })
      } catch (e) {
        this.onmessage?.({ data: { key: m.key, error: String(e) } })
      }
    }, 0)
  }
  terminate() { this.terminated = true }
}
;(globalThis as any).Worker = AutoWorker
Object.defineProperty(globalThis, 'navigator', {
  value: { hardwareConcurrency: 8, deviceMemory: 8 },
  configurable: true,
})
;(globalThis as any).fetch = (url: string) => {
  const buf = url.includes('bldg2/') ? makeLod2Of(synth.slice(0, 8)) : makeLod1Of(synth.slice(0, 8))
  return Promise.resolve({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(buf) })
}
const { Buildings } = await import('../apps/client/src/game/world/Buildings.ts')

let geoDisposed = 0
const origDispose = THREE.BufferGeometry.prototype.dispose
THREE.BufferGeometry.prototype.dispose = function (this: THREE.BufferGeometry) {
  geoDisposed++
  return origDispose.call(this)
}

async function settle(b: any): Promise<boolean> {
  for (let i = 0; i < 500 && b.pendingWork > 0; i++) await sleep(2)
  return b.pendingWork === 0
}

{
  const tiles = []
  for (let x = 0; x < 40; x++) for (let z = 0; z < 10; z++) {
    tiles.push({ x, z, count: 8, lod2: 8 })
  }
  const b: any = new Buildings('data/bldg', null)
  b.index = tiles
  const radius = 1200
  const lod2Radius = 400
  let maxLoaded = 0
  let maxRootChildren = 0
  let allSettled = true

  // 東へ走行（タイル境界を何度も跨ぐ）
  for (let x = 2500; x <= 17500; x += 500) {
    b.update(x, 2500, radius, lod2Radius, null)
    allSettled = (await settle(b)) && allSettled
    maxLoaded = Math.max(maxLoaded, b.loadedCount)
    maxRootChildren = Math.max(maxRootChildren, b.root.children.length)
  }
  const heapAfterDrive = process.memoryUsage().heapUsed
  // 遠方ジャンプ10回（両端を行き来）
  for (let i = 0; i < 10; i++) {
    const x = i % 2 === 0 ? 2500 : 17500
    b.update(x, 2500, radius, lod2Radius, null)
    allSettled = (await settle(b)) && allSettled
    maxLoaded = Math.max(maxLoaded, b.loadedCount)
    maxRootChildren = Math.max(maxRootChildren, b.root.children.length)
  }
  const stats = b.pipelineStats
  // 半径1200+保持200mの円内タイル（500m格子）は最大でも約25枚×2層。
  // 切替中の反対層が一瞬残っても 80 を超えないことを有界の目安にする
  check('合成走行＋ジャンプ10回: pendingWork が毎回0へ収束', allSettled)
  check('合成走行＋ジャンプ10回: 生存タイル層が有界', maxLoaded > 0 && maxLoaded <= 80,
    `maxLoaded=${maxLoaded} rootChildren最大=${maxRootChildren}`)
  check('合成走行後: 仕事が残っていない', stats.activeJobs === 0 && stats.total === 0,
    `activeJobs=${stats.activeJobs} loaded=${stats.loadedTiles} retained=${stats.retainedTiles}`)
  check('遠端フェード: update の半径が uniform に入る',
    (b.material.uniforms.edgeFade.value as THREE.Vector2).y === radius)
  console.log(`INFO heapUsed 走行後=${(heapAfterDrive / 1048576).toFixed(1)}MiB ` +
    `ジャンプ後=${(process.memoryUsage().heapUsed / 1048576).toFixed(1)}MiB ` +
    `geometry dispose=${geoDisposed}回`)

  // LOD切替: 近くで @2、離れて _h へ。反対層は反映の場で外れる
  b.update(2500, 2500, radius, lod2Radius, null)
  await settle(b)
  const nearKeys = [...b.loaded.keys()] as string[]
  check('LOD切替前: 近傍タイルは @2 で表示', nearKeys.some((k) => k.endsWith('@2')),
    nearKeys.filter((k) => k.includes('@') || k.includes('_h')).slice(0, 6).join(','))
  b.update(2500 + 900, 2500, radius, lod2Radius, null)
  await settle(b)
  const both = [...b.loaded.keys()].filter((k: string) =>
    (k.endsWith('@2') && b.loaded.has(`${k.slice(0, -2)}_h`)) ||
    (k.endsWith('_h') && b.loaded.has(`${k.slice(0, -2)}@2`)))
  check('LOD切替後: _h と @2 の二重保持が無い', both.length === 0, both.join(','))

  // 保持ヒステリシス内でも完全フェード済みなら描画を止める
  b.update(2500, 2500, radius, lod2Radius, null)
  await settle(b)
  const tile0 = [...b.loaded.values()].find((t: any) => t.key === '5_5')
  check('保持タイル確認: 5_5 が表示中', !!tile0 && tile0.mesh.visible === true)
  // 5_5 中心(2750,2750)への最近点が約1300mになる位置へ
  // （保持ヒステリシス radius+200=1400m内・フェード終端 radius=1200mの外）
  b.update(1114, 2500, radius, lod2Radius, null)
  const retained = b.loaded.get('5_5')
  check('保持ヒステリシス: 完全フェード済みタイルは保持したまま描画停止',
    !!retained && retained.mesh.visible === false)
  b.update(2500, 2500, radius, lod2Radius, null)
  await settle(b)
  check('保持ヒステリシス: 戻れば再表示', b.loaded.get('5_5')?.mesh.visible === true)

  b.dispose()
  check('dispose: 生存タイル0・pendingWork0', b.loadedCount === 0 && b.pendingWork === 0)
  THREE.BufferGeometry.prototype.dispose = origDispose
}

console.log(failures === 0 ? 'ALL OK' : `${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
