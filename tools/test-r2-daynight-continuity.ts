/**
 * 昼夜連続化（Muse 21）の検証。
 * 使い方: node tools/test-r2-daynight-continuity.ts
 *
 * 24時間連続シミュレーションで不連続・NaN を数値で確かめ、
 * 時刻同期シナリオと FPS 非依存性、太陽軌道、影の向き・長さ、
 * シャドウマップ安定化、天候との整合を検証する。
 */
import {
  GameClock,
  computeSky,
  createSkyState,
  hourDelta,
  sunriseSunsetHours,
  solarNoonHour,
  type SkyState,
} from '../apps/client/src/game/world/DayNight.ts'
import {
  createShadowUpdateState,
  recordShadowUpdate,
  shadowRadiusScale,
  shadowTexelSize,
  shadowUpdateDue,
  snapShadowCamera,
} from '../apps/client/src/game/world/daynight/shadow.ts'
import { setSeasonSetting } from '../apps/client/src/game/world/season.ts'

// computeSky の既定日付は季節設定（既定は現実の日付）に従うため、
// この検証の前提である春分付近の代表日（通日80）に固定する（2026-12-26 P1）
setSeasonSetting('manual', 80)

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}
const angleBetween = (a: { x: number; y: number; z: number }, b: typeof a) =>
  (Math.acos(Math.min(1, Math.max(-1, a.x * b.x + a.y * b.y + a.z * b.z))) * 180) / Math.PI

// ---------- 24時間連続シミュレーション（1ゲーム秒刻み） ----------
interface SweepResult {
  maxDelta: Record<string, number>
  maxLightAngle: number
  maxLightAngleAt: number
  maxWeightedAngle: number
  maxShadowVecDelta: number
  nan: number
}
function sweep(cloud: number, rain: number): SweepResult {
  const s = createSkyState()
  const prev = createSkyState()
  const keys = [
    'day', 'night', 'sunset', 'twilight', 'goldenHour', 'cityLights', 'stars',
    'lightIntensity', 'sunIntensity', 'moonIntensity', 'hemiIntensity',
    'shadowStrength', 'directRatio',
  ] as const
  const maxDelta: Record<string, number> = {}
  let maxLightAngle = 0
  let maxLightAngleAt = 0
  let maxWeightedAngle = 0
  let maxShadowVecDelta = 0
  let nan = 0
  computeSky(0, prev, cloud, rain)
  for (let i = 1; i <= 86400; i++) {
    const h = (i / 3600) % 24
    computeSky(h, s, cloud, rain)
    for (const k of keys) {
      const d = Math.abs(s[k] - prev[k])
      if (!Number.isFinite(s[k])) nan++
      if (d > (maxDelta[k] ?? 0)) maxDelta[k] = d
    }
    for (const c of [s.zenith, s.horizon, s.lightColor, s.hemiSky, s.hemiGround, s.fog, s.sunDisc]) {
      if (!Number.isFinite(c.r + c.g + c.b)) nan++
      const d = Math.abs(c.r - prev.zenith.r)
      if (d > (maxDelta.color ?? 0)) maxDelta.color = d
    }
    if (!Number.isFinite(s.sunDir.x + s.sunDir.y + s.sunDir.z + s.lightDir.x)) nan++
    const ang = angleBetween(s.lightDir, prev.lightDir)
    if (ang > maxLightAngle) {
      maxLightAngle = ang
      maxLightAngleAt = h
    }
    // 影として見える変化 = 角度 × 影の濃さ。交代時は濃さ0付近を通るはず
    maxWeightedAngle = Math.max(
      maxWeightedAngle,
      ang * Math.max(s.shadowStrength, prev.shadowStrength),
    )
    // 実効影ベクトル（方向×濃さ）の変化
    const sv = Math.hypot(
      s.lightDir.x * s.shadowStrength - prev.lightDir.x * prev.shadowStrength,
      s.lightDir.y * s.shadowStrength - prev.lightDir.y * prev.shadowStrength,
      s.lightDir.z * s.shadowStrength - prev.lightDir.z * prev.shadowStrength,
    )
    maxShadowVecDelta = Math.max(maxShadowVecDelta, sv)
    // prev へコピー（参照を共有しない）
    Object.assign(prev, s)
    prev.sunDir = s.sunDir.clone()
    prev.lightDir = s.lightDir.clone()
    prev.moonDir = s.moonDir.clone()
    prev.zenith = s.zenith.clone()
    prev.horizon = s.horizon.clone()
    prev.lightColor = s.lightColor.clone()
    prev.hemiSky = s.hemiSky.clone()
    prev.hemiGround = s.hemiGround.clone()
    prev.fog = s.fog.clone()
    prev.sunDisc = s.sunDisc.clone()
  }
  return { maxDelta, maxLightAngle, maxLightAngleAt, maxWeightedAngle, maxShadowVecDelta, nan }
}

