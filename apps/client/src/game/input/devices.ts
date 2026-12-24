/**
 * 入力デバイスの判定と識別。
 *
 * Gamepad API が返す id 文字列（機種名・VID/PID を含むことが多い）と
 * mapping・軸数・ボタン数から、機種カテゴリと安定した指紋（fingerprint）を作る。
 * 機種固有の軸番号は推測で固定しない。判定は表示名と既定プロファイルの
 * 候補出しにだけ使い、実際の割り当ては標準マッピングか手動キャリブレーションで決める。
 * 実機未検証の機種を「対応確認済み」とは扱わない（docs/r3-muse-input-devices.md）。
 */

export type DeviceKind =
  | 'xbox'
  | 'playstation'
  | 'switch-pro'
  | 'gamepad'
  | 'wheel'
  | 'pedals'
  | 'shifter'
  | 'unknown'

export interface DeviceInfo {
  /** Gamepad.index（接続順。変わりうるので識別には使わない） */
  index: number
  id: string
  mapping: string
  kind: DeviceKind
  /** 表示名（機種名が分かればそれ、なければ id を短くしたもの） */
  label: string
  /** 同一機種・同一構成を束ねる指紋。プロファイルの自動読み込みと割り当て先指定に使う */
  fingerprint: string
  axes: number
  buttons: number
  standard: boolean
  /** 振動APIが使えるか */
  vibration: boolean
}

/** Gamepad の最小形（テストのモックでも使えるよう構造だけを見る） */
export interface PadLike {
  index?: number
  id?: string
  mapping?: string
  connected?: boolean
  axes: readonly number[]
  buttons: readonly { value: number; pressed: boolean }[]
  vibrationActuator?: unknown
}

const WHEEL_PATTERNS: [RegExp, string][] = [
  [/logitech.*(g25|g27|g29|g920|g923|pro racing|driving force)/i, 'Logitech ハンコン'],
  [/thrustmaster.*(t150|t248|t300|t500|tx|ts-pc|ts-xw|t-gt)/i, 'Thrustmaster ハンコン'],
  [/fanatec/i, 'Fanatec ハンコン'],
  [/moza/i, 'MOZA ハンコン'],
  [/(racing wheel|steering wheel|wheel base|direct drive|\bdd\b)/i, 'ハンコン'],
]
const PEDAL_PATTERNS: [RegExp, string][] = [
  [/(pedal|load cell|tlcm|t-lcm|clubSport pedals|v3|v2)/i, '独立ペダル'],
]
const SHIFTER_PATTERNS: [RegExp, string][] = [
  [/(shifter|h-pattern|sequential|gearbox|th8a|th8s)/i, '独立シフター'],
]

/** id 文字列から機種カテゴリと表示名を推定する（軸番号の推測はしない） */
export function classifyDevice(id: string, mapping: string, axes: number, buttons: number): { kind: DeviceKind; label: string } {
  const s = id || ''
  for (const [re, label] of SHIFTER_PATTERNS) if (re.test(s)) return { kind: 'shifter', label: `${label}（${shortId(s)}）` }
  for (const [re, label] of PEDAL_PATTERNS) if (re.test(s) && !/wheel/i.test(s)) return { kind: 'pedals', label: `${label}（${shortId(s)}）` }
  for (const [re, label] of WHEEL_PATTERNS) if (re.test(s)) return { kind: 'wheel', label: `${label}（${shortId(s)}）` }
  if (/xbox|xinput|microsoft.*controller/i.test(s)) return { kind: 'xbox', label: `Xbox コントローラー（${shortId(s)}）` }
  if (/dualshock|dualsense|wireless controller|playstation|sony/i.test(s)) {
    return { kind: 'playstation', label: `${/dualsense/i.test(s) ? 'DualSense' : 'DualShock / PlayStation'}（${shortId(s)}）` }
  }
  if (/pro controller|nintendo|switch/i.test(s)) return { kind: 'switch-pro', label: `Switch Pro コントローラー（${shortId(s)}）` }
  if (mapping === 'standard') return { kind: 'gamepad', label: `ゲームパッド（${shortId(s)}）` }
  // 標準マッピングでなく軸が多いものはハンコン/ペダル類の可能性が高いが、断定はしない
  if (axes >= 5) return { kind: 'unknown', label: `不明な入力機器（軸${axes}・ボタン${buttons}）` }
  return { kind: 'unknown', label: `不明な入力機器（${shortId(s)}）` }
}

