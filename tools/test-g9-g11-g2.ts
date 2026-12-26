/**
 * G9・G11・G2 の合成検証（実画面・実機の確認ではない）。
 *
 * G9: 駐車車両の接地影ゲート／大きさ、塗装色分布（白・黒・銀の実比率）
 * G11: タイヤ溝・サイドウォール／アーチ暗さの距離・画質ゲート
 * G2: ハレーション／ブルーム閾値の時刻位相プローブ
 *     （夕方に下げ、昼は高く、夜は抑える。G1 と二重に暖かくしない）
 *
 * 使い方: node tools/test-g9-g11-g2.ts
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PAINT_DISTRIBUTION,
  PARKED_SHADOW_ALPHA,
  PARKED_SHADOW_VIEW_DIST_M,
  TYRE_DETAIL_FADE_M,
  TYRE_DETAIL_FULL_M,
  archDarknessFactor,
  paintEntryForId,
  paintFamilyShare,
  parkedContactShadowEnabled,
  parkedContactShadowScale,
  treadGroove,
  tyreArchDetailFactor,
} from '../apps/client/src/game/vehicles/vehicleDetailPolicy.ts'
import {
  halationContribution,
  halationParamsForPhase,
  skyPhaseForSunElevation,
} from '../apps/client/src/game/rendering/colorGrade.ts'
import { bloomParams } from '../apps/client/src/game/glare.ts'
import { QUALITY } from '../apps/client/src/game/quality.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures++
    console.log(`NG: ${msg}`)
  } else {
    console.log(`OK: ${msg}`)
  }
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

// ---------------------------------------------------------------- G9 塗装色
{
  const total = PAINT_DISTRIBUTION.reduce((s, e) => s + e.weight, 0)
  assert(total === 100, `塗装分布の合計は100%（${total}）`)
  const white = paintFamilyShare('white')
  const black = paintFamilyShare('black')
  const silver = paintFamilyShare('silver')
  const grey = paintFamilyShare('grey')
  assert(white >= 30 && white <= 38, `白は約3割強（${white}%）`)
  assert(black >= 17 && black <= 23, `黒は約2割（${black}%）`)
  assert(silver >= 10 && silver <= 16, `銀は1割強（${silver}%）`)
  assert(white + black + silver + grey >= 72, `無彩色（白黒銀灰）は7割以上（${white + black + silver + grey}%）`)
  assert(white > black && black > silver, '白 > 黒 > 銀の順')
  for (const e of PAINT_DISTRIBUTION) {
    assert(e.weight >= 1 && e.weight <= 24, `${e.id} の比率が範囲内（${e.weight}%）`)
  }
  // 決定的: 同じ番号はいつも同じ色。大量サンプルでも分布に近い
  assert(paintEntryForId(12345).id === paintEntryForId(12345).id, '同じ車はいつも同じ色（決定的）')
  const counts = new Map<string, number>()
  const N = 20000
  for (let i = 0; i < N; i++) {
    const f = paintEntryForId(i * 7 + 1).family
    counts.set(f, (counts.get(f) ?? 0) + 1)
  }
  for (const [family, share] of [
    ['white', white],
    ['black', black],
    ['silver', silver],
  ] as const) {
    const got = ((counts.get(family) ?? 0) / N) * 100
    assert(Math.abs(got - share) < 2.5, `${family} の実抽選が分布に近い（${got.toFixed(1)}% vs ${share}%）`)
  }
  // 車種別上書き（タクシー黒・軽バン白銀）が残っていること
  const factory = readFileSync(join(root, 'apps/client/src/game/vehicles/CarFactory.ts'), 'utf8')
  assert(factory.includes("if (type === 'taxi') return TAXI_BLACK"), 'タクシーは黒固定のまま')
  assert(factory.includes("if (type === 'kei-van')"), '軽バンは白かシルバーのまま')
  assert(factory.includes('PAINT_DISTRIBUTION'), 'CarFactory が分布表を使う')
}

// ---------------------------------------------------------------- G9 駐車影
{
  assert(!parkedContactShadowEnabled(QUALITY.low.propDensity), `低画質（密度${QUALITY.low.propDensity}）は駐車影なし`)
  assert(parkedContactShadowEnabled(QUALITY.mid.propDensity), `中画質（密度${QUALITY.mid.propDensity}）は駐車影あり`)
  assert(parkedContactShadowEnabled(QUALITY.high.propDensity), '高画質は駐車影あり')
  assert(parkedContactShadowEnabled(QUALITY.ultra.propDensity), '最高画質は駐車影あり')
  assert(!parkedContactShadowEnabled(NaN), '密度が不正なら駐車影なし')
  const sedan = parkedContactShadowScale(4.7, 1.8)
  assert(near(sedan.x, 4.7 * 1.02) && near(sedan.z, 1.8 * 1.25), `影は車体の真下に絞る（${sedan.x.toFixed(2)}x${sedan.z.toFixed(2)}m）`)
  const kei = parkedContactShadowScale(3.4, 1.48)
  assert(kei.x < sedan.x && kei.z < sedan.z, '軽の影はセダンより小さい')
  assert(PARKED_SHADOW_ALPHA > 0.2 && PARKED_SHADOW_ALPHA < 0.45, `影の濃さは二重影にならない範囲（${PARKED_SHADOW_ALPHA}）`)
  assert(PARKED_SHADOW_VIEW_DIST_M <= 500, `影の表示距離は本体より手前（${PARKED_SHADOW_VIEW_DIST_M}m）`)
  const props = readFileSync(join(root, 'apps/client/src/game/world/Props.ts'), 'utf8')
  assert(props.includes('parkedShadows'), 'Props が駐車影をタイルでまとめる')
  assert(props.includes("shadowMesh.userData.wetReflect = 'exclude'"), '駐車影は濡れ路面反射（G3）に映さない')
  assert((props.match(/new THREE\.InstancedMesh\(\s*this\.parkedShadowGeo/g) ?? []).length === 1, '駐車影はタイルあたり1描画命令')
}

// ---------------------------------------------------------------- G11 ゲート
{
  assert(tyreArchDetailFactor(false, 5) === 0, '中画質以下はタイヤ・アーチ詳細なし')
  assert(tyreArchDetailFactor(true, 5) === 1, '高画質・近距離は詳細最大')
  assert(tyreArchDetailFactor(true, TYRE_DETAIL_FULL_M) === 1, `${TYRE_DETAIL_FULL_M}m までは最大`)
  const mid = tyreArchDetailFactor(true, (TYRE_DETAIL_FULL_M + TYRE_DETAIL_FADE_M) / 2)
  assert(mid > 0.4 && mid < 0.6, `中間距離でなめらかにフェード（${mid.toFixed(2)}）`)
  assert(tyreArchDetailFactor(true, TYRE_DETAIL_FADE_M) === 0, `${TYRE_DETAIL_FADE_M}m で消える`)
  assert(tyreArchDetailFactor(true, 500) === 0, '遠くの MOB には詳細を出さない')
  assert(tyreArchDetailFactor(true, 500, true) === 1, '自車は距離によらず対象')
  assert(tyreArchDetailFactor(false, 5, true) === 0, '自車でも中画質以下は出さない')
  assert(tyreArchDetailFactor(true, NaN) === 0, '距離が不正なら出さない')
  // 溝: 縦溝の位置で暗く、ブロックの山で明るい。回転で位相が流れる
  const grooveAt = treadGroove(Math.PI / 36, 0.18)
  const blockAt = treadGroove(0, 0)
  assert(grooveAt > 0.7, `縦溝の位置は暗い（${grooveAt.toFixed(2)}）`)
  assert(blockAt < grooveAt, `ブロック上面は溝より明るい（${blockAt.toFixed(2)}）`)
  for (let i = 0; i < 36; i++) {
    const g = treadGroove((i / 36) * Math.PI * 2, 0.4)
    assert(g >= 0 && g <= 1, `溝の値が範囲内（${g.toFixed(2)}）`)
    if (failures) break
  }
  // アーチ: 上・奥ほど暗く、詳細0では従来どおり
  assert(archDarknessFactor(0, 1, 1) === 1, '詳細なしではアーチは従来どおり')
  assert(archDarknessFactor(1, 1, 1) < archDarknessFactor(1, 0, 0), 'アーチ天井・奥は下端より暗い')
  assert(archDarknessFactor(1, 0, 0) === 1, 'アーチ下端は照り返しを残す')
  assert(archDarknessFactor(1, 1, 1) > 0, 'アーチが真っ黒に潰れない')
  const factory = readFileSync(join(root, 'apps/client/src/game/vehicles/CarFactory.ts'), 'utf8')
  assert(factory.includes('injectTyreDetailShader'), 'ホイールに溝・サイドウォール詳細がある')
  assert(factory.includes('vArch'), 'ボディにアーチ暗さがある')
  assert(factory.includes('aPedal'), 'ペダリング（P11）の印が残っている')
  const traffic = readFileSync(join(root, 'apps/client/src/game/vehicles/TrafficRenderer.ts'), 'utf8')
  assert(traffic.includes('setTyreArchDetailEnabled(on)'), '高画質ゲートが配線されている')
  assert(traffic.includes("contactMesh.userData.wetReflect = 'exclude'"), 'MOB 接地影の G3 除外が残っている')
  assert(traffic.includes('advancePedalPhase'), 'ペダリング（P11）の駆動が残っている')
}

// ---------------------------------------------------------------- G2 ブルーム
{
  // 代表位相: 昼（高度35度）/ 夕方（2度）/ 薄明（-4度）/ 夜（-15度）
  const dayAt = (el: number) => {
    // DayNight.ts: day = smoother(-6, 18, el)
    const t = Math.min(1, Math.max(0, (el + 6) / 24))
    return t * t * t * (t * (t * 6 - 15) + 10)
  }
  const probe = (el: number) => {
    const phase = skyPhaseForSunElevation(el)
    return bloomParams(dayAt(el), 0, 0, phase.sunset)
  }
  const day = probe(35)
  const evening = probe(2)
  const twilight = probe(-4)
  const night = probe(-15)
  console.log(
    `ブルーム閾値 昼${day.threshold.toFixed(2)} 夕方${evening.threshold.toFixed(2)} ` +
      `薄明${twilight.threshold.toFixed(2)} 夜${night.threshold.toFixed(2)}`,
  )
  assert(day.threshold >= 3, `昼の閾値は高い（${day.threshold.toFixed(2)}）`)
  assert(evening.threshold < night.threshold, `夕方の閾値は夜より低い（${evening.threshold.toFixed(2)} < ${night.threshold.toFixed(2)}）`)
  assert(evening.threshold > 1.0, `夕方でも窓明かり上限1.0は超える（${evening.threshold.toFixed(2)}）`)
  assert(near(night.threshold, 1.35), `夜の閾値は従来どおり1.35（${night.threshold.toFixed(2)}）`)
  assert(night.strength <= 0.31, `夜の強さは抑えたまま（${night.strength.toFixed(2)}）`)
  assert(evening.strength > day.strength, '夕方の強さは昼より強い')
  assert(twilight.threshold < day.threshold, '薄明の閾値は昼より低い')
  // 最悪条件でも上限を超えない
  const worst = bloomParams(0.2, 1, 1, 1)
  assert(worst.strength <= 0.45 && worst.radius <= 0.34, `夕方・雨・トンネルでも上限内（強さ${worst.strength.toFixed(2)} 半径${worst.radius.toFixed(2)}）`)
  assert(worst.threshold >= 1.05, `閾値の下限を割らない（${worst.threshold.toFixed(2)}）`)
  // sunset 未指定（従来呼び出し）でも壊れない
  const legacy = bloomParams(0, 1, 0)
  assert(near(legacy.threshold, 1.35) && legacy.strength <= 0.4, '従来呼び出し（夜・雨）は従来どおり')
}

// ---------------------------------------------------------------- G2 ハレーション
{
  const probe = (el: number, fxLevel = 2, cloud = 0) =>
    halationParamsForPhase({ ...skyPhaseForSunElevation(el), cloud, fxLevel })
  const day = probe(35)
  const evening = probe(2)
  const twilight = probe(-4)
  const night = probe(-15)
  console.log(
    `ハレーション閾値/強さ 昼${day.threshold.toFixed(2)}/${day.strength.toFixed(3)} ` +
      `夕方${evening.threshold.toFixed(2)}/${evening.strength.toFixed(3)} ` +
      `薄明${twilight.threshold.toFixed(2)}/${twilight.strength.toFixed(3)} ` +
      `夜${night.threshold.toFixed(2)}/${night.strength.toFixed(3)}`,
  )
  assert(evening.threshold < night.threshold && night.threshold < day.threshold, '閾値は夕方 < 夜 < 昼')
  assert(evening.strength > night.strength && night.strength > day.strength, '強さは夕方 > 夜 > 昼')
  assert(twilight.strength > night.strength, '薄明でもにじみが残る')
  assert(probe(2, 0).strength === 0 && probe(2, 1).strength === 0, 'fxLevel<2（低・中）では無効')
  assert(probe(2, 3).strength > 0, 'fxLevel=3（最高）でも有効')
  assert(probe(2, 2, 1).strength < evening.strength, '曇天の夕方は弱まる')
  // G1 と二重に暖かくしない: 夕方は暖色混ぜ率が昼より低い
  assert(evening.warmMix < day.warmMix, `夕方の暖色混ぜ率は昼より低い（${evening.warmMix.toFixed(2)} < ${day.warmMix.toFixed(2)}）`)
  // 明るい光源の芯だけが対象。看板帯・窓明かり・白壁はにじまない
  const signBand = halationContribution([0.78, 0.7, 0.55], evening)
  assert(signBand.every((v) => v === 0), '看板帯（上限0.82級）は夕方でもにじまない')
  const windowGlow = halationContribution([0.95, 0.8, 0.6], evening)
  assert(windowGlow.every((v) => v === 0), '窓明かり（約1.0）は夕方でもにじまない')
  const lamp = halationContribution([2.2, 1.7, 1.1], evening)
  assert(lamp[0] > lamp[1] && lamp[1] > lamp[2] && lamp[0] > 0, `街灯の芯は暖色ににじむ（${lamp.map((v) => v.toFixed(3)).join(',')}）`)
  assert(lamp[0] <= evening.strength, '加算は強さで頭打ち（白飛びしない）')
  const lampDay = halationContribution([2.2, 1.7, 1.1], day)
  assert(lampDay[0] < lamp[0] * 0.3, '昼は同じ光源でもほぼにじまない')
  const water = halationContribution([1.6, 1.1, 0.7], evening)
  assert(water[0] > 0, '夕方の水面反射の芯もにじむ')
  const pass = readFileSync(join(root, 'apps/client/src/game/rendering/outputGradePass.ts'), 'utf8')
  assert(pass.includes('halation(vUv)'), 'グレードパスにハレーションがある')
  assert(pass.includes('fxLevel >= 2.0'), 'ハレーションは fxLevel>=2 の段にある')
}

if (failures) {
  console.log(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て OK')
