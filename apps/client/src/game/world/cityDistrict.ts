/**
 * 東京らしい地域差のための地区判定（建物・都市景観担当 Muse②、2026-12-24）。
 *
 * PLATEAU の用途・高さ・規模だけでは、丸の内の石張りオフィス街も下町の
 * 低層密集地も湾岸の物流倉庫群も同じ分布になってしまう。ここでは実在の
 * 地区中心（緯度経度）と半径から、建物のワールド座標に対する地区の
 * 重み（0〜1、なめらかに減衰）を決定的に計算する。建物を増やしたり
 * 動かしたりはせず、外壁パターンの選び方・壁色・窓明かりの量だけを
 * 地域に寄せるための重みである。
 *
 * 同じ計算を建物シェーダーでも使うため、GLSL 版（CITY_DISTRICT_GLSL）を
 * ここで生成して buildingMaterial.ts が取り込む。中心座標は
 * packages/shared の原点（東京駅付近 35.6795, 139.7625）と同じ変換で
 * ローカル座標へ直すので、TS 版と GLSL 版は常に一致する
 * （tools/test-muse-city-district.ts で照合する）。
 *
 * 地区の定義（中心は各地区の代表点、半径は景観が切り替わる目安）:
 *   office     … 丸の内・大手町、新宿副都心（ガラス・石張りの高層オフィス）
 *   commercial … 渋谷、池袋、銀座（商業ビル。銀座は別途 ginza で上品に寄せる）
 *   shitamachi … 浅草・上野〜谷中、錦糸町〜亀戸（低層密集・タイル/レンガ）
 *   bay        … 大井・青海・有明、東扇島、本牧（物流倉庫・工場・大型施設）
 *   suburban   … 都心から離れた住宅地（距離で決める。湾岸・商業では弱める）
 */

export interface DistrictCenter {
  name: string
  lat: number
  lon: number
  radiusM: number
}

export const OFFICE_CENTERS: DistrictCenter[] = [
  { name: '丸の内・大手町', lat: 35.681, lon: 139.765, radiusM: 1100 },
  { name: '新宿副都心', lat: 35.694, lon: 139.697, radiusM: 1000 },
  { name: '品川・港南', lat: 35.628, lon: 139.743, radiusM: 800 },
  { name: '豊洲・晴海', lat: 35.655, lon: 139.791, radiusM: 800 },
]

export const COMMERCIAL_CENTERS: DistrictCenter[] = [
  { name: '渋谷', lat: 35.659, lon: 139.7, radiusM: 850 },
  { name: '池袋', lat: 35.73, lon: 139.711, radiusM: 850 },
  { name: '銀座', lat: 35.671, lon: 139.765, radiusM: 650 },
  { name: '新宿東口', lat: 35.691, lon: 139.704, radiusM: 700 },
]

export const SHITAMACHI_CENTERS: DistrictCenter[] = [
  { name: '浅草・上野', lat: 35.713, lon: 139.79, radiusM: 1400 },
  { name: '錦糸町・亀戸', lat: 35.697, lon: 139.822, radiusM: 1100 },
  { name: '北千住', lat: 35.75, lon: 139.805, radiusM: 900 },
]

export const BAY_CENTERS: DistrictCenter[] = [
  { name: '大井・品川ふ頭', lat: 35.592, lon: 139.762, radiusM: 1600 },
  { name: '青海・有明', lat: 35.624, lon: 139.79, radiusM: 1500 },
  { name: '東扇島・川崎港', lat: 35.505, lon: 139.745, radiusM: 1800 },
  { name: '本牧・横浜港', lat: 35.425, lon: 139.685, radiusM: 1800 },
  { name: '船橋・市川港', lat: 35.685, lon: 139.99, radiusM: 1600 },
]

/** 銀座だけは商業でも派手な看板色を抑え、石張り・ガラスに寄せる */
export const GINZA_CENTER: DistrictCenter = { name: '銀座', lat: 35.671, lon: 139.765, radiusM: 650 }