for (const [name, cloud, rain] of [
  ['快晴', 0, 0],
  ['薄曇り', 0.4, 0],
  ['曇天', 0.72, 0],
  ['雨', 1, 1],
] as const) {
  const r = sweep(cloud, rain)
  console.log(
    `[24h ${name}] 最大変化/ゲーム秒: 光量=${r.maxDelta.lightIntensity.toFixed(5)} ` +
      `day=${r.maxDelta.day.toFixed(5)} night=${r.maxDelta.night.toFixed(5)} ` +
      `sunset=${r.maxDelta.sunset.toFixed(5)} twilight=${r.maxDelta.twilight.toFixed(5)} ` +
      `主光源角度=${r.maxLightAngle.toFixed(2)}度@${r.maxLightAngleAt.toFixed(2)}時 ` +
      `影加重角度=${r.maxWeightedAngle.toFixed(4)}度 実効影ベクトル=${r.maxShadowVecDelta.toFixed(5)}`,
  )
  check(r.nan === 0, `${name}: NaN/Infinity なし`)
  check(r.maxDelta.lightIntensity < 0.004, `${name}: 光量の不連続なし`)
  check(r.maxDelta.day < 0.001 && r.maxDelta.night < 0.001, `${name}: day/night の不連続なし`)
  check(r.maxWeightedAngle < 0.05, `${name}: 影の向きが跳ばない（加重角度）`)
  check(r.maxShadowVecDelta < 0.01, `${name}: 実効影ベクトルが連続`)
}

// 重点時間帯の表（目視代替の数値表）
const sky = createSkyState()
console.log('時刻 高度 方位 day night sunset twilight city 太陽光 月光 影濃さ')
for (const h of [0, 4, 5, 5.5, 5.87, 6.5, 8, 11.8, 12, 15, 17, 17.75, 18.5, 19.5, 21, 23.99]) {
  computeSky(h, sky)
  console.log(
    `${h.toFixed(2)} ${sky.sunElevationDeg.toFixed(1)} ${sky.sunAzimuthDeg.toFixed(0)} ` +
      `${sky.day.toFixed(2)} ${sky.night.toFixed(2)} ${sky.sunset.toFixed(2)} ${sky.twilight.toFixed(2)} ` +
      `${sky.cityLights.toFixed(2)} ${sky.sunIntensity.toFixed(2)} ${sky.moonIntensity.toFixed(2)} ${sky.shadowStrength.toFixed(2)}`,
  )
}

// ---------- 太陽軌道（東京） ----------
const { sunrise, sunset } = sunriseSunsetHours(80)
const noon = solarNoonHour(80)
console.log(`代表日: 日の出=${sunrise.toFixed(2)}時 南中=${noon.toFixed(2)}時 日没=${sunset.toFixed(2)}時`)
check(sunrise > 5.6 && sunrise < 6.1, '日の出が東京の春分付近（5:36〜6:06）')
check(sunset > 17.5 && sunset < 18.0, '日没が東京の春分付近（17:30〜18:00）')
check(noon > 11.6 && noon < 12.0, '南中が経度・均時差を反映して12時前')
computeSky(sunrise, sky)
check(Math.abs(sky.sunElevationDeg) < 0.2, '日の出時刻で高度約0')
check(sky.sunDir.x > 0.9, '日の出は東（+x）から')
computeSky(sunset, sky)
check(sky.sunDir.x < -0.9, '日没は西（-x）へ')
computeSky(noon, sky)
check(sky.sunDir.z > 0.4 && Math.abs(sky.sunDir.x) < 0.05, '南中は南（+z）の空')
check(sky.sunElevationDeg > 50 && sky.sunElevationDeg < 58, `南中高度が約54度（${sky.sunElevationDeg.toFixed(1)}）`)
check(Math.abs(sky.sunAzimuthDeg - 180) < 2, '南中の方位角は180度')
// 季節差
const summer = sunriseSunsetHours(172)
const winter = sunriseSunsetHours(355)
check(summer.sunrise < sunrise && summer.sunset > sunset, '夏至は日の出が早く日没が遅い')
check(winter.sunrise > sunrise && winter.sunset < sunset, '冬至は日の出が遅く日没が早い')
computeSky(solarNoonHour(172), sky, 0, 0, 172)
const summerNoonEl = sky.sunElevationDeg
computeSky(solarNoonHour(355), sky, 0, 0, 355)
check(summerNoonEl > 70 && sky.sunElevationDeg < 35, `季節で南中高度が変わる（夏${summerNoonEl.toFixed(0)}度/冬${sky.sunElevationDeg.toFixed(0)}度）`)
// 方位角の連続性（0/360境界で逆回転しない）: 太陽方向ベクトルの1分刻み変化
{
  let prevDir = { x: 0, y: 0, z: 0 }
  let maxAng = 0
  for (let i = 0; i <= 1440; i++) {
    computeSky((i / 60) % 24, sky)
    if (i > 0) maxAng = Math.max(maxAng, angleBetween(sky.sunDir, prevDir))
    prevDir = { x: sky.sunDir.x, y: sky.sunDir.y, z: sky.sunDir.z }
  }
  check(maxAng < 0.3, `太陽方向は1分刻みで最大${maxAng.toFixed(3)}度しか動かない`)
  check(Math.abs(Math.hypot(sky.sunDir.x, sky.sunDir.y, sky.sunDir.z) - 1) < 1e-6, '太陽方向は単位ベクトル')
}

