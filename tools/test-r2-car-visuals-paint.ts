/**
 * 車両質感（carVisuals）の検証。Muse 19。
 *
 * 夜間の黒塗装が「グレー化や自己発光なしに、映り込みだけで形が読める」
 * ことを数値で確認する。GLSL と同じ式の CPU ミラーを使う。
 *
 * 使い方: node tools/test-r2-car-visuals-paint.ts
 */
import {
  PAINT_FINISHES,
  analyticEnvColors,
  analyticEnvRadiance,
  fresnelSchlick,
  lampHighlight,
  wetRoughness,
  LAMP_SPACING_MOTORWAY,
  LAMP_SPACING_TUNNEL,
} from '../apps/client/src/game/vehicles/carVisuals/carVisuals.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

const night = analyticEnvColors({ night: 1, sunset: 0, tunnel: 0, wet: 0, rain: 0, cloud: 0 })
const day = analyticEnvColors({ night: 0, sunset: 0, tunnel: 0, wet: 0, rain: 0, cloud: 0 })
const sunset = analyticEnvColors({ night: 0.25, sunset: 1, tunnel: 0, wet: 0, rain: 0, cloud: 0 })
const tunnel = analyticEnvColors({ night: 1, sunset: 0, tunnel: 1, wet: 0, rain: 0, cloud: 0 })

// 夜: 地平線（街明かり）と路面の照り返しが天頂より明るい
// → ドア側面・フェンダーに水平の明帯が映り、曲面が読める
assert(lum(analyticEnvRadiance(0, night)) > lum(analyticEnvRadiance(1, night)) * 3,
  `夜の地平線反射は天頂の3倍超 (${lum(analyticEnvRadiance(0, night)).toFixed(3)} vs ${lum(analyticEnvRadiance(1, night)).toFixed(3)})`)
assert(lum(analyticEnvRadiance(-0.6, night)) > lum(analyticEnvRadiance(1, night)),
  '夜の路面照り返しは天頂より明るい（下部パネルの階調）')

// 黒塗装の映り込み: 正面は暗く（黒のまま）、斜め・縁では明るい（形が出る）
const nightBoost = 2.05
const envHorizon = lum(analyticEnvRadiance(0.05, night))
const frontal = envHorizon * fresnelSchlick(0.045, 0.95) * nightBoost
const grazing = envHorizon * fresnelSchlick(0.045, 0.25) * nightBoost
assert(frontal < 0.03, `黒塗装の正面反射は暗いまま (${frontal.toFixed(3)})`)
assert(grazing > frontal * 6, `斜めから見た縁の反射は正面の6倍超 (${grazing.toFixed(3)})`)
assert(grazing > 0.05, `夜でも縁の映り込みが視認できる明るさ (${grazing.toFixed(3)})`)

// 昼: 空反射が十分明るく、白塗装でも反射分で白飛びしない
const dayEnv = lum(analyticEnvRadiance(0.4, day))
assert(dayEnv > 0.25, `昼の空反射は明るい (${dayEnv.toFixed(3)})`)
assert(dayEnv * fresnelSchlick(0.045, 0.9) * 0.85 < 0.05, '昼・正面の反射追加分は小さい（白飛びしない）')

// 夕方: 地平線が暖色に寄る
const sunsetH = analyticEnvRadiance(0, sunset)
assert(sunsetH[0] > sunsetH[2] * 1.8, `夕方の地平線反射は暖色 (${sunsetH.map((v) => v.toFixed(2)).join(',')})`)

// トンネル: 空（天頂）反射が抑えられ、壁面の暖色が残る
assert(lum(analyticEnvRadiance(1, tunnel)) < lum(analyticEnvRadiance(1, day)) * 0.2,
  'トンネルでは空の反射が抑制される')
assert(lum(analyticEnvRadiance(0, tunnel)) > lum(analyticEnvRadiance(1, tunnel)) * 2,
  'トンネルでは壁・照明側の反射が残る')

// 街灯ハイライト: 真横（真下通過時）にルーフで最大、離れると消える
const roofN: [number, number, number] = [0, 1, 0]
const viewRear: [number, number, number] = [-0.72, 0.45, 0.53]
const vLen = Math.hypot(...viewRear)
const view: [number, number, number] = [viewRear[0] / vLen, viewRear[1] / vLen, viewRear[2] / vLen]
const roofPt: [number, number, number] = [0, 1.5, 0]
// 後方視点では、街灯が少し前方にあるときにルーフの反射が最大になり、
// 通過して後方へ去ると消える（光がボディを後方へ流れる）
const approaching = lampHighlight(roofN, view, roofPt, 10, -1)
const under = lampHighlight(roofN, view, roofPt, 0, -1)
const passed = lampHighlight(roofN, view, roofPt, -25, -1)
assert(approaching > under && under > passed,
  `街灯ハイライトは接近時に最大で通過後に消える (${approaching.toFixed(3)} > ${under.toFixed(3)} > ${passed.toFixed(3)})`)
assert(passed < approaching * 0.25, '街灯を過ぎると自然に消える')
assert(LAMP_SPACING_MOTORWAY === 45 && LAMP_SPACING_TUNNEL === 6,
  '街灯間隔は RoadBuilder の実配置（首都高45m・トンネル6m）と一致')

// 塗装フィニッシュの差別化
assert(PAINT_FINISHES.solid.flake === 0 && PAINT_FINISHES.metallic.flake === 1, 'ソリッド/メタリックのフレーク差')
assert(PAINT_FINISHES.pearl.pearl === 1 && PAINT_FINISHES.pearl.iridescence > PAINT_FINISHES.metallic.iridescence,
  'パールは色移りが強い')
assert(PAINT_FINISHES.matte.clearcoat < 0.1 && PAINT_FINISHES.matte.roughness > 0.7, 'マットはクリア層ほぼなし・粗い')
assert(PAINT_FINISHES.satin.clearcoat > PAINT_FINISHES.matte.clearcoat &&
  PAINT_FINISHES.satin.clearcoat < PAINT_FINISHES.solid.clearcoat, 'サテンは中間')
assert(PAINT_FINISHES.chrome.metalness === 1 && PAINT_FINISHES.chrome.roughness < 0.1, 'クロームは金属・低粗さ')
for (const [name, p] of Object.entries(PAINT_FINISHES)) {
  if (name !== 'chrome') assert(p.metalness === 0, `${name} の金属度は0（塗装色が沈まない）`)
}

// 濡れ: 粗さが下がり、乾くと戻る
assert(wetRoughness(0.3, 1) < 0.18, `濡れると粗さが下がる (${wetRoughness(0.3, 1).toFixed(3)})`)
assert(Math.abs(wetRoughness(0.3, 0) - 0.3) < 1e-9, '乾けば元の粗さに戻る')
assert(wetRoughness(0.3, 0.5) > wetRoughness(0.3, 1), '濡れ具合で段階的に変わる')

console.log('全てOK')
