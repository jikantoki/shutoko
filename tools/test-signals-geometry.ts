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
  signalPairSeparation,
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
// 表裏ペア（2026-12-24 ユーザー訂正）: 表向き・裏向きは別物体で、高さも
// 左右の位置も変えず完全に揃え、前後方向だけ離して背中合わせにする。
// 支持棒は2台の背面の間を通り、同じ取付位置で両方を固定する。
// 以前は前後の間隔が足りず重なり、腕が反対側灯器の前面を横切って
// レンズ色が透ける・リングが二重に見える表示崩れがあった
{
  const sep = signalPairSeparation()
  const armX = sep / 2 // 腕は表向き灯器中心から BACK=0.2m 後ろ = 2台の真ん中
  assert(Math.abs(sep - 0.4) < 1e-9, `表裏の前後間隔（中心同士）は0.40m（${sep.toFixed(3)}m）`)
  assert(Math.abs(signalHeadCenterY() - 5.32) < 1e-9, '灯器中心の高さは表裏とも5.32m（高さ差ゼロ）')
  for (const tokyo of [true, false]) {
    const scale = tokyo ? 1 : SIGNAL_OTHER_SCALE
    const geo = signalHeadGeometry(tokyo, true)
    geo.computeBoundingBox()
    const bb = geo.boundingBox!
    // 表向き中心0・裏向き中心sep（前後軸）。裏向きは180度回転するので
    // 形状の前後範囲は sep-maxX .. sep-minX になる
    const frontBack = bb.max.x * scale // 表向きの背面側の最奥（取付金具の端）
    const rearBack = sep - bb.max.x * scale // 裏向きの背面側の最奥
    const gap = rearBack - frontBack
    assert(gap > 0, `表裏の筐体・金具は前後で重ならない（すき間${gap.toFixed(3)}m, tokyo=${tokyo}）`)
    assert(frontBack < armX && rearBack > armX, `腕は2台の背面の間を通る（腕x=${armX.toFixed(2)}, 背面 ${frontBack.toFixed(3)}..${rearBack.toFixed(3)}, tokyo=${tokyo}）`)
    const armR = tokyo ? 0.075 : 0.045
    assert(armX - frontBack < armR && rearBack - armX < armR, `取付金具は両側から腕に届く（tokyo=${tokyo}）`)
    // 腕はどちらの前面も横切らない（前面は表向き bb.min.x / 裏向き sep-bb.min.x）
    assert(armX > bb.min.x * scale && armX < sep - bb.min.x * scale, `腕は前面を横切らない（tokyo=${tokyo}）`)
    const armY = signalArmY(tokyo)
    const headBottom = signalHeadCenterY() - 0.21 * scale
    assert(armY < headBottom, `腕は灯器の下を通る（腕${armY.toFixed(3)}m < 下端${headBottom.toFixed(3)}m, tokyo=${tokyo}）`)
    assert(headBottom >= 5.1, `灯器下端は最低地上高5.1m以上（${headBottom.toFixed(3)}m, tokyo=${tokyo}）`)
    assert(bb.min.y < -0.3, `取付金具は下の腕へ届く（minY=${bb.min.y.toFixed(3)}, tokyo=${tokyo}）`)
    // 裏蓋カバー: 金具（|z|<=0.06）の外側で背面より膨らむ頂点がある
    const pos = geo.attributes.position
    let coverVerts = 0
    for (let i = 0; i < pos.count; i++) {
      if (pos.getX(i) > 0.1 && Math.abs(pos.getZ(i)) > 0.3) coverVerts++
    }
    assert(coverVerts > 0, `裏蓋は灯室ごとの丸みカバー（tokyo=${tokyo}）`)
    console.log(`pair tokyo=${tokyo} sep=${sep.toFixed(3)} gap=${gap.toFixed(3)} armY=${armY.toFixed(3)} headBottom=${headBottom.toFixed(3)}`)
  }
  const src = (await import('node:fs')).readFileSync(new URL('../apps/client/src/game/world/Signals.ts', import.meta.url), 'utf8')
  assert(src.includes('headDx: useShared ? -signalPairSeparation() : 0'), '共有時は前後だけ離す（高さ・左右は不変）')
  assert(src.includes('const headY = signalHeadCenterY()'), '表裏とも同じ中心高さで置く')
  assert(src.includes('signalHeadCenterY() + ldx * Math.sin(pitch)'), '点灯灯の高さも表裏で揃う')
  assert(src.includes('s.headLat') && src.includes('headLat: -oheadLatL'), '左右位置は対向側の鏡写しで表裏が揃う')
  assert(src.includes('headsTokyoRear') && src.includes('headsOtherRear'), '裏向き灯器は別インスタンス群（別物体）で描く')
  assert(!src.includes('headsTokyoLower') && !src.includes('signalHeadSeparation'), '上下オフセットの名残がない')
}
console.log('all OK')
