/**
 * 入力プロファイル（割り当て＋調整値）の保存・読み込み。
 *
 * 既存の設定システム（state.ts の settings）とは分けて、専用キー
 * `shutoko.input.v1` に保存する。理由: プロファイルは複数持ち・機種別自動読み込み・
 * JSON入出力があり、端末固有でアカウント同期の対象にしないため。
 * 破損した保存・古い版・手で編集されたJSONは、読める部分だけ拾って既定値で補う
 * （全体が壊れていれば既定プロファイルに戻す。ゲームが起動できなくなることはない）。
 */
import { isActionId, type ActionId } from './actions.ts'
import {
  freshDefaultBindings,
  sameBinding,
  type ActionSettingsMap,
  type BindingMap,
  type InputBinding,
  type Modifier,
} from './bindings.ts'
import { clamp, clamp01 } from './normalize.ts'

export const INPUT_PROFILE_VERSION = 1
export const INPUT_STORAGE_KEY = 'shutoko.input.v1'

export interface SteeringTuning {
  innerDeadzone: number
  outerDeadzone: number
  sensitivity: number
  curve: number
  linearity: number
  /** スムージング時定数（ms）。0で素通し。ハンコンでは0〜20推奨 */
  smoothingMs: number
  centerOffset: number
  invert: boolean
  /** 速度依存補正の強さ（ゲームパッド向け。ハンコンは小さく） */
  speedSensitivity: number
  /** 物理ハンコンの回転角（度）。0 = 未設定 */
  physicalRotationDeg: number
  /** ゲーム側の最大入力角度（度）。プリセット 180〜1440 / カスタム */
  gameRotationDeg: number
  /** ハンコンで自動操舵補正・過剰スムージングを切る */
  wheelRaw: boolean
  /** 未登録の非標準機器を従来互換（軸0=ステアリング）で使う */
  legacyWheelFallback: boolean
}

export interface PedalTuning {
  deadzone: number
  maxAt: number
  invert: boolean
  gamma: number
  sensitivity: number
}

export interface GamepadTuning {
  stickDeadzone: number
  circularDeadzone: boolean
  triggerDeadzone: number
  /** 振動の強さ 0〜1 */
  vibration: number
  cameraSensitivity: number
  cameraInvertY: boolean
  /** スティックを離したときの操舵復帰の速さ（倍率） */
  steerReturnRate: number
  /** 高速域での操舵感度（倍率。1未満で鈍く） */
  highSpeedSensitivity: number
}

export interface FfbTuning {
  /** 初期OFF。未検証のモーター制御は送らない（ffb.ts） */
  enabled: boolean
  strength: number
  damper: number
  centering: number
  /** 出力上限 0〜1（安全制限） */
  maxOutput: number
}

export interface InputTuning {
  steering: SteeringTuning
  throttle: PedalTuning
  brake: PedalTuning
  clutch: PedalTuning
  gamepad: GamepadTuning
  ffb: FfbTuning
}

export interface InputProfile {
  id: string
  name: string
  version: number
  bindings: BindingMap
  actionSettings: ActionSettingsMap
  tuning: InputTuning
  updatedAt: number
}

export interface InputProfileStoreData {
  version: number
  activeProfileId: string
  profiles: InputProfile[]
  /** 機器の指紋 → プロファイルID（接続時の自動読み込み） */
  deviceProfiles: Record<string, string>
  autoLoadByDevice: boolean
}

