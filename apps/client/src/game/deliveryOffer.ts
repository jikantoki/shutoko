/**
 * 配達・タクシー依頼の生成条件（距離上限と候補の空間格子）。
 *
 * 2026-12-24、一都三県化後に集荷→配送先が30km超の案件が出て、
 * 経路探索も重くなっていたため、配送先は集荷から経路20kmまでにした。
 * 候補は常駐エッジ全体から一様に拾うと、集荷（現在地から400m〜3km）の
 * 当たり率がエリア拡大で極端に下がり、失敗した試行を何度も繰り返して
 * 依頼が出る前後にフレームを圧迫する。そこで候補を2km格子へ入れ、
 * 狙った距離・方位のセルからだけ拾う（Game.ts が格子を分割構築する）。
 */

/** 集荷→配送先の経路距離の上限（m）。配達・タクシー共通 */
export const DELIVERY_MAX_ROUTE_M = 20000
/** 集荷→配送先の経路距離の下限（m）。近すぎる依頼は出さない */
export const DELIVERY_MIN_ROUTE_M = 1000
/** 配送先候補を探す直線距離の上限（m）。経路は直線より短くならないため上限と同じでよい */
export const DELIVERY_MAX_STRAIGHT_M = DELIVERY_MAX_ROUTE_M
/** 候補格子のセル一辺（m） */
export const DELIVERY_CANDIDATE_CELL_M = 2000

/** 経路距離が依頼として提示できる範囲か */
export function isDeliveryRouteLength(routeM: number): boolean {
  return Number.isFinite(routeM) && routeM >= DELIVERY_MIN_ROUTE_M && routeM <= DELIVERY_MAX_ROUTE_M
}

/** 候補格子のキー（座標→セル番号を1つの数に詰める） */
export function deliveryCandidateCellKey(x: number, z: number): number {
  const cx = Math.floor(x / DELIVERY_CANDIDATE_CELL_M) + 32768
  const cz = Math.floor(z / DELIVERY_CANDIDATE_CELL_M) + 32768
  return cx * 65536 + cz
}

/**
 * 候補を探す目標距離（m）。minDist〜maxDist の間で、近い案件も遠い案件も
 * 出るよう一様に選ぶ（rand は 0以上1未満）。
 */
export function deliveryTargetDistance(minDist: number, maxDist: number, rand: number): number {
  const r = Math.min(0.999999, Math.max(0, rand))
  return minDist + (maxDist - minDist) * r
}
