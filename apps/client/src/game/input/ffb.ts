/**
 * フォースフィードバック（FFB）の拡張インターフェース。
 *
 * Gamepad API にはハンコンのモーターを直接制御する標準手段がない
 * （vibrationActuator はゲームパッド向けの振動のみ）。WebHID や
 * Electron ネイティブ連携で将来対応できるよう、トルク要求の計算と
 * 出力先を分離しておく。
 *
 * 安全方針:
 * - 初期状態は OFF（profile.tuning.ffb.enabled = false）
 * - 実機仕様が不明な状態で独自のモーター制御命令を送らない。
 *   現在の出力先は NullFfbBackend（何も送らない）だけ
 * - 出力上限・切断時停止・緊急停止をインターフェース側で保証する
 * - 「実装済み」と誤認されないよう、UI・ドキュメントでも未対応と明記する
 */
import { clamp, clamp01 } from './normalize.ts'
import type { FfbTuning } from './profile.ts'

export interface FfbState {
  speedKmh: number
  /** ステアリング入力 -1〜1 */
  steer: number
  /** 前輪グリップの余裕 0〜1（1=十分、0=限界） */
  frontGrip: number
  /** 路面からのキックバック量 -1〜1 */
  kickback: number
  /** 衝突の強さ 0〜1 */
  crash: number
  /** 操舵速度 -1〜1（減衰用） */
  steerVelocity: number
}

export interface FfbBackend {
  readonly name: string
  /** 実機へ実際にトルクを出せるか */
  readonly available: boolean
  send(torque: number): void
  stop(): void
}

/** 何も送らない出力先（現行の既定）。要求トルクの計算・検証だけ行う */
export class NullFfbBackend implements FfbBackend {
  readonly name = '未対応（出力先なし）'
  readonly available = false
  lastTorque = 0
  send(torque: number): void {
    this.lastTorque = torque
  }
  stop(): void {
    this.lastTorque = 0
  }
}

/**
 * セルフアライニングトルク等の要求値計算（-1〜1）。
 * 出力先が無い間も計算だけは行い、将来の実機対応時にそのまま使えるようにする。
 */
export function desiredTorque(state: FfbState, tuning: FfbTuning): number {
  if (!tuning.enabled) return 0
  const speedFactor = clamp01(state.speedKmh / 60)
  // セルフアライニング: 切った向きと逆へ戻そうとする。グリップ低下で軽くなる
  const aligning = -state.steer * (0.25 + 0.75 * speedFactor) * clamp01(state.frontGrip)
  const centering = -state.steer * tuning.centering * (1 - speedFactor * 0.5)
  const damping = -state.steerVelocity * tuning.damper
  const kick = clamp(state.kickback, -1, 1) * 0.5
  const crash = clamp(state.crash, 0, 1) * (state.steer >= 0 ? -0.6 : 0.6)
  const total = (aligning + centering + damping + kick + crash) * tuning.strength
  return clamp(total, -tuning.maxOutput, tuning.maxOutput)
}

export class ForceFeedback {
  private backend: FfbBackend
  private stopped = false
  /** 直近の要求トルク（モニター表示用） */
  lastTorque = 0

  constructor(backend: FfbBackend = new NullFfbBackend()) {
    this.backend = backend
  }

  get backendName(): string {
    return this.backend.name
  }

  get available(): boolean {
    return this.backend.available
  }

  update(state: FfbState, tuning: FfbTuning): number {
    if (this.stopped || !tuning.enabled) {
      this.lastTorque = 0
      return 0
    }
    const torque = desiredTorque(state, tuning)
    this.lastTorque = torque
    // 実機出力先が接続されていない間は送らない（NullBackend は記録のみ）
    this.backend.send(torque)
    return torque
  }

  /** 緊急停止（切断・フォーカス喪失・設定OFF時）。再開は resume() を明示的に呼ぶまでしない */
  emergencyStop(): void {
    this.stopped = true
    this.lastTorque = 0
    this.backend.stop()
  }

  resume(): void {
    this.stopped = false
  }
}

/** WebHID が使える環境か（対応可否の表示用。デバイスへの命令は送らない） */
export function webHidAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'hid' in navigator
}
