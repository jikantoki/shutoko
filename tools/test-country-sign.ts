/**
 * カントリーサイン（境界標識）と行政界判定のテスト。
 * 使い方: node tools/test-country-sign.ts
 *
 * 合成した行政界（西=東京都千代田区、東=東京都中央区、北=埼玉県川口市）
 * と道路で、区界・県境の遷移検出、安定判定、重複除去を確かめる。
 * あわせて実データ（extras/boundaries.json）が読めて、既知の地点の
 * 所属が合うことも確かめる。
 */
import { readFileSync } from 'node:fs'
import { BoundaryIndex, type BoundaryData } from '../apps/client/src/game/world/boundaries.ts'
import {
  countrySignNames,
  findCountrySigns,
  type CountrySignEdge,
} from '../apps/client/src/game/world/countrySign.ts'
import {
  COUNTRY_PLATE_BOTTOM, COUNTRY_PLATE_H, COUNTRY_PLATE_MAX_OVERHANG,
  COUNTRY_PLATE_MIN_OVERHANG, COUNTRY_PLATE_W,
  countrySignEmblemColor, countrySignEnglish, countrySignPlateOverhang,
} from '../apps/client/src/game/world/countrySignLabel.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// 合成行政界: x<0 が千代田区、x>=0 かつ z>=0 が中央区、z<0 が川口市
const rect = (x0: number, z0: number, x1: number, z1: number) => [x0, z0, x1, z0, x1, z1, x0, z1]
const data: BoundaryData = {
  areas: [
    ['東京都', '', 4],
    ['埼玉県', '', 4],
    ['東京都', '千代田区', 7],
    ['東京都', '中央区', 7],
    ['埼玉県', '川口市', 7],
  ],
  rings: [
    [0, rect(-1000, 0, 1000, 1000)],
    [1, rect(-1000, -1000, 1000, 0)],
    [2, rect(-1000, 0, 0, 1000)],
    [3, rect(0, 0, 1000, 1000)],
    [4, rect(-1000, -1000, 1000, 0)],
  ],
}
const index = new BoundaryIndex(data)

check('西は千代田区', index.areaAt(-100, 100)?.municipality === '千代田区')
check('東は中央区', index.areaAt(100, 100)?.municipality === '中央区')
check('北（z<0）は川口市', index.areaAt(100, -100)?.municipality === '川口市')
check('東京都内判定', index.inTokyo(-100, 100) && !index.inTokyo(100, -100))
check('範囲外は null', index.areaAt(5000, 5000) === null)
check('正確な判定も合う', index.contains(3, 100, 100) && !index.contains(3, -100, 100))

/** 直線エッジを作る */
function edge(
  kind: string,
  x0: number, z0: number, x1: number, z1: number,
  over: Partial<CountrySignEdge> = {},
): CountrySignEdge {
  const length = Math.hypot(x1 - x0, z1 - z0)
  return {
    kind,
    link: false,
    tunnel: false,
    length,
    xs: [x0, x1],
    ys: [0, 0],
    zs: [z0, z1],
    cum: [0, length],
    ...over,
  }
}

// 区界を東へまたぐ都道: 中央区の標識が1枚、県境ではない
const ward = findCountrySigns([edge('primary', -300, 100, 300, 100)], index)
check('区界で1枚立つ', ward.length === 1)
check('入る側は中央区', ward[0] && index.areas[ward[0].area].municipality === '中央区')
check('区界は県境ではない', ward[0] && !ward[0].prefectureBorder)
check('境界位置は x=0 付近', ward[0] && Math.abs(ward[0].x) < 15)

// 逆向き（西へ）: 千代田区の標識が立つ（両方向から見える）
const back = findCountrySigns([edge('primary', 300, 100, -300, 100)], index)
check('逆向きも1枚立つ', back.length === 1 && index.areas[back[0].area].municipality === '千代田区')

// 県境を北へまたぐ国道: 川口市で県境フラグが立つ
const pref = findCountrySigns([edge('trunk', 100, 300, 100, -300)], index)
check('県境で1枚立つ', pref.length === 1)
check('入る側は川口市', pref[0] && index.areas[pref[0].area].municipality === '川口市')
check('県境フラグが立つ', pref[0] && pref[0].prefectureBorder)
check('県境位置は z=0 付近', pref[0] && Math.abs(pref[0].z) < 15)

// 高速道路: 県境だけ立てて都県名だけ（市・区名は出さない）
const mwPref = findCountrySigns([edge('motorway', 100, 300, 100, -300)], index)
check('高速の県境で1枚立つ', mwPref.length === 1)
check('高速は都県名だけの1段',
  mwPref[0] && mwPref[0].prefectureOnly &&
  JSON.stringify(countrySignNames(mwPref[0], index.areas[mwPref[0].area])) === JSON.stringify(['埼玉県']))
check('高速の区界では立てない', findCountrySigns([edge('motorway', -300, 100, 300, 100)], index).length === 0)
check('一般道の県境は2段のまま',
  pref[0] && JSON.stringify(countrySignNames(pref[0], index.areas[pref[0].area])) ===
    JSON.stringify(['埼玉県', '川口市']))
check('一般道の区界は市区町村名だけ',
  ward[0] && JSON.stringify(countrySignNames(ward[0], index.areas[ward[0].area])) ===
    JSON.stringify(['中央区']))
// 高速と一般道が並走して同じ県境をまたぐ場合はどちらにも立つ
const parallel = findCountrySigns([
  edge('motorway', 100, 300, 100, -300),
  edge('trunk', 130, 300, 130, -300),
], index)
check('並走する高速と一般道の両方に立つ', parallel.length === 2 &&
  parallel.some((x) => x.prefectureOnly) && parallel.some((x) => !x.prefectureOnly))

