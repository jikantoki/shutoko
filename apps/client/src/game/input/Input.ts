/**
 * 操作の入力（キーボード・ゲームパッド/ハンコン・タッチ）をまとめる。
 *
 * キーボード: W/↑ アクセル、S/↓ ブレーキ・バック、A D/← → ハンドル、Space サイドブレーキ、
 *             R 道路に戻る、C 視点切り替え、M 地図、L ライトのオン/オフ、H クラクション（押している間）、F パッシング（押している間）、Q/E ウィンカー左/右、X ハザード、K ショートカットキー一覧の表示/非表示、G メーターの表示/非表示、Y 配達を法定遵守で受注、U 配達をタイムアタックで受注、N 配達を拒否（いずれも依頼提示中のみ）、V 空ぶかし（押している間。ギアを N に入れて回転だけ上げる）、/ 全プレイヤー向けチャットの入力を開く（Enter 送信・Esc キャンセル。入力中は運転入力を通さない）、マウスのドラッグで視点を回す
 * ゲームパッド: 左スティック ハンドル、RT アクセル、LT ブレーキ、A サイドブレーキ、B クラクション、X パッシング、LB/RB ウィンカー左/右、Y 道路に戻る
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
  /** ブレーキで後退しない（自動運転用。手動入力では未設定） */
  noReverse?: boolean
  /** 空ぶかし（押している間。ギアを N に入れて、車は進めずにエンジンの回転だけ上げる） */
  rev?: boolean
}

/** 画面のタッチボタン（Vue のコンポーネントが書き込む） */
export const touchInput = {
  left: false,
  right: false,
  accel: false,
  brake: false,
  rev: false,
}

export class Input {
  readonly state: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }
  private keys = new Set<string>()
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
      this.keys.clear()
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
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault()
  }

  private up = (e: KeyboardEvent) => {
    this.keys.delete(e.code)
  }

  private blur = () => this.keys.clear()

  /** 押されているキーを忘れる（チャット入力を開くとき等に、押しっぱなしが残らないように） */
  clearKeys(): void {
    this.keys.clear()
  }

  update(): InputState {
    const k = this.keys
    const s = this.state
    let steer = 0
    if (k.has('KeyA') || k.has('ArrowLeft') || touchInput.left) steer -= 1
    if (k.has('KeyD') || k.has('ArrowRight') || touchInput.right) steer += 1
    s.steer = steer
    s.throttle = k.has('KeyW') || k.has('ArrowUp') || touchInput.accel ? 1 : 0
    s.brake = k.has('KeyS') || k.has('ArrowDown') || touchInput.brake ? 1 : 0
    s.handbrake = k.has('Space')
    s.horn = k.has('KeyH')
    s.flash = k.has('KeyF')
    s.rev = k.has('KeyV') || touchInput.rev
    s.analog = false
    // チャット入力中・履歴ダイアログ表示中は運転入力を通さない（タッチ・ゲームパッドも含む）
    if (chat.open || chat.historyOpen) return { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }

    // ゲームパッド・ハンドルコントローラー（標準マッピング）
    const pads = navigator.getGamepads?.() ?? []
    for (const pad of pads) {
      if (!pad) continue
      const ax = pad.axes[0] ?? 0
      if (Math.abs(ax) > 0.08) {
        s.steer = ax
        s.analog = true
      }
      const rt = pad.buttons[7]?.value ?? 0
      const lt = pad.buttons[6]?.value ?? 0
      if (rt > 0.05) s.throttle = rt
      if (lt > 0.05) s.brake = lt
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
      break
    }
    return s
  }

  dispose(): void {
    window.removeEventListener('keydown', this.down)
    window.removeEventListener('keyup', this.up)
    window.removeEventListener('blur', this.blur)
  }
}
