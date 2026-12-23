/**
 * 夜の眩しさ対策（glare.ts）の検証。
 * 2026-12-19、春日通り・夜・高画質で営業中の店が白飛びし、路面の
 * ヘッドライト反射も眩しいと指摘された。広い面（店内・看板帯・壁看板）の
 * 発光上限がブルーム閾値を下回ること、雨・トンネルでもブルームが
 * 強くなりすぎないこと、濡れた路面の反射が鏡面になりすぎないことを確認する。
 *
 * 使い方: node tools/test-glare.ts
 */
import {
  beamRoadIlluminance,
  bloomParams,
  FOG_BEAM,
  HEADLIGHT_BASE_INTENSITY,
  headlightBoost,
  headlightGroundScale,
  HIGH_BEAM,
  LOW_BEAM,
  HEADLIGHT_FILL_RATIO,
  SHOP_SIGN_EMISSIVE,
  shopGlassEmissive,
  wetReflectionStrength,
  wetRoadParams,
} from '../apps/client/src/game/glare.ts'
import { QUALITY } from '../apps/client/src/game/quality.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

// ブルームは高・最高だけ（低・中の見た目はブルーム側では変わらない）
assert(QUALITY.low.bloom === false && QUALITY.mid.bloom === false, '低・中画質はブルームなし')
assert(QUALITY.high.bloom === true && QUALITY.ultra.bloom === true, '高・最高画質だけブルームあり')

// 夜・雨・トンネルの最悪条件でも強さ・半径が抑えられている
const nightRain = bloomParams(0, 1, 0)
assert(near(nightRain.threshold, 1.35), `夜の閾値は1.35（${nightRain.threshold}）`)
assert(nightRain.strength <= 0.4, `夜・雨の強さは0.4以下（${nightRain.strength}）`)
assert(nightRain.radius <= 0.3, `夜・雨の半径は0.3以下（${nightRain.radius}）`)
const worst = bloomParams(0, 1, 1)
assert(worst.strength <= 0.45, `夜・雨・トンネルでも強さ0.45以下（${worst.strength}）`)
const day = bloomParams(1, 0, 0)
assert(day.threshold >= 3, `昼の閾値は3以上で白線が光らない（${day.threshold}）`)
assert(day.strength < nightRain.strength, '昼の強さは夜より弱い')

// 店の発光上限（buildingMaterial.ts の係数から計算）が閾値を下回る
// 夜は windowGlow=1、day=0、shopLit=1、actLate=1 の営業中
const interior = 0.3 + 0.38 // 店内 base の係数
const ceilStrip = interior + 0.18 + 0.38 // 天井照明の帯（狭い面積）
const signBand = 0.16 + 0.62 // 看板帯
const vertSign = 0.16 + 0.66 // 袖看板
const wallSign = 0.14 + 0.68 // 繁華街の壁看板
const windowMax = 0.28 + 0.72 // 窓明かりの最大
for (const [name, v] of [
  ['店内', interior],
  ['天井照明の帯', ceilStrip],
  ['看板帯', signBand],
  ['袖看板', vertSign],
  ['壁看板', wallSign],
  ['窓明かり最大', windowMax],
] as const) {
  assert(v < nightRain.threshold, `${name}の上限${v.toFixed(2)}が夜の閾値${nightRain.threshold}未満`)
}
assert(SHOP_SIGN_EMISSIVE <= 0.25, `店看板の発光は0.25以下（${SHOP_SIGN_EMISSIVE}）`)
assert(shopGlassEmissive(1) <= 0.35, `店先ガラスの夜の発光は0.35以下（${shopGlassEmissive(1)}）`)
assert(shopGlassEmissive(0) < shopGlassEmissive(1), '店先ガラスは昼より夜が明るい')

// 濡れた路面: 粗さマップの水たまり（約0.23）が鏡面（0.1未満）にならない
const wet = wetRoadParams(1, false)
assert(wet.roughness >= 0.6, `濡れ路面の粗さ倍率は0.6以上（${wet.roughness}）`)
assert(0.23 * wet.roughness >= 0.14, `水たまりの実効粗さは0.14以上（${(0.23 * wet.roughness).toFixed(3)}）`)
assert(wet.envMapIntensity <= 1.4, `濡れ路面の環境反射は1.4以下（${wet.envMapIntensity}）`)
const dry = wetRoadParams(0, false)
assert(near(dry.roughness, 1) && near(dry.shade, 1), '乾いた路面は従来どおり')
const lite = wetRoadParams(1, true)
assert(lite.roughness === 1 && lite.envMapIntensity === 0, '低画質は濡れ路面の反射計算なし（従来どおり）')

