import assert from 'node:assert/strict'
import { buildCarModel, buildTrafficModel } from '../apps/client/src/game/vehicles/CarFactory.ts'
import { clusterSimplify } from '../apps/client/src/game/vehicles/lodGeometry.ts'

// 軽スーパーハイトワゴン（パレットSW）詳細モデル:
// 自車・他プレイヤー・プレビュー用は曲面モデル、交通・駐車用は従来の軽量モデルのまま。
const car = buildCarModel('kei-wagon')
const traffic = buildTrafficModel('kei-wagon')
assert.equal(buildCarModel('kei-wagon'), car, '詳細モデルはキャッシュされる')
assert.equal(buildTrafficModel('kei-wagon'), traffic, '交通モデルはキャッシュされる')
assert.notEqual(car.body, traffic.body, '詳細と交通で形状が分かれている')
assert.equal(traffic.lens, undefined, '交通モデルに透明レンズはない')

// 寸法・車軸・タイヤは共通（物理・当たり判定を変えない）
assert.equal(car.length, 3.4)
assert.equal(car.width, 1.48)
assert.equal(car.wheelRadius, traffic.wheelRadius)
assert.deepEqual(
  car.wheelCenters.map((c) => c.x),
  traffic.wheelCenters.map((c) => c.x),
  '車軸の前後位置は交通モデルと同じ',
)
assert.ok(
  car.wheelCenters.every((c) => Math.abs(c.z) + car.wheelWidth / 2 <= car.width / 2 - 0.04),
  'タイヤ外側がフェンダー内へ引っ込んでいる',
)
const xs = [...new Set(car.wheelCenters.map((c) => c.x))].sort((a, b) => a - b)
assert.ok(Math.abs(xs[1] - xs[0] - 2.4) < 1e-9, 'ホイールベース 2.40m')

const tris = (g: { index: { count: number } | null; attributes: { position: { count: number } } }) =>
  (g.index ? g.index.count : g.attributes.position.count) / 3

let total = 0
for (const key of [
  'body', 'glass', 'rearGlass', 'lens', 'lights', 'heads', 'fog', 'reverse',
  'indicatorsL', 'indicatorsR', 'wheel', 'rearWheel',
] as const) {
  const g = car[key]
  assert.ok(g, key + ' がある')
  const vertices = g.attributes.position.count
  assert.ok(vertices > 0, key + ' が空でない')
  for (const a of Object.values(g.attributes)) {
    assert.equal(a.count, vertices, key + ' の属性数がそろう')
    assert.ok(a.array.every(Number.isFinite), key + ' に NaN がない')
  }
  const wheel = key === 'wheel' || key === 'rearWheel'
  if (!wheel && !['body', 'glass', 'rearGlass', 'lens'].includes(key)) {
    assert.ok(g.attributes.smoke, key + ' に smoke 属性がある')
  }
  total += tris(g) * (wheel ? 2 : 1)
}
assert.ok(total >= 20000 && total <= 50000, `LOD0 三角形数 ${Math.round(total)} が 20,000〜50,000 の範囲`)

// 車体の外形（ミラー・アンテナを除く主要部が寸法内に収まる）
car.body.computeBoundingBox()
const bb = car.body.boundingBox!
assert.ok(bb.max.x <= 1.74 && bb.min.x >= -1.74, '全長方向に大きくはみ出さない')
assert.ok(bb.max.y <= 1.96, 'アンテナ含め高さが妥当')
assert.ok(Math.abs(bb.max.z) <= 0.96 && Math.abs(bb.min.z) <= 0.96, 'ミラー含め幅が妥当')

// ウインカーは左右に分かれている
car.indicatorsL.computeBoundingBox()
car.indicatorsR.computeBoundingBox()
assert.ok(car.indicatorsL.boundingBox!.max.z < 0, '左ウインカーは左側')
assert.ok(car.indicatorsR.boundingBox!.min.z > 0, '右ウインカーは右側')

// ナンバーは写真どおり前が左寄り・後ろが右寄り
assert.ok(car.plateFront && car.plateFront.z! < 0, '前ナンバーは左寄り')
assert.ok(car.plateRear.z! > 0, '後ナンバーは右寄り')

// 交通モデル（近距離）と遠距離 LOD（クラスタリング）の三角形数
const trafficTris =
  tris(traffic.body) + tris(traffic.glass) + tris(traffic.rearGlass) +
  tris(traffic.lights) + tris(traffic.heads) + 4 * tris(traffic.wheel)
const farBody = clusterSimplify(traffic.body, 0.12)
const farTris = tris(farBody)
assert.ok(farTris < trafficTris / 4, '遠距離 LOD は十分に軽い')

console.log(
  `kei-wagon LOD0 ${Math.round(total)} tris / traffic ${Math.round(trafficTris)} tris / far-body ${Math.round(farTris)} tris`,
)
console.log('test-kei-wagon ok')
