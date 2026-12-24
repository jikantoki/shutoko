import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareImages, decodePng, encodePng, inspectShot, luminanceStats } from '../imageCompare.mjs'

const make = (fn, width = 160, height = 90) => {
  const data = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(fn(x, y), (y * width + x) * 3)
  return { width, height, data }
}
const scene = (x, y) => (y < 30 ? [120, 170, 230] : (x >> 4) % 2 ? [90, 90, 95] : [150, 140, 130])

test('PNG の書き込みと読み込みで画素が変わらない', () => {
  const a = make((x, y) => [x, y * 2, (x * y) & 255])
  assert.deepEqual(decodePng(encodePng(a)).data, a.data)
})
test('同じ画像は差なし、建物が消えた領域だけ差が出る', () => {
  const a = make(scene)
  assert.equal(compareImages(a, a).changedRatio, 0)
  const b = make((x, y) => (x > 110 && y > 30 && y < 60 ? [120, 170, 230] : scene(x, y)))
  const r = compareImages(a, b)
  assert.ok(r.changedRatio > 0.05 && r.regions['右中'] > 0.5 && r.regions['左下'] === 0)
  assert.ok(r.ssim < 0.99 && r.edgeSimilarity < 1)
})
test('続けて撮った2枚で動いている部分は比較から外す', () => {
  const water = (v) => make((x, y) => (y > 60 ? [v, v, v] : scene(x, y)))
  const r = compareImages(water(60), water(120), { baseNoise: water(100), headNoise: water(70) })
  assert.equal(r.changedRatio, 0)
  assert.ok(r.maskedRatio > 0.3)
})
test('大きさの違う画像は比較不能', () => assert.equal(compareImages(make(scene), make(scene, 100, 50)).comparable, false))
test('単色の画面・真っ黒な車体・白飛びを候補に挙げる', () => {
  const at = (img, extra = {}) => inspectShot({ id: 't', hour: 12, tunnel: 0, stats: luminanceStats(img, { x: 0.5, y: 0.7, half: 0.08 }), ...extra }).map((f) => f.id)
  assert.ok(at(make(() => [10, 16, 32])).includes('image-blank'))
  assert.ok(at(make((x, y) => (Math.abs(x - 80) < 16 && Math.abs(y - 63) < 9 ? [2, 2, 2] : scene(x, y)))).includes('image-black-car'))
  assert.ok(at(make((x, y) => (y < 40 ? [255, 255, 255] : scene(x, y)))).includes('image-overexposed'))
  assert.deepEqual(at(make(scene)), [])
})
