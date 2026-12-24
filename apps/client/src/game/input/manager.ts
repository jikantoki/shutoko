/**
 * InputManager: 物理デバイスの入力をアクションへ変換する中核。
 *
 * - キーボード / マウスボタン / ゲームパッド・ハンコン・独立ペダル・独立シフター
 *   （いずれも Gamepad API）を同時に評価し、複数機器の組み合わせを許可する
 * - アナログ量は「一番大きいもの」を採用する（合算して100%を超えない）
 * - 押した瞬間（trigger）・長押し・トグル・ホールドを区別する
 * - 切断・再接続・フォーカス喪失で入力が残らない。接続したばかりの機器と、
 *   フォーカス喪失・設定/チャット表示を挟んだ入力は、一度中立（ペダルを離す・
 *   ハンドルを中央へ・ボタンを離す）を確認するまで通さない。押したまま
 *   再接続したときの全開・全切り・シフト/車両復帰の誤発火を防ぐため
 * - 毎フレームの配列・オブジェクト生成を抑える（状態は再利用する）
 *
 * 車両物理はこの結果（ActionState）だけを見る。デバイス追加で物理は変わらない。
 */
import { ACTIONS, ACTION_BY_ID, type ActionId } from './actions.ts'
import type { InputBinding, Modifier } from './bindings.ts'
import { assignDeviceKeys, describePad, type DeviceInfo, type PadLike } from './devices.ts'
import {
  calibrateBipolar,
  calibrateUnipolar,
  circularDeadzone,
  clamp01,
  clamp11,
  rotationScale,
  shapeBipolar,
  shapeUnipolar,
  smoothToward,
  speedSensitivityScale,
} from './normalize.ts'
import type { InputProfile } from './profile.ts'

export interface ActionState {
  /** アクションごとの量（analog は量、digital/trigger は 0/1） */
  values: Record<ActionId, number>
  /** このフレームに押された trigger アクション */
  pressed: ActionId[]
  /** ステアリングがアナログ入力由来か */
  steerAnalog: boolean
  /** 接続中のデバイス一覧 */
  devices: DeviceInfo[]
}

export interface ManagerOptions {
  speedKmh?: number
  /** チャット入力中・設定画面表示中など、運転入力を通さない */
  suppressed?: boolean
}

interface DeviceRuntime {
  key: string
  info: DeviceInfo
  /**
   * 中立確認が済んだか。接続直後・フォーカス喪失後・設定/チャット表示後は
   * false から始まり、割り当てられた入力が中立に戻ったフレームで true になる。
   * false の間、その機器の入力は一切アクションへ通さない
   */
  armed: boolean
  seenAt: number
}

/** 中立確認を妨げる入力か（R4 Muse39）。カメラ軸は暴走要因でないため除く */
function blocksArming(action: ActionId, value: number, digital: boolean): boolean {
  switch (action) {
    case 'throttle':
    case 'brake':
    case 'clutch':
    case 'handbrake':
      return value > 0.1
    case 'steer':
      return Math.abs(value) > 0.2
    case 'cameraX':
    case 'cameraY':
      return false
    default:
      return digital || value > 0.5
  }
}

const emptyValues = (): Record<ActionId, number> =>
  Object.fromEntries(ACTIONS.map((a) => [a.id, 0])) as Record<ActionId, number>

export class InputManager {
  readonly state: ActionState = { values: emptyValues(), pressed: [], steerAnalog: false, devices: [] }
  private prevDigital = new Map<ActionId, boolean>()
  private heldSince = new Map<ActionId, number>()
  private longFired = new Set<ActionId>()
  private toggles = new Map<ActionId, boolean>()
  private devices = new Map<string, DeviceRuntime>()
  private smoothedSteer = 0
  get steeringDevice() { return this.lastSteerSource === 'wheel' ? 'wheel' : 'stick' }
  private lastSteerSource: 'pad' | 'wheel' | 'none' = 'none'
  /**
   * フォーカス喪失・設定/チャット表示のあと、キー/マウスを一度全部離すまで
   * 通さない（押しっぱなしのまま復帰してアクセルや車両復帰が入るのを防ぐ）
   */
  private keyMouseGuard = false
  onDeviceChange: (info: DeviceInfo, connected: boolean) => void = () => {}
  /** 機器に紐付いたプロファイルがあれば自動で切り替えるための通知 */
  onDeviceSeen: (info: DeviceInfo) => void = () => {}

