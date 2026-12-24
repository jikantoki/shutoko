/**
 * ゲームパッドの振動。車の状態（衝突・滑り・ABS/TCS・急ブレーキ・路面・
 * シフト・高回転）から強さを決めて送る。
 * 60ms ごとに短い振動を送り直す形なので、呼ばれなくなれば自然に止まる。
 * 常時最大振動にはせず、連続イベントは合成して上限で丸める。
 * 振動APIの過剰呼び出しを防ぐため送信間隔を空け、非対応機器では何もしない。
 * Game から毎フレーム update を呼ぶ。
 */
export interface HapticState {
  /** 速さ（m/s） */
  speed: number
  /** タイヤの滑り（1 を越えると滑っている） */
  slip: number
  /** ABS・TCS が働いているか */
  assist: boolean
  /** ぶつかった強さの残り（PlayerCar.crashed） */
  crashed: number
  /** ブレーキ入力 0〜1（急ブレーキ判定用） */
  brake?: number
  /** ABS作動中か（assist と分けて渡せる場合） */
  abs?: boolean
  /** TCS作動中＝ホイールスピン抑制中か */
  tcs?: boolean
  /** 路面の凹凸・縁石の近似量 0〜1（専用センサーが無い環境では滑り・衝突から近似） */
  roadRoughness?: number
  /** エンジン回転の割合 0〜1（レッドライン付近で細かく震える） */
  rpmRatio?: number
  /** シフトチェンジ直後か（1回だけ短く震える） */
  shifted?: boolean
}

/** 振動の強さ。strong = 低い大きな揺れ、weak = 細かい震え（どちらも0〜1） */
export function hapticLevels(s: HapticState): { strong: number; weak: number } {
  const crash = Math.min(1, s.crashed * 2.5)
  const slide = Math.min(1, Math.max(0, s.slip - 0.85) * 1.2) * Math.min(1, s.speed / 10)
  const road = Math.min(0.12, s.speed / 600) + Math.min(0.35, (s.roadRoughness ?? 0) * 0.35)
  const hardBrake = (s.brake ?? 0) > 0.85 && s.speed > 8 ? 0.25 : 0
  const abs = s.abs ?? s.assist
  const tcs = s.tcs ?? false
  const highRpm = Math.max(0, (s.rpmRatio ?? 0) - 0.85) * 0.8
  const shift = s.shifted ? 0.35 : 0
  return {
    strong: Math.min(1, crash + slide * 0.35 + hardBrake * 0.6 + shift * 0.5),
    weak: Math.min(
      1,
      crash * 0.6 + slide * 0.5 + (abs ? 0.45 : 0) + (tcs ? 0.4 : 0) + road + hardBrake + highRpm + shift,
    ),
  }
}

interface RumblePad {
  vibrationActuator?: {
    playEffect?: (type: string, params: Record<string, number>) => Promise<unknown>
    reset?: () => Promise<unknown>
  } | null
}

export class GamepadHaptics {
  private nextAt = 0
  private lastShiftAt = -1000

  /** strength = 設定の強さ（0〜1。0 で振動しない） */
  update(nowMs: number, state: HapticState, strength = 1): void {
    if (strength <= 0 || nowMs < this.nextAt) return
    this.nextAt = nowMs + 60
    // シフト振動は連打にならないよう間隔を空ける
    const shifted = !!state.shifted && nowMs - this.lastShiftAt > 250
    if (shifted) this.lastShiftAt = nowMs
    const { strong, weak } = hapticLevels({ ...state, shifted })
    if (strong + weak < 0.02) return
    for (const pad of navigator.getGamepads?.() ?? []) {
      const motor = (pad as unknown as RumblePad | null)?.vibrationActuator
      if (!motor?.playEffect) continue
      void motor
        .playEffect('dual-rumble', {
          duration: 90,
          strongMagnitude: Math.min(1, strong * strength),
          weakMagnitude: Math.min(1, weak * strength),
        })
        .catch(() => {})
      break
    }
  }

  /** 切断・フォーカス喪失時に止める */
  stop(): void {
    for (const pad of navigator.getGamepads?.() ?? []) {
      const motor = (pad as unknown as RumblePad | null)?.vibrationActuator
      void motor?.reset?.().catch(() => {})
    }
  }
}
