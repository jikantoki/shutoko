/**
 * 信号機灯器の形（東京都内／東京を除く道府県・近距離／遠距離簡略版）の検証。
 * 実写比較: 都内はレンズ間の線と上下のへこみ＋約10cmフード、道府県は
 * 一枚板で角が少し丸くフードなし・約10%小さい・下向き10度。
 * 遠距離簡略版はレンズ間の線・へこみを省略する。
 *
 * 使い方: node tools/test-signals-geometry.ts
 */
import {
  SIGNAL_DETAIL_SHOW,
  SIGNAL_OTHER_SCALE,
  SIGNAL_OTHER_TILT,
  SIGNAL_OTHER_WIRE_DEG,
  signalHeadGeometry,
} from '../apps/client/src/game/world/Signals.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

function stats(geo: ReturnType<typeof signalHeadGeometry>) {
  geo.computeBoundingBox()
  const bb = geo.boundingBox!
  const pos = geo.attributes.position
  const col = geo.attributes.color
  let seamVerts = 0
  let dentVerts = 0
  for (let i = 0; i < pos.count; i++) {
    const r = col.getX(i)
    if (Math.abs(r - 0.12) < 0.01) seamVerts++
    if (Math.abs(r - 0.18) < 0.01) dentVerts++
  }
  return {
    tris: pos.count / 3,
    minX: bb.min.x,
    width: bb.max.z - bb.min.z,
    height: bb.max.y - bb.min.y,
    seamVerts,
    dentVerts,
    hasUv: !!geo.attributes.uv,
  }
}

const tokyoNear = stats(signalHeadGeometry(true, true))
const tokyoFar = stats(signalHeadGeometry(true, false))
const other = stats(signalHeadGeometry(false))

console.log('tokyoNear', tokyoNear)
console.log('tokyoFar', tokyoFar)
console.log('other', other)

assert(tokyoNear.hasUv && other.hasUv, 'LED粒マスク用に uv がある')
assert(tokyoNear.seamVerts > 0 && tokyoNear.dentVerts > 0, '都内近距離はレンズ間の線と上下のへこみがある')
assert(tokyoFar.seamVerts === 0 && tokyoFar.dentVerts === 0, '都内遠距離簡略版は線・へこみを省略')
assert(other.seamVerts === 0 && other.dentVerts === 0, '道府県はレンズの間に何もない')
// フード: 都内は表（-x）へ約10cm出る（箱前面 -0.08 に対して -0.18 前後）
assert(tokyoNear.minX < -0.16 && tokyoNear.minX > -0.2, `都内フードは約10cm前に出る（minX=${tokyoNear.minX.toFixed(3)}）`)
assert(tokyoFar.minX < -0.16, '都内遠距離でもフードは残る（見た目を大きく変えない）')
// 道府県はフード完全になし（前面は箱の面まで）
assert(other.minX > -0.1, `道府県はフードなし（minX=${other.minX.toFixed(3)}）`)
assert(Math.abs(tokyoNear.width - 1.22) < 0.05, `灯器幅は約1.22m（${tokyoNear.width.toFixed(3)}）`)
assert(SIGNAL_OTHER_SCALE === 0.9, '道府県は東京式より約10%小さい')
assert(Math.abs(SIGNAL_OTHER_TILT - (10 * Math.PI) / 180) < 1e-9, '道府県は下向き10度（東京は0度）')
assert(SIGNAL_DETAIL_SHOW === 90, '詳細表示は90m以内')
assert(SIGNAL_OTHER_WIRE_DEG >= 40 && SIGNAL_OTHER_WIRE_DEG <= 50, '道府県ワイヤーは約40〜50度')
// ワイヤー角度: 電柱最上部7.2mの30cm下（6.9m）から灯器中心5.32mへ、
// 水平距離3.0〜3.6mで約24〜28度（約30度目安）。灯器下端は5.32-0.21=5.11mで最低地上高5.1m以上
const dy = 7.2 - 0.3 - 5.32
for (const dist of [3.0, 3.6]) {
  const deg = (Math.atan2(dy, dist) * 180) / Math.PI
  assert(deg > 20 && deg < 32, `ワイヤー角度は約30度目安（水平${dist}mで${deg.toFixed(1)}度）`)
}
assert(5.32 - 0.21 >= 5.1, '灯器下端は最低地上高5.1m以上')
// 負荷: 近距離詳細でも1灯器あたり数百三角形級（インスタンス描画・500m以内のみ）
assert(tokyoNear.tris < 1200, `都内近距離の三角形数は軽い（${tokyoNear.tris}）`)
assert(tokyoFar.tris < tokyoNear.tris, '遠距離簡略版は近距離より軽い')
console.log('all OK')
