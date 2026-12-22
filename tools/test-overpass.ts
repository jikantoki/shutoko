/**
 * 一般道オーバーパス（陸橋）の、設置判定・寸法・配置のテスト。
 * 使い方: node tools/test-overpass.ts
 */
import {
  OVERPASS_BARRIER_POST_STEP,
  OVERPASS_BARRIER_TOP,
  OVERPASS_CENTER_LINE,
  OVERPASS_LINE_LAT,
  OVERPASS_LINE_W,
  OVERPASS_MEDIAN_H,
  OVERPASS_MEDIAN_HALF,
  OVERPASS_POLE_H,
  OVERPASS_POLE_R,
  OVERPASS_POLE_STEP,
  overpassCenterLineOrange,
  overpassEligible,
  overpassMedian,
  overpassPositions,
} from '../apps/client/src/game/world/overpass.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const edge = (over: Partial<Parameters<typeof overpassEligible>[0]> = {}) => ({
  kind: 'trunk', bridge: true, tunnel: false, link: false, oneway: false, lanes: 2, ...over,
})

// 対象は幹線の橋区間だけ
check('国道の陸橋は付ける', overpassEligible(edge()))
check('主要都道の陸橋は付ける', overpassEligible(edge({ kind: 'primary' })))
check('都道の陸橋は付ける', overpassEligible(edge({ kind: 'secondary' })))
check('区道クラスの橋には付けない', !overpassEligible(edge({ kind: 'tertiary' })))
check('生活道路の橋には付けない', !overpassEligible(edge({ kind: 'residential' })))
check('高速道路は対象外（遮音壁は既存仕様）', !overpassEligible(edge({ kind: 'motorway', oneway: true })))
check('橋でない一般道には付けない', !overpassEligible(edge({ bridge: false })))
check('トンネルには付けない', !overpassEligible(edge({ tunnel: true })))
check('ランプには付けない', !overpassEligible(edge({ link: true })))

// 中央分離帯とオレンジの中央線は対面通行の橋だけ
check('対面2車線は分離帯あり', overpassMedian(edge()))
check('対面4車線は分離帯あり', overpassMedian(edge({ lanes: 4 })))
check('上下線分離（一方通行）は分離帯なし', !overpassMedian(edge({ oneway: true, lanes: 2 })))
check('1車線の橋は分離帯なし', !overpassMedian(edge({ lanes: 1 })))
check('橋でない対面道路は分離帯なし', !overpassMedian(edge({ bridge: false })))
check('対面の陸橋は中央線がオレンジ', overpassCenterLineOrange(edge()))
check('一方通行の陸橋は中央線オレンジにしない', !overpassCenterLineOrange(edge({ oneway: true })))
check('通常の一般道は中央線オレンジにしない', !overpassCenterLineOrange(edge({ bridge: false })))

// 寸法は実写リファレンスどおり
check('防音壁の上端は路面から2.3m級', OVERPASS_BARRIER_TOP >= 2.1 && OVERPASS_BARRIER_TOP <= 2.5)
check('分離帯コンクリートは10cm程度', OVERPASS_MEDIAN_H >= 0.08 && OVERPASS_MEDIAN_H <= 0.15)
check('分離帯の幅は0.5m級', OVERPASS_MEDIAN_HALF * 2 >= 0.4 && OVERPASS_MEDIAN_HALF * 2 <= 0.7)
check('ラバーポールは0.8m級の細い柱', OVERPASS_POLE_H >= 0.7 && OVERPASS_POLE_H <= 0.9 && OVERPASS_POLE_R <= 0.06)
check('支柱・ポールは等間隔（4m）', OVERPASS_BARRIER_POST_STEP === 4 && OVERPASS_POLE_STEP === 4)
check('中央線はオレンジ色', OVERPASS_CENTER_LINE === '#e8862a')
check('オレンジ線は分離帯の脇に見える', OVERPASS_LINE_LAT - OVERPASS_LINE_W / 2 >= OVERPASS_MEDIAN_HALF)

// 配置はエッジ座標で揃え、端に近すぎる所には立てない
const poles = overpassPositions(0, 100, OVERPASS_POLE_STEP)
check('ポールは4mおき', poles.length === 24 && poles[0] === 4 && poles[poles.length - 1] === 96)
check('区間の途中からでも座標が揃う', overpassPositions(10, 50, 4).every((s) => s % 4 === 0))
check('端から1m未満には立てない', overpassPositions(3.5, 12.5, 4).join() === '8')
check('短い区間では立てない', overpassPositions(0, 4.5, 4).length === 0)

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
