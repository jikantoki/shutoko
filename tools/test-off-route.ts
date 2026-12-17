/**
 * 道を間違えた（経路から外れた）判定のテスト。
 * 自動運転中は元の経路へ直線で戻ろうとする前にリルートできるよう、
 * 手動ナビ案内より早めに判定することを確認する。
 * 使い方: node tools/test-off-route.ts
 */
import { offRouteNeedSeconds, type OffRouteInput } from '../apps/client/src/game/offRoute.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const base: OffRouteInput = {
  offDist: 0,
  onRouteEdge: true,
  wrongWay: false,
  speed: 10,
  autopilot: false,
}
const need = (patch: Partial<OffRouteInput>) => offRouteNeedSeconds({ ...base, ...patch })

// 経路上では引き直さない
check('経路上（手動）は引き直さない', need({}) === null)
check('経路上（自動運転）は引き直さない', need({ autopilot: true }) === null)
check('車線変更程度の横ずれでは引き直さない', need({ autopilot: true, offDist: 6 }) === null)
check('交差点を曲がる途中の横ずれでは引き直さない', need({ autopilot: true, onRouteEdge: false, offDist: 7 }) === null)

// 大きく外れた
check('35m超（手動）は1.5秒で引き直す', need({ offDist: 40 }) === 1.5)
check('35m超（自動運転）は0.8秒で引き直す', need({ autopilot: true, offDist: 40 }) === 0.8)
check('投影できない（Infinity）も大きく外れた扱い', need({ autopilot: true, offDist: Infinity }) === 0.8)

// 逆向き走行
check('逆向き（手動）は2.5秒で引き直す', need({ wrongWay: true }) === 2.5)
check('逆向き（自動運転）は1.0秒で引き直す', need({ autopilot: true, wrongWay: true }) === 1.0)

// 平行路・曲がり損ね（経路の区間でない道路）
check('曲がり損ね横ずれ10m（手動）はまだ引き直さない', need({ onRouteEdge: false, offDist: 10 }) === null)
check('曲がり損ね横ずれ10m（自動運転）は0.8秒で引き直す', need({ autopilot: true, onRouteEdge: false, offDist: 10 }) === 0.8)
check('平行路横ずれ20m（手動）は2.5秒で引き直す', need({ onRouteEdge: false, offDist: 20 }) === 2.5)
check('経路の区間上なら横ずれ20mでも平行路扱いしない', need({ autopilot: true, offDist: 20 }) === null)
check('低速・停車中の横ずれでは引き直さない', need({ autopilot: true, onRouteEdge: false, offDist: 20, speed: 2 }) === null)
check('後退中も速度の大きさで見る', need({ autopilot: true, onRouteEdge: false, offDist: 20, speed: -5 }) === 0.8)

// 複数条件では一番短い秒数
check('大きく外れて逆向き（手動）は1.5秒', need({ offDist: 40, wrongWay: true }) === 1.5)
check('大きく外れて逆向き（自動運転）は0.8秒', need({ autopilot: true, offDist: 40, wrongWay: true }) === 0.8)

if (fail > 0) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
