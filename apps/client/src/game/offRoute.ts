/**
 * 経路から外れた（道を間違えた）判定。手動ナビ案内と自動運転で共通に使う。
 *
 * 横ずれだけでは足りないため3通りで見る:
 * - 大きく外れた（35m超・投影できる経路区間が無い場合も含む）
 * - 経路と逆向きに走っている（Uターン・逆走。横ずれは小さいまま）
 * - 平行路・曲がり損ねた先の道路を走っている（経路の区間でない道路にいる）
 *
 * 自動運転中は手動案内より早めに判定する。元の経路上の点を狙う純追跡の
 * まま長く走ると、間違えた道から本来の道へ直線で戻ろうとする奇妙な
 * 挙動になるため、道を間違えたと分かったら現在位置から経路を引き直す
 * （引き直し自体は Game 側。ここは「何秒続いたら引き直すか」だけを決める）。
 *
 * 描画に依存しない純粋な判定なので、Node でそのまま検証できる。
 */

export interface OffRouteInput {
  /** 経路からの横ずれ（m。投影できる場所が無ければ Infinity） */
  offDist: number
  /** 今いる道路が経路の区間（前後含む）かどうか */
  onRouteEdge: boolean
  /** 経路と逆向きに走っているか */
  wrongWay: boolean
  /** 前進速度（m/s、後退は負） */
  speed: number
  /** 自動運転中か（早めに判定する） */
  autopilot: boolean
}

/**
 * 経路から外れているとみなす条件に当てはまれば、その状態が何秒続いたら
 * 経路を引き直すかを返す。当てはまらなければ null。
 * 複数の条件に当てはまる場合は一番短い秒数を使う。
 */
export function offRouteNeedSeconds(input: OffRouteInput): number | null {
  const { offDist, onRouteEdge, wrongWay, speed, autopilot } = input
  let need: number | null = null
  const consider = (sec: number) => {
    if (need === null || sec < need) need = sec
  }
  // 大きく外れた。自動運転中は直線で戻ろうとする前に引き直す
  if (offDist > 35) consider(autopilot ? 0.8 : 1.5)
  // 逆向き走行。自動運転のUターン中は低速で、逆向き判定自体が
  // 速度3m/s超でしか立たないため、短めでも誤判定しにくい
  if (wrongWay) consider(autopilot ? 1.0 : 2.5)
  // 平行路・曲がり損ね。走っているときだけ見る（広い交差点をゆっくり
  // 横切る間や停車中の横ずれで誤って引き直さないため）。
  // 自動運転中は横ずれ8m超で見る: 曲がり損ねて直進すると、経路が
  // 曲がった先との距離はすぐに8mを超える。交差点を曲がる途中は
  // 経路への投影距離が小さいままなので、通常は引っ掛からない
  if (!onRouteEdge && Math.abs(speed) > 2.5 && offDist > (autopilot ? 8 : 14)) {
    consider(autopilot ? 0.8 : 2.5)
  }
  return need
}