// ---------- 影の向き・長さ ----------
for (const h of [7, 9, 12, 15, 17]) {
  computeSky(h, sky)
  // 水平地面の影方向 = 光源水平成分の逆向き
  const shadowAz = Math.atan2(-sky.lightDir.x, sky.lightDir.z)
  const sunAz = Math.atan2(sky.sunDir.x, -sky.sunDir.z)
  void shadowAz
  void sunAz
  const dot =
    (-sky.lightDir.x) * sky.sunDir.x + (-sky.lightDir.z) * sky.sunDir.z
  const horiz = Math.hypot(sky.sunDir.x, sky.sunDir.z)
  check(Math.abs(dot + horiz * horiz) < 1e-6, `${h}時: 影は太陽の水平成分と正反対`)
}
{
  // 棒の影の長さ = 高さ / tan(高度)。朝夕に長く昼に短い
  const len = (h: number) => {
    computeSky(h, sky)
    return 1 / Math.tan((sky.sunElevationDeg * Math.PI) / 180)
  }
  check(len(6.5) > len(9) && len(9) > len(12), '影は朝に長く昼に短い')
  check(len(17) > len(15) && len(15) > len(12), '影は夕方に長くなる')
  console.log(`影長/棒高: 6:30=${len(6.5).toFixed(2)} 9時=${len(9).toFixed(2)} 正午=${len(12).toFixed(2)} 17時=${len(17).toFixed(2)}`)
}
// 曇天・雨天で影が薄くなる、夜は月光の弱い影
{
  computeSky(12, sky, 0, 0)
  const clearShadow = sky.shadowStrength
  const clearDirect = sky.directRatio
  computeSky(12, sky, 0.72, 0)
  const cloudShadow = sky.shadowStrength
  computeSky(12, sky, 1, 1)
  check(clearShadow > cloudShadow && cloudShadow > sky.shadowStrength, '曇天・雨天で影が段階的に薄くなる')
  check(sky.directRatio < clearDirect, '雨天は直射比率が下がる（拡散光主体）')
  computeSky(0, sky)
  check(sky.moonIntensity > 0.2 && sky.moonIntensity < 0.6, `深夜は月光が主光源（${sky.moonIntensity.toFixed(2)}）`)
  check(sky.shadowStrength < clearShadow, '月光の影は太陽より弱い')
  check(sky.lightDir.y > 0.5, '深夜の月は高い位置にある')
}
// 天候を連続に変えても跳ばない
{
  let prevI = -1
  let maxD = 0
  for (let i = 0; i <= 100; i++) {
    computeSky(12, sky, i / 100, i / 100)
    if (prevI >= 0) maxD = Math.max(maxD, Math.abs(sky.lightIntensity - prevI))
    prevI = sky.lightIntensity
  }
  check(maxD < 0.05, `天候遷移で光量が跳ばない（最大${maxD.toFixed(3)}/1%）`)
}

