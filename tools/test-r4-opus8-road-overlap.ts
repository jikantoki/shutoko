/**
 * 建物×道路の交差判定と切り取りの検証（R4 Opus8）。
 *   node tools/test-r4-opus8-road-overlap.ts
 * 実データの再現例は tools/plateau/fixtures/road-overlap.json（正常な重なりを含む）。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'
import { decodeFootprints, decodeMesh, encodeFootprints, encodeMesh } from './plateau/bldgTile.ts'
import {
  boxMesh, cutMesh, findHits, fixBuilding, freeSegments, polyArea, relationOf, RoadSegments, subtractConvex, THRESHOLD, tidy,
  type Mesh, type Poly,
} from './plateau/roadOverlap.ts'
import { wallBehind } from './plateau/refit-walls.ts'

let n = 0
const test = (name: string, f: () => void) => { f(); n++; console.log(`ok ${name}`) }
const flat = () => 0
const roads = (list: number[][]) => {
  const s = new RoadSegments(Math.max(1, list.length))
  for (const r of list) s.add(r[0], r[1], r[2], r[3], r[4], r[5], r[6], 0, r[7] ?? 0)
  s.buildIndex()
  return s
}
const area = (list: Poly[]) => list.reduce((a, p) => a + polyArea(p), 0)
const near = (a: number, b: number, tol: number, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} ≠ ${b}`)
const hitDepth = (p: Poly, h: number, s: RoadSegments) =>
  Math.max(0, ...findHits(p, h, s, flat, 0).filter((v) => v.relation === 'hit').map((v) => v.depth))

test('高さの関係: 高架下・桁・掘割・トンネルを貫通と分ける', () => {
  assert.equal(relationOf(false, 0, 6), 'hit')
  assert.equal(relationOf(false, 10, 6), 'under-deck')
  assert.equal(relationOf(false, 10, 9), 'deck-touch')
  assert.equal(relationOf(false, 10, 9.8), 'hit') // 描画の上乗せ 0.3m で路面に出る
  assert.equal(relationOf(false, -4.6, 20), 'below-ground')
  assert.equal(relationOf(false, -4, 20), 'hit') // 掘割が浅ければ車が当たる
  assert.equal(relationOf(true, 0, 20), 'tunnel')
})

const box: Poly = [0, 0, 10, 0, 10, 10, 0, 10]
test('多角形の引き算: 角・貫通・飲み込み・穴・外', () => {
  near(area(subtractConvex(box, [8, -1, 12, -1, 12, 11, 8, 11])!), 80, 1e-6)
  const through = subtractConvex(box, [4, -1, 6, -1, 6, 11, 4, 11])!
  assert.equal(through.length, 2)
  near(area(through), 80, 1e-6)
  assert.deepEqual(subtractConvex(box, [-5, -5, 15, -5, 15, 15, -5, 15]), [])
  const hole = subtractConvex(box, [4, 4, 6, 4, 6, 6, 4, 6])!
  near(area(hole), 96, 1e-3, '穴は2つに割って表す')
  assert.equal(subtractConvex(box, [20, 0, 21, 0, 21, 1, 20, 1])![0], box)
  // 縁がぴったり重なる場合
  near(area(subtractConvex(box, [5, 0, 10, 0, 10, 10, 5, 10])!), 50, 0.1)
})

test('多角形の引き算: 乱数で面積が保存される', () => {
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let k = 0; k < 4000; k++) {
    const m = 4 + Math.floor(rnd() * 9)
    const star: Poly = []
    for (let i = 0; i < m; i++) {
      const a = ((i + rnd() * 0.7) / m) * Math.PI * 2, r = 4 + rnd() * 12
      star.push(Math.cos(a) * r, Math.sin(a) * r)
    }
    const a = rnd() * Math.PI, c = Math.cos(a), s = Math.sin(a)
    const cx = rnd() * 16 - 8, cz = rnd() * 16 - 8, L = 3 + rnd() * 25, H = 1 + rnd() * 4
    const quad = [[-L, -H], [L, -H], [L, H], [-L, H]].flatMap(([x, z]) => [cx + x * c - z * s, cz + x * s + z * c])
    const parts = subtractConvex(star, quad)
    assert.ok(parts, `${k} 番目が解けない`)
    // 期待値は細かい点で数える
    let want = 0
    const st = 0.4
    const inn = (x: number, z: number, p: Poly) => { let q = false; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) q = !q; return q }
    let got = 0
    for (let x = -17; x < 17; x += st) for (let z = -17; z < 17; z += st) {
      const w = inn(x, z, star) && !inn(x, z, quad)
      if (w) want++
      if (parts.some((p) => inn(x, z, p))) got++
    }
    assert.ok(Math.abs(got - want) <= 2, `${k}: ${got} / ${want}`)
  }
})

test('とげの除去は形を変えない', () => {
  assert.equal(polyArea(tidy([0, 0, 10, 0, 10, 5, 14, 5, 10, 5.001, 10, 10, 0, 10], 0.02)), 100)
})

test('行き止まり: 先の丸みと、先端が数cmかかるだけの重なりを数えない', () => {
  const s = roads([[20, 0, 5, 10.03, 0, 5, 2, 4]])
  assert.equal(hitDepth(box, 6, s), 0)
  assert.ok(hitDepth(box, 6, roads([[20, 0, 5, 9.95, 0, 5, 2, 4]])) < 0.06)
  assert.equal(hitDepth(box, 6, roads([[20, 0, 5, 6, 0, 5, 2, 4]])), 2)
})

test('タイル境界で分かれた続きの区間も1本の道として切れる', () => {
  const s = roads([[-20, 0, 5, 5, 0, 5, 2], [5, 0, 5, 30, 0, 5, 2]])
  const f = fixBuilding([0, 0, 10, 0, 10, 30, 0, 30], 6, s, flat)!
  assert.ok(f.parts.every((p) => hitDepth(p.poly, p.height, s) === 0))
  near(area(f.parts.map((p) => p.poly)), 300 - 10 * 4.2, 0.5)
})

test('はみ出しが小さい棟は触らない・もう一度切っても変わらない', () => {
  assert.equal(fixBuilding(box, 6, roads([[11.8, 0, -20, 11.8, 0, 20, 2]]), flat), null)
  const s = roads([[11, 0, -20, 11, 0, 20, 2]])
  const f = fixBuilding(box, 6, s, flat)!
  assert.equal(f.action, 'clip')
  assert.equal(fixBuilding(f.parts[0].poly, 6, s, flat), null)
})

interface Case { name: string; height: number; poly: Poly; roads: number[][]; expect: string; action?: string }
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, 'plateau/fixtures/road-overlap.json'), 'utf8')) as { cases: Case[] }
for (const c of fixture.cases) {
  test(`実データ: ${c.name}`, () => {
    const s = roads(c.roads)
    const hits = findHits(c.poly, c.height, s, flat, 0.05)
    const f = fixBuilding(c.poly, c.height, s, flat)
    if (c.expect !== 'hit') {
      assert.ok(hits.some((h) => h.relation === c.expect && h.depth > THRESHOLD), '平面では重なっている')
      assert.equal(f, null, '正常な重なりは形を変えない')
      return
    }
    assert.ok(hitDepth(c.poly, c.height, s) > THRESHOLD)
    assert.equal(f?.action, c.action)
    for (const p of f!.parts) {
      assert.ok(hitDepth(p.poly, p.height, s) <= THRESHOLD, `残り ${hitDepth(p.poly, p.height, s)}`)
      assert.ok(polyArea(p.poly) >= 2)
      assert.ok(p.height <= c.height)
    }
    if (c.action === 'remove') assert.ok(polyArea(c.poly) < 50, '描かないのは道路に埋まる小さい棟だけ')
  })
}

test('LOD2: 箱を切ると車道に面が残らず、切り口に壁が立つ', () => {
  const mesh: Mesh = { pos: [], seed: [], idx: [] }
  mesh.idx = boxMesh(mesh, box, 8, 77, () => [0, 1, 2, 0, 2, 3])
  const s = roads([[11, 0, -20, 11, 0, 20, 2]])
  const f = fixBuilding(box, 8, s, flat)!
  const idx = cutMesh(mesh, [...Array(mesh.idx.length / 3).keys()], f.cuts, box, f.parts.map((p) => p.poly), 8)
  let wall = 0, roof = 0
  for (let t = 0; t < idx.length; t += 3) {
    const v = [0, 1, 2].map((k) => idx[t + k] * 3)
    for (const o of v) assert.ok(mesh.pos[o] <= 8.92, `車道側に頂点 x=${mesh.pos[o]}`)
    const [a, b, c] = v
    const ux = mesh.pos[b] - mesh.pos[a], uy = mesh.pos[b + 1] - mesh.pos[a + 1], uz = mesh.pos[b + 2] - mesh.pos[a + 2]
    const wx = mesh.pos[c] - mesh.pos[a], wy = mesh.pos[c + 1] - mesh.pos[a + 1], wz = mesh.pos[c + 2] - mesh.pos[a + 2]
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz
    if (v.every((o) => Math.abs(mesh.pos[o] - 8.9) < 0.02)) { wall += nx / 2 }
    if (v.every((o) => mesh.pos[o + 1] === 8)) roof += ny / 2
  }
  near(wall, 80, 0.5, '切り口の壁（外向き＝車道側）')
  near(roof, 89, 0.2, '屋根（上向き）')
  assert.ok(idx.every((v) => mesh.seed[v] === 77))
})

test('LOD2: 道路の上に浮く棟（駅・連絡通路）は空いていると見分け、地面から立つ棟は塞いでいるとみなす', () => {
  const s = roads([[5, 0, -20, 5, 0, 20, 2]])
  const hits = findHits(box, 12, s, flat, 0.02)
  const quad = () => [0, 1, 2, 0, 2, 3]
  const solid: Mesh = { pos: [], seed: [], idx: [] }
  solid.idx = boxMesh(solid, box, 12, 1, quad)
  assert.equal(freeSegments(solid, [...Array(solid.idx.length / 3).keys()], box, hits, s).size, 0)
  // 同じ箱の壁の下端と床を 6m（低い方は 3m）へ上げ、下向きの床を足す
  for (const [floor, size] of [[6, 1], [3, 0]]) {
    const m: Mesh = { pos: [], seed: [], idx: [] }
    m.idx = boxMesh(m, box, 12, 1, quad)
    for (let i = 1; i < m.pos.length; i += 3) if (m.pos[i] === 0) m.pos[i] = floor
    const v = m.seed.length
    for (let i = 0; i < 8; i += 2) { m.pos.push(box[i], floor, box[i + 1]); m.seed.push(1) }
    const roof = m.idx.slice(-6, -3).map((k) => k - (v - 4)) // 屋根の最初の三角形と同じ並び
    m.idx.push(v + roof[0], v + roof[2], v + roof[1])
    m.idx.push(v, v + 2, v + 3)
    const e = m.idx.slice(-6)
    const ny = (o: number[]) => { const [a, b, c] = o.map((k) => k * 3); return (m.pos[b + 2] - m.pos[a + 2]) * (m.pos[c] - m.pos[a]) - (m.pos[b] - m.pos[a]) * (m.pos[c + 2] - m.pos[a + 2]) }
    for (const k of [0, 3]) if (ny(e.slice(k, k + 3)) > 0) [m.idx[m.idx.length - 6 + k + 1], m.idx[m.idx.length - 6 + k + 2]] = [e[k + 2], e[k + 1]]
    const free = freeSegments(m, [...Array(m.idx.length / 3).keys()], box, hits, s)
    assert.equal(free.size, size, `床 ${floor}m`)
    assert.equal(fixBuilding(box, 12, s, flat, free) === null, size === 1)
  }
})

test('壁の寄せ直し: 同じ向きの壁へだけ戻す', () => {
  near(wallBehind(12, 5, 1, 0, [box])!.d, 2, 1e-9)
  assert.equal(wallBehind(12, 5, -1, 0, [box]), null)
  near(wallBehind(10, 5, 1, 0, [box])!.d, 0, 1e-9)
})

const data = join(import.meta.dirname, '../apps/client/public/data')
if (existsSync(join(data, 'bldg'))) {
  test('建物タイル: 読み書きで1バイトも変わらず、描画側でも読める', () => {
    const files = readdirSync(join(data, 'bldg')).filter((f) => f.endsWith('.bin'))
    for (const f of files.filter((_, i) => i % 97 === 0)) {
      const b = readFileSync(join(data, 'bldg', f))
      assert.ok(encodeFootprints(decodeFootprints(b)).equals(b), f)
      const r = buildTile(f.replace('.bin', ''), b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
      assert.ok(r.position.every((v) => Number.isFinite(v)), f)
    }
    for (const f of readdirSync(join(data, 'bldg2')).filter((_, i) => i % 97 === 0)) {
      const b = readFileSync(join(data, 'bldg2', f))
      const again = encodeMesh(decodeMesh(b))
      assert.ok(encodeMesh(decodeMesh(again)).equals(again), f)
      const r = buildTile(f.replace('.bin', '@2'), b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
      assert.ok(r.index.length > 0 && r.index.every((v) => v < r.position.length / 3), f)
    }
  })
}
console.log(`${n} 件すべて成功`)
