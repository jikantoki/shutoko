/**
 * 建物・都市景観（Muse②）の検証: 地区判定・夜景プロファイル・航空障害灯。
 * 実行: node tools/test-muse-city-district.ts
 *
 * - 地区の重みが実在の地区中心で高く、遠くで低く、決定的であること
 * - GLSL 版の地区中心が TS 版と一致すること（生成文字列の照合）
 * - 夜の点灯が用途ごとの時間帯と深夜消灯に従うこと
 * - 航空障害灯の位相が棟ごとにずれ、高さで赤/白が変わること
 * - シェーダーに新スタイル（立体駐車場・大型施設）と地域差が入っていること
 */
import { readFileSync } from 'node:fs'
import {
  CITY_DISTRICT_GLSL,
  OFFICE_CENTERS,
  beaconIntensity,
  beaconPhase,
  districtLocal,
  districtWeights,
  nightActivity,
} from '../apps/client/src/game/world/cityDistrict.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`ok - ${name}`)
  } else {
    failures++
    console.error(`NG - ${name} ${detail}`)
  }
}
const near = (a: number, b: number, eps = 0.05) => Math.abs(a - b) <= eps

// 緯度経度 → ローカル（cityDistrict と同じ原点・係数）
const ORIGIN = { lat: 35.6795, lon: 139.7625 }
const M_LON = 111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180)
const local = (lat: number, lon: number): [number, number] => [
  (lon - ORIGIN.lon) * M_LON,
  -(lat - ORIGIN.lat) * 110_950,
]

// --- 地区の重み ---
{
  const marunouchi = districtWeights(...local(35.681, 139.765))
  check('丸の内はオフィス街の重みが高い', marunouchi.office > 0.9, JSON.stringify(marunouchi))
  const shinjuku = districtWeights(...local(35.694, 139.697))
  check('新宿副都心はオフィス街', shinjuku.office > 0.9, JSON.stringify(shinjuku))
  const ginza = districtWeights(...local(35.671, 139.765))
  check('銀座は商業＋銀座の重みが高い', ginza.commercial > 0.9 && ginza.ginza > 0.9, JSON.stringify(ginza))
  const shibuya = districtWeights(...local(35.659, 139.7))
  check('渋谷は商業で銀座ではない', shibuya.commercial > 0.9 && shibuya.ginza < 0.05, JSON.stringify(shibuya))
  const ikebukuro = districtWeights(...local(35.73, 139.711))
  check('池袋は商業', ikebukuro.commercial > 0.9, JSON.stringify(ikebukuro))
  const asakusa = districtWeights(...local(35.713, 139.79))
  check('浅草は下町', asakusa.shitamachi > 0.9, JSON.stringify(asakusa))
  const oi = districtWeights(...local(35.59, 139.767))
  check('大井ふ頭は湾岸', oi.bay > 0.9, JSON.stringify(oi))
  const toyosu = districtWeights(...local(35.655, 139.791))
  check('豊洲はオフィス寄り（湾岸倉庫ではない）', toyosu.office > 0.7 && toyosu.bay < 0.4, JSON.stringify(toyosu))
  // 郊外（八王子付近）は suburban が高く、都心の地区重みは低い
  const hachioji = districtWeights(...local(35.666, 139.316))
  check('八王子は郊外住宅地', hachioji.suburban > 0.8 && hachioji.office < 0.05, JSON.stringify(hachioji))
  // 決定的: 同じ座標では常に同じ
  const a = districtWeights(1234, -5678)
  const b = districtWeights(1234, -5678)
  check('地区判定は決定的', JSON.stringify(a) === JSON.stringify(b))
  // 重みは 0〜1 の範囲
  let inRange = true
  for (let x = -40000; x <= 40000; x += 4000) {
    for (let z = -30000; z <= 30000; z += 4000) {
      const w = districtWeights(x, z)
      for (const v of Object.values(w)) if (v < 0 || v > 1) inRange = false
    }
  }
  check('地区の重みは常に0〜1', inRange)
}

// --- GLSL 版との一致 ---
{
  for (const c of OFFICE_CENTERS) {
    const [cx, cz] = districtLocal(c)
    check(
      `GLSLに${c.name}の中心が入っている`,
      CITY_DISTRICT_GLSL.includes(`vec2(${cx.toFixed(1)}, ${cz.toFixed(1)})`),
    )
  }
  check('GLSLに地区関数がある', CITY_DISTRICT_GLSL.includes('vec4 cityDistrict(vec2 p)'))
}