  /**
   * フォーカス喪失・チャット開始など。押されっぱなし・トグルを全部忘れ、
   * 接続中の機器とキー/マウスは一度中立に戻るまで通さない
   */
  reset(): void {
    this.prevDigital.clear()
    this.heldSince.clear()
    this.longFired.clear()
    this.toggles.clear()
    this.smoothedSteer = 0
    this.lastSteerSource = 'none'
    this.keyMouseGuard = true
    for (const rt of this.devices.values()) rt.armed = false
    for (const id of Object.keys(this.state.values) as ActionId[]) this.state.values[id] = 0
    this.state.pressed.length = 0
    this.state.steerAnalog = false
  }

  /** 設定/チャット表示中など。表示を終えたあとも押しっぱなしを通さないよう中立確認をやり直す */
  private quarantineAll(): void {
    this.keyMouseGuard = true
    for (const rt of this.devices.values()) rt.armed = false
  }

  /**
   * 1フレーム分を評価する。
   * keys = 押されている KeyboardEvent.code の集合、mouseButtons = 押されているボタン番号、
   * pads = navigator.getGamepads() 相当（null 混じり可）。
   */
  update(
    profile: InputProfile,
    keys: ReadonlySet<string>,
    mouseButtons: ReadonlySet<number>,
    mods: ReadonlySet<Modifier>,
    pads: readonly (PadLike | null)[],
    dtSec: number,
    nowMs: number,
    opts: ManagerOptions = {},
  ): ActionState {
    const values = this.state.values
    for (const id of Object.keys(values) as ActionId[]) values[id] = 0
    this.state.pressed.length = 0
    this.state.steerAnalog = false
    if (opts.suppressed) {
      this.prevDigital.clear()
      this.heldSince.clear()
      this.longFired.clear()
      this.smoothedSteer = 0
      this.syncDevices(pads, nowMs)
      // 設定/チャットを閉じた瞬間に、押しっぱなしのペダル・ボタンが
      // そのまま運転入力にならないよう、中立確認をやり直させる
      this.quarantineAll()
      return this.state
    }

    const infos = pads.map((pad, i) => (pad && pad.connected !== false ? describePad(pad, i) : null))
    const deviceKeys = assignDeviceKeys(infos)
    this.syncDevices(pads, nowMs, infos, deviceKeys)
    this.state.devices = infos.filter((x): x is DeviceInfo => x !== null)
    // キー/マウスは一度全部離れたフレームで中立確認が済む
    if (this.keyMouseGuard && keys.size === 0 && mouseButtons.size === 0) this.keyMouseGuard = false
    // 組み合わせキーの最長一致: Ctrl+W の割り当てがあるとき、同じ W の
    // 修飾なし割り当て（アクセル等）は同時に効かせない。逆に Shift（クラッチ）を
    // 押しながら W でアクセル、Shift+PageUp でシフト、のような
    // 「修飾キー自体が別アクション」の組み合わせは従来どおり両方効く
    const keyModRank = new Map<string, number>()
    const mouseModRank = new Map<number, number>()
    for (const list of Object.values(profile.bindings)) {
      for (const b of list ?? []) {
        if (b.kind === 'key' && keys.has(b.code) && (b.mods ?? []).every((m) => mods.has(m))) {
          keyModRank.set(b.code, Math.max(keyModRank.get(b.code) ?? 0, b.mods?.length ?? 0))
        } else if (b.kind === 'mouse' && mouseButtons.has(b.button) && (b.mods ?? []).every((m) => mods.has(m))) {
          mouseModRank.set(b.button, Math.max(mouseModRank.get(b.button) ?? 0, b.mods?.length ?? 0))
        }
      }
    }
    // 中立未確認の機器が「まだ中立でない」入力を出しているか
    const armingBlocked = new Set<string>()

    const tuning = profile.tuning
    let steerFromPad = 0
    let steerFromWheel = 0
    let steerLegacy = false
    let steerAnalog = false
    // 円形デッドゾーン用に、標準パッドの左スティックだけ先に整える
    const circular = new Map<number, { x: number; y: number }>()
    if (tuning.gamepad.circularDeadzone) {
      pads.forEach((pad, i) => {
        if (pad && pad.mapping === 'standard') {
          circular.set(i, circularDeadzone(pad.axes[0] ?? 0, pad.axes[1] ?? 0, tuning.gamepad.stickDeadzone))
        }
      })
    }

    for (const def of ACTIONS) {
      const list = profile.bindings[def.id] ?? []
      let best = 0
      let digital = false
      for (const binding of list) {
        const r = this.evalBinding(
          def.id, binding, keys, mouseButtons, mods, pads, infos, deviceKeys, circular, profile,
          keyModRank, mouseModRank, armingBlocked,
        )
        if (r.digital) digital = true
        if (Math.abs(r.value) > Math.abs(best)) best = r.value
        if (def.id === 'steer' && r.value !== 0) {
          steerAnalog = true
          if (r.fromWheel) steerFromWheel = r.value
          else steerFromPad = r.value
        }
      }
      if (def.kind === 'analog') {
        values[def.id] = def.bipolar ? clamp11(best) : clamp01(Math.max(best, digital ? 1 : 0))
      } else {
        values[def.id] = digital || best > 0.5 ? 1 : 0
      }
    }

    // 未登録の非標準機器（ハンコン等）は従来互換で軸0をステアリングに使う。
    // 手動割り当てが1つでもある機器には適用しない（意図しない二重入力を防ぐ）
    if (tuning.steering.legacyWheelFallback && steerFromWheel === 0) {
      pads.forEach((pad, i) => {
        if (!pad || pad.mapping === 'standard' || pad.connected === false) return
        const key = deviceKeys[i]
        if (!key || this.hasManualBinding(profile, key)) return
        const raw = pad.axes[0] ?? 0
        const shaped = shapeBipolar(raw, { inner: 0.012, outer: 0.98, curve: 1 })
        // 中立未確認の機器は従来互換フォールバックでも通さない
        if (!this.devices.get(key)?.armed) {
          if (blocksArming('steer', shaped, false)) armingBlocked.add(key)
          return
        }
        if (Math.abs(shaped) > Math.abs(steerFromWheel)) {
          steerFromWheel = shaped
          steerLegacy = true
          steerAnalog = true
        }
      })
    }

    // 中立に戻っていた機器は次フレームから通常どおり通す
    // （このフレームの入力は中立付近なので、切り替わりで跳ねない）
    for (const key of deviceKeys) {
      if (!key) continue
      const rt = this.devices.get(key)
      if (rt && !rt.armed && !armingBlocked.has(key)) rt.armed = true
    }

    // ステアリング整形: ハンコン（手動軸・フォールバック）は曲線を弱く、
    // ゲームパッドは速度依存補正と復帰速度を効かせる
    const speedKmh = opts.speedKmh ?? 0
    let steer = 0
    if (steerFromWheel !== 0 && Math.abs(steerFromWheel) >= Math.abs(steerFromPad)) {
      this.lastSteerSource = 'wheel'
      const t = tuning.steering
      steer = steerLegacy
        ? steerFromWheel // 従来互換フォールバックは整形済み。二重に遊びを付けない
        : shapeBipolar(steerFromWheel + t.centerOffset, {
        inner: t.wheelRaw ? Math.min(t.innerDeadzone, 0.02) : t.innerDeadzone,
        outer: t.outerDeadzone,
        curve: t.wheelRaw ? 1 : t.curve,
        linearity: t.wheelRaw ? 1 : t.linearity,
        sensitivity: t.sensitivity * rotationScale(t.physicalRotationDeg, t.gameRotationDeg),
        })
      if (t.invert) steer = -steer
      steer *= speedSensitivityScale(speedKmh, t.wheelRaw ? t.speedSensitivity * 0.25 : t.speedSensitivity)
    } else if (steerFromPad !== 0 || values.steer !== 0) {
      this.lastSteerSource = 'pad'
      const t = tuning.steering
      steer = shapeBipolar(values.steer + t.centerOffset, {
        inner: 0, // スティック側デッドゾーンは軸評価時に適用済み
        outer: t.outerDeadzone,
        curve: t.curve,
        linearity: t.linearity,
        sensitivity: t.sensitivity,
      })
      if (t.invert) steer = -steer
      const highSpeed = speedKmh > 80 ? tuning.gamepad.highSpeedSensitivity : 1
      steer *= speedSensitivityScale(speedKmh, t.speedSensitivity) * highSpeed
    } else {
      this.lastSteerSource = 'none'
    }
    // スムージング（時間基準）。離したときの復帰はゲームパッド設定で速められる
    const tau = this.lastSteerSource === 'wheel' && tuning.steering.wheelRaw
      ? 0 // ハンコンは過剰なスムージングをしない（物理側のならしだけ）
      : tuning.steering.smoothingMs
    const returnTau = steer === 0 && this.lastSteerSource !== 'wheel'
      ? tau / Math.max(0.2, tuning.gamepad.steerReturnRate)
      : tau
    this.smoothedSteer = smoothToward(this.smoothedSteer, clamp11(steer), dtSec, returnTau)
    if (Math.abs(this.smoothedSteer) < 0.0005 && steer === 0) this.smoothedSteer = 0
    values.steer = clamp11(this.smoothedSteer)
    this.state.steerAnalog = steerAnalog || (values.steer !== 0 && this.lastSteerSource !== 'none')

    // ペダル整形（軸・トリガー・ボタン式を同じ形にする）
    // ペダルの反転は軸キャリブレーション（rest/full・invert）で吸収する。
    // ここで 1-v にすると離した状態が全開になるため、整形側では反転しない
    values.throttle = shapeUnipolar(values.throttle, tuning.throttle)
    values.brake = shapeUnipolar(values.brake, tuning.brake)
    values.clutch = shapeUnipolar(values.clutch, tuning.clutch)
    values.handbrake = clamp01(values.handbrake)
    values.cameraX = clamp11(values.cameraX)
    values.cameraY = clamp11(values.cameraY) * (tuning.gamepad.cameraInvertY ? -1 : 1)

    // trigger / toggle / longPress の判定
    for (const def of ACTIONS) {
      if (def.kind === 'analog') continue
      const down = values[def.id] > 0
      const was = this.prevDigital.get(def.id) ?? false
      const activation = profile.actionSettings[def.id]?.activation ?? def.activation ?? 'press'
      if (down && !was) {
        this.heldSince.set(def.id, nowMs)
        this.longFired.delete(def.id)
        if (activation === 'press') this.state.pressed.push(def.id)
        else if (activation === 'toggle') {
          this.toggles.set(def.id, !(this.toggles.get(def.id) ?? false))
          this.state.pressed.push(def.id)
        }
      }
      if (down && activation === 'longPress' && !this.longFired.has(def.id)) {
        const need = profile.actionSettings[def.id]?.longPressMs ?? 500
        if (nowMs - (this.heldSince.get(def.id) ?? nowMs) >= need) {
          this.longFired.add(def.id)
          this.state.pressed.push(def.id)
        }
      }
      if (!down && was) {
        this.heldSince.delete(def.id)
        this.longFired.delete(def.id)
      }
      this.prevDigital.set(def.id, down)
      // トグル式は「押した瞬間」を pressed に入れ、現在のオン/オフは toggleState() で読む。
      // values は押している間の生の状態のままにする（ホールド判定と混ざらないように）
    }
    return this.state
  }

