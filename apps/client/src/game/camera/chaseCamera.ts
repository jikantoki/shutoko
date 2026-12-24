/**
 * 追従カメラと速度感（Muse36、神道 P3 の取り込み）。
 *
 * 既存の速度感を二重にしないための前提（2026-12-25 時点の現コード）:
 * - FOV は Game.updateCamera が既に速度で広げている
 *   （目標 62 + min(18, |速度| * 0.22) 度、つまり 62〜80 度）。
 *   ここで足すのは「定速では消える加速時だけのキック」0〜3 度だけで、
 *   定速の FOV は従来目標そのままにする。
 * - 放射状の速度ブラーは rendering/outputGradePass.ts に既にあり、
 *   fxLevel（= quality.postFx）3 の最高画質でだけ効く。低（postFx 0）・
 *   中（0）・高（2）ではシェーダー側で無効。新しいポスト処理は足さず、
 *   既存 uniform へ渡す値の作り方だけをここで整える（後退・衝突・停止で
 *   消し、急に切り替わらないよう平滑化する）。
 * - 追従の遅れは従来 1 - exp(-dt * 6) で、半減期に直すと ln2 / 6 =
 *   約 0.116 秒。既定の半減期はこの従来値に合わせ、0.08〜0.15 秒の
 *   範囲でだけ調整できるようにする。
 *
 * 物理定数・ポスト処理・画質プリセットは変更しない。Game.ts への接続は
 * 統合担当（Opus5）が行う前提で、このモジュールは未接続（接続例と
 * 呼び出し位置は docs/r4-muse36.md）。
 *
 * 無効時（enabled: false）は従来挙動そのもの:
 * 位置は 1 - exp(-dt * 6) の lerp（ドラッグ中は即時）、FOV は
 * 差が 0.05 度超のときだけ min(1, dt * 3) で寄せ、ブラーは従来式、
 * 衝突の揺れは従来のランダム揺れを Game 側で使う合図
 * （useLegacyShake）を返す。
 */

export interface Vec3Like {
  x: number
  y: number
  z: number
}

export type ChaseCameraMode = 'chase' | 'far' | 'hood'

export interface ChaseCameraOptions {
  /** 速度感カメラを使うか。false で従来挙動（設定で切れる形の本体） */
  enabled: boolean
  /** 加速時 FOV キックの上限（度）。0〜3 に丸める */
  maxFovKickDeg: number
  /** 追従位置の半減期（秒）。0.08〜0.15 に丸める */
  followHalfLifeSec: number
}

export const DEFAULT_CHASE_CAMERA_OPTIONS: ChaseCameraOptions = {
  enabled: true,
  // 既存の定速 FOV（最大 +18 度）へ重ねる分なので控えめに 2 度から。
  // 実画面で標識の読みやすさと酔いを見て 0〜3 度の範囲で調整する
  maxFovKickDeg: 2,
  // 従来の 1 - exp(-dt * 6) と同じ半減期（ln2 / 6 ≒ 0.1155 秒）
  followHalfLifeSec: 0.115,
}

/** 設定に保存された値を安全な範囲に直す。真偽値だけの保存も受ける */
export function sanitizeChaseCameraOptions(input: unknown): ChaseCameraOptions {
  const d = DEFAULT_CHASE_CAMERA_OPTIONS
  if (typeof input === 'boolean') return { ...d, enabled: input }
  const o = (input && typeof input === 'object' ? input : {}) as Partial<ChaseCameraOptions>
  const num = (v: unknown, lo: number, hi: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : d.enabled,
    maxFovKickDeg: num(o.maxFovKickDeg, 0, 3, d.maxFovKickDeg),
    followHalfLifeSec: num(o.followHalfLifeSec, 0.08, 0.15, d.followHalfLifeSec),
  }
}

/** 従来の FOV 目標（度）。Game.updateCamera の式そのまま */
export function legacyFovTarget(speedMps: number): number {
  const s = Number.isFinite(speedMps) ? Math.abs(speedMps) : 0
  return 62 + Math.min(18, s * 0.22)
}

