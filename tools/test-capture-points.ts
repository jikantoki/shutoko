/**
 * G13 固定点撮影（capturePoints.ts）の検証。
 *
 * - 固定点8件の条件が妥当な範囲にあること
 * - URL クエリの符号化→復号が往復一致すること（全条件を明示するので
 *   プリセットを後で変えても同じ条件に戻る）
 * - point 指定＋上書き、cap なし（通常プレイ）、不正値の検出
 * - 天候→ブレンド、設定パッチ、方位角→ゲーム heading の変換
 *
 * 使い方: node tools/test-capture-points.ts
 */
import {
  CAPTURE_POINTS,
  captureAnchorXz,
  captureCameraXz,
  captureHourLabel,
  captureLookDirection,
  captureParamsOf,
  captureSettingsPatch,
  captureUrl,
  decodeCaptureQuery,
  encodeCaptureQuery,
  gameHeadingRadToHeadingDeg,
  headingDegToGameHeadingRad,
  validateCaptureParams,
  weatherBlends,
  type CaptureParams,
} from '../apps/client/src/game/capturePoints.ts'
import { localToLonLat } from '../packages/shared/src/geo.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

// --- 固定点の一覧 ---
const expectedIds = [
  'marunouchi-nakadori',
  'ginza-chuo',
  'jimbocho-suzuran',
  'yanaka-yomise',
  'monzen-nakacho',
  'jiyugaoka',
  'sumida-terrace',
  'tatsumi-expressway',
]
check(
  '固定点は指定の8件',
  CAPTURE_POINTS.length === 8 && expectedIds.every((id, i) => CAPTURE_POINTS[i].id === id),
)
check(
  'id が重複しない',
  new Set(CAPTURE_POINTS.map((p) => p.id)).size === CAPTURE_POINTS.length,
)
for (const point of CAPTURE_POINTS) {
  const issues = validateCaptureParams(captureParamsOf(point))
  check(`${point.id} の条件が妥当（${issues.join(' / ') || '問題なし'}）`, issues.length === 0)
  check(
    `${point.id} は夕方17時台・雨上がり・高/最高画質`,
    point.hour >= 17 && point.hour < 18 &&
      point.weather === 'after-rain' &&
      point.wet === 1 &&
      (point.quality === 'high' || point.quality === 'ultra'),
  )
  check(
    `${point.id} に座標の根拠と実写メモとチェック項目がある`,
    point.coordNote.length > 0 && point.photoNote.length > 0 && point.looksFakeChecks.length >= 3,
  )
}

// --- URL 往復（全固定点） ---
function sameParams(a: CaptureParams, b: CaptureParams): boolean {
  return (
    a.pointId === b.pointId &&
    near(a.lat, b.lat, 1e-6) &&
    near(a.lon, b.lon, 1e-6) &&
    (a.carLat === null) === (b.carLat === null) &&
    (a.carLat === null || near(a.carLat, b.carLat!, 1e-6)) &&
    (a.carLon === null || near(a.carLon, b.carLon!, 1e-6)) &&
    near(a.headingDeg, b.headingDeg, 1e-6) &&
    near(a.pitchDeg, b.pitchDeg, 1e-6) &&
    near(a.fovDeg, b.fovDeg, 1e-6) &&
    near(a.cameraHeightM, b.cameraHeightM, 1e-6) &&
    near(a.hour, b.hour, 1e-6) &&
    a.weather === b.weather &&
    near(a.wet, b.wet, 1e-6) &&
    a.dayOfYear === b.dayOfYear &&
    a.quality === b.quality &&
    a.seed === b.seed &&
    a.roadKind === b.roadKind
  )
}
for (const point of CAPTURE_POINTS) {
  const params = captureParamsOf(point)
  const decoded = decodeCaptureQuery(encodeCaptureQuery(params))
  check(
    `${point.id} のURL往復一致`,
    decoded.issues.length === 0 && decoded.params !== null && sameParams(params, decoded.params),
  )
  const url = captureUrl('https://kei.enoki.xyz/play', params)
  const fromUrl = decodeCaptureQuery(new URL(url).search)
  check(
    `${point.id} の撮影URLから復号できる`,
    fromUrl.issues.length === 0 && fromUrl.params !== null && sameParams(params, fromUrl.params),
  )
}