  toggleState(id: ActionId): boolean {
    return this.toggles.get(id) ?? false
  }

  setToggle(id: ActionId, on: boolean): void {
    this.toggles.set(id, on)
  }

  private hasManualBinding(profile: InputProfile, deviceKey: string): boolean {
    for (const list of Object.values(profile.bindings)) {
      for (const b of list ?? []) {
        if ((b.kind === 'padButton' || b.kind === 'padAxis') && b.device === deviceKey) return true
      }
    }
    return false
  }

  private syncDevices(
    pads: readonly (PadLike | null)[],
    nowMs: number,
    infos?: (DeviceInfo | null)[],
    deviceKeys?: (string | null)[],
  ): void {
    const list = infos ?? pads.map((pad, i) => (pad && pad.connected !== false ? describePad(pad, i) : null))
    const keys = deviceKeys ?? assignDeviceKeys(list)
    const present = new Set<string>()
    list.forEach((info, i) => {
      const key = keys[i]
      if (!info || !key) return
      present.add(key)
      if (!this.devices.has(key)) {
        // 接続したばかりの機器は中立確認が済むまで通さない（押しっぱなし再接続対策）
        this.devices.set(key, { key, info, armed: false, seenAt: nowMs })
        this.onDeviceChange(info, true)
        this.onDeviceSeen(info)
      } else {
        const rt = this.devices.get(key)!
        rt.info = info
      }
    })
    for (const [key, rt] of [...this.devices]) {
      if (!present.has(key)) {
        this.devices.delete(key)
        // 切断した機器の操舵がスムージングで残らないよう即座に中央へ戻す
        this.smoothedSteer = 0
        this.onDeviceChange(rt.info, false)
      }
    }
    this.state.devices = list.filter((x): x is DeviceInfo => x !== null)
  }

