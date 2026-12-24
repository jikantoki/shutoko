/**
 * 割り当て（InputBinding）の型・既定値・表示名・競合検出。
 *
 * 1アクションに複数割り当てできる（例: アクセル = W / ↑ / RT / USBペダル軸）。
 * ゲームパッド系の割り当ては device で対象を絞れる:
 *   'any'          = どの機器でも（標準マッピングの既定割り当て用）
 *   'any-standard' = 標準マッピングの機器だけ
 *   'dev-xxxx'     = 特定の機器（指紋。同一機種複数時は dev-xxxx#2 等）
 * 手動登録（押して登録・軸を動かして登録）では、その機器の指紋で登録するので
 * ハンコン＋独立ペダル＋独立シフターのような複数機器の組み合わせがそのまま使える。
 */
import { ACTION_BY_ID, type ActionId } from './actions.ts'
import type { AxisCalibration } from './normalize.ts'

export type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta'

export type InputBinding =
  | { kind: 'key'; code: string; mods?: Modifier[] }
  | { kind: 'mouse'; button: number; mods?: Modifier[] }
  | { kind: 'padButton'; device: string; index: number }
  | {
      kind: 'padAxis'
      device: string
      index: number
      /** both = 双方向軸そのまま、1/-1 = その向きへ倒した分だけ（共通軸・トリガー軸用） */
      direction: 'both' | 1 | -1
      calibration?: AxisCalibration
    }

export type Activation = 'press' | 'toggle' | 'longPress'

export interface ActionSettings {
  activation?: Activation
  /** longPress のときの長押し判定時間（ms） */
  longPressMs?: number
}

export type BindingMap = Partial<Record<ActionId, InputBinding[]>>
export type ActionSettingsMap = Partial<Record<ActionId, ActionSettings>>

const key = (code: string, mods?: Modifier[]): InputBinding => ({ kind: 'key', code, ...(mods ? { mods } : {}) })
const btn = (index: number, device = 'any-standard'): InputBinding => ({ kind: 'padButton', device, index })
const axis = (index: number, direction: 'both' | 1 | -1 = 'both', device = 'any-standard'): InputBinding => ({
  kind: 'padAxis',
  device,
  index,
  direction,
})

/**
 * 既定割り当て。
 * キーボードは従来どおり（W/↑ アクセル等）を完全に維持し、新規アクションだけ空きキーへ足す。
 * ゲームパッドは標準マッピング前提で、ドライブゲームの一般的な配置に合わせた
 * （従来は B=クラクション / X=パッシング / Y=道路に戻る / Back=視点 だった。
 *  現在は B=シフトアップ / X=シフトダウン / Y=視点 / Back=道路に戻る /
 *  クラクションは左スティック押込、パッシングは十字キー右、マップは十字キー左。
 *  十字キー左右の操舵（従来）はこの配置と重なるため既定から外した。すべて変更可能）。
 * ハンコンの軸番号は機種で違うため既定では割り当てず、キャリブレーションか
 * 「軸を動かして登録」で登録する（未登録の非標準機器は従来互換の軸0フォールバック）。
 */