// 車の映り込みとヘッドライト
assert(wetReflectionStrength(1, 1) <= 0.35, `映り込みの濃さは最大0.35以下（${wetReflectionStrength(1, 1)}）`)
assert(wetReflectionStrength(0, 1) === 0, '乾いていれば映り込みなし')
assert(headlightBoost(1, 0) <= 1.2, `雨のヘッドライト増しは+20%以下（${headlightBoost(1, 0)}）`)
assert(headlightBoost(0, 0) === 1, '通常時は増しなし')
assert(HEADLIGHT_FILL_RATIO === 0.75, `フォグ補助灯は主灯の75%（${HEADLIGHT_FILL_RATIO}）`)
// 白色ヘッドライトだけ地面照射が二倍。ハロゲン・黄色は従来どおり
assert(headlightGroundScale('white') === 2, `白色の地面照射は二倍（${headlightGroundScale('white')}）`)
assert(headlightGroundScale('halogen') === 1, `ハロゲンの地面照射は従来どおり（${headlightGroundScale('halogen')}）`)
assert(headlightGroundScale('yellow') === 1, `黄色の地面照射は従来どおり（${headlightGroundScale('yellow')}）`)

// ライトカット: ロービームとフォグ補助灯は円錐の上端が水平以下
// （aimDown >= angle）でライト位置より上を照らさず、
// パッシング（ハイビーム）だけはカットなしで上も照らす
assert(LOW_BEAM.aimDown >= LOW_BEAM.angle, `ロービームはライトカットあり（aimDown ${LOW_BEAM.aimDown} >= angle ${LOW_BEAM.angle}）`)
assert(FOG_BEAM.aimDown >= FOG_BEAM.angle, `フォグ補助灯は常時ライトカット（aimDown ${FOG_BEAM.aimDown} >= angle ${FOG_BEAM.angle}）`)
assert(HIGH_BEAM.aimDown < HIGH_BEAM.angle, `パッシングはライトカットなし（aimDown ${HIGH_BEAM.aimDown} < angle ${HIGH_BEAM.angle}）`)

// ヘッドライト遠距離化（2026-12-24）: 旧配光（半角0.4・下向き0.42・
// 減衰1.35・到達120m・白色150）は20m先が8m先の約1%まで落ちていた。
// 新主灯（白色64）は20m先で旧の10倍以上、30m先でも路面が見える明るさを保つ
const OLD_LOW_BEAM = { angle: 0.4, penumbra: 0.45, aimDown: 0.42, distance: 120, decay: 1.35 }
const old20 = beamRoadIlluminance(OLD_LOW_BEAM, 150, 20)
const newWhite = HEADLIGHT_BASE_INTENSITY * headlightGroundScale('white')
const new20 = beamRoadIlluminance(LOW_BEAM, newWhite, 20)
const new30 = beamRoadIlluminance(LOW_BEAM, newWhite, 30)
assert(new20 >= old20 * 10, `白色主灯20m先は旧配光の10倍以上（旧${old20.toFixed(4)} → 新${new20.toFixed(4)}）`)
assert(new30 > 0.01, `白色主灯30m先も路面が見える明るさ（${new30.toFixed(4)}）`)
assert(
  beamRoadIlluminance(LOW_BEAM, HEADLIGHT_BASE_INTENSITY, 30) > 0.005,
  'ハロゲン・黄色でも30m先まで届く',
)
// フォグ補助灯は旧ヘッドライト相当の配光で、単体でも12m先まで
// 旧ヘッドライト（白色150）の半分以上の明るさで地面に届く
const fog12 = beamRoadIlluminance(FOG_BEAM, newWhite * HEADLIGHT_FILL_RATIO, 12)
const old12 = beamRoadIlluminance(OLD_LOW_BEAM, 150, 12)
assert(fog12 >= old12 * 0.5, `フォグ単体12m先は旧ヘッドライトの半分以上（旧${old12.toFixed(4)} → フォグ${fog12.toFixed(4)}）`)
assert(FOG_BEAM.distance >= 90 && LOW_BEAM.distance >= 180, '主灯到達180m・フォグ到達90m')

console.log('全て合格')
