/**
 * 一方通行の逆走を「通行禁止違反」として数える判定。
 *
 * 以前は一方通行の道路を逆向きに走った瞬間に違反になっていたが、
 * 交差点の切り返しや駐車の切り返し、道を間違えてすぐ戻るような
 * 短い逆向き走行まで数えてしまい、判定がシビアすぎた。
 * 首都高の入口判定と同じ考え方で、逆走した距離が 50m 以上に
 * なったときだけ違反として数える。
 *
 * 描画に依存しない純粋な判定なので、Node でそのまま検証できる
 * （tools/test-wrong-way.ts）。
 */

/** 違反として数える逆走距離（m）。これ未満で戻れば数えない */
export const WRONG_WAY_VIOLATION_MIN_M = 50

/**
 * 一方通行の道路から離れている間、積算した逆走距離を保持する秒数。
 * 交差点を横切る間は最寄りの道路判定が交差する道路に移ることが
 * あるため、すぐにはリセットしない。これを超えて離れていたら
 * 別の逆走として数え直す。
 */
export const WRONG_WAY_RESET_AFTER_SEC = 3

/**
 * 車の向きと速度から、逆走方向への移動速度（m/s、符号つき）を返す。
 * 逆走状態でなければ null。
 *
 * @param along 車の前方と道路の進行方向の内積（-1〜1。-1 が真逆向き）
 * @param speed 前進速度（m/s、後退は負）
 */
export function wrongWaySpeedMps(along: number, speed: number): number | null {
  // 逆向きを向いている（停車中・後退で戻っている間も逆走状態として扱う。
  // 後退で戻る分は負の速度として積算から差し引かれる）
  if (along < -0.5) return -speed * along
  // 正しい向きを向いたまま後退して逆走している
  if (along > 0.5 && speed < 0) return -speed * along
  // 横向き（交差点を横切る・切り返しの途中）や正しい向きの前進は逆走ではない
  return null
}

/**
 * 逆走距離の積算と、違反として数えるタイミングの判定。
 * 毎フレーム update を呼び、true が返ったときに違反を1件記録する。
 * 一度の連続した逆走では1件だけ数える。
 */
export class WrongWayTracker {
  /** 積算した逆走距離（m） */
  private distanceM = 0
  /** 今回の逆走で既に違反を数えたか */
  private counted = false
  /** 逆走状態でなくなってからの経過秒数 */
  private awaySec = 0

  /**
   * @param wrongWaySpeed 逆走方向への移動速度（m/s、符号つき）。
   *   逆走状態でなければ null（wrongWaySpeedMps の戻り値をそのまま渡す）
   * @param dt 前フレームからの経過秒数
   * @returns このフレームで違反を記録すべきなら true
   */
  update(wrongWaySpeed: number | null, dt: number): boolean {
    if (wrongWaySpeed === null) {
      this.awaySec += dt
      if (this.awaySec >= WRONG_WAY_RESET_AFTER_SEC) {
        this.distanceM = 0
        this.counted = false
      }
      return false
    }
    this.awaySec = 0
    // 後退で戻る分（負の速度）は差し引く。0 未満にはしない
    this.distanceM = Math.max(0, this.distanceM + wrongWaySpeed * dt)
    if (!this.counted && this.distanceM >= WRONG_WAY_VIOLATION_MIN_M) {
      this.counted = true
      return true
    }
    return false
  }
}
