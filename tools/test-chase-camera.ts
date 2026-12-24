/**
 * 追従カメラと速度感（camera/chaseCamera.ts、Muse36）の検証。
 *
 * 確かめること:
 * - 既存 FOV（62〜80 度）と速度ブラー（最高画質のみ）を二重にしない
 * - 追加 FOV キックは加速時だけ 0〜3 度で、定速・停止・後退・衝突・
 *   ジャンプで残らない
 * - 追従の半減期 0.08〜0.15 秒、30 / 60 / 120 Hz での軌跡差
 * - 無効時は従来挙動（位置 lerp・FOV 平滑化・ブラー式）と一致する
 * - 低・中（postFx 0）と高（2）ではブラーなし
 *
 * 実画面・実機の確認（酔い・標識の読みやすさ・fps）はここではできない。
 * 使い方: node tools/test-chase-camera.ts
 */
import {
  ChaseCamera,
  DEFAULT_CHASE_CAMERA_OPTIONS,
  fovKickTarget,
  halfLifeAlpha,
  legacyFovTarget,
  legacySpeedBlur,
  sanitizeChaseCameraOptions,
  type ChaseCameraInput,
} from '../apps/client/src/game/camera/chaseCamera.ts'
import { QUALITY } from '../apps/client/src/game/quality.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

const baseInput = (over: Partial<ChaseCameraInput> = {}): ChaseCameraInput => ({
  dt: 1 / 60,
  mode: 'chase',
  wantPosition: { x: 0, y: 2.1, z: 0 },
  speedMps: 0,
  postFx: QUALITY.ultra.postFx,
  ...over,
})

// ---- 既存の FOV・ブラーの追跡（現コードの式） ----
assert(near(legacyFovTarget(0), 62), '従来FOV: 停止で62度')
assert(near(legacyFovTarget(100 / 3.6), 62 + (100 / 3.6) * 0.22, 1e-9), '従来FOV: 100km/hで約68.1度')
assert(near(legacyFovTarget(200), 80), '従来FOV: 上限80度')
assert(near(legacyFovTarget(-30), legacyFovTarget(30)), '従来FOV: 後退も絶対値（従来式の確認）')
assert(QUALITY.low.postFx === 0 && QUALITY.mid.postFx === 0, '低・中はpostFx 0')
assert(QUALITY.high.postFx === 2 && QUALITY.ultra.postFx === 3, '高はpostFx 2、最高は3')
for (const [name, q] of Object.entries(QUALITY)) {
  const blur = legacySpeedBlur(60, q.postFx)
  if (name === 'ultra') assert(blur > 0, `速度ブラーは最高画質だけ効く（ultra=${blur.toFixed(3)}）`)
  else assert(blur === 0, `速度ブラーは${name}画質ではなし`)
}
assert(legacySpeedBlur(22, 3) === 0 && near(legacySpeedBlur(67, 3), 1), '従来ブラー: 22m/s以下0、67m/sで1')

// ---- 設定の丸め ----
assert(sanitizeChaseCameraOptions(false).enabled === false, '設定: 真偽値だけでも切れる')
assert(sanitizeChaseCameraOptions({ maxFovKickDeg: 9 }).maxFovKickDeg === 3, '設定: 追加FOVは3度上限')
assert(sanitizeChaseCameraOptions({ maxFovKickDeg: -1 }).maxFovKickDeg === 0, '設定: 追加FOVは0度下限')
assert(sanitizeChaseCameraOptions({ followHalfLifeSec: 1 }).followHalfLifeSec === 0.15, '設定: 半減期は0.15秒上限')
assert(sanitizeChaseCameraOptions({ followHalfLifeSec: 0 }).followHalfLifeSec === 0.08, '設定: 半減期は0.08秒下限')
assert(
  DEFAULT_CHASE_CAMERA_OPTIONS.followHalfLifeSec >= 0.08 &&
    DEFAULT_CHASE_CAMERA_OPTIONS.followHalfLifeSec <= 0.15,
  '既定の半減期は0.08〜0.15秒の範囲（従来のln2/6≒0.116秒）',
)
assert(near(halfLifeAlpha(0.115, 0.115), 0.5), '半減期ちょうどで半分寄る')

// ---- キック目標の単体 ----
assert(fovKickTarget(0, 30, 3, 0) === 0, 'キック: 定速では0（定速FOVを二重にしない）')
assert(fovKickTarget(5, 30, 3, 0) === 3, 'キック: 強い加速で上限3度')
assert(fovKickTarget(5, 30, 2, 0) === 2, 'キック: 設定上限2度なら2度')
assert(fovKickTarget(5, 0, 3, 0) === 0, 'キック: 停止では0')
assert(fovKickTarget(5, -10, 3, 0) === 0, 'キック: 後退では0')
assert(fovKickTarget(5, 30, 3, 0.2) === 0, 'キック: 衝突中は0')
assert(fovKickTarget(5, 80, 3, 0) === 0, 'キック: 高速域（80m/s）では消える')
assert(fovKickTarget(-4, 30, 3, 0) === 0, 'キック: 減速では狭めない（0）')