  private evalBinding(
    action: ActionId,
    binding: InputBinding,
    keys: ReadonlySet<string>,
    mouseButtons: ReadonlySet<number>,
    mods: ReadonlySet<Modifier>,
    pads: readonly (PadLike | null)[],
    infos: (DeviceInfo | null)[],
    deviceKeys: (string | null)[],
    circular: Map<number, { x: number; y: number }>,
    profile: InputProfile,
    keyModRank: Map<string, number>,
    mouseModRank: Map<number, number>,
    armingBlocked: Set<string>,
  ): { value: number; digital: boolean; fromWheel: boolean } {
    const none = { value: 0, digital: false, fromWheel: false }
    if (binding.kind === 'key') {
      if (this.keyMouseGuard) return none
      const modsOk = (binding.mods ?? []).every((m) => mods.has(m))
      // 同じキーでより長い組み合わせが成立しているときは、短い方を効かせない
      const longest = (binding.mods?.length ?? 0) >= (keyModRank.get(binding.code) ?? 0)
      // 修飾キー単体（Shift等）の割り当ては、そのキー自体で判定する
      const down = modsOk && longest && keys.has(binding.code)
      return { value: down ? 1 : 0, digital: down, fromWheel: false }
    }
    if (binding.kind === 'mouse') {
      if (this.keyMouseGuard) return none
      const modsOk = (binding.mods ?? []).every((m) => mods.has(m))
      const longest = (binding.mods?.length ?? 0) >= (mouseModRank.get(binding.button) ?? 0)
      const down = modsOk && longest && mouseButtons.has(binding.button)
      return { value: down ? 1 : 0, digital: down, fromWheel: false }
    }
    let best = 0
    let digital = false
    let fromWheel = false
    pads.forEach((pad, i) => {
      if (!pad || pad.connected === false) return
      const info = infos[i]
      const key = deviceKeys[i]
      if (!info || !key) return
      if (binding.device === 'any-standard' && !info.standard) return
      if (binding.device !== 'any' && binding.device !== 'any-standard' && binding.device !== key) return
      const isWheel = info.kind === 'wheel' || info.kind === 'pedals' || info.kind === 'shifter' || !info.standard
      let value = 0
      let down = false
      let wheel = false
      if (binding.kind === 'padButton') {
        const button = pad.buttons[binding.index]
        if (!button) return
        const v = clamp01(button.value)
        // トリガー（LT/RT）はアナログ量、その他は押下判定
        const isTrigger = info.standard && (binding.index === 6 || binding.index === 7)
        value = isTrigger
          ? shapeUnipolar(v, { deadzone: profile.tuning.gamepad.triggerDeadzone, maxAt: 0.96, gamma: 1 })
          : v
        down = button.pressed || v > 0.5
        wheel = isWheel && value > 0
      } else {
        let raw = pad.axes[binding.index]
        if (raw === undefined || !Number.isFinite(raw)) return
        // 標準パッドの左スティックは円形デッドゾーン済みの値を使う。
        // 円形デッドゾーンで半径を伸ばし直したあとに軸ごとのデッドゾーンを
        // もう一度掛けると、実効デッドゾーンが設定値の約2倍になるため掛けない
        const circularApplied = info.standard && binding.index <= 1 && circular.has(i)
        if (circularApplied) raw = binding.index === 0 ? circular.get(i)!.x : circular.get(i)!.y
        if (binding.direction === 'both') {
          value = calibrateBipolar(raw, binding.calibration)
          if (info.standard && binding.index <= 3 && !binding.calibration && !circularApplied) {
            value = shapeBipolar(value, { inner: profile.tuning.gamepad.stickDeadzone, outer: 0.98, curve: 1 })
          }
        } else {
          value = calibrateUnipolar(raw, binding.calibration, binding.direction)
        }
        down = Math.abs(value) > 0.5
        wheel = isWheel && binding.device !== 'any-standard'
      }
      // 中立未確認の機器は通さない。まだ中立でなければ確認を先送りする
      if (!this.devices.get(key)?.armed) {
        if (blocksArming(action, value, down)) armingBlocked.add(key)
        return
      }
      if (Math.abs(value) > Math.abs(best)) {
        best = value
        fromWheel = wheel
      }
      if (down) digital = true
    })
    return { value: best, digital, fromWheel }
  }

}

