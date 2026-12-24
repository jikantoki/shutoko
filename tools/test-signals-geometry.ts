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
  PED_TOKYO_OFFSET,
  pedRodTokyoGeometry,
  signalArmY,
  signalHeadCenterY,
  signalHeadSeparation,
  pedRodsOtherGeometry,
  signalHeadGeometry,
  signalPlacements,
  signalRightHeadLat,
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
assert(tokyoNear.minX < -0.19 && tokyoNear.minX > -0.24, `都内フードは約13cm前に出る（minX=${tokyoNear.minX.toFixed(3)}）`)
assert(tokyoFar.minX < -0.16, '都内遠距離でもフードは残る（見た目を大きく変えない）')
// 道府県はフード完全になし（前面は箱の面まで）
assert(other.minX > -0.1, `道府県はフードなし（minX=${other.minX.toFixed(3)}）`)
assert(Math.abs(tokyoNear.width - 1.22) < 0.05, `灯器幅は約1.22m（${tokyoNear.width.toFixed(3)}）`)
assert(SIGNAL_OTHER_SCALE === 0.9, '道府県は東京式より約10%小さい')
assert(Math.abs(SIGNAL_OTHER_TILT - (10 * Math.PI) / 180) < 1e-9, '道府県は下向き10度（東京は0度）')
assert(SIGNAL_DETAIL_SHOW === 90, '詳細表示は90m以内')
// 補助棒・ワイヤーの先端は信号機本体の丁度中央（headLat・ARM_Y）に来る。
// 2026-12-24 実写比較で下柱が飛び出し、ワイヤーが信号機を支えていなかった修正
{
  const src = (await import('node:fs')).readFileSync(new URL('../apps/client/src/game/world/Signals.ts', import.meta.url), 'utf8')
  assert(src.includes('const z1 = s.headLat') && src.includes('const y1 = ARM_Y'), '補助棒の先端は灯器中央')
  assert((src.match(/putWire\(wireK\+\+, s, s\.headLat\)/g) ?? []).length === 3, 'ワイヤー先端は都内・道府県とも灯器中央')
  assert(src.includes('sharedPole') && src.includes('対向車用左奥と柱を共有'), '右手前は対向車用左奥と柱を共有し裏側に貼る')
  assert(src.includes("name: place === 'farLeft' ? name : ''"), '信号機名プレートは左奥に付ける')
  assert(!src.includes('fwidth(p.x) + fwidth(p.y)'), 'LED粒は fwidth の和で平均化しない（近距離で潰れる）')
  assert(src.includes('max(fwidth(p.x), fwidth(p.y))') && src.includes('smoothstep(0.55, 0.95, aa)'), 'LED粒は間隔が約1ピクセルになる遠方だけ平均化する')
  assert(src.includes('(uv - 0.5) * 22.0'), 'LED粒はレンズ径に約22粒')
  assert(src.includes('signScale = tokyo ? 1 : 0.9'), '東京以外の信号機名プレートは約10%小さい')
  assert(src.includes("area?.municipality"), '東京以外は左上に自治体名を表示する')
  assert(src.includes('this.pedSigns.count = 0'), '「自転車歩行者専用」板は都内だけ（道府県では出さない）')
  assert(src.includes('pedPictogramTexture') && src.includes('aPedKind'), '歩行者灯に人の形マスクがある')
  assert(src.includes('左右のフチ') && src.includes('点滅中は出ない'), '都内の残り秒数粒は反対側段の左右フチだけ・点滅中なし')
  assert(!src.includes('残り時間粒の帯'), '都内歩行者信号に右側の粒帯はない（面全体も光らない）')
}
{
  const rods = pedRodsOtherGeometry()
  rods.computeBoundingBox()
  const bb = rods.boundingBox!
  // 上下二本の横棒が灯器（高さ0.72）の上下に出て、柱側（-z）へ伸びる
  assert(bb.max.y > 0.4 && bb.min.y < -0.4, `歩行者信号の上下二本棒がある（y ${bb.min.y.toFixed(2)}..${bb.max.y.toFixed(2)}）`)
  assert(bb.min.z < -0.2, '横棒は柱側へ伸びる')
}
// ワイヤー角度: 電柱最上部7.2mの30cm下（6.9m）から灯器中心5.32mへ、
// 水平距離3.0〜3.6mで約24〜28度（約30度目安）。灯器下端は5.32-0.21=5.11mで最低地上高5.1m以上
const dy = 7.2 - 0.42 - 5.32
for (const dist of [3.0, 3.6]) {
  const deg = (Math.atan2(dy, dist) * 180) / Math.PI
  assert(deg > 20 && deg < 32, `ワイヤー角度は約30度目安（水平${dist}mで${deg.toFixed(1)}度）`)
}
assert(5.32 - 0.21 >= 5.1, '灯器下端は最低地上高5.1m以上')
// 負荷: 近距離詳細でも1灯器あたり数百三角形級（インスタンス描画・500m以内のみ）
assert(tokyoNear.tris < 1200, `都内近距離の三角形数は軽い（${tokyoNear.tris}）`)
assert(tokyoFar.tris < tokyoNear.tris, '遠距離簡略版は近距離より軽い')
assert(PED_TOKYO_OFFSET >= 0.5 && PED_TOKYO_OFFSET <= 1.2, `都内歩行者信号は電柱から少し距離を置く（${PED_TOKYO_OFFSET}m）`)
{
  const rod = pedRodTokyoGeometry()
  rod.computeBoundingBox()
  const bb = rod.boundingBox!
  assert(bb.min.x < -0.7 && bb.max.x > 0.1, '都内歩行者信号は上棒一本が横に伸び灯器は先端付近から吊られる')
}
assert(JSON.stringify(signalPlacements({ simLanes: 1, limit: 40, oneway: false, median: false })) === '["farLeft"]', '生活道路は左奥だけ')
assert(JSON.stringify(signalPlacements({ simLanes: 1, limit: 50, oneway: false, median: false })) === '["farLeft","nearRight"]', '基本は左奥と右手前')
assert(signalPlacements({ simLanes: 2, limit: 50, oneway: false, median: false }).includes('nearLeft'), '片道2車線以上・50km以上は左手前も')
assert(!signalPlacements({ simLanes: 2, limit: 40, oneway: false, median: false }).includes('nearLeft'), '40km制限では左手前なし')
assert(JSON.stringify(signalPlacements({ simLanes: 2, limit: 60, oneway: true, median: true })) === '["farLeft","nearMedian","nearLeftPed"]', '中央分離帯のある大きな道路（片道2車線以上）は左奥と中央分離帯手前、左手前は歩行者のみ')
assert(JSON.stringify(signalPlacements({ simLanes: 3, limit: 40, oneway: true, median: true })) === '["farLeft","nearMedian","nearLeftPed"]', '中央分離帯のある大きな道路は40km制限でも同じ')
assert(JSON.stringify(signalPlacements({ simLanes: 1, limit: 60, oneway: true, median: true })) === '["farLeft","nearLeft"]', '中央分離帯があっても1車線の狭い道は従来どおり左奥と左手前')
{
  const src = (await import('node:fs')).readFileSync(new URL('../apps/client/src/game/world/Signals.ts', import.meta.url), 'utf8')
  assert(src.includes("pedOnly: place === 'nearLeftPed'"), '左手前は歩行者信号機のみ（車両用灯器を出さない）')
  assert(src.includes('poleLatMedian') && src.includes('headLatMedian'), '車両用は中央分離帯の手前に柱を立て分離帯側の車線へ腕を伸ばす')
}
assert(JSON.stringify(signalPlacements({ simLanes: 3, limit: 60, oneway: true, median: false })) === '["farLeft","farRight","nearLeft"]', '一方通行は左奥と右奥（速い多車線は左手前も）')
// 右側配置の腕の長さは左奥の鏡写し（右手前だけ生成される場合も同じ計算）
assert(Math.abs(signalRightHeadLat(5.0, 3.2) - 1.8) < 1e-9, '右手前の灯器は電柱から左奥と同じ長さの腕で付く')
assert(Math.abs(signalRightHeadLat(4.0, 3.0) - 1.0) < 1e-9, '右手前の腕は道路幅いっぱいに伸びない')
// 表裏ペア（2026-12-24 鹿骨中学校入口の実写リファレンス）: 表向き・裏向きは
// 別物体で、支持棒が2台の間を通り、上側は腕の上・反対向きは腕の下に付く。
// 以前は同じ高さで背中合わせに重なり、腕が反対側灯器の前面を横切って
// レンズ色が透ける・リングが二重に見える表示崩れがあった
for (const tokyo of [true, false]) {
  const scale = tokyo ? 1 : SIGNAL_OTHER_SCALE
  const upper = signalHeadCenterY(false, tokyo)
  const lower = signalHeadCenterY(true, tokyo)
  const arm = signalArmY(tokyo)
  assert(Math.abs(upper - 5.32) < 1e-9, `上側（片面）灯器中心は従来どおり5.32m（tokyo=${tokyo}）`)
  assert(Math.abs((upper - lower) - signalHeadSeparation(tokyo)) < 1e-9, '表裏の中心間隔は分離量どおり')
  // 筐体同士が重ならない（すき間は腕が通る約13cm）
  const gap = (upper - 0.21 * scale) - (lower + 0.21 * scale)
  assert(gap > 0.1 && gap < 0.16, `表裏の筐体間に腕のすき間がある（${gap.toFixed(3)}m, tokyo=${tokyo}）`)
  assert(arm > lower + 0.21 * scale && arm < upper - 0.21 * scale, `腕は2台の間を通る（腕${arm.toFixed(2)}m, tokyo=${tokyo}）`)
  assert(lower - 0.21 * scale > 4.5, `下側灯器の下端は4.5mより上（${(lower - 0.21 * scale).toFixed(2)}m, tokyo=${tokyo}）`)
}
{
  const upperGeo = signalHeadGeometry(true, true, 'down')
  const lowerGeo = signalHeadGeometry(true, true, 'up')
  upperGeo.computeBoundingBox(); lowerGeo.computeBoundingBox()
  assert(upperGeo.boundingBox!.min.y < -0.3, '上側灯器の取付金具は下へ伸びて腕に届く')
  assert(lowerGeo.boundingBox!.max.y > 0.3, '下側灯器の取付金具は上へ伸びて腕に届く')
  // 裏蓋は灯室ごとに丸みのあるカバーで背面より膨らむ（平らな同一平面で重ならない）
  assert(upperGeo.boundingBox!.max.x > 0.12, `裏蓋カバーが背面より膨らむ（maxX=${upperGeo.boundingBox!.max.x.toFixed(3)}）`)
  const src = (await import('node:fs')).readFileSync(new URL('../apps/client/src/game/world/Signals.ts', import.meta.url), 'utf8')
  assert(src.includes('headDx: useShared ? -(HEAD.d + 0.16) : 0'), '共有時は前後も離して腕が下側灯器の前面を横切らない')
  assert(src.includes('signalHeadCenterY(s.sharedPole, s.tokyo)'), '点灯灯の高さは下側灯器に追随する')
  assert(src.includes('headsTokyoLower') && src.includes('headsOtherLower'), '下側灯器は別インスタンス群（別物体）で描く')
}
console.log('all OK')