/**
 * 従来の速度ブラー量 0〜1。Game が grade.uniforms.speedBlur へ入れていた式。
 * 実際に描かれるのは postFx 3（最高画質）だけなので、それ以外は 0 を返す
 * （従来もシェーダーの fxLevel >= 3 条件で描かれていなかった）。
 */
export function legacySpeedBlur(speedMps: number, postFx: number): number {
  if (!(postFx >= 3)) return 0
  const s = Number.isFinite(speedMps) ? Math.abs(speedMps) : 0
  return Math.min(1, Math.max(0, (s - 22) / 45))
}

/** 半減期から、その dt で目標へ寄る割合を求める（フレームレート非依存） */
export function halfLifeAlpha(dt: number, halfLifeSec: number): number {
  if (!(dt > 0) || !(halfLifeSec > 0)) return 0
  return 1 - Math.pow(0.5, dt / halfLifeSec)
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smoothstep = (lo: number, hi: number, v: number): number => {
  const t = clamp01((v - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/**
 * 加速時 FOV キックの目標（度、0〜maxFovKickDeg）。
 * - 加速度 1.2 m/s² 以下では出さない（巡航・緩い加速で視野が泳がない）
 * - 速度 2 m/s 以下では出さず 8 m/s で全開（発進直後の急な広がりを抑える）
 * - 55 m/s（約 198 km/h）から 75 m/s で消す（高速域は既存 FOV が
 *   既に広く、標識の読みやすさを優先する）
 * - 後退・停止・衝突中は 0
 */
export function fovKickTarget(
  accelMps2: number,
  speedMps: number,
  maxFovKickDeg: number,
  crashed: number,
): number {
  if (crashed > 0 || speedMps <= 2 || accelMps2 <= 1.2) return 0
  const byAccel = clamp01((accelMps2 - 1.2) / 3.8)
  const bySpeed = smoothstep(2, 8, speedMps) * (1 - smoothstep(55, 75, speedMps))
  return Math.min(3, Math.max(0, maxFovKickDeg)) * byAccel * bySpeed
}

export interface ChaseCameraInput {
  /** フレーム時間（秒）。Game 側で上限を丸めた値を渡す */
  dt: number
  mode: ChaseCameraMode
  /**
   * 従来の幾何計算で求めた「置きたいカメラ位置」。
   * chase / far は車の後方 dist・高さ height、hood はボンネット位置。
   * このモジュールは幾何を持たず、遅れ・FOV・ブラー・揺れだけを決める
   */
  wantPosition: Vec3Like
  /** 前向きの速度（m/s、後退は負）。他プレイヤー視点では対象の速度 */
  speedMps: number
  /** 画質の postFx 段階（低・中 0 / 高 2 / 最高 3）。ブラーの可否に使う */
  postFx: number
  /** ドラッグで視点を回している間は遅れなし（従来どおり） */
  dragging?: boolean
  /** 衝突の残り時間（PlayerCar.crashed、0〜約 0.4 秒） */
  crashed?: number
  /** ジャンプ・スポーン・視点対象の切替など、位置が跳んだフレーム */
  teleported?: boolean
  /** カメラ Y の下限・上限（トンネル天井・高架床の回避。従来のクランプ） */
  minY?: number
  maxY?: number
}

export interface ChaseCameraOutput {
  /** カメラ位置（使い回し。保持する側はコピーすること） */
  position: Vec3Like
  /** 衝突の揺れオフセット（有効時のみ。無効時は 0 で useLegacyShake） */
  shakeOffset: Vec3Like
  /** 無効時は従来のランダム揺れを Game 側で使う */
  useLegacyShake: boolean
  /** 適用する FOV（度） */
  fov: number
  /** 前回出力から FOV が変わったか（updateProjectionMatrix の要否） */
  fovChanged: boolean
  /** 現在の加速キック分（度）。診断・A/B 比較用 */
  fovKickDeg: number
  /** grade.uniforms.speedBlur へ入れる値 0〜1 */
  speedBlur: number
  /** 平滑化した加速度（m/s²）。物理由来の違和感との切り分け用 */
  accelerationMps2: number
  /** このフレームで位置を一気に合わせたか（ジャンプ・遠距離・初回） */
  snapped: boolean
  /** 従来式の FOV 目標とブラー量（A/B 比較・回帰確認用） */
  legacyFovTarget: number
  legacySpeedBlur: number
}

/** want がこれ以上離れていたら追いかけず一気に合わせる（従来の他者視点 120m） */
const SNAP_DISTANCE_M = 120
/** FOV の平滑化の半減期（秒）。従来 dt * 3 より少し速く、キックが見える速さ */
const FOV_HALF_LIFE_SEC = 0.15
const ACCEL_HALF_LIFE_SEC = 0.12

export class ChaseCamera {
  private options: ChaseCameraOptions
  private readonly pos: Vec3Like = { x: 0, y: 0, z: 0 }
  private readonly prevWant: Vec3Like = { x: 0, y: 0, z: 0 }
  private hasPosition = false
  private fov = 65
  private kick = 0
  private blur = 0
  private accel = 0
  private prevSpeed = 0
  private hasPrevSpeed = false
  private shakeElapsed = 0
  private wasCrashed = false
  private disposed = false
  private readonly out: ChaseCameraOutput = {
    position: this.pos,
    shakeOffset: { x: 0, y: 0, z: 0 },
    useLegacyShake: true,
    fov: this.fov,
    fovChanged: false,
    fovKickDeg: 0,
    speedBlur: 0,
    accelerationMps2: 0,
    snapped: false,
    legacyFovTarget: 62,
    legacySpeedBlur: 0,
  }

  constructor(options?: Partial<ChaseCameraOptions> | unknown) {
    this.options = sanitizeChaseCameraOptions(options ?? DEFAULT_CHASE_CAMERA_OPTIONS)
  }

  get currentOptions(): ChaseCameraOptions {
    return { ...this.options }
  }

  /** 設定変更の反映。位置・FOV の状態は保つので切り替えで跳ねない */
  setOptions(options: Partial<ChaseCameraOptions> | unknown): void {
    this.options = sanitizeChaseCameraOptions(
      options && typeof options === 'object'
        ? { ...this.options, ...(options as Partial<ChaseCameraOptions>) }
        : options,
    )
  }

  /**
   * スポーン・ジャンプ・視点切替・ベンチマーク復帰など、
   * Game 側が camPos を直接置き直していた場所で呼ぶ。
   * キック・ブラー・加速度の履歴も消すので、跳んだ先で残留しない。
   */
  reset(position: Vec3Like, fov?: number): void {
    this.pos.x = position.x
    this.pos.y = position.y
    this.pos.z = position.z
    this.prevWant.x = position.x
    this.prevWant.y = position.y
    this.prevWant.z = position.z
    this.hasPosition = true
    if (typeof fov === 'number' && Number.isFinite(fov)) this.fov = fov
    this.kick = 0
    this.blur = 0
    this.accel = 0
    this.hasPrevSpeed = false
    this.shakeElapsed = 0
    this.wasCrashed = false
  }

  /** 資源は持たないので状態を捨てるだけ。二重に呼んでもよい */
  dispose(): void {
    this.disposed = true
    this.hasPosition = false
    this.kick = 0
    this.blur = 0
    this.accel = 0
  }

  update(input: ChaseCameraInput): ChaseCameraOutput {
    const out = this.out
    const dt = Number.isFinite(input.dt) ? Math.min(0.25, Math.max(0, input.dt)) : 0
    const speed = Number.isFinite(input.speedMps) ? input.speedMps : 0
    const crashed = Number.isFinite(input.crashed ?? 0)
      ? Math.min(1, Math.max(0, input.crashed ?? 0))
      : 0
    const want = input.wantPosition
    const wantOk = [want.x, want.y, want.z].every(Number.isFinite)
    const enabled = this.options.enabled && !this.disposed
    const prevFov = this.fov
    out.legacyFovTarget = legacyFovTarget(speed)
    out.legacySpeedBlur = legacySpeedBlur(speed, input.postFx)
    out.snapped = false
    out.useLegacyShake = !enabled
    out.shakeOffset.x = 0
    out.shakeOffset.y = 0
    out.shakeOffset.z = 0

    if (!wantOk) {
      // 幾何が壊れたフレームでは前回位置を保つ（NaN をカメラへ入れない）
      out.fov = this.fov
      out.fovChanged = false
      out.fovKickDeg = this.kick
      out.speedBlur = this.blur
      out.accelerationMps2 = this.accel
      return out
    }

    const distToWant = this.hasPosition
      ? Math.hypot(want.x - this.pos.x, want.y - this.pos.y, want.z - this.pos.z)
      : Infinity
    const snap =
      !this.hasPosition || input.teleported === true || distToWant > SNAP_DISTANCE_M

    // ---- 加速度（物理由来の量。カメラ側では平滑化して読むだけ） ----
    if (snap || !this.hasPrevSpeed || dt <= 0) {
      this.accel = 0
    } else if (Math.abs(speed - this.prevSpeed) > 10) {
      // 速度の不連続（衝突・置き直し）を加速と誤認しない
      this.accel = 0
    } else {
      const raw = Math.min(8, Math.max(-12, (speed - this.prevSpeed) / dt))
      this.accel += (raw - this.accel) * halfLifeAlpha(dt, ACCEL_HALF_LIFE_SEC)
    }
    this.prevSpeed = speed
    this.hasPrevSpeed = true

    // ---- 位置 ----
    if (snap || input.mode === 'hood' || input.dragging) {
      this.pos.x = want.x
      this.pos.y = want.y
      this.pos.z = want.z
      out.snapped = snap
    } else if (!enabled) {
      // 従来どおり
      const a = 1 - Math.exp(-dt * 6)
      this.pos.x += (want.x - this.pos.x) * a
      this.pos.y += (want.y - this.pos.y) * a
      this.pos.z += (want.z - this.pos.z) * a
    } else {
      // 半減期の指数追従。want が等速で動く前提の厳密解を使うと、
      // 30 / 60 / 120 Hz で軌跡がほぼ揃い、定速時の遅れ量
      // （速度 × 半減期 / ln2）は従来と同じになる。
      // 単純な lerp だとフレーム間隔の分だけ遅れが Hz で変わる
      const tau = this.options.followHalfLifeSec / Math.LN2
      const decay = Math.exp(-dt / tau)
      let vx = 0
      let vy = 0
      let vz = 0
      if (dt > 0) {
        const jump = Math.hypot(
          want.x - this.prevWant.x,
          want.y - this.prevWant.y,
          want.z - this.prevWant.z,
        )
        // 視点切替・後方確認などで want 自体が跳んだフレームは
        // 速度として扱わない（位置は通常の追従で寄せる）
        const expected = Math.max(3, Math.abs(speed) * dt * 1.8 + 0.5)
        if (jump <= expected) {
          vx = (want.x - this.prevWant.x) / dt
          vy = (want.y - this.prevWant.y) / dt
          vz = (want.z - this.prevWant.z) / dt
          const vLen = Math.hypot(vx, vy, vz)
          if (vLen > 160) {
            const s = 160 / vLen
            vx *= s
            vy *= s
            vz *= s
          }
        }
      }
      // 始点の目標は want - v*dt。want が跳んで v を 0 にしたフレームや
      // 速度を頭打ちしたフレームでも、旧位置から新目標へ半減期で寄る
      const tx0 = want.x - vx * dt
      const ty0 = want.y - vy * dt
      const tz0 = want.z - vz * dt
      this.pos.x = want.x - vx * tau + (this.pos.x - tx0 + vx * tau) * decay
      this.pos.y = want.y - vy * tau + (this.pos.y - ty0 + vy * tau) * decay
      this.pos.z = want.z - vz * tau + (this.pos.z - tz0 + vz * tau) * decay
      // 停止したら残りの寄りを残さない（止まっているのに画面が泳がない）
      if (
        Math.abs(speed) < 0.5 &&
        Math.hypot(want.x - this.pos.x, want.y - this.pos.y, want.z - this.pos.z) < 0.01
      ) {
        this.pos.x = want.x
        this.pos.y = want.y
        this.pos.z = want.z
      }
    }
    // トンネル天井・高架床の回避（従来の Y クランプを内部状態にも効かせる）
    if (typeof input.minY === 'number' && Number.isFinite(input.minY)) {
      this.pos.y = Math.max(this.pos.y, input.minY)
    }
    if (typeof input.maxY === 'number' && Number.isFinite(input.maxY)) {
      this.pos.y = Math.min(this.pos.y, input.maxY)
    }
    this.prevWant.x = want.x
    this.prevWant.y = want.y
    this.prevWant.z = want.z
    this.hasPosition = true

    // ---- FOV とブラー ----
    if (!enabled) {
      this.kick = 0
      const target = out.legacyFovTarget
      if (Math.abs(this.fov - target) > 0.05) {
        this.fov += (target - this.fov) * Math.min(1, dt * 3)
      }
      this.blur = out.legacySpeedBlur
    } else if (snap) {
      // 跳んだ先では速度感の残留を持ち込まない
      this.kick = 0
      this.blur = 0
      this.fov = speed < -0.5 ? 62 : out.legacyFovTarget
    } else {
      const suppressed = crashed > 0 || speed <= 2
      const kickTarget = fovKickTarget(
        this.accel,
        speed,
        this.options.maxFovKickDeg,
        crashed,
      )
      // 立ち上がりは速く、戻りは緩やかに。停止・衝突では速く消す
      const kickHalfLife =
        kickTarget > this.kick ? 0.1 : suppressed ? 0.08 : 0.28
      this.kick += (kickTarget - this.kick) * halfLifeAlpha(dt, kickHalfLife)
      if (this.kick < 0.001) this.kick = 0
      // 後退では速度で広げない（後方の確認と標識の読みやすさ優先）
      const base = speed < -0.5 ? 62 : out.legacyFovTarget
      const target = Math.min(80 + this.options.maxFovKickDeg, base + this.kick)
      this.fov += (target - this.fov) * halfLifeAlpha(dt, FOV_HALF_LIFE_SEC)
      if (Math.abs(this.fov - target) < 0.01) this.fov = target

      const blurTarget =
        input.postFx >= 3 && speed > 22 && crashed === 0
          ? legacySpeedBlur(speed, input.postFx)
          : 0
      const blurHalfLife = blurTarget > this.blur ? 0.2 : 0.12
      // 衝突の瞬間は視認を優先して即座に消す（揺れと重ねない）
      if (crashed > 0) this.blur = 0
      else this.blur += (blurTarget - this.blur) * halfLifeAlpha(dt, blurHalfLife)
      if (this.blur < 0.001) this.blur = 0
    }

    // ---- 衝突の揺れ（有効時。決定的で、終われば残らない） ----
    if (enabled && crashed > 0 && !snap) {
      if (!this.wasCrashed) this.shakeElapsed = 0
      this.shakeElapsed += dt
      // 従来は crashed * 0.25 の ±半分（最大 ±0.05m）のランダム。
      // 同じ上限のまま、Hz によらない減衰する振動にする
      const amp = 0.05 * Math.min(1, crashed / 0.4) * (input.mode === 'hood' ? 0.5 : 1)
      out.shakeOffset.x = amp * Math.sin(2 * Math.PI * 13 * this.shakeElapsed)
      out.shakeOffset.y =
        amp * 0.7 * Math.sin(2 * Math.PI * 17 * this.shakeElapsed + 1.3)
    } else {
      this.shakeElapsed = 0
    }
    this.wasCrashed = crashed > 0

    out.fov = this.fov
    out.fovChanged = Math.abs(this.fov - prevFov) > 0.005
    out.fovKickDeg = this.kick
    out.speedBlur = this.blur
    out.accelerationMps2 = this.accel
    return out
  }
}
