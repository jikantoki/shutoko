/**
 * 路面文字の配置判定（純粋関数）。
 *
 * データのある規制だけを描く（架空の交通規制を作らない）:
 * - stopSign（一時停止）→「止まれ」を停止位置の手前に
 * - busLane 1（専用）→「バス専用」、2（優先）→「バス優先」を左端車線に一定間隔で
 * - limitSrc > 0（実規制の最高速度）→ 速度数字を一定間隔で
 * 文字は運転者視点で読めるよう進行方向へ縦長に描く（描画側で伸長）。
 */

export interface RoadTextEdge {
  stopSign: boolean
  busLane: number
  limit: number
  limitSrc: number
  kind: string
  length: number
  tunnel: boolean
}

export interface RoadTextPlacement {
  text: string
  /** エッジ始点からの距離（m、文字の中心） */
  at: number
  /** 車線番号（0 = 進行方向の左端） */
  lane: number
}

export function roadTextPlacements(e: RoadTextEdge): RoadTextPlacement[] {
  const out: RoadTextPlacement[] = []
  if (e.tunnel) return out
  // 一時停止: 停止線の手前。短いエッジでは手前に寄せすぎない
  if (e.stopSign && e.length > 25) {
    out.push({ text: '止まれ', at: e.length - 12, lane: 0 })
  }
  // バス専用・優先: 左端車線に150m間隔（位相はエッジ始点基準で決定的）
  if ((e.busLane === 1 || e.busLane === 2) && e.length > 60) {
    const text = e.busLane === 1 ? 'バス専用' : 'バス優先'
    for (let at = 75; at < e.length - 20; at += 150) out.push({ text, at, lane: 0 })
  }
  // 最高速度数字: 実規制（limitSrc>0）の幹線・高速だけ、400m間隔で疎に。
  // 生活道路に数字を量産しない。バス文字と重なる位置は避ける
  if (
    e.limitSrc > 0 &&
    e.limit >= 30 &&
    e.limit <= 100 &&
    (e.kind === 'motorway' || e.kind === 'trunk' || e.kind === 'primary') &&
    e.length > 200
  ) {
    for (let at = 200; at < e.length - 30; at += 400) {
      if (out.some((p) => Math.abs(p.at - at) < 30)) continue
      out.push({ text: String(e.limit), at, lane: 0 })
    }
  }
  return out
}