export function defaultBindings(): BindingMap {
  return {
    throttle: [key('KeyW'), key('ArrowUp'), btn(7)],
    brake: [key('KeyS'), key('ArrowDown'), btn(6)],
    steer: [axis(0)],
    steerLeft: [key('KeyA'), key('ArrowLeft')],
    steerRight: [key('KeyD'), key('ArrowRight')],
    clutch: [key('ShiftLeft')],
    handbrake: [key('Space'), btn(0)],
    rev: [key('KeyV')],
    horn: [key('KeyH'), btn(10)],
    shiftUp: [key('PageUp'), btn(1)],
    shiftDown: [key('PageDown'), btn(2)],
    gearNeutral: [key('Digit0')],
    gearReverse: [key('Digit9')],
    gear1: [key('Digit1')],
    gear2: [key('Digit2')],
    gear3: [key('Digit3')],
    gear4: [key('Digit4')],
    gear5: [key('Digit5')],
    gear6: [key('Digit6')],
    gear7: [key('Digit7')],
    gear8: [key('Digit8')],
    transmissionToggle: [key('KeyP')],
    lights: [key('KeyL'), btn(12)],
    highBeam: [key('KeyJ')],
    flash: [key('KeyF'), btn(15)],
    indicatorLeft: [key('KeyQ'), btn(4)],
    indicatorRight: [key('KeyE'), btn(5)],
    hazard: [key('KeyX'), btn(13)],
    cameraChange: [key('KeyC'), btn(3)],
    cameraX: [axis(2)],
    cameraY: [axis(3)],
    lookLeft: [key('Comma')],
    lookRight: [key('Period')],
    lookBack: [key('KeyB'), btn(11)],
    lookFront: [],
    reset: [key('KeyR'), btn(8)],
    map: [key('KeyM'), btn(14)],
    navClear: [],
    autopilotCancel: [],
    deliveryLegal: [key('KeyY')],
    deliveryTime: [key('KeyU')],
    deliveryDecline: [key('KeyN')],
    eventAction: [],
    chat: [key('Slash'), key('NumpadDivide')],
    chatHistory: [],
    menu: [key('Escape'), btn(9)],
    settings: [key('KeyO')],
    shortcuts: [key('KeyK')],
    gauge: [key('KeyG')],
    confirm: [key('Enter')],
    cancel: [], // Esc は menu（パネル開閉）に割り当て済み。閉じる操作もそちらで兼ねる
    pause: [],
  }
}

export function freshDefaultBindings(): BindingMap {
  return defaultBindings()
}

const KEY_LABELS: Record<string, string> = {
  Space: 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  ShiftLeft: '左Shift', ShiftRight: '右Shift', ControlLeft: '左Ctrl', ControlRight: '右Ctrl',
  AltLeft: '左Alt', AltRight: '右Alt', MetaLeft: '左Meta', MetaRight: '右Meta',
  Escape: 'Esc', Enter: 'Enter', Slash: '/', NumpadDivide: 'テンキー /',
  Comma: ',', Period: '.', PageUp: 'PageUp', PageDown: 'PageDown', Tab: 'Tab',
  Backspace: 'Backspace', CapsLock: 'CapsLock',
}

export function keyLabel(code: string): string {
  if (KEY_LABELS[code]) return KEY_LABELS[code]
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Numpad')) return `テンキー${code.slice(6)}`
  return code
}

/** 標準マッピングのボタン名（Xbox表記とPlayStation表記を併記） */
export const STANDARD_BUTTON_LABELS = [
  'A / ×', 'B / ○', 'X / □', 'Y / △', 'LB / L1', 'RB / R1', 'LT / L2', 'RT / R2',
  'Back / Share', 'Start / Options', '左スティック押込', '右スティック押込',
  '十字キー上', '十字キー下', '十字キー左', '十字キー右', 'ホーム',
]