/**
 * 割り当てキャプチャ用の変化検出（「ボタンを押して登録」「軸を動かして登録」）。
 * baseline（キャプチャ開始時のスナップショット）と比べて、
 * 新しく押されたボタン、または大きく動いた軸を返す。軸ノイズでは反応しない。
 */
export interface PadSnapshot {
  deviceKey: string
  info: DeviceInfo
  axes: number[]
  buttons: number[]
}

export function snapshotPads(pads: readonly (PadLike | null)[]): PadSnapshot[] {
  const infos = pads.map((pad, i) => (pad && pad.connected !== false ? describePad(pad, i) : null))
  const keys = assignDeviceKeys(infos)
  const out: PadSnapshot[] = []
  pads.forEach((pad, i) => {
    if (!pad || !infos[i] || !keys[i]) return
    out.push({
      deviceKey: keys[i]!,
      info: infos[i]!,
      axes: [...pad.axes],
      buttons: pad.buttons.map((b) => clamp01(b.value)),
    })
  })
  return out
}

export function detectCapture(
  baseline: PadSnapshot[],
  current: PadSnapshot[],
  opts: { axisThreshold?: number } = {},
): InputBinding | null {
  const axisThreshold = opts.axisThreshold ?? 0.35
  for (const cur of current) {
    const base = baseline.find((b) => b.deviceKey === cur.deviceKey)
    if (!base) continue
    for (let i = 0; i < cur.buttons.length; i++) {
      const before = base.buttons[i] ?? 0
      if (cur.buttons[i] > 0.6 && before <= 0.6) {
        return { kind: 'padButton', device: cur.deviceKey, index: i }
      }
    }
    let bestAxis = -1
    let bestDelta = 0
    let bestDirection: 'both' | 1 | -1 = 'both'
    for (let i = 0; i < cur.axes.length; i++) {
      const before = base.axes[i] ?? 0
      const delta = cur.axes[i] - before
      if (Math.abs(delta) > bestDelta) {
        bestDelta = Math.abs(delta)
        bestAxis = i
        // 開始位置が端に寄っている軸（ペダル等）は単方向として登録する
        bestDirection = Math.abs(before) > 0.6 ? (delta > 0 ? 1 : -1) : 'both'
      }
    }
    if (bestAxis >= 0 && bestDelta >= axisThreshold) {
      const before = base.axes[bestAxis] ?? 0
      const calibration =
        bestDirection === 'both'
          ? { center: Math.round(before * 1000) / 1000 }
          : { rest: Math.round(before * 1000) / 1000, full: bestDirection === 1 ? 1 : -1 }
      return { kind: 'padAxis', device: cur.deviceKey, index: bestAxis, direction: bestDirection, calibration }
    }
  }
  return null
}

export { ACTION_BY_ID }