// ---- 無効時は従来挙動と一致 ----
{
  const cam = new ChaseCamera({ enabled: false })
  cam.reset({ x: 0, y: 2.1, z: 0 }, 65)
  // 従来シミュレーション（Game.updateCamera の式）
  let lx = 0
  let lfov = 65
  for (let i = 0; i < 180; i++) {
    const dt = 1 / 60
    const wantX = i * 0.5
    const speed = 30
    const out = cam.update(baseInput({ dt, wantPosition: { x: wantX, y: 2.1, z: 0 }, speedMps: speed }))
    lx += (wantX - lx) * (1 - Math.exp(-dt * 6))
    const target = 62 + Math.min(18, speed * 0.22)
    if (Math.abs(lfov - target) > 0.05) lfov += (target - lfov) * Math.min(1, dt * 3)
    if (!near(out.position.x, lx, 1e-9)) throw new Error(`NG: 無効時の位置が従来lerpと不一致 frame ${i}`)
    if (!near(out.fov, lfov, 1e-9)) throw new Error(`NG: 無効時のFOVが従来平滑化と不一致 frame ${i}`)
    if (out.fovKickDeg !== 0 || !out.useLegacyShake) throw new Error('NG: 無効時にキック・揺れ方式が従来でない')
    if (!near(out.speedBlur, legacySpeedBlur(speed, 3))) throw new Error('NG: 無効時のブラーが従来式でない')
  }
  console.log('OK: 無効時は180フレーム全て従来挙動と一致')
}

// ---- 半減期どおりに寄る（静止した want） ----
for (const halfLife of [0.08, 0.115, 0.15]) {
  const cam = new ChaseCamera({ followHalfLifeSec: halfLife })
  cam.reset({ x: 0, y: 0, z: 0 }, 62)
  // want を 10m 先へ置き、半減期ぶん進める（速度0の停止スナップに
  // かからないよう speed は走行中にする）
  const steps = Math.round(halfLife * 600)
  let out = cam.update(baseInput({ dt: 1 / 600, wantPosition: { x: 10, y: 0, z: 0 }, speedMps: 10 }))
  for (let i = 1; i < steps; i++) {
    out = cam.update(baseInput({ dt: 1 / 600, wantPosition: { x: 10, y: 0, z: 0 }, speedMps: 10 }))
  }
  assert(
    Math.abs(out.position.x - 5) < 0.05,
    `半減期${halfLife}秒: ${halfLife}秒後に距離が半分（x=${out.position.x.toFixed(3)}）`,
  )
}

// ---- 30 / 60 / 120 Hz の軌跡差（加速しながら曲がる want） ----
function trajectory(hz: number, enabled: boolean): { t: number; x: number; z: number; fov: number }[] {
  const cam = new ChaseCamera({ enabled })
  cam.reset({ x: -6.2, y: 2.1, z: 0 }, 62)
  const dt = 1 / hz
  const rows: { t: number; x: number; z: number; fov: number }[] = []
  // 車は 0→約 90km/h へ加速しながら緩く曲がる。want は車の後方 6.2m
  for (let i = 0; i <= hz * 6; i++) {
    const t = i * dt
    const speed = 25 * (1 - Math.exp(-t / 2.5))
    const heading = 0.12 * t
    // 車位置は速度の積分を解析的に（曲がりは heading の回転で近似）
    const dist = 25 * (t - 2.5 * (1 - Math.exp(-t / 2.5)))
    const carX = dist * Math.cos(heading * 0.5)
    const carZ = -dist * Math.sin(heading * 0.5)
    const want = {
      x: carX - Math.cos(heading) * 6.2,
      y: 2.1,
      z: carZ + Math.sin(heading) * 6.2,
    }
    const out = cam.update(baseInput({ dt, wantPosition: want, speedMps: speed }))
    if (i % (hz / 10) === 0) rows.push({ t, x: out.position.x, z: out.position.z, fov: out.fov })
  }
  return rows
}
for (const enabled of [true, false]) {
  const r30 = trajectory(30, enabled)
  const r60 = trajectory(60, enabled)
  const r120 = trajectory(120, enabled)
  let maxPos = 0
  let maxFov = 0
  for (let i = 0; i < r30.length; i++) {
    for (const r of [r60[i], r120[i]]) {
      maxPos = Math.max(maxPos, Math.hypot(r30[i].x - r.x, r30[i].z - r.z))
      maxFov = Math.max(maxFov, Math.abs(r30[i].fov - r.fov))
    }
  }
  console.log(
    `軌跡差（${enabled ? '有効' : '無効=従来'}）: 30Hz対60/120Hz 最大位置差=${maxPos.toFixed(3)}m 最大FOV差=${maxFov.toFixed(3)}度`,
  )
  if (enabled) {
    assert(maxPos < 0.2, `有効時: Hzによる位置の軌跡差は0.2m未満（${maxPos.toFixed(3)}m）`)
    assert(maxFov < 0.3, `有効時: HzによるFOVの軌跡差は0.3度未満（${maxFov.toFixed(3)}度）`)
  }
}

