/**
 * 操作の入力（キーボード・ゲームパッド/ハンコン・タッチ）をまとめる。
 *
 * キーボード: W/↑ アクセル、S/↓ ブレーキ・バック、A D/← → ハンドル、Space サイドブレーキ、
 *             R 道路に戻る、C 視点切り替え、M 地図、L ライトのオン/オフ、H クラクション（押している間）、F パッシング（押している間）、Q/E ウィンカー左/右、X ハザード、K ショートカットキー一覧の表示/非表示、G メーターの表示/非表示、Y 配達を法定遵守で受注、U 配達をタイムアタックで受注、N 配達を拒否（いずれも依頼提示中のみ）、V 空ぶかし（押している間。ギアを N に入れて回転だけ上げる）、/ 全プレイヤー向けチャットの入力を開く（Enter 送信・Esc キャンセル。入力中は運転入力を通さない）、マウスのドラッグで視点を回す
 * ゲームパッド: 左スティック・十字キーの左右 ハンドル、RT アクセル、LT ブレーキ、A サイドブレーキ、B クラクション、X パッシング、LB/RB ウィンカー左/右、Y 道路に戻る、BACK 視点切り替え
 * ハンドルコントローラー（標準マッピングでないもの）: 遊びをごく小さく、曲線なしでそのまま使う
 * 複数つながっているときは、最後に操作したものを使う
 */
import { chat } from '../chat.ts'

export interface InputState {
  /** -1（左）〜 1（右） */
  steer: number
  throttle: number
  brake: number
  handbrake: boolean
  /** クラクション（押している間） */
  horn: boolean
  /** パッシング（押している間ヘッドライトを強く点灯） */
  flash: boolean
  /** ウィンカー（-1 = 左、1 = 右、0 = なし。手動は Q/E のトグルを Game が持ち、自動運転は autopilot が入れる） */
  indicator: -1 | 0 | 1
  /** アナログ入力（スティック・ハンコン）か */
  analog: boolean
  /** ハンドルの入力元（steering.ts のならし方を選ぶ。省略時は analog ならスティック、そうでなければキー） */
  device?: 'key' | 'touch' | 'stick' | 'slide' | 'wheel'
  /** ブレーキで後退しない（自動運転用。手動入力では未設定） */
  noReverse?: boolean
  /** 空ぶかし（押している間。ギアを N に入れて、車は進めずにエンジンの回転だけ上げる） */
  rev?: boolean
  /** 画面のボタンでハンドルを切っているか（指はキーより大ざっぱなので、少しゆっくり切る） */
  touch?: boolean
}

/** 画面のタッチボタン（Vue のコンポーネントが書き込む。押している間 true） */
export const touchInput = {
  left: false,
  right: false,
  accel: false,
  brake: false,
  rev: false,
  handbrake: false,
}

/**
 * 指の位置で量を決めるタッチ操作（スライド式ハンドルなど）。null の間は使わず、
 * 入っていればボタンより優先する。書き込む側は touchPad.ts（つなぎ方は docs/driving-simulation.md）
 */
export const touchAnalog = {
  /** ハンドル（-1 = 左 〜 1 = 右） */
  steer: null as number | null,
  /** アクセル・ブレーキ（0〜1） */
  throttle: null as number | null,
  brake: null as number | null,
}

/** ペダルのボタンを踏み込む・戻す速さ（1/秒）。キー・タッチの0か1を、足で踏むような立ち上がりにする */
const PEDAL_PRESS = 7
const PEDAL_RELEASE = 12

/**
 * スティックの遊びと曲線。遊びの分を除いて 0 から始め（従来は遊びを越えた瞬間に 8% 切れた）、
 * 中央付近を細かく、端は最大まで切れるようにする。curve = 1 で直線（ハンコン用）
 */
export function shapeAxis(raw: number, deadzone: number, curve: number): number {
  const a = Math.abs(raw)
  if (a <= deadzone) return 0
  const x = Math.min(1, (a - deadzone) / (0.98 - deadzone))
  return Math.sign(raw) * Math.pow(x, curve)
}

/** トリガーの遊びと曲線（踏み始めをなめらかに、奥まで引かなくても最大になる） */
export function shapeTrigger(raw: number, deadzone = 0.04, curve = 1.25): number {
  if (raw <= deadzone) return 0
  return Math.pow(Math.min(1, (raw - deadzone) / (0.96 - deadzone)), curve)
}

