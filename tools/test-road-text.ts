/**
 * 路面文字の配置判定検証（Muse34）。使い方: node tools/test-road-text.ts
 */
import { roadTextPlacements } from '../apps/client/src/game/world/roadMarkings/roadText.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const base = { stopSign: false, busLane: 0, limit: 40, limitSrc: 0, kind: 'primary', length: 500, tunnel: false }

assert(roadTextPlacements(base).length === 0, '規制データが無ければ路面文字を捏造しない')
const stop = roadTextPlacements({ ...base, stopSign: true, length: 100 })
assert(stop.length === 1 && stop[0].text === '止まれ' && stop[0].at === 88, '一時停止は停止位置手前に「止まれ」')
assert(roadTextPlacements({ ...base, stopSign: true, length: 20 }).length === 0, '短いエッジには置かない')
const bus = roadTextPlacements({ ...base, busLane: 1, length: 500 })
assert(bus.length === 3 && bus.every((p) => p.text === 'バス専用' && p.lane === 0), 'バス専用は左端車線に150m間隔')
assert(roadTextPlacements({ ...base, busLane: 2, length: 200 })[0].text === 'バス優先', 'バス優先の表記')
const speed = roadTextPlacements({ ...base, limit: 50, limitSrc: 1, length: 1000 })
assert(speed.length === 2 && speed.every((p) => p.text === '50'), '実規制の最高速度数字を400m間隔')
assert(roadTextPlacements({ ...base, limit: 50, limitSrc: 0, length: 1000 }).length === 0, '推定速度では数字を描かない')
assert(roadTextPlacements({ ...base, limit: 30, limitSrc: 1, kind: 'residential', length: 1000 }).length === 0, '生活道路には速度数字を量産しない')
assert(roadTextPlacements({ ...base, stopSign: true, busLane: 1, tunnel: true }).length === 0, 'トンネル内には置かない')
console.log('all OK')
