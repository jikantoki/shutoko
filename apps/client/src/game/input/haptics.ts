/**
 * ゲームパッドの振動。車の状態（滑り・ABS・衝突・路面）から強さを決めて送る。
 * 60ms ごとに短い振動を送り直す形なので、呼ばれなくなれば自然に止まる。
 * Game から毎フレーム update を呼ぶ（つなぎ方は docs/driving-simulation.md）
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
}

/** 振動の強さ。strong = 低い大きな揺れ、weak = 細かい震え（どちらも0〜1） */
export function hapticLevels(s: HapticState): { strong: number; weak: number } {
  const crash = Math.min(1, s.crashed * 2.5)
  const slide = Math.min(1, Math.max(0, s.slip - 0.85) * 1.2) * Math.min(1, s.speed / 10)
  const road = Math.min(0.12, s.speed / 600)
  return {
    strong: Math.min(1, crash + slide * 0.35),
    weak: Math.min(1, crash * 0.6 + slide * 0.5 + (s.assist ? 0.45 : 0) + road),
  }
}

interface RumblePad {
  vibrationActuator?: {
    playEffect?: (type: string, params: Record<string, number>) => Promise<unknown>
  } | null
}

export class GamepadHaptics {
  private nextAt = 0

  /** strength = 設定の強さ（0〜1。0 で振動しない） */
  update(nowMs: number, state: HapticState, strength = 1): void {
    if (strength <= 0 || nowMs < this.nextAt) return
    this.nextAt = nowMs + 60
    const { strong, weak } = hapticLevels(state)
    if (strong + weak < 0.02) return
    for (const pad of navigator.getGamepads?.() ?? []) {
      const motor = (pad as unknown as RumblePad | null)?.vibrationActuator
      if (!motor?.playEffect) continue
      void motor
        .playEffect('dual-rumble', { duration: 90, strongMagnitude: strong * strength, weakMagnitude: weak * strength })
        .catch(() => {})
      break
    }
  }
}