// ---------- 時刻同期・表示補間 ----------
function simulate(
  setup: (c: GameClock) => void,
  seconds: number,
  fps: number,
  during?: (c: GameClock, t: number) => void,
): { display: number; maxSpeed: number; clock: GameClock } {
  const c = new GameClock()
  setup(c)
  let maxSpeed = 0
  let prevDisplay = c.displayHour
  const steps = Math.round(seconds * fps)
  for (let i = 1; i <= steps; i++) {
    const dt = 1 / fps
    during?.(c, i * dt)
    c.update(dt)
    const speed = Math.abs(hourDelta(prevDisplay, c.displayHour)) / dt
    maxSpeed = Math.max(maxSpeed, speed)
    prevDisplay = c.displayHour
  }
  return { display: c.displayHour, maxSpeed, clock: c }
}
const rate20 = 24 / (20 * 60)

// 通常進行: 遅れなし
{
  const r = simulate((c) => c.sync(12, rate20, true), 60, 60)
  check(Math.abs(hourDelta(r.display, 12 + rate20 * 60)) < 0.001, '通常進行で表示が遅れない')
}
// 小さな同期ずれ（0.04時間）: 跳ばず数秒で寄る
{
  const r = simulate(
    (c) => c.sync(12, rate20, true),
    6,
    60,
    (c, t) => {
      if (Math.abs(t - 1) < 1 / 120) c.sync(c.hour + 0.04, rate20)
    },
  )
  check(r.maxSpeed < 0.2, `小さなずれの補正速度が穏やか（最大${r.maxSpeed.toFixed(3)}時間/秒）`)
  check(Math.abs(hourDelta(r.display, r.clock.hour)) < 0.005, '小さなずれが数秒で解消')
}
// 大きな管理者変更（+6時間）: 猛烈に横切らず到達
{
  const r = simulate(
    (c) => c.sync(12, rate20, true),
    20,
    60,
    (c, t) => {
      if (Math.abs(t - 1) < 1 / 120) c.sync(18, rate20)
    },
  )
  check(r.maxSpeed < 1.3, `大きな変更でも太陽が猛烈に横切らない（最大${r.maxSpeed.toFixed(2)}時間/秒）`)
  check(Math.abs(hourDelta(r.display, r.clock.hour)) < 0.02, '大きな変更へ20秒以内に到達')
}
// 逆方向の大きな変更（12時→2時）は逆行せず前進で寄せる
{
  const c = new GameClock()
  c.sync(12, rate20, true)
  c.sync(2, rate20)
  let wentBackward = false
  let prev = c.displayHour
  for (let i = 0; i < 60 * 30; i++) {
    c.update(1 / 60)
    if (hourDelta(prev, c.displayHour) < -0.001) wentBackward = true
    prev = c.displayHour
  }
  check(!wentBackward, '大きな逆方向変更でも表示時刻が逆行しない')
  check(Math.abs(hourDelta(c.displayHour, c.hour)) < 0.02, '前進方向で目標へ到達')
}
// 昼固定 ON/OFF
{
  const c = new GameClock()
  c.sync(21, rate20, true)
  c.setDisplayOverride(12)
  let maxSpeed = 0
  let prev = c.displayHour
  for (let i = 0; i < 60 * 20; i++) {
    c.update(1 / 60)
    maxSpeed = Math.max(maxSpeed, Math.abs(hourDelta(prev, c.displayHour)) * 60)
    prev = c.displayHour
  }
  check(Math.abs(hourDelta(c.displayHour, 12)) < 0.01, '昼固定で12時へ滑らかに移る')
  check(maxSpeed < 1.3, `昼固定の移行速度が穏やか（最大${maxSpeed.toFixed(2)}時間/秒）`)
  check(Math.abs(hourDelta(c.hour, 21 + rate20 * 20)) < 0.01, '昼固定中もロジック時刻は進む')
  c.setDisplayOverride(null)
  for (let i = 0; i < 60 * 20; i++) c.update(1 / 60)
  check(Math.abs(hourDelta(c.displayHour, c.hour)) < 0.02, '昼固定解除でゲーム時刻へ戻る')
}
// 時間停止・倍率変更（1日20分/10分/5分・低速）
for (const [name, dayMinutes] of [['20分', 20], ['10分', 10], ['5分', 5], ['低速240分', 240]] as const) {
  const rate = 24 / (dayMinutes * 60)
  const r = simulate((c) => c.sync(6, rate, true), 30, 60)
  check(
    Math.abs(hourDelta(r.display, 6 + rate * 30)) < 0.002,
    `1日${name}設定で表示が追従（遅れなし）`,
  )
}
{
  const r = simulate((c) => c.sync(12, 0, true), 10, 60)
  check(Math.abs(hourDelta(r.display, 12)) < 1e-9, '時間停止で表示も止まる')
  // 倍率変更
  const c = new GameClock()
  c.sync(12, rate20, true)
  for (let i = 0; i < 300; i++) c.update(1 / 60)
  c.sync(c.hour, 24 / (5 * 60))
  let prev = c.displayHour
  let maxJump = 0
  for (let i = 0; i < 600; i++) {
    c.update(1 / 60)
    maxJump = Math.max(maxJump, Math.abs(hourDelta(prev, c.displayHour)))
    prev = c.displayHour
  }
  check(maxJump < 0.01, '倍率変更で表示が跳ばない')
}
// 23:59→00:00
{
  const c = new GameClock()
  c.sync(23.99, rate20, true)
  let prev = c.displayHour
  let maxJump = 0
  for (let i = 0; i < 60 * 30; i++) {
    c.update(1 / 60)
    maxJump = Math.max(maxJump, Math.abs(hourDelta(prev, c.displayHour)))
    prev = c.displayHour
  }
  check(maxJump < 0.002, '23:59→00:00を滑らかに跨ぐ')
  check(c.displayHour < 1, '深夜0時台へ進んでいる')
}
// タブ復帰（dt=600秒）・再接続・オフライン→オンライン
{
  const c = new GameClock()
  c.sync(12, rate20, true)
  const before = c.displayHour
  c.update(600)
  check(
    Math.abs(hourDelta(before, c.displayHour)) < 0.35,
    `タブ復帰の1フレームで表示が跳ばない（${hourDelta(before, c.displayHour).toFixed(2)}時間）`,
  )
  for (let i = 0; i < 60 * 15; i++) c.update(1 / 60)
  check(Math.abs(hourDelta(c.displayHour, c.hour)) < 0.02, 'タブ復帰後に目標へ滑らかに復帰')
}
{
  // オフライン17時 → オンラインでサーバー9時（初回でない再接続）
  const c = new GameClock()
  c.setHour(17, rate20, true)
  for (let i = 0; i < 300; i++) c.update(1 / 60)
  const before = c.displayHour
  c.sync(9, rate20)
  c.update(1 / 60)
  check(Math.abs(hourDelta(before, c.displayHour)) < 0.01, '再接続の瞬間に表示が跳ばない')
  for (let i = 0; i < 60 * 25; i++) c.update(1 / 60)
  check(Math.abs(hourDelta(c.displayHour, c.hour)) < 0.02, '再接続後にサーバー時刻へ到達')
}
// パケット到着間隔の影響: 1秒ごと同期と不定期同期で表示がほぼ同じ
{
  const run = (syncTimes: number[]) => {
    const c = new GameClock()
    c.sync(12, rate20, true)
    let serverHour = 12
    let next = 0
    for (let i = 0; i < 60 * 20; i++) {
      serverHour = (serverHour + rate20 / 60) % 24
      if (next < syncTimes.length && i / 60 >= syncTimes[next]) {
        c.sync(serverHour + 0.01, rate20) // 通信遅延ぶんのずれ
        next++
      }
      c.update(1 / 60)
    }
    return c.displayHour
  }
  const regular = run(Array.from({ length: 20 }, (_, i) => i + 1))
  const irregular = run([0.3, 2.7, 3.1, 7.9, 8.0, 13.4, 19.9])
  check(
    Math.abs(hourDelta(regular, irregular)) < 0.02,
    `同期間隔が不定期でも表示がほぼ同じ（差${Math.abs(hourDelta(regular, irregular)).toFixed(4)}時間）`,
  )
}
// FPS 非依存: 同じシナリオを 5〜240 FPS で回して同じ表示時刻になる
{
  const displays: number[] = []
  for (const fps of [5, 15, 30, 60, 120, 144, 240]) {
    let synced = false
    const r = simulate(
      (c) => c.sync(17.5, rate20, true),
      12,
      fps,
      (c, t) => {
        if (!synced && t >= 2) {
          synced = true
          c.sync(c.hour + 0.3, rate20)
        }
      },
    )
    displays.push(r.display)
    console.log(`FPS=${fps}: 12秒後の表示=${r.display.toFixed(5)}時 最大速度=${r.maxSpeed.toFixed(3)}時間/秒`)
  }
  const spread = Math.max(...displays) - Math.min(...displays)
  check(spread < 0.005, `FPSによる表示時刻のばらつきが小さい（${spread.toFixed(5)}時間）`)
  // 同じゲーム時刻では同じ空になる（computeSky は時刻だけの関数）
  const a = createSkyState()
  const b = createSkyState()
  computeSky(displays[0], a)
  computeSky(displays[0], b)
  check(a.sunDir.equals(b.sunDir) && a.lightIntensity === b.lightIntensity, '同じ時刻で同じ太陽位置・光量')
}
// NaN 入力で壊れない
{
  computeSky(Number.NaN, sky)
  check(Number.isFinite(sky.lightIntensity + sky.sunDir.y), 'NaN時刻でも空が壊れない')
  const c = new GameClock()
  c.sync(Number.NaN, Number.NaN)
  c.update(Number.NaN)
  check(Number.isFinite(c.displayHour + c.hour), 'NaN同期・更新で時計が壊れない')
}