// 区道・生活道路・ランプ・トンネルには立てない
check('区道には立てない', findCountrySigns([edge('tertiary', -300, 100, 300, 100)], index).length === 0)
check('生活道路には立てない', findCountrySigns([edge('residential', -300, 100, 300, 100)], index).length === 0)
check('ランプには立てない', findCountrySigns([edge('primary', -300, 100, 300, 100, { link: true })], index).length === 0)
check('トンネルには立てない', findCountrySigns([edge('primary', -300, 100, 300, 100, { tunnel: true })], index).length === 0)

// 境界をまたいですぐ戻る短い出入りでは立てない（安定判定）
const wiggle: CountrySignEdge = {
  kind: 'secondary', link: false, tunnel: false,
  xs: [-300, 30, -300], ys: [0, 0, 0], zs: [100, 100, 140],
  cum: [0, 330, 662], length: 662,
}
check('短い出入りでは立てない', findCountrySigns([wiggle], index).length === 0)

// 同じ遷移・同じ向きが近くに重なれば1枚に絞る（側道対策）
const dup = findCountrySigns([
  edge('primary', -300, 100, 300, 100),
  edge('secondary', -300, 130, 300, 130),
], index)
check('近くの同じ遷移は1枚', dup.length === 1)
// 離れていれば両方立つ
const apart = findCountrySigns([
  edge('primary', -300, 100, 300, 100),
  edge('secondary', -300, 500, 300, 500),
], index)
check('離れた同じ遷移は両方', apart.length === 2)

// 実データ: 既知の地点の所属
const real = new BoundaryIndex(
  JSON.parse(readFileSync('apps/client/public/data/extras/boundaries.json', 'utf8')) as BoundaryData,
)
const proj = (lat: number, lon: number): [number, number] => [
  (lon - 139.7625) * 111320 * Math.cos((35.6795 * Math.PI) / 180),
  -(lat - 35.6795) * 110950,
]
const at = (lat: number, lon: number) => {
  const [x, z] = proj(lat, lon)
  return real.areaAt(x, z)
}
check('実データ: 東京駅は千代田区', at(35.6812, 139.7671)?.municipality === '千代田区')
check('実データ: 新宿駅は新宿区', at(35.6896, 139.7006)?.municipality === '新宿区')
check('実データ: 川崎駅は川崎市川崎区', at(35.5313, 139.6970)?.municipality === '川崎市川崎区')
check('実データ: 川口駅は川口市', at(35.8015, 139.7167)?.municipality === '川口市')
check('実データ: 浦安駅は浦安市', at(35.6607, 139.8916)?.municipality === '浦安市')
check('実データ: 池袋駅は豊島区', at(35.7295, 139.7109)?.municipality === '豊島区')
check('実データ: 都県は4件', real.areas.filter((a) => a.level === 4).length === 4)



// 板面の英字と紋章の色（実物の写真に合わせる）
check('新宿区の英字', countrySignEnglish('新宿区') === 'Shinjuku City')
check('埼玉県の英字', countrySignEnglish('埼玉県') === 'Saitama Pref')
check('川口市の英字', countrySignEnglish('川口市') === 'Kawaguchi City')
check('政令市区の英字', countrySignEnglish('川崎市川崎区') === 'Kawasaki City, Kawasaki Ward')
check('埼玉県の紋章は赤', countrySignEmblemColor('埼玉県') === '#c8102e')
check('新宿区の紋章は青', countrySignEmblemColor('新宿区') === '#1d4e9e')
// 板は横長で、車道上方（トラックの上を通る高さ）に吊るす
check('板は横長（幅2m超・高さ1m未満）', COUNTRY_PLATE_W > 2 && COUNTRY_PLATE_H < 1)
check('板の下端は4m超', COUNTRY_PLATE_BOTTOM > 4)

// 板の張り出し: 中心が左端車線の上方に来る（固定値だと歩道上にかかる）
// 横位置は進む向きの右がプラス。車道幅14m（片側2車線）の例:
// 柱は車道端(-7)から歩道へ0.6m入った -7.6、左端車線中心は約-4.57
{
  const poleLat = -7.6
  const leftLaneLat = -4.57
  const overhang = countrySignPlateOverhang(poleLat, leftLaneLat)
  const plateLat = poleLat + overhang
  check('板中心は左端車線中心に合う', Math.abs(plateLat - leftLaneLat) < 0.01)
  check('板全体が車道上方に出る（左端が車道端より内側）',
    plateLat - COUNTRY_PLATE_W / 2 > -7)
  check('旧固定張り出しでは板が歩道にかかっていた',
    poleLat + COUNTRY_PLATE_MIN_OVERHANG - COUNTRY_PLATE_W / 2 < -7)
}
// 狭い道路（車道幅7m・片側1車線）: 柱-4.05、左端車線中心約-1.35
{
  const plateLat = -4.05 + countrySignPlateOverhang(-4.05, -1.35)
  check('狭い道路でも板中心は左端車線の上', Math.abs(plateLat - -1.35) < 0.01)
  check('狭い道路で板の右端が対向車線へ大きく出ない',
    plateLat + COUNTRY_PLATE_W / 2 < 0.5)
}
// 車線中心が柱に近い所では下限、道路幅が広すぎる所では上限で止まる
check('張り出しの下限', countrySignPlateOverhang(-3, -2.8) === COUNTRY_PLATE_MIN_OVERHANG)
check('張り出しの上限', countrySignPlateOverhang(-16, -3.5) === COUNTRY_PLATE_MAX_OVERHANG)

if (fail) {
  console.log(`${fail} 件失敗`)
  process.exit(1)
}
console.log('全項目OK')