// ---- 加速でキックが出て、定速・停止で残らない ----
{
  const cam = new ChaseCamera()
  cam.reset({ x: 0, y: 2.1, z: 0 }, 62)
  let maxKick = 0
  let out = cam.update(baseInput({ speedMps: 0 }))
  // 0→25m/s へ 5 秒加速（5 m/s²）
  for (let i = 1; i <= 300; i++) {
    out = cam.update(baseInput({ speedMps: Math.min(25, i / 12), wantPosition: { x: i * 0.2, y: 2.1, z: 0 } }))
    maxKick = Math.max(maxKick, out.fovKickDeg)
    if (out.fovKickDeg > DEFAULT_CHASE_CAMERA_OPTIONS.maxFovKickDeg + 1e-9) throw new Error('NG: キックが設定上限を超えた')
    if (out.fov > 80 + DEFAULT_CHASE_CAMERA_OPTIONS.maxFovKickDeg + 1e-9) throw new Error('NG: FOVが80度+キック上限を超えた')
  }
  assert(maxKick > 1, `加速中にキックが出る（最大${maxKick.toFixed(2)}度）`)
  // 定速 3 秒でキックはほぼ消え、FOV は従来目標へ戻る
  for (let i = 0; i < 180; i++) {
    out = cam.update(baseInput({ speedMps: 25, wantPosition: { x: 60 + i * 0.4, y: 2.1, z: 0 } }))
  }
  assert(out.fovKickDeg < 0.05, `定速でキックが消える（${out.fovKickDeg.toFixed(3)}度）`)
  assert(
    Math.abs(out.fov - legacyFovTarget(25)) < 0.1,
    `定速FOVは従来目標どおり（${out.fov.toFixed(2)}度 vs ${legacyFovTarget(25).toFixed(2)}度）`,
  )
  // 停止: ブラーとキックが残らず、FOV は 62 度へ戻る
  for (let i = 0; i < 180; i++) out = cam.update(baseInput({ speedMps: 0, wantPosition: { x: 132, y: 2.1, z: 0 } }))
  assert(out.fovKickDeg === 0 && out.speedBlur === 0, '停止でキック・ブラーが残らない')
  assert(Math.abs(out.fov - 62) < 0.05, `停止でFOVが62度へ戻る（${out.fov.toFixed(2)}度）`)
}