export function bindingLabel(b: InputBinding, deviceLabel?: (device: string) => string | undefined): string {
  switch (b.kind) {
    case 'key': {
      const mods = (b.mods ?? []).map((m) => ({ ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Meta' })[m])
      return [...mods, keyLabel(b.code)].join(' + ')
    }
    case 'mouse':
      return `マウスボタン${b.button}`
    case 'padButton': {
      const name =
        b.device === 'any-standard' || b.device === 'any'
          ? (STANDARD_BUTTON_LABELS[b.index] ?? `ボタン${b.index}`)
          : `ボタン${b.index}`
      const dev = b.device === 'any' || b.device === 'any-standard' ? '' : `（${deviceLabel?.(b.device) ?? '特定の機器'}）`
      return `${name}${dev}`
    }
    case 'padAxis': {
      const dir = b.direction === 'both' ? '' : b.direction === 1 ? '＋方向' : '−方向'
      const dev = b.device === 'any' || b.device === 'any-standard' ? '' : `（${deviceLabel?.(b.device) ?? '特定の機器'}）`
      const name = b.device === 'any-standard' && b.index <= 3
        ? ['左スティック左右', '左スティック上下', '右スティック左右', '右スティック上下'][b.index]
        : `軸${b.index}`
      return `${name}${dir}${dev}`
    }
  }
}

const sameMods = (a: Modifier[] | undefined, b: Modifier[] | undefined): boolean =>
  [...(a ?? [])].sort().join() === [...(b ?? [])].sort().join()

/** 同じ入力を指すか（重複登録防止・付け替え用） */
export function sameBinding(a: InputBinding, b: InputBinding): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'key' && b.kind === 'key') return a.code === b.code && sameMods(a.mods, b.mods)
  if (a.kind === 'mouse' && b.kind === 'mouse') return a.button === b.button && sameMods(a.mods, b.mods)
  if (a.kind === 'padButton' && b.kind === 'padButton') return a.device === b.device && a.index === b.index
  if (a.kind === 'padAxis' && b.kind === 'padAxis') {
    return a.device === b.device && a.index === b.index && a.direction === b.direction
  }
  return false
}

/**
 * 同じ物理入力で同時に効きうるか（競合警告用、R4 Muse39）。
 * sameBinding より広く見る:
 * - 機器指定 'any' / 'any-standard' と特定機器の割り当ては重なりうる
 * - 軸の 'both' は '+1' / '-1' のどちらとも重なる（'+1' と '-1' 同士は重ならない。
 *   アクセル/ブレーキ共通軸はこの形なので競合にしない）
 * - キー/マウスは修飾キーの組み合わせが違うもの同士は競合にしない
 *   （実行時は最長一致で長い方だけが効く。manager.ts）
 */
export function bindingsOverlap(a: InputBinding, b: InputBinding): boolean {
  if (a.kind === 'key' && b.kind === 'key') return a.code === b.code && sameMods(a.mods, b.mods)
  if (a.kind === 'mouse' && b.kind === 'mouse') return a.button === b.button && sameMods(a.mods, b.mods)
  const devicesOverlap = (x: string, y: string): boolean =>
    x === 'any' || y === 'any' || x === y || x === 'any-standard' || y === 'any-standard'
  if (a.kind === 'padButton' && b.kind === 'padButton') {
    return a.index === b.index && devicesOverlap(a.device, b.device)
  }
  if (a.kind === 'padAxis' && b.kind === 'padAxis') {
    const directionsOverlap = a.direction === 'both' || b.direction === 'both' || a.direction === b.direction
    return a.index === b.index && directionsOverlap && devicesOverlap(a.device, b.device)
  }
  return false
}

export interface BindingConflict {
  binding: InputBinding
  actions: ActionId[]
}

/** 同じ物理入力が複数アクションに割り当てられている箇所を列挙する（警告表示用） */
export function findConflicts(map: BindingMap): BindingConflict[] {
  const seen: { binding: InputBinding; actions: ActionId[] }[] = []
  for (const [action, list] of Object.entries(map) as [ActionId, InputBinding[]][]) {
    for (const b of list ?? []) {
      const hit = seen.find((s) => bindingsOverlap(s.binding, b))
      if (hit) {
        if (!hit.actions.includes(action)) hit.actions.push(action)
      } else {
        seen.push({ binding: b, actions: [action] })
      }
    }
  }
  return seen.filter((s) => s.actions.length > 1)
}

/**
 * 競合する割り当てを交換する: actionA の binding を actionB へ移し、
 * actionB が持っていた同じ入力は actionA へ返す（単純な付け替えの逆操作）。
 * UI の「競合先と交換」から使う。
 */
export function swapBinding(map: BindingMap, from: ActionId, to: ActionId, binding: InputBinding): BindingMap {
  const next: BindingMap = { ...map }
  next[from] = (next[from] ?? []).filter((b) => !sameBinding(b, binding))
  next[to] = [...(next[to] ?? []).filter((b) => !sameBinding(b, binding)), binding]
  return next
}

export function actionLabel(id: ActionId): string {
  return ACTION_BY_ID[id]?.label ?? id
}

/** ブラウザが予約している組み合わせ（割り当てても効かない・注意が要るもの） */
export function browserReservedWarning(b: InputBinding): string | null {
  if (b.kind !== 'key') return null
  const mods = b.mods ?? []
  if (mods.includes('ctrl') && ['KeyW', 'KeyT', 'KeyN', 'Tab'].includes(b.code)) {
    return 'ブラウザの予約ショートカットのため、ページ側では止められない場合があります'
  }
  if (b.code === 'F11' || b.code === 'F12') return 'ブラウザ／開発者ツールのキーと重なります'
  if (mods.includes('meta')) return 'OSのショートカットと重なる場合があります'
  return null
}