export function defaultTuning(): InputTuning {
  return {
    steering: {
      innerDeadzone: 0.02,
      outerDeadzone: 0.98,
      sensitivity: 1,
      curve: 1.35,
      linearity: 0,
      smoothingMs: 0, // 物理側（steering.ts）にもならしがあるため既定は素通し
      centerOffset: 0,
      invert: false,
      speedSensitivity: 0.55,
      physicalRotationDeg: 0,
      gameRotationDeg: 900,
      wheelRaw: true,
      legacyWheelFallback: true,
    },
    throttle: { deadzone: 0.03, maxAt: 0.97, invert: false, gamma: 1.15, sensitivity: 1 },
    brake: { deadzone: 0.03, maxAt: 0.97, invert: false, gamma: 1.1, sensitivity: 1 },
    clutch: { deadzone: 0.05, maxAt: 0.95, invert: false, gamma: 1, sensitivity: 1 },
    gamepad: {
      stickDeadzone: 0.09,
      circularDeadzone: true,
      triggerDeadzone: 0.04,
      vibration: 0.8,
      cameraSensitivity: 1,
      cameraInvertY: false,
      steerReturnRate: 1,
      highSpeedSensitivity: 0.75,
    },
    ffb: { enabled: false, strength: 0.6, damper: 0.2, centering: 0.3, maxOutput: 0.7 },
  }
}

let profileSeq = 0
export function newProfileId(): string {
  profileSeq++
  return `profile-${Date.now().toString(36)}-${profileSeq.toString(36)}`
}

export function defaultProfile(name = '標準'): InputProfile {
  return {
    id: newProfileId(),
    name,
    version: INPUT_PROFILE_VERSION,
    bindings: freshDefaultBindings(),
    actionSettings: {},
    tuning: defaultTuning(),
    updatedAt: Date.now(),
  }
}

// ---- 検証・復旧 ----