export class Input {
  readonly state: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }
  private keys = new Set<string>()
  /** 前の update から今までに押されたキー。1フレームより短いちょん押しも、低い fps で消えないようにする */
  private tapped = new Set<string>()
  onReset: () => void = () => {}
  onCamera: () => void = () => {}
  onMap: () => void = () => {}
  onLights: () => void = () => {}
  onShortcuts: () => void = () => {}
  onGauge: () => void = () => {}
  /** ウィンカー（-1 = 左、1 = 右。同じ方向をもう一度で消すのは受け手側） */
  onIndicator: (dir: -1 | 1) => void = () => {}
  onHazard: () => void = () => {}
  /** 配達依頼への回答（依頼提示中のみ有効。受け手側で判定する） */
  onDelivery: (action: 'legal' | 'time' | 'decline') => void = () => {}
  /** 全プレイヤー向けチャットの入力を開く（/ キー） */
  onChat: () => void = () => {}
  private prevPadButtons: boolean[] = []
  /** 最後に操作されたゲームパッドの番号 */
  private activePad = -1
  /** 踏み込みの途中の量（キー・タッチのボタン用） */
  private pedalGas = 0
  private pedalStop = 0
  private lastAt = 0

  constructor() {
    window.addEventListener('keydown', this.down)
    window.addEventListener('keyup', this.up)
    window.addEventListener('blur', this.blur)
  }

  private down = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.closest?.('input, select, textarea')) return
    // チャット入力中・履歴ダイアログ表示中は運転まわりのキーを通さない（入力欄にフォーカスがない場合の保険）
    if (chat.open || chat.historyOpen) return
    if ((e.code === 'Slash' || e.code === 'NumpadDivide') && !e.repeat) {
      e.preventDefault()
      this.clearKeys()
      this.onChat()
      return
    }
    if (e.code === 'KeyR' && !this.keys.has(e.code)) this.onReset()
    if (e.code === 'KeyC' && !this.keys.has(e.code)) this.onCamera()
    if (e.code === 'KeyM' && !this.keys.has(e.code)) this.onMap()
    if (e.code === 'KeyL' && !this.keys.has(e.code)) this.onLights()
    if (e.code === 'KeyK' && !this.keys.has(e.code)) this.onShortcuts()
    if (e.code === 'KeyG' && !this.keys.has(e.code)) this.onGauge()
    if (e.code === 'KeyQ' && !this.keys.has(e.code)) this.onIndicator(-1)
    if (e.code === 'KeyE' && !this.keys.has(e.code)) this.onIndicator(1)
    if (e.code === 'KeyX' && !this.keys.has(e.code)) this.onHazard()
    if (e.code === 'KeyY' && !this.keys.has(e.code)) this.onDelivery('legal')
    if (e.code === 'KeyU' && !this.keys.has(e.code)) this.onDelivery('time')
    if (e.code === 'KeyN' && !this.keys.has(e.code)) this.onDelivery('decline')
    this.keys.add(e.code)
    this.tapped.add(e.code)
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault()
  }

  private up = (e: KeyboardEvent) => {
    this.keys.delete(e.code)
  }

  private blur = () => this.clearKeys()

  /** 押されているキーを忘れる（チャット入力を開くとき等に、押しっぱなしが残らないように） */
  clearKeys(): void {
    this.keys.clear()
    this.tapped.clear()
  }

  /** a か b のキーが押されている（または前の update の後に一瞬押された）か */
  private pressed(a: string, b: string): boolean {
    return this.keys.has(a) || this.keys.has(b) || this.tapped.has(a) || this.tapped.has(b)
  }

  update(): InputState {
    const k = this.keys
    const s = this.state
    const now = performance.now()
    const dt = Math.min(0.1, Math.max(0, (now - this.lastAt) / 1000))
    this.lastAt = now
    const keyL = this.pressed('KeyA', 'ArrowLeft')
    const keyR = this.pressed('KeyD', 'ArrowRight')
    s.steer = (keyR || touchInput.right ? 1 : 0) - (keyL || touchInput.left ? 1 : 0)
    s.touch = !keyL && !keyR && (touchInput.left || touchInput.right)
    const gas = this.pressed('KeyW', 'ArrowUp') || touchInput.accel
    const stop = this.pressed('KeyS', 'ArrowDown') || touchInput.brake
    this.tapped.clear()
    const move = (from: number, on: boolean) =>
      on ? Math.min(1, Math.max(from, 0.35) + PEDAL_PRESS * dt) : Math.max(0, from - PEDAL_RELEASE * dt)
    this.pedalGas = move(this.pedalGas, gas)
    this.pedalStop = move(this.pedalStop, stop)
    s.throttle = this.pedalGas
    s.brake = this.pedalStop
    s.handbrake = k.has('Space') || touchInput.handbrake
    s.horn = k.has('KeyH')
    s.flash = k.has('KeyF')
    s.rev = k.has('KeyV') || touchInput.rev
    s.analog = false
    s.device = s.touch ? 'touch' : 'key'
    if (touchAnalog.steer !== null) {
      s.steer = Math.max(-1, Math.min(1, touchAnalog.steer))
      s.analog = true
      s.device = 'slide'
    }
    if (touchAnalog.throttle !== null) s.throttle = Math.max(0, Math.min(1, touchAnalog.throttle))
    if (touchAnalog.brake !== null) s.brake = Math.max(0, Math.min(1, touchAnalog.brake))
    // チャット入力中・履歴ダイアログ表示中は運転入力を通さない（タッチ・ゲームパッドも含む）
    if (chat.open || chat.historyOpen) return { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }

    // ゲームパッド・ハンドルコントローラー（標準マッピング）
    const pads = navigator.getGamepads?.() ?? []
    const pad = this.pickPad(pads)
    if (pad) {
      const wheel = pad.mapping !== 'standard'
      const ax = shapeAxis(pad.axes[0] ?? 0, wheel ? 0.012 : 0.09, wheel ? 1 : 1.6)
      const dpad = (pad.buttons[15]?.pressed ? 1 : 0) - (pad.buttons[14]?.pressed ? 1 : 0)
      if (ax !== 0) {
        s.steer = ax
        s.analog = true
        s.touch = false
        s.device = wheel ? 'wheel' : 'stick'
      } else if (dpad !== 0 && !wheel) s.steer = dpad
      const rt = shapeTrigger(pad.buttons[7]?.value ?? 0)
      const lt = shapeTrigger(pad.buttons[6]?.value ?? 0)
      if (rt > 0) s.throttle = rt
      if (lt > 0) s.brake = lt
      if (pad.buttons[0]?.pressed) s.handbrake = true
      if (pad.buttons[1]?.pressed) s.horn = true
      if (pad.buttons[2]?.pressed) s.flash = true
      const lb = !!pad.buttons[4]?.pressed
      const rb = !!pad.buttons[5]?.pressed
      if (lb && !this.prevPadButtons[4]) this.onIndicator(-1)
      if (rb && !this.prevPadButtons[5]) this.onIndicator(1)
      this.prevPadButtons[4] = lb
      this.prevPadButtons[5] = rb
      const y = !!pad.buttons[3]?.pressed
      const back = !!pad.buttons[8]?.pressed
      if (y && !this.prevPadButtons[3]) this.onReset()
      if (back && !this.prevPadButtons[8]) this.onCamera()
      this.prevPadButtons[3] = y
      this.prevPadButtons[8] = back
    }
    return s
  }

  /** 使うゲームパッドを選ぶ（最後に触られたもの。なければ最初のもの） */
  private pickPad(pads: readonly (Gamepad | null)[]): Gamepad | null {
    let first: Gamepad | null = null
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i]
      if (!pad) continue
      first ??= pad
      let touched = Math.abs(pad.axes[0] ?? 0) > 0.3
      for (let n = 0; n < pad.buttons.length && !touched; n++) touched = pad.buttons[n].value > 0.3
      if (touched && i !== this.activePad) {
        this.activePad = i
        // 持ち替えた瞬間に、押しっぱなしのボタンを「今押した」と数えない
        for (let n = 0; n < pad.buttons.length; n++) this.prevPadButtons[n] = pad.buttons[n].pressed
      }
    }
    return pads[this.activePad] ?? first
  }

  dispose(): void {
    window.removeEventListener('keydown', this.down)
    window.removeEventListener('keyup', this.up)
    window.removeEventListener('blur', this.blur)
  }
}
