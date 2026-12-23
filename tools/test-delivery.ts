/**
 * 配達・タクシー依頼の距離上限と生成の分割実行の検証。
 * 2026-12-24、一都三県化後に集荷→配送先33.8kmの案件が出て、
 * 依頼が出る瞬間のフレーム落ちも再発したため、
 * 経路20km上限・候補の空間格子化・常駐変化での作り直しを固定する。
 *
 * 使い方: node tools/test-delivery.ts
 */
import { readFileSync } from 'node:fs'
import {
  DELIVERY_CANDIDATE_CELL_M,
  DELIVERY_MAX_ROUTE_M,
  DELIVERY_MAX_STRAIGHT_M,
  deliveryCandidateCellKey,
  deliveryTargetDistance,
  isDeliveryRouteLength,
} from '../apps/client/src/game/deliveryOffer.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// 距離上限: 経路20kmまで。33.8km案件は出ない
assert(DELIVERY_MAX_ROUTE_M === 20000, `経路上限は20km（${DELIVERY_MAX_ROUTE_M}）`)
assert(DELIVERY_MAX_STRAIGHT_M === DELIVERY_MAX_ROUTE_M, '直線の候補範囲も20kmまで')
assert(isDeliveryRouteLength(20000), '経路ちょうど20kmは可')
assert(!isDeliveryRouteLength(20001), '経路20km超は不可')
assert(!isDeliveryRouteLength(33800), '経路33.8kmは不可')
assert(!isDeliveryRouteLength(999), '経路1km未満は不可')
assert(isDeliveryRouteLength(1000), '経路1kmは可')

// 目標距離は範囲内に収まる
assert(deliveryTargetDistance(700, 20000, 0) === 700, '目標距離の下限')
assert(deliveryTargetDistance(700, 20000, 0.999999) <= 20000, '目標距離の上限')
assert(deliveryTargetDistance(400, 3000, 0.5) === 1700, '集荷の目標距離は範囲内')

// 空間格子: 同じセルは同じキー、隣のセルは違うキー
assert(DELIVERY_CANDIDATE_CELL_M === 2000, '候補セルは2km')
assert(deliveryCandidateCellKey(0, 0) === deliveryCandidateCellKey(1999, 1999), '同じセルは同じキー')
assert(deliveryCandidateCellKey(0, 0) !== deliveryCandidateCellKey(2000, 0), '隣のセルは違うキー')
assert(deliveryCandidateCellKey(-1, -1) !== deliveryCandidateCellKey(0, 0), '負座標のセルも分かれる')

// Game.ts の配線: 直線・経路の両方で絞り、候補は常駐変化で作り直し、
// 試行の合間に yield し、生成予算は最大2ms・開始は10秒前
const game = read('apps/client/src/game/Game.ts')
assert(game.includes('randomDeliveryPoint(pickup.x, pickup.z, 700, DELIVERY_MAX_STRAIGHT_M)'), '配送先候補は直線20kmまで')
assert(game.includes('if (!isDeliveryRouteLength(routeM)) continue'), '経路20km超は提示しない')
assert(game.includes('deliveryCandidateSourceLength === edges.length'), '常駐エッジが変わったら候補格子を作り直す')
assert(game.includes('deliveryCandidateCellKey(e.cx, e.cz)'), '候補は空間格子に入れる')
assert(game.includes('if (i > 0) yield'), '生成試行の合間に yield する')
assert(game.includes('this.frameBudget(2, 1.5, 1)'), '依頼生成の1フレーム予算は最大2ms')
assert(game.includes('this.time >= this.nextDeliveryOfferAt - 10'), '生成は予定時刻の10秒前から始める')
assert(!game.includes('randomDeliveryPoint(pickup.x, pickup.z, 700, Infinity)'), '無制限の配送先候補は残っていない')

// サーバー側でも新規依頼は経路20kmまで（既存の受注中案件には影響しない）
const php = read('apps/account/src/EconomyTrait.php')
assert(php.includes('private const JOB_ROUTE_MAX_M = 20000;'), 'サーバーの新規依頼上限も20km')

console.log('全て合格')