// --- 夜景プロファイル ---
{
  check('住宅は夜22時に活動中', nightActivity(2, 22).act > 0.9)
  check('住宅は深夜2時に消灯側', nightActivity(2, 2).act < 0.05)
  check(
    '住宅の残り明かりは深夜に減る',
    nightActivity(2, 2).residual < nightActivity(2, 23.2).residual,
    `${nightActivity(2, 2).residual} vs ${nightActivity(2, 23.2).residual}`,
  )
  check('オフィスは21時も活動中（残業）', nightActivity(4, 21).act > 0.9)
  check('オフィスは深夜3時にほぼ消灯', nightActivity(4, 3).act < 0.05 && nightActivity(4, 3).residual < 0.08)
  check('店舗は19時に営業中、23時に閉店', nightActivity(3, 19).act > 0.9 && nightActivity(3, 23).act < 0.05)
  check('宿泊は24時間', near(nightActivity(5, 3).act, 1) && near(nightActivity(5, 15).act, 1))
  check('倉庫は夜勤で深夜も薄く点く', nightActivity(9, 3).act >= 0.35 && nightActivity(9, 3).residual >= 0.3)
  check('教育は20時に消灯側', nightActivity(7, 20).act < 0.05)
  // 残り明かりで真っ暗にはならない（警備・常夜灯）
  for (const usage of [1, 2, 3, 4, 5, 6, 7, 9, 10]) {
    check(`用途${usage}は深夜でも残り明かりがある`, nightActivity(usage, 3).residual > 0.02)
  }
}

// --- 航空障害灯 ---
{
  const phases = new Set<string>()
  for (let i = 0; i < 200; i++) phases.add(beaconPhase(i * 137.5, i * -291.3).toFixed(3))
  check('障害灯の位相は棟ごとにずれる', phases.size > 170, `unique=${phases.size}`)
  check('障害灯の位相は決定的', beaconPhase(1000, -2000) === beaconPhase(1000, -2000))
  check('150m以上は白色閃光', beaconIntensity(0, 0, 200, 0.1).white)
  check('90〜150mは赤色', !beaconIntensity(0, 0, 120, 0.1).white)
  check('60〜90mは赤色', !beaconIntensity(0, 0, 70, 0.1).white)
  // 点滅している（時間で強さが変わり、最大は十分明るい）
  for (const h of [70, 120, 200]) {
    let max = 0
    let min = 1
    for (let t = 0; t < 6; t += 0.05) {
      const v = beaconIntensity(123, -456, h, t).intensity
      max = Math.max(max, v)
      min = Math.min(min, v)
    }
    check(`高さ${h}mの障害灯は点滅する`, max > 0.85 && min < 0.25, `max=${max} min=${min}`)
  }
  // 全棟同時点滅にならない（同じ時刻でも強さがばらつく）
  const vals = new Set<string>()
  for (let i = 0; i < 100; i++) vals.add(beaconIntensity(i * 211, i * -173, 80, 1.0).intensity.toFixed(2))
  check('同じ時刻でも棟ごとに明るさが違う', vals.size > 40, `unique=${vals.size}`)
}

// --- シェーダー・接続の確認（ソース照合） ---
{
  const mat = readFileSync(
    new URL('../apps/client/src/game/world/buildingMaterial.ts', import.meta.url),
    'utf8',
  )
  check('立体駐車場スタイル(15)がある', mat.includes('style == 15') && mat.includes('立体駐車場'))
  check('大型倉庫・商業施設スタイル(16)がある', mat.includes('style == 16'))
  check('地区判定をシェーダーで使う', mat.includes('cityDistrict(vWorld.xz)'))
  check('低画質では地区判定を計算しない', mat.includes('#ifdef LITE') && mat.includes('vec4 district = vec4(0.0)'))
  check('頂部ライトアップがある', mat.includes('crownBand'))
  check('非常階段がある', mat.includes('非常階段'))
  check('深夜消灯がある', mat.includes('deepNight'))
  const buildings = readFileSync(
    new URL('../apps/client/src/game/world/Buildings.ts', import.meta.url),
    'utf8',
  )
  check('Buildingsが障害灯マテリアルを使う', buildings.includes('createCityBeaconMaterial'))
  check('Buildingsが湾岸ランドマークを接続する', buildings.includes('new CityLandmarks'))
  check('屋上設備にヒステリシスがある', buildings.includes('ROOFTOP_HIDE_DIST'))
  check('屋上設備にインスタンス上限がある', buildings.includes('ROOFTOP_PROP_BUDGET'))
}

if (failures > 0) {
  console.error(`\n${failures}件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