// --- point 指定＋上書き / cap なし / 不正値 ---
{
  const decoded = decodeCaptureQuery('?cap=1&point=ginza-chuo&q=high&hour=17.5&hdg=370')
  check(
    'point 指定に上書きが効く（方位は360で巻く）',
    decoded.issues.length === 0 &&
      decoded.params?.pointId === 'ginza-chuo' &&
      decoded.params.quality === 'high' &&
      decoded.params.hour === 17.5 &&
      decoded.params.headingDeg === 10 &&
      decoded.params.lat === CAPTURE_POINTS[1].lat,
  )
}
check('cap なしは通常プレイ（null）', decodeCaptureQuery('?point=ginza-chuo').params === null)
check('空クエリは通常プレイ（null）', decodeCaptureQuery('').params === null)
for (const [name, query] of [
  ['未知の point', '?cap=1&point=nowhere'],
  ['数値でない lat', '?cap=1&lat=abc'],
  ['範囲外の hour', '?cap=1&hour=25'],
  ['範囲外の fov', '?cap=1&fov=200'],
  ['不正な wx', '?cap=1&wx=snow'],
  ['不正な q', '?cap=1&q=max'],
  ['carLat だけ', '?cap=1&carLat=35.7'],
  ['整数でない doy', '?cap=1&doy=290.5'],
] as const) {
  const decoded = decodeCaptureQuery(query)
  check(`不正値を検出: ${name}（${decoded.issues.join(' / ')}）`, decoded.issues.length > 0)
}

// --- 天候→ブレンド ---
{
  const afterRain = weatherBlends({ weather: 'after-rain', wet: 1 })
  check(
    '雨上がりは曇り空＋雨粒なし＋路面だけ濡れている',
    afterRain.gameWeather === 'cloudy' &&
      afterRain.rainBlend === 0 &&
      afterRain.wetBlend === 1 &&
      afterRain.cloudBlend > 0 &&
      afterRain.cloudBlend < 0.72,
  )
  const rain = weatherBlends({ weather: 'rain', wet: 0 })
  check('雨は濡れが最大になる', rain.gameWeather === 'rain' && rain.wetBlend === 1 && rain.rainBlend === 1)
  const clear = weatherBlends({ weather: 'clear', wet: 0 })
  check('晴れ・乾きは全て0', clear.cloudBlend === 0 && clear.rainBlend === 0 && clear.wetBlend === 0)
}

// --- 設定パッチ ---
{
  const patch = captureSettingsPatch(captureParamsOf(CAPTURE_POINTS[0]))
  check(
    '設定パッチはオフライン・時刻停止・MOB 0・季節manual・解像度1',
    patch.serverUrl === '' &&
      patch.offlineDayMinutes === 0 &&
      patch.offlineTraffic === 0 &&
      patch.seasonMode === 'manual' &&
      patch.seasonDay === CAPTURE_POINTS[0].dayOfYear &&
      patch.renderScale === 1 &&
      patch.alwaysDay === false &&
      patch.alwaysClear === false &&
      patch.quality === CAPTURE_POINTS[0].quality &&
      patch.offlineHour === CAPTURE_POINTS[0].hour,
  )
}

// --- 方位角・視線・座標変換 ---
check('北はゲーム heading π/2', near(headingDegToGameHeadingRad(0), Math.PI / 2))
check('東はゲーム heading 0', near(headingDegToGameHeadingRad(90), 0))
check('南はゲーム heading -π/2', near(headingDegToGameHeadingRad(180), -Math.PI / 2))
for (const deg of [0, 45, 90, 180, 262, 345, 359]) {
  check(
    `方位角 ${deg}° の往復一致`,
    near(gameHeadingRadToHeadingDeg(headingDegToGameHeadingRad(deg)), deg, 1e-9),
  )
}
{
  const north = captureLookDirection({ headingDeg: 0, pitchDeg: 0 })
  check('北向き水平の視線は (0,0,-1)', near(north.x, 0) && near(north.y, 0) && near(north.z, -1))
  const eastDown = captureLookDirection({ headingDeg: 90, pitchDeg: -30 })
  check(
    '東向き・俯角30度の視線',
    near(eastDown.x, Math.cos(Math.PI / 6)) && near(eastDown.y, -0.5) && near(eastDown.z, 0),
  )
  const len = Math.hypot(eastDown.x, eastDown.y, eastDown.z)
  check('視線は単位ベクトル', near(len, 1))
}
{
  // カメラ座標は geo.ts の変換と往復する。車アンカー分離の点も確認する
  const terrace = captureParamsOf(CAPTURE_POINTS.find((p) => p.id === 'sumida-terrace')!)
  const cam = captureCameraXz(terrace)
  const [lon, lat] = localToLonLat(cam.x, cam.z)
  check('カメラ座標の緯度経度往復', near(lat, terrace.lat, 1e-9) && near(lon, terrace.lon, 1e-9))
  const anchor = captureAnchorXz(terrace)
  check('車アンカーはカメラ位置と分離できる', Math.abs(anchor.x - cam.x) > 50)
  const plain = captureParamsOf(CAPTURE_POINTS[0])
  const a2 = captureAnchorXz(plain)
  const c2 = captureCameraXz(plain)
  check('車アンカー省略時はカメラ位置', a2.x === c2.x && a2.z === c2.z)
}
check('時刻表示 17.4 → 17:24', captureHourLabel(17.4) === '17:24')
check('時刻表示 0 → 0:00', captureHourLabel(0) === '0:00')

console.log(fail === 0 ? '\n全て合格' : `\n${fail} 件失敗`)
process.exit(fail === 0 ? 0 : 1)
