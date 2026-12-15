/**
 * プレイ画面が出たあとの「ローディング最終処理」の完了判定。
 *
 * 初回描画のあとも、店・施設・看板などの遅延読み込み（合計約23MBのJSON解析と
 * ジオメトリ化）と、周囲タイルの生成（道路・地形・建物・小物・看板アトラス等）が
 * 数秒〜10秒ほど続き、その間フレームが重くなる。ここでは
 * 「明示的な残作業が0」かつ「突出して重いフレームが1.5秒続けて出ていない」ことを
 * 完了条件にする。後者は、新しく追加された部品のシェーダーコンパイルや
 * テクスチャ転送が描画側でまだ走っている場合を拾うため。
 *
 * ただし周囲の読み込みは移動に伴って永遠に続くものなので、これは
 * 「開始地点まわりの初期分が落ち着いた」判定であり、移動先の生成までは含まない。
 * データ取得の失敗で残作業が0にならない場合に備え、60秒で打ち切る
 * （失敗したタイルは通常のストリーミング側で再試行され続ける）。
 */

/** 最終処理の上限。これを超えたら残作業があってもダイアログを消す */
export const FINAL_LOADING_TIMEOUT_MS = 60_000
/** 残作業0のまま、この時間だけ重いフレームが出なければ完了 */
export const FINAL_LOADING_STABLE_MS = 1_500
/** フレーム間隔がこれを超え、かつ直近平均の2.2倍も超えたら「まだ重い」とみなす。
 *  絶対値だけで判定すると、常時15fps程度の端末では読み込みが終わっても
 *  安定と判定できずダイアログが残り続けるため、相対判定と組み合わせる */
export const FINAL_LOADING_STABLE_FRAME_MAX_MS = 50

export class FinalLoadingTracker {
  private stableSince: number | null = null
  private startedAt: number
  /** フレーム間隔の指数平均（突出した重さの相対判定用） */
  private frameEmaMs = 0
  done = false
  timedOut = false

  constructor(startedAt: number) {
    this.startedAt = startedAt
  }

  /** 完了までの安定区間の進み具合（0〜1）。残作業がある間は0 */
  stableRatio(now: number): number {
    if (this.done) return 1
    if (this.stableSince === null) return 0
    return Math.min(1, (now - this.stableSince) / FINAL_LOADING_STABLE_MS)
  }

  /**
   * 毎フレーム呼ぶ。workRemaining は遅延読み込みの未完了件数と
   * 周囲タイルの未生成・未取得件数の合計。完了したら true を返す。
   */
  update(now: number, frameMs: number, workRemaining: number): boolean {
    if (this.done) return true
    if (now - this.startedAt >= FINAL_LOADING_TIMEOUT_MS) {
      this.done = true
      this.timedOut = true
      return true
    }
    this.frameEmaMs = this.frameEmaMs === 0 ? frameMs : this.frameEmaMs + (frameMs - this.frameEmaMs) * 0.05
    const heavy =
      frameMs > FINAL_LOADING_STABLE_FRAME_MAX_MS && frameMs > this.frameEmaMs * 2.2
    if (workRemaining > 0 || heavy) {
      this.stableSince = null
      return false
    }
    if (this.stableSince === null) this.stableSince = now
    if (now - this.stableSince >= FINAL_LOADING_STABLE_MS) {
      this.done = true
      return true
    }
    return false
  }
}
