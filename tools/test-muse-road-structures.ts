/**
 * 道路構造物（高架・トンネル・路側設備）の配置判定・寸法のテスト。
 * 使い方: node tools/test-muse-road-structures.ts
 */
import {
  ASPHALT_OVERLAY_LENGTH,
  CROSS_GIRDER_STEP,
  EQUIPMENT_STEP,
  TUNNEL_STEP,
  asphaltAge,
  asphaltOverlayPhase,
  barrierKind,
  cushionDrumAt,
  curveSeverity,
  girderOffsets,
  laneCenters,
  pierKind,
  positionsInRange,
  roadHash01,
  twinPierOffsets,
} from '../apps/client/src/game/world/roadStructures.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// 配置は s の倍数で揃い、piece/タイル境目で欠け・二重にならない
const whole = positionsInRange(0, 1000, 100, 30, 0)
const pieces = [
  ...positionsInRange(0, 150, 100, 30, 0),
  ...positionsInRange(150, 620, 100, 30, 0),
  ...positionsInRange(620, 1000, 100, 30, 0),
]
check('区間を分けても配置が一致する', whole.join() === pieces.join())
check('端の margin 内には置かない', positionsInRange(0, 100, 50, 0, 12).join() === '50')
check('短い区間では置かない', positionsInRange(0, 20, 100, 0, 12).length === 0)
check('位相をずらせる', positionsInRange(0, 500, 500, 250, 25).join() === '250')

// 路面オーバーレイは20m周期と重ならない長さで、位相がエッジごとに違う
check('オーバーレイ長は20の倍数でない', ASPHALT_OVERLAY_LENGTH % 20 !== 0)
check('位相は範囲内', [1, 2, 3, 999].every((id) => {
  const ph = asphaltOverlayPhase(id)
  return ph >= 0 && ph < ASPHALT_OVERLAY_LENGTH
}))
check('位相は決定的', asphaltOverlayPhase(42) === asphaltOverlayPhase(42))
check('舗装の新旧は0〜1', [0, 5, 100, 12345].every((id) =>
  ['motorway', 'primary', 'residential'].every((k) => {
    const age = asphaltAge(id, k)
    return age >= 0 && age <= 1
  })))

// 橋脚の形式
check('広い高架は2柱式中心', pierKind(8, 16, 0.1) === 'twin')
check('高い所は円柱', pierKind(18, 10, 0.1) === 'round')
check('狭いランプは壁式', pierKind(6, 6, 0.1) === 'wall')
check('標準幅はT形', pierKind(8, 10, 0.1) === 't')
const [tl, tr] = twinPierOffsets(3.5)
check('2柱は footprint 内', Math.abs(tl) + 0.75 <= 3.5 / 2 + 0.01 && tr === -tl)

// 主桁は幅に応じて2〜7本、端から内側に収まる
for (const w of [5, 7.5, 10.5, 14, 21, 30]) {
  const offs = girderOffsets(w)
  check(`主桁 幅${w}m`, offs.length >= 2 && offs.length <= 7 &&
    Math.abs(offs[0]) < w / 2 && Math.abs(offs[offs.length - 1]) < w / 2 &&
    offs.every((o, i) => i === 0 || o > offs[i - 1]))
}
check('横桁は6m間隔', CROSS_GIRDER_STEP === 6)

// 遮音壁: 透明は高架だけ
check('高架の一部は透明', barrierKind(0.1, true, false) === 'clear')
check('高架でも大半は金属', barrierKind(0.9, true, false) === 'metal')
check('掘割は金属', barrierKind(0.1, false, true) === 'metal')
check('地上は金属', barrierKind(0.1, false, false) === 'metal')

// 設備間隔は実物の目安で過密でない
check('非常電話は約500m', EQUIPMENT_STEP.emergencyPhone === 500)
check('距離標は100m', EQUIPMENT_STEP.distanceMarker === 100)
check('電光掲示板は1km超間隔', EQUIPMENT_STEP.messageSign >= 1000)
check('非常口表示は100m', TUNNEL_STEP.emergencyExit === 100)
check('ジェットファンは100m超', TUNNEL_STEP.jetFan > 100)

// 車線中心
const mw = laneCenters(10.5, 2, true, 3.5)
check('首都高2車線の中心', mw.length === 2 && Math.abs(mw[0] + 1.75) < 1e-9 && Math.abs(mw[1] - 1.75) < 1e-9)
const gen = laneCenters(13, 4, false, 3.25, 1)
check('対面4車線の進行側', gen.length === 2 && gen.every((c) => c > 0 && c < 6.5))
const genRev = laneCenters(13, 4, false, 3.25, -1)
check('対面4車線の反対側は鏡像', genRev.join() === gen.map((c) => -c).join())
check('狭すぎる道では車線中心を出さない', laneCenters(3, 1, true, 3.5).length === 0)

// カーブ判定とドラム
check('直線は0', curveSeverity(0.3, 0.3) === 0)
check('方位の巻き戻しを跨いでも小さい', curveSeverity(Math.PI - 0.05, -Math.PI + 0.05) < 0.11)
check('幅のあるゼブラの鼻先にドラム', cushionDrumAt(120, 2.0))
check('細いゼブラには置かない', !cushionDrumAt(120, 1.0))
check('倍数でない位置には置かない', !cushionDrumAt(121, 2.0))

// ハッシュは決定的で0〜1
check('ハッシュ範囲', [0, 1, 99999].every((a) => {
  const v = roadHash01(a, 3, 7)
  return v >= 0 && v < 1
}))

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