export function shortId(id: string): string {
  const cleaned = (id || '名称なし').replace(/\s*\(Vendor:.*$/i, '').trim()
  return cleaned.length > 42 ? `${cleaned.slice(0, 42)}…` : cleaned
}

/**
 * 指紋。接続順（index）には依存させないので、抜き差しや接続順の変更でも
 * 同じプロファイルが読み込まれる。同一機種が複数ある場合は呼び出し側が
 * 出現順の番号（#1, #2…）を付けて区別する（manager.ts の assignOccurrences）。
 */
export function deviceFingerprint(id: string, mapping: string, axes: number, buttons: number): string {
  const base = `${(id || 'unknown').toLowerCase().replace(/\s+/g, ' ').trim()}|${mapping || ''}|a${axes}|b${buttons}`
  // 短いハッシュにして保存データとUI表示を軽くする（衝突時は構成数も含むので実用上問題ない）
  let h = 5381
  for (let i = 0; i < base.length; i++) h = ((h << 5) + h + base.charCodeAt(i)) >>> 0
  return `dev-${h.toString(36)}-a${axes}b${buttons}`
}

export function describePad(pad: PadLike, index: number): DeviceInfo {
  const id = pad.id ?? ''
  const mapping = pad.mapping ?? ''
  const { kind, label } = classifyDevice(id, mapping, pad.axes.length, pad.buttons.length)
  const actuator = pad.vibrationActuator as { playEffect?: unknown } | null | undefined
  return {
    index,
    id,
    mapping,
    kind,
    label,
    fingerprint: deviceFingerprint(id, mapping, pad.axes.length, pad.buttons.length),
    axes: pad.axes.length,
    buttons: pad.buttons.length,
    standard: mapping === 'standard',
    vibration: typeof actuator?.playEffect === 'function',
  }
}

/**
 * 同一指紋の複数接続に出現順番号を付ける。
 * 返り値は pads と同じ並びの「割り当て先キー」（指紋、または指紋#2 等）。
 * 1台だけのときは素の指紋のままにして、保存済み割り当てと一致させる。
 */
export function assignDeviceKeys(infos: (DeviceInfo | null)[]): (string | null)[] {
  const counts = new Map<string, number>()
  for (const info of infos) if (info) counts.set(info.fingerprint, (counts.get(info.fingerprint) ?? 0) + 1)
  const seen = new Map<string, number>()
  return infos.map((info) => {
    if (!info) return null
    if ((counts.get(info.fingerprint) ?? 0) <= 1) return info.fingerprint
    const n = (seen.get(info.fingerprint) ?? 0) + 1
    seen.set(info.fingerprint, n)
    return `${info.fingerprint}#${n}`
  })
}

/** 対応を想定する機種の一覧（表示・ドキュメント用。実機検証済みという意味ではない） */
export const KNOWN_DEVICE_FAMILIES = [
  'Xbox 360 / One / Series コントローラー',
  'DualShock 4 / DualSense',
  'Nintendo Switch Pro コントローラー',
  '一般的な USB/Bluetooth ゲームパッド（標準マッピング）',
  'Logitech G25 / G27 / G29 / G920 / G923 / PRO Racing Wheel',
  'Thrustmaster T150 / T248 / T300RS / T500RS / TX / TS-PC',
  'Fanatec CSL DD / Gran Turismo DD Pro / ClubSport シリーズ',
  'MOZA R3 / R5 / R9 / R12 / R16 / R21',
  'その他 Gamepad API で認識できる USB ハンコン・独立ペダル・独立シフター',
] as const