const num = (v: unknown, fallback: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fallback
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

function sanitizeBinding(v: unknown): InputBinding | null {
  if (!v || typeof v !== 'object') return null
  const b = v as Record<string, unknown>
  const mods = Array.isArray(b.mods)
    ? [...new Set(b.mods.filter((m) => ['ctrl', 'alt', 'shift', 'meta'].includes(m as string)) as Modifier[])]
    : undefined
  if (b.kind === 'key' && typeof b.code === 'string' && b.code.length <= 32) {
    return { kind: 'key', code: b.code, ...(mods?.length ? { mods } : {}) }
  }
  if (b.kind === 'mouse' && typeof b.button === 'number') {
    return { kind: 'mouse', button: clamp(Math.round(b.button), 0, 10), ...(mods?.length ? { mods } : {}) }
  }
  if (b.kind === 'padButton' && typeof b.device === 'string' && b.device.trim() && typeof b.index === 'number') {
    return { kind: 'padButton', device: b.device.slice(0, 80), index: clamp(Math.round(b.index), 0, 127) }
  }
  if (b.kind === 'padAxis' && typeof b.device === 'string' && b.device.trim() && typeof b.index === 'number') {
    const cal = (b.calibration ?? {}) as Record<string, unknown>
    const calNum = (k: string) =>
      typeof cal[k] === 'number' && Number.isFinite(cal[k] as number) ? clamp(cal[k] as number, -2, 2) : undefined
    const calibration = {
      min: calNum('min'), center: calNum('center'), max: calNum('max'),
      rest: calNum('rest'), full: calNum('full'),
      invert: typeof cal.invert === 'boolean' ? cal.invert : undefined,
    }
    // 幅が潰れたキャリブレーション（手編集・破損）は軸が常に0になるため捨てる
    if (calibration.min !== undefined && calibration.center !== undefined && calibration.max !== undefined
      && calibration.min === calibration.center && calibration.max === calibration.center) {
      calibration.min = calibration.center = calibration.max = undefined
    }
    if (calibration.rest !== undefined && calibration.rest === calibration.full) {
      calibration.rest = calibration.full = undefined
    }
    const hasCal = Object.values(calibration).some((x) => x !== undefined)
    return {
      kind: 'padAxis',
      device: b.device.slice(0, 80),
      index: clamp(Math.round(b.index), 0, 63),
      direction: b.direction === 1 || b.direction === -1 ? b.direction : 'both',
      ...(hasCal ? { calibration } : {}),
    }
  }
  return null
}

export function sanitizeBindings(v: unknown): BindingMap {
  const out: BindingMap = {}
  if (!v || typeof v !== 'object') return out
  for (const [action, list] of Object.entries(v as Record<string, unknown>)) {
    if (!isActionId(action) || !Array.isArray(list)) continue
    const clean: InputBinding[] = []
    for (const b of list.map(sanitizeBinding)) {
      if (b && !clean.some((x) => sameBinding(x, b))) clean.push(b)
      if (clean.length >= 12) break
    }
    out[action as ActionId] = clean
  }
  return out
}

function sanitizePedal(v: unknown, base: PedalTuning): PedalTuning {
  const o = (v ?? {}) as Record<string, unknown>
  const deadzone = num(o.deadzone, base.deadzone, 0, 0.9)
  return {
    deadzone,
    // 最大到達位置がデッドゾーン以下だと踏んでも効かないため、関係を保つ
    maxAt: Math.max(num(o.maxAt, base.maxAt, 0.05, 1), Math.min(1, deadzone + 0.01)),
    invert: bool(o.invert, base.invert),
    gamma: num(o.gamma, base.gamma, 0.3, 3),
    sensitivity: num(o.sensitivity, base.sensitivity, 0.1, 2),
  }
}

export function sanitizeTuning(v: unknown): InputTuning {
  const base = defaultTuning()
  const o = (v ?? {}) as Record<string, Record<string, unknown>>
  const s = o.steering ?? {}
  const g = o.gamepad ?? {}
  const f = o.ffb ?? {}
  const innerDeadzone = num(s.innerDeadzone, base.steering.innerDeadzone, 0, 0.9)
  return {
    steering: {
      innerDeadzone,
      // 外側デッドゾーンが内側以下だと操舵がほぼ効かないため、関係を保つ
      outerDeadzone: Math.max(
        num(s.outerDeadzone, base.steering.outerDeadzone, 0.1, 1),
        Math.min(1, innerDeadzone + 0.01),
      ),
      sensitivity: num(s.sensitivity, base.steering.sensitivity, 0.1, 2.5),
      curve: num(s.curve, base.steering.curve, 0.4, 3),
      linearity: clamp01(num(s.linearity, base.steering.linearity, 0, 1)),
      smoothingMs: num(s.smoothingMs, base.steering.smoothingMs, 0, 300),
      centerOffset: num(s.centerOffset, 0, -0.5, 0.5),
      invert: bool(s.invert, false),
      speedSensitivity: num(s.speedSensitivity, base.steering.speedSensitivity, 0, 3),
      physicalRotationDeg: num(s.physicalRotationDeg, 0, 0, 2880),
      gameRotationDeg: num(s.gameRotationDeg, base.steering.gameRotationDeg, 90, 2880),
      wheelRaw: bool(s.wheelRaw, true),
      legacyWheelFallback: bool(s.legacyWheelFallback, true),
    },
    throttle: sanitizePedal(o.throttle, base.throttle),
    brake: sanitizePedal(o.brake, base.brake),
    clutch: sanitizePedal(o.clutch, base.clutch),
    gamepad: {
      stickDeadzone: num(g.stickDeadzone, base.gamepad.stickDeadzone, 0, 0.9),
      circularDeadzone: bool(g.circularDeadzone, true),
      triggerDeadzone: num(g.triggerDeadzone, base.gamepad.triggerDeadzone, 0, 0.9),
      vibration: clamp01(num(g.vibration, base.gamepad.vibration, 0, 1)),
      cameraSensitivity: num(g.cameraSensitivity, 1, 0.1, 3),
      cameraInvertY: bool(g.cameraInvertY, false),
      steerReturnRate: num(g.steerReturnRate, 1, 0.2, 4),
      highSpeedSensitivity: num(g.highSpeedSensitivity, base.gamepad.highSpeedSensitivity, 0.1, 1.5),
    },
    ffb: {
      enabled: bool(f.enabled, false),
      strength: clamp01(num(f.strength, base.ffb.strength, 0, 1)),
      damper: clamp01(num(f.damper, base.ffb.damper, 0, 1)),
      centering: clamp01(num(f.centering, base.ffb.centering, 0, 1)),
      maxOutput: clamp01(num(f.maxOutput, base.ffb.maxOutput, 0, 1)),
    },
  }
}

/** 壊れた/古いプロファイルを、既定値で補いながら読める形にする */
export function sanitizeProfile(v: unknown): InputProfile {
  const base = defaultProfile()
  if (!v || typeof v !== 'object') return base
  const o = v as Record<string, unknown>
  const bindings = sanitizeBindings(o.bindings)
  // 割り当てが丸ごと欠けている場合は既定に戻す（操作不能を防ぐ）
  const hasAny = Object.values(bindings).some((list) => (list?.length ?? 0) > 0)
  const actionSettings: ActionSettingsMap = {}
  if (o.actionSettings && typeof o.actionSettings === 'object') {
    for (const [action, raw] of Object.entries(o.actionSettings as Record<string, unknown>)) {
      if (!isActionId(action) || !raw || typeof raw !== 'object') continue
      const r = raw as Record<string, unknown>
      actionSettings[action as ActionId] = {
        activation: ['press', 'toggle', 'longPress'].includes(r.activation as string)
          ? (r.activation as 'press' | 'toggle' | 'longPress')
          : undefined,
        longPressMs: typeof r.longPressMs === 'number' ? clamp(r.longPressMs, 100, 3000) : undefined,
      }
    }
  }
  return {
    id: typeof o.id === 'string' && o.id ? o.id.slice(0, 80) : base.id,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.slice(0, 60) : base.name,
    version: INPUT_PROFILE_VERSION,
    bindings: hasAny ? { ...freshDefaultBindings(), ...bindings } : freshDefaultBindings(),
    actionSettings,
    tuning: sanitizeTuning(o.tuning),
    updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : Date.now(),
  }
}

export function sanitizeStoreData(v: unknown): InputProfileStoreData {
  const fallback = (): InputProfileStoreData => {
    const p = defaultProfile()
    return { version: INPUT_PROFILE_VERSION, activeProfileId: p.id, profiles: [p], deviceProfiles: {}, autoLoadByDevice: true }
  }
  if (!v || typeof v !== 'object') return fallback()
  const o = v as Record<string, unknown>
  const profiles = Array.isArray(o.profiles) ? o.profiles.slice(0, 32).map(sanitizeProfile) : []
  if (profiles.length === 0) return fallback()
  // ID重複を避ける
  const seen = new Set<string>()
  for (const p of profiles) {
    if (seen.has(p.id)) p.id = newProfileId()
    seen.add(p.id)
  }
  const active = profiles.some((p) => p.id === o.activeProfileId) ? (o.activeProfileId as string) : profiles[0].id
  const deviceProfiles: Record<string, string> = {}
  if (o.deviceProfiles && typeof o.deviceProfiles === 'object') {
    for (const [fp, pid] of Object.entries(o.deviceProfiles as Record<string, unknown>)) {
      if (typeof pid === 'string' && profiles.some((p) => p.id === pid)) deviceProfiles[fp.slice(0, 120)] = pid
    }
  }
  return {
    version: INPUT_PROFILE_VERSION,
    activeProfileId: active,
    profiles,
    deviceProfiles,
    autoLoadByDevice: o.autoLoadByDevice !== false,
  }
}

// ---- 保存ストア（localStorage。テストでは差し替え可能） ----

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

type Listener = (data: InputProfileStoreData) => void

export class InputProfileStore {
  data: InputProfileStoreData
  private storage: StorageLike | null
  private listeners = new Set<Listener>()
  /** 保存が壊れていた場合の説明（UI表示用。空なら正常） */
  recoveredNote = ''
  /** 保存に失敗した場合の説明（UI表示用。空なら保存できている） */
  saveError = ''

  constructor(storage: StorageLike | null = defaultStorage()) {
    this.storage = storage
    this.data = this.load()
  }

  private load(): InputProfileStoreData {
    try {
      const raw = this.storage?.getItem(INPUT_STORAGE_KEY)
      if (!raw) return sanitizeStoreData(null)
      const parsed = JSON.parse(raw) as unknown
      const data = sanitizeStoreData(parsed)
      if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { profiles?: unknown }).profiles)) {
        this.recoveredNote = '保存されていた操作設定が壊れていたため、標準プロファイルに戻しました'
      }
      return data
    } catch {
      this.recoveredNote = '保存されていた操作設定が壊れていたため、標準プロファイルに戻しました'
      return sanitizeStoreData(null)
    }
  }

  get active(): InputProfile {
    return this.data.profiles.find((p) => p.id === this.data.activeProfileId) ?? this.data.profiles[0]
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** 変更を保存して購読者へ知らせる（毎フレームは呼ばない。設定変更時のみ） */
  save(): void {
    this.active.updatedAt = Date.now()
    try {
      if (!this.storage) throw new Error('storage unavailable')
      this.storage.setItem(INPUT_STORAGE_KEY, JSON.stringify(this.data))
      this.saveError = ''
    } catch {
      // 保存できなくてもその場では使えるが、黙って消えると困るためUIへ知らせる
      this.saveError = '操作設定を保存できませんでした（ブラウザの保存容量やプライベートモードを確認してください）。このまま閉じると設定が戻る場合があります'
    }
    for (const fn of this.listeners) fn(this.data)
  }

  setActive(id: string): boolean {
    if (!this.data.profiles.some((p) => p.id === id)) return false
    this.data.activeProfileId = id
    this.save()
    return true
  }

  createProfile(name: string): InputProfile {
    const p = defaultProfile(name || '新しいプロファイル')
    this.data.profiles.push(p)
    this.data.activeProfileId = p.id
    this.save()
    return p
  }

  duplicateProfile(id: string): InputProfile | null {
    const src = this.data.profiles.find((p) => p.id === id)
    if (!src) return null
    const copy = sanitizeProfile(JSON.parse(JSON.stringify(src)) as unknown)
    copy.id = newProfileId()
    copy.name = `${src.name} のコピー`.slice(0, 60)
    this.data.profiles.push(copy)
    this.data.activeProfileId = copy.id
    this.save()
    return copy
  }

  renameProfile(id: string, name: string): void {
    const p = this.data.profiles.find((x) => x.id === id)
    if (!p || !name.trim()) return
    p.name = name.trim().slice(0, 60)
    this.save()
  }

  deleteProfile(id: string): boolean {
    if (this.data.profiles.length <= 1) return false
    const before = this.data.profiles.length
    this.data.profiles = this.data.profiles.filter((p) => p.id !== id)
    if (this.data.profiles.length === before) return false
    if (this.data.activeProfileId === id) this.data.activeProfileId = this.data.profiles[0].id
    for (const [fp, pid] of Object.entries(this.data.deviceProfiles)) {
      if (pid === id) delete this.data.deviceProfiles[fp]
    }
    this.save()
    return true
  }

  /** 機器にプロファイルを紐付ける（接続時の自動読み込み・機種別自動保存） */
  assignDevice(fingerprint: string, profileId: string): void {
    this.data.deviceProfiles[fingerprint] = profileId
    this.save()
  }

  profileForDevice(fingerprint: string): InputProfile | null {
    const id = this.data.deviceProfiles[fingerprint]
    return this.data.profiles.find((p) => p.id === id) ?? null
  }

  exportJson(profileId?: string): string {
    const p = profileId ? this.data.profiles.find((x) => x.id === profileId) : this.active
    return JSON.stringify({ kind: 'shutoko-input-profile', version: INPUT_PROFILE_VERSION, profile: p }, null, 2)
  }

  /** JSONインポート。壊れていれば null（既存プロファイルは壊さない） */
  importJson(text: string): InputProfile | null {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>
      const raw = parsed && typeof parsed === 'object' && 'profile' in parsed ? parsed.profile : parsed
      if (!raw || typeof raw !== 'object') return null
      const p = sanitizeProfile(raw)
      p.id = newProfileId()
      this.data.profiles.push(p)
      this.data.activeProfileId = p.id
      this.save()
      return p
    } catch {
      return null
    }
  }

  resetActiveToDefaults(): void {
    const p = this.active
    p.bindings = freshDefaultBindings()
    p.actionSettings = {}
    p.tuning = defaultTuning()
    this.save()
  }
}

/** アプリ全体で共有するストア（Input と設定UIが同じものを見る） */
export const inputProfileStore = new InputProfileStore()