// packages/shared/src/geo.ts と同じ変換（原点・係数をそろえる）
const ORIGIN = { lat: 35.6795, lon: 139.7625 }
const M_PER_DEG_LAT = 110_950
const M_PER_DEG_LON = 111_320 * Math.cos((ORIGIN.lat * Math.PI) / 180)

export function districtLocal(c: DistrictCenter): [number, number] {
  return [(c.lon - ORIGIN.lon) * M_PER_DEG_LON, -(c.lat - ORIGIN.lat) * M_PER_DEG_LAT]
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function centerWeight(x: number, z: number, centers: DistrictCenter[]): number {
  let w = 0
  for (const c of centers) {
    const [cx, cz] = districtLocal(c)
    const d = Math.hypot(x - cx, z - cz)
    // 中心で1、半径の外側で0へなめらかに落とす（地区境界で急に切り替えない）
    w = Math.max(w, 1 - smoothstep(c.radiusM * 0.45, c.radiusM, d))
  }
  return w
}

export interface DistrictWeights {
  office: number
  commercial: number
  shitamachi: number
  bay: number
  ginza: number
  suburban: number
}

/** ワールド座標（m）から地区の重みを決める。決定的（同じ場所では常に同じ）。 */
export function districtWeights(x: number, z: number): DistrictWeights {
  const office = centerWeight(x, z, OFFICE_CENTERS)
  const commercial = centerWeight(x, z, COMMERCIAL_CENTERS)
  const shitamachi = centerWeight(x, z, SHITAMACHI_CENTERS)
  const bay = centerWeight(x, z, BAY_CENTERS)
  const ginza = centerWeight(x, z, [GINZA_CENTER])
  const distFromCore = Math.hypot(x, z)
  const suburban =
    smoothstep(9000, 17000, distFromCore) * (1 - Math.max(office, commercial, bay) * 0.9)
  return { office, commercial, shitamachi, bay, ginza, suburban }
}

function glslCenterFn(fnName: string, centers: DistrictCenter[]): string {
  const lines = centers.map((c) => {
    const [cx, cz] = districtLocal(c)
    return `    w = max(w, 1.0 - smoothstep(${(c.radiusM * 0.45).toFixed(1)}, ${c.radiusM.toFixed(1)}, distance(p, vec2(${cx.toFixed(1)}, ${cz.toFixed(1)}))));`
  })
  return `  float ${fnName}(vec2 p) {\n    float w = 0.0;\n${lines.join('\n')}\n    return w;\n  }`
}

/**
 * 建物シェーダー用 GLSL。cityDistrict(p) が vec4(office, commercial,
 * shitamachi, bay) を、cityGinza(p) / citySuburban(p, bayEtc) が残りを返す。
 * 中心座標は TS 版から生成するので二重管理にならない。
 */
export const CITY_DISTRICT_GLSL = `
  // ---- 地区の重み（cityDistrict.ts から生成。丸の内/新宿/渋谷/銀座/下町/湾岸） ----
${glslCenterFn('cityOfficeW', OFFICE_CENTERS)}
${glslCenterFn('cityCommercialW', COMMERCIAL_CENTERS)}
${glslCenterFn('cityShitamachiW', SHITAMACHI_CENTERS)}
${glslCenterFn('cityBayW', BAY_CENTERS)}
${glslCenterFn('cityGinzaW', [GINZA_CENTER])}
  // vec4(office, commercial, shitamachi, bay)。ginza/suburban は別関数
  vec4 cityDistrict(vec2 p) {
    return vec4(cityOfficeW(p), cityCommercialW(p), cityShitamachiW(p), cityBayW(p));
  }
  float citySuburbanW(vec2 p, vec4 d) {
    float core = max(max(d.x, d.y), d.w);
    return smoothstep(9000.0, 17000.0, length(p)) * (1.0 - core * 0.9);
  }
`

/**
 * 夜の点灯プロファイル（用途クラスと時刻 → 点灯の活動度 0〜1 と
 * 深夜の残り明かり率）。シェーダー側の計算と対応する TS 版で、
 * テストと報告書の根拠に使う。既存の営業時間（住宅8-23時、
 * 店舗10-20時、宿泊24時間）を土台に、オフィスは8-22時＋残業の尾、
 * 倉庫・工場は夜勤で薄く点き続け、深夜（23時〜5時）に向けて
 * 住宅・オフィスは段階的に消えていく。
 */
export function nightActivity(usage: number, hour: number): { act: number; residual: number } {
  const h = ((hour % 24) + 24) % 24
  const windowAct = (open: number, close: number) =>
    smoothstep(open - 0.5, open, h) * (1 - smoothstep(close, close + 0.5, h))
  // 深夜度: 23時から上がり、0〜2時が最大、5時に向けて下がる
  const deepNight = h >= 23 || h < 5 ? Math.max(smoothstep(23, 24.5, h), 1 - smoothstep(2, 5, h)) : 0
  if (usage === 5) return { act: 1, residual: 0.85 } // 宿泊: 24時間
  if (usage === 1 || usage === 2) {
    // 住宅・共同住宅: 8-23時。深夜は寝静まって残り明かりも減る
    return { act: windowAct(8, 23), residual: 0.18 * (1 - deepNight * 0.65) }
  }
  if (usage === 4) {
    // 業務（オフィス）: 8-22時、残業の尾が深夜に細る
    return { act: windowAct(8, 22), residual: 0.12 * (1 - deepNight * 0.55) }
  }
  if (usage === 9 || usage === 10) {
    // 運輸倉庫・工場: 夜勤・常夜灯で薄く点き続ける
    return { act: Math.max(windowAct(6, 22), 0.35), residual: 0.3 }
  }
  if (usage === 7 || usage === 6) {
    // 教育・文化厚生: 8-18時
    return { act: windowAct(8, 18), residual: 0.05 }
  }
  // 店舗・官公庁・不明: 従来どおり10-20時
  return { act: windowAct(10, 20), residual: 0.1 * (1 - deepNight * 0.5) }
}

/**
 * 航空障害灯の点滅（決定的）。位置から位相を決めるので、タイルを
 * 読み直しても同じ建物は同じ位相で点滅する。全棟が同時に点滅する
 * 従来方式（tick の一斉切替）をやめ、棟ごとに位相をずらす。
 *   高さ150m以上: 白色閃光（短い閃光、周期1.6秒）
 *   90〜150m: 赤色の二重点滅（周期2.4秒）
 *   60〜90m: 赤色のゆっくりした明滅（周期2.8秒、なめらか）
 * 戻り値は発光の強さ 0〜1 と色種別（0=赤、1=白）。
 */
export function beaconPhase(x: number, z: number): number {
  let h = Math.imul(Math.round(x * 10) ^ 0x9e3779b9, 2654435761)
  h ^= Math.imul(Math.round(z * 10) ^ 0x85ebca6b, 1597334677)
  h = Math.imul(h ^ (h >>> 13), 3266489917)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

export function beaconIntensity(
  x: number,
  z: number,
  heightM: number,
  timeSec: number,
): { intensity: number; white: boolean } {
  const phase = beaconPhase(x, z)
  if (heightM >= 150) {
    const t = ((timeSec / 1.6 + phase) % 1 + 1) % 1
    // 短い閃光＋弱い残光
    const flash = Math.exp(-Math.pow((t - 0.08) / 0.035, 2))
    return { intensity: Math.min(1, flash + 0.04), white: true }
  }
  if (heightM >= 90) {
    const t = ((timeSec / 2.4 + phase) % 1 + 1) % 1
    const pulse = (c: number) => Math.exp(-Math.pow((t - c) / 0.055, 2))
    return { intensity: Math.min(1, Math.max(pulse(0.1), pulse(0.32)) + 0.05), white: false }
  }
  const t = ((timeSec / 2.8 + phase) % 1 + 1) % 1
  const wave = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 - Math.PI / 2)
  return { intensity: 0.06 + 0.94 * Math.pow(wave, 2.2), white: false }
}