// ---------- シャドウマップ安定化 ----------
{
  const radius = 240
  const mapSize = 2048
  const texel = shadowTexelSize(radius, mapSize)
  const lightDir = { x: 0.5, y: 0.8, z: 0.33 }
  const ll = Math.hypot(lightDir.x, lightDir.y, lightDir.z)
  lightDir.x /= ll
  lightDir.y /= ll
  lightDir.z /= ll
  const target = { x: 0, y: 0, z: 0 }
  const pos = { x: 0, y: 0, z: 0 }
  // 注視点を少しずつ動かすと、丸めた中心はテクセル刻みでだけ動く
  let prevTarget = { x: 0, y: 0, z: 0 }
  let maxStep = 0
  let stillFrames = 0
  for (let i = 0; i <= 200; i++) {
    const focus = { x: i * 0.05, y: 10, z: i * 0.03 }
    snapShadowCamera(focus, lightDir, texel, 600, target, pos)
    if (i > 0) {
      const sx = target.x - prevTarget.x
      const sy = target.y - prevTarget.y
      const sz = target.z - prevTarget.z
      const along = sx * lightDir.x + sy * lightDir.y + sz * lightDir.z
      const step = Math.hypot(sx - along * lightDir.x, sy - along * lightDir.y, sz - along * lightDir.z)
      maxStep = Math.max(maxStep, step)
      if (step < 1e-9) stillFrames++
    }
    prevTarget = { ...target }
  }
  check(maxStep <= texel * 1.5, `丸めた影中心はテクセル刻みで動く（最大${maxStep.toFixed(3)}m、テクセル${texel.toFixed(3)}m）`)
  check(stillFrames > 50, '小さな移動では影中心が固定され、ちらつかない')
  // 光源位置と注視点の関係
  const d = Math.hypot(pos.x - target.x, pos.y - target.y, pos.z - target.z)
  check(Math.abs(d - 600) < 1e-6, '光源は注視点から指定距離に置かれる')
  // 低い太陽で半径倍率が段階的に増える
  check(shadowRadiusScale(40) === 1 && shadowRadiusScale(5) >= 1.4, '低い太陽で影範囲が広がる')
  // 更新要否: 静止＋太陽不変なら描き直さず、移動・角度変化で描く
  const state = createShadowUpdateState()
  const focus = { x: 0, y: 0, z: 0 }
  snapShadowCamera(focus, lightDir, texel, 600, target, pos)
  check(shadowUpdateDue(state, lightDir, target, 0.8, radius, texel, 0, 2), '初回は影を描く')
  recordShadowUpdate(state, lightDir, target, 0.8, 0)
  check(!shadowUpdateDue(state, lightDir, target, 0.8, radius, texel, 3, 2), '静止時は影を描き直さない')
  const movedFocus = { x: 30, y: 0, z: 0 }
  snapShadowCamera(movedFocus, lightDir, texel, 600, target, pos)
  check(shadowUpdateDue(state, lightDir, target, 0.8, radius, texel, 4, 2), '移動したら影を描き直す')
  check(shadowUpdateDue(state, lightDir, target, 0.8, radius, texel, 100, 2), '最大間隔を超えたら描き直す')
}

console.log(failures === 0 ? '\n全てOK' : `\n${failures}件NG`)
if (failures > 0) process.exit(1)