// ---- 後退・衝突・ジャンプ ----
{
  const cam = new ChaseCamera()
  cam.reset({ x: 0, y: 2.1, z: 0 }, 62)
  let out = cam.update(baseInput({ speedMps: 40, wantPosition: { x: 0, y: 2.1, z: 0 } }))
  for (let i = 0; i < 120; i++) out = cam.update(baseInput({ speedMps: 40, wantPosition: { x: i, y: 2.1, z: 0 } }))
  assert(out.speedBlur > 0.3, `最高画質・高速でブラーが出る（${out.speedBlur.toFixed(3)}）`)
  // 低・中・高では同じ速度でもブラーなし
  for (const q of [QUALITY.low, QUALITY.mid, QUALITY.high]) {
    const c = new ChaseCamera()
    c.reset({ x: 0, y: 2.1, z: 0 }, 62)
    let o = c.update(baseInput({ speedMps: 40, postFx: q.postFx }))
    for (let i = 0; i < 120; i++) o = c.update(baseInput({ speedMps: 40, postFx: q.postFx, wantPosition: { x: i, y: 2.1, z: 0 } }))
    assert(o.speedBlur === 0, `${q.label}画質（postFx ${q.postFx}）ではブラーなし`)
  }
  // 後退: FOV は広げず、ブラーも消える
  for (let i = 0; i < 180; i++) out = cam.update(baseInput({ speedMps: -8, wantPosition: { x: 120 - i * 0.1, y: 2.1, z: 0 } }))
  assert(Math.abs(out.fov - 62) < 0.1 && out.speedBlur === 0 && out.fovKickDeg === 0, '後退でFOV・ブラー・キックが残らない')
  // 衝突: キック・ブラーを消し、揺れは上限内・終われば残らない
  for (let i = 0; i < 60; i++) out = cam.update(baseInput({ speedMps: 30 + i * 0.05, wantPosition: { x: 102 + i * 0.5, y: 2.1, z: 0 } }))
  let maxShake = 0
  for (let i = 0; i < 24; i++) {
    out = cam.update(baseInput({ speedMps: 20, crashed: 0.4 - i / 60, wantPosition: { x: 132 + i * 0.3, y: 2.1, z: 0 } }))
    maxShake = Math.max(maxShake, Math.abs(out.shakeOffset.x), Math.abs(out.shakeOffset.y))
    if (out.speedBlur >= 0.05) throw new Error('NG: 衝突中にブラーが残った')
  }
  assert(maxShake > 0 && maxShake <= 0.05, `衝突の揺れは従来上限±0.05m以内（最大${maxShake.toFixed(3)}m）`)
  out = cam.update(baseInput({ speedMps: 20, crashed: 0, wantPosition: { x: 140, y: 2.1, z: 0 } }))
  assert(out.shakeOffset.x === 0 && out.shakeOffset.y === 0, '衝突が終われば揺れが残らない')
  // ジャンプ: 一気に合わせ、キック・ブラー・加速度を持ち込まない
  out = cam.update(baseInput({ speedMps: 0, teleported: true, wantPosition: { x: 5000, y: 2.1, z: -3000 } }))
  assert(out.snapped && out.position.x === 5000 && out.position.z === -3000, 'ジャンプで位置を一気に合わせる')
  assert(out.fovKickDeg === 0 && out.speedBlur === 0 && out.accelerationMps2 === 0, 'ジャンプ先へ速度感を持ち込まない')
  assert(near(out.fov, 62), 'ジャンプ先（停止）でFOVは62度')
  // 120m 超の want も自動で合わせる（他プレイヤー視点の従来条件）
  out = cam.update(baseInput({ speedMps: 0, wantPosition: { x: 5300, y: 2.1, z: -3000 } }))
  assert(out.snapped && out.position.x === 5300, '120m超離れたら追いかけず合わせる')
}

// ---- hood・ドラッグ・Yクランプ・異常値 ----
{
  const cam = new ChaseCamera()
  cam.reset({ x: 0, y: 0, z: 0 }, 62)
  let out = cam.update(baseInput({ mode: 'hood', wantPosition: { x: 10, y: 1.15, z: 0 }, speedMps: 20 }))
  assert(out.position.x === 10, 'hood視点は遅れなし（車体に固定）')
  out = cam.update(baseInput({ dragging: true, wantPosition: { x: -5, y: 2.1, z: 5 }, speedMps: 20 }))
  assert(out.position.x === -5 && out.position.z === 5, 'ドラッグ中は遅れなし（従来どおり）')
  out = cam.update(baseInput({ wantPosition: { x: 0, y: 100, z: 0 }, speedMps: 20, minY: 1, maxY: 4 }))
  assert(out.position.y <= 4, 'Yクランプが内部状態にも効く（天井・高架床）')
  out = cam.update(baseInput({ dt: Number.NaN, speedMps: Number.NaN, wantPosition: { x: Number.NaN, y: 0, z: 0 } }))
  assert(Number.isFinite(out.position.x) && Number.isFinite(out.fov), 'NaN入力でカメラが壊れない')
  cam.dispose()
  cam.dispose()
  out = cam.update(baseInput({ speedMps: 30, wantPosition: { x: 1, y: 2.1, z: 0 } }))
  assert(out.useLegacyShake && out.fovKickDeg === 0, 'dispose後は従来挙動側へ倒れる')
}

// ---- 計算量の目安（合成計測。実機fpsの主張ではない） ----
{
  const cam = new ChaseCamera()
  cam.reset({ x: 0, y: 2.1, z: 0 }, 62)
  const input = baseInput({ speedMps: 30 })
  const t0 = performance.now()
  for (let i = 0; i < 100000; i++) {
    input.wantPosition = { x: i * 0.5, y: 2.1, z: Math.sin(i * 0.01) }
    cam.update(input)
  }
  const ms = performance.now() - t0
  console.log(`合成計測: update 10万回で${ms.toFixed(1)}ms（1回あたり${(ms / 100).toFixed(2)}µs、割当なし）`)
  assert(ms < 1000, 'updateの計算量はフレーム予算に対して十分小さい')
}

console.log('全て合格')
