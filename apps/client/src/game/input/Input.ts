/**
 * 操作の入力（キーボード・マウス・ゲームパッド/ハンコン・タッチ）をまとめる。
 *
 * 物理デバイスの評価は InputManager（manager.ts）、割り当てと調整値は
 * プロファイル（profile.ts、設定画面「操作設定」で変更可能）が持つ。
 * ここは従来の InputState へ変換する接続部分で、車両物理は変更しない。
 * 既定の操作は docs/pages-controls.md と docs/r3-muse-input-devices.md を参照。
 * キーボードとタッチは従来どおり。ゲームパッドは標準マッピングの一般的な配置で、
 * すべて再割り当てできる。
 */
import { chat } from '../chat.ts'
import type { ActionId } from './actions.ts'
import type { Modifier } from './bindings.ts'
import type { DeviceInfo } from './devices.ts'
import { InputManager } from './manager.ts'
import { inputProfileStore } from './profile.ts'

export interface InputState {
  /** -1（左）〜 1（右） */
  steer: number
  throttle: number
  brake: number
  handbrake: boolean
  /** サイドブレーキのアナログ量 0〜1 */
  handbrakeValue?: number
  /** クラッチ 0〜1 */
  clutch?: number
  horn: boolean
  flash: boolean
  /** ウィンカー（-1 = 左、1 = 右、0 = なし。トグルは Game が持ち、自動運転は autopilot が入れる） */
  indicator: -1 | 0 | 1
  /** アナログ入力（スティック・ハンコン）か */
  analog: boolean
  device?: 'key' | 'touch' | 'stick' | 'slide' | 'wheel'
  /** ブレーキで後退しない（自動運転用） */
  noReverse?: boolean
  /** MTのRでアクセルを後退入力に変換した場合だけ真 */
  reverseDrive?: boolean
  /** 空ぶかし（押している間。ギアを N に入れて回転だけ上げる） */
  rev?: boolean
  /** 画面のボタンでハンドルを切っているか */
  touch?: boolean
  cameraX?: number
  cameraY?: number
  lookX?: -1 | 0 | 1
  lookBack?: boolean
  transmission?: 'AT' | 'MT'
  gear?: 'R' | 'N' | 'D' | number
}

/** 画面のタッチボタン（Vue のコンポーネントが書き込む。押している間 true） */
export const touchInput = {
  left: false, right: false, accel: false, brake: false, rev: false, handbrake: false,
}

/** 指の位置で量を決めるタッチ操作。null の間は使わない（touchPad.ts が書き込む） */
export const touchAnalog = {
  steer: null as number | null,
  throttle: null as number | null,
  brake: null as number | null,
}

/** 操作設定画面・割り当てキャプチャ中は運転入力を通さない（InputSettings.vue が書き込む） */
export const inputUiState = { settingsOpen: false, captureActive: false }

const PEDAL_PRESS = 7
const PEDAL_RELEASE = 12

/** スティックの遊びと曲線（touchPad 等の既存利用向け。curve = 1 で直線） */
export function shapeAxis(raw: number, deadzone: number, curve: number): number {
  const a = Math.abs(raw)
  if (a <= deadzone) return 0
  const x = Math.min(1, (a - deadzone) / (0.98 - deadzone))
  return Math.sign(raw) * Math.pow(x, curve)
}

/** トリガーの遊びと曲線 */
export function shapeTrigger(raw: number, deadzone = 0.04, curve = 1.25): number {
  if (raw <= deadzone) return 0
  return Math.pow(Math.min(1, (raw - deadzone) / (0.96 - deadzone)), curve)
}

export type GearSelection = 'R' | 'N' | 'D' | number

export class Input {
  readonly state: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }
  // フレーム間で押して離したキーも1回だけ評価する。
  private tapped = new Set<string>()
  private keys = new Set<string>()
  private mouseButtons = new Set<number>()
  private manager = new InputManager()
  transmission: 'AT' | 'MT' = 'AT'
  gear: GearSelection = 'D'
  onReset: () => void = () => {}
  onCamera: () => void = () => {}
  onMap: () => void = () => {}
  onLights: () => void = () => {}
  onShortcuts: () => void = () => {}
  onGauge: () => void = () => {}
  onIndicator: (dir: -1 | 1) => void = () => {}
  onHazard: () => void = () => {}
  onDelivery: (action: 'legal' | 'time' | 'decline') => void = () => {}
  onChat: () => void = () => {}
  /** すべてのアクションの押下通知（新規アクション用） */
  onAction: (action: ActionId) => void = () => {}
  onDeviceChange: (info: DeviceInfo, connected: boolean) => void = () => {}
  onProfileAutoLoaded: (profileName: string, info: DeviceInfo) => void = () => {}
  private pedalGas = 0
  private pedalStop = 0
  private lastAt = 0

  constructor() {
    window.addEventListener('keydown', this.down)
    window.addEventListener('keyup', this.up)
    window.addEventListener('blur', this.blur)
    window.addEventListener('mousedown', this.mouseDown)
    window.addEventListener('mouseup', this.mouseUp)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.visibility)
    this.manager.onDeviceChange = (info, connected) => this.onDeviceChange(info, connected)
    this.manager.onDeviceSeen = (info) => {
      const store = inputProfileStore
      if (!store.data.autoLoadByDevice) return
      const assigned = store.profileForDevice(info.fingerprint)
      if (assigned && assigned.id !== store.active.id) {
        store.setActive(assigned.id)
        this.onProfileAutoLoaded(assigned.name, info)
      }
    }
  }

  private down = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null
    if (target?.closest?.('input, select, textarea, [contenteditable="true"]')) return
    if (inputUiState.captureActive) return
    if (chat.open || chat.historyOpen) return
    this.released.delete(e.code)
    if (!e.repeat) this.tapped.add(e.code)
    this.keys.add(e.code)
    if (e.code.startsWith('Arrow') || ['Space', 'PageUp', 'PageDown', 'Slash', 'Tab'].includes(e.code)) {
      if (!e.ctrlKey && !e.metaKey) e.preventDefault()
    }
  }

  private up = (e: KeyboardEvent) => {
    if (!this.tapped.has(e.code)) this.keys.delete(e.code)
    else this.released.add(e.code)
  }
  private released = new Set<string>()

  private mouseDown = (e: MouseEvent) => {
    if ((e.target as HTMLElement)?.closest?.('input, select, textarea, button, a')) return
    this.mouseButtons.add(e.button)
  }

  private mouseUp = (e: MouseEvent) => { this.mouseButtons.delete(e.button) }

  /** タッチボタンの押しっぱなしを忘れる（touchend を取りこぼしても残らないように） */
  private clearTouch(): void {
    touchInput.left = touchInput.right = touchInput.accel = false
    touchInput.brake = touchInput.rev = touchInput.handbrake = false
    touchAnalog.steer = touchAnalog.throttle = touchAnalog.brake = null
  }

  private blur = () => {
    this.released.clear()
    this.tapped.clear()
    this.keys.clear()
    this.mouseButtons.clear()
    this.clearTouch()
    this.manager.reset()
    this.pedalGas = 0
    this.pedalStop = 0
  }

  private visibility = () => { if (document.hidden) this.blur() }

  clearKeys(): void {
    this.released.clear()
    this.tapped.clear()
    this.keys.clear()
    this.mouseButtons.clear()
    this.clearTouch()
    this.manager.reset()
  }

  get profile() { return inputProfileStore.active }
  get devices(): DeviceInfo[] { return this.manager.state.devices }

  private mods(): Set<Modifier> {
    const mods = new Set<Modifier>()
    if (this.keys.has('ControlLeft') || this.keys.has('ControlRight')) mods.add('ctrl')
    if (this.keys.has('AltLeft') || this.keys.has('AltRight')) mods.add('alt')
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) mods.add('shift')
    if (this.keys.has('MetaLeft') || this.keys.has('MetaRight')) mods.add('meta')
    return mods
  }

  private digitalHeld(action: ActionId): boolean {
    for (const b of this.profile.bindings[action] ?? []) {
      if (b.kind === 'key' && this.keys.has(b.code)) return true
      if (b.kind === 'mouse' && this.mouseButtons.has(b.button)) return true
    }
    return false
  }

  private applyGearAction(action: ActionId): void {
    const order: GearSelection[] = ['R', 'N', 1, 2, 3, 4, 5, 6, 7, 8]
    if (action === 'transmissionToggle') {
      this.transmission = this.transmission === 'AT' ? 'MT' : 'AT'
      this.gear = this.transmission === 'AT' ? 'D' : 1
    } else if (action === 'shiftUp' || action === 'shiftDown') {
      if (this.transmission === 'AT') { this.transmission = 'MT'; this.gear = 1 }
      const i = order.indexOf(this.gear)
      this.gear = order[Math.min(order.length - 1, Math.max(0, i + (action === 'shiftUp' ? 1 : -1)))]
    } else if (action === 'gearNeutral') { this.transmission = 'MT'; this.gear = 'N' }
    else if (action === 'gearReverse') { this.transmission = 'MT'; this.gear = 'R' }
    else if (/^gear[1-8]$/.test(action)) { this.transmission = 'MT'; this.gear = Number(action.slice(4)) }
  }

  private dispatch(action: ActionId): void {
    this.applyGearAction(action)
    switch (action) {
      case 'reset': this.onReset(); break
      case 'cameraChange': this.onCamera(); break
      case 'map': this.onMap(); break
      case 'lights': this.onLights(); break
      case 'shortcuts': this.onShortcuts(); break
      case 'gauge': this.onGauge(); break
      case 'indicatorLeft': this.onIndicator(-1); break
      case 'indicatorRight': this.onIndicator(1); break
      case 'hazard': this.onHazard(); break
      case 'deliveryLegal': this.onDelivery('legal'); break
      case 'deliveryTime': this.onDelivery('time'); break
      case 'deliveryDecline': this.onDelivery('decline'); break
      case 'chat': this.clearKeys(); this.onChat(); break
      default: break
    }
    this.onAction(action)
  }

  update(speedKmh = 0): InputState {
    const s = this.state
    const now = performance.now()
    const dt = Math.min(0.1, Math.max(0, (now - this.lastAt) / 1000))
    this.lastAt = now
    const suppressed = chat.open || chat.historyOpen || inputUiState.settingsOpen || inputUiState.captureActive
    const pads = (navigator.getGamepads?.() ?? []) as readonly (Gamepad | null)[]
    const action = this.manager.update(this.profile, this.keys, this.mouseButtons, this.mods(), pads, dt, now, { speedKmh, suppressed })
    const gasKey = !suppressed && this.digitalHeld('throttle') && action.values.throttle > 0
    const brakeKey = !suppressed && this.digitalHeld('brake') && action.values.brake > 0
    for (const code of this.released) this.keys.delete(code)
    this.released.clear()
    this.tapped.clear()
    if (suppressed) {
      this.pedalGas = 0
      this.pedalStop = 0
      // 設定/チャットを閉じた瞬間にタッチの押しっぱなしが復活しないようにする
      this.clearTouch()
      return { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false, transmission: this.transmission, gear: this.gear }
    }
    for (const pressed of action.pressed) this.dispatch(pressed)
    const v = action.values

    const digitalSteer = (v.steerRight > 0 || touchInput.right ? 1 : 0) - (v.steerLeft > 0 || touchInput.left ? 1 : 0)
    if ((action.steerAnalog || v.steer !== 0) && Math.abs(v.steer) >= Math.abs(digitalSteer)) {
      s.steer = v.steer
      s.analog = true
      s.touch = false
    } else {
      s.steer = digitalSteer
      s.analog = false
      s.touch = digitalSteer !== 0 && v.steerLeft === 0 && v.steerRight === 0
    }
    s.device = s.analog ? this.manager.steeringDevice : s.touch ? 'touch' : 'key'
    if (touchAnalog.steer !== null) {
      s.device = 'slide'
      s.steer = Math.max(-1, Math.min(1, touchAnalog.steer))
      s.analog = true
      s.touch = false
    }

    const move = (from: number, on: boolean) =>
      on ? Math.min(1, Math.max(from, 0.35) + PEDAL_PRESS * dt) : Math.max(0, from - PEDAL_RELEASE * dt)
    this.pedalGas = move(this.pedalGas, gasKey || touchInput.accel)
    this.pedalStop = move(this.pedalStop, brakeKey || touchInput.brake)
    s.throttle = Math.min(1, Math.max(this.pedalGas, gasKey ? 0 : v.throttle))
    s.brake = Math.min(1, Math.max(this.pedalStop, brakeKey ? 0 : v.brake))
    if (touchAnalog.throttle !== null) s.throttle = Math.max(0, Math.min(1, touchAnalog.throttle))
    if (touchAnalog.brake !== null) s.brake = Math.max(0, Math.min(1, touchAnalog.brake))

    s.handbrakeValue = Math.max(v.handbrake, touchInput.handbrake ? 1 : 0)
    s.handbrake = s.handbrakeValue > 0.35
    s.clutch = v.clutch
    s.horn = v.horn > 0
    s.flash = v.flash > 0
    s.rev = v.rev > 0 || touchInput.rev
    s.indicator = this.profile.actionSettings.indicatorLeft?.activation === 'press'
      ? (v.indicatorRight > 0 ? 1 : v.indicatorLeft > 0 ? -1 : 0)
      : 0
    s.cameraX = v.cameraX
    s.cameraY = v.cameraY
    s.lookX = v.lookRight > 0 ? 1 : v.lookLeft > 0 ? -1 : 0
    s.lookBack = v.lookBack > 0
    s.transmission = this.transmission
    s.gear = this.gear
    return s
  }

  dispose(): void {
    window.removeEventListener('keydown', this.down)
    window.removeEventListener('keyup', this.up)
    window.removeEventListener('blur', this.blur)
    window.removeEventListener('mousedown', this.mouseDown)
    window.removeEventListener('mouseup', this.mouseUp)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibility)
    this.clearTouch()
    this.manager.reset()
  }
}
