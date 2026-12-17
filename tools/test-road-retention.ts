/**
 * 道路タイル保持・破棄・farSurface 判定（roadRetention.ts）の検証
 * （Android OOM 対策・Issue #1 項目4）。
 * 低画質だけ保持マージン+300m・破棄上限16・farSurface なしになり、
 * 中画質以上は従来どおり（+1,500m・4個・farSurface あり）であること、
 * カスタムで lite のまま表示半径を大きくしたら farSurface が戻ることを確認する。
 *
 * 使い方: node tools/test-road-retention.ts
 */
import {
  estimatedKeptTiles,
  farSurfaceNeeded,
  roadDisposeBudget,
  roadKeepMarginM,
} from '../apps/client/src/game/world/roadRetention.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const TILE = 1000
const FAR_R = 1600

// 保持マージンと破棄上限: 低画質だけ縮める／上げる
assert(roadKeepMarginM(true) === 300, '低画質の保持マージンは+300m')
assert(roadKeepMarginM(false) === 1500, '中画質以上の保持マージンは従来どおり+1,500m')
assert(roadDisposeBudget(true) === 16, '低画質の破棄上限は1回16タイル')
assert(roadDisposeBudget(false) === 4, '中画質以上の破棄上限は従来どおり4タイル')

// 保持タイル数の目安: 低画質（表示半径600m）で約25→約9
const keptLowBefore = estimatedKeptTiles(600, TILE, false)
const keptLowAfter = estimatedKeptTiles(600, TILE, true)
assert(keptLowBefore > 23 && keptLowBefore < 27, `従来の保持は約25タイル（実測換算 ${keptLowBefore.toFixed(1)}）`)
assert(keptLowAfter > 7.5 && keptLowAfter < 9.5, `低画質の保持は約9タイル（実測換算 ${keptLowAfter.toFixed(1)}）`)

// farSurface: 低画質プリセット（半径600m）では LOD2 に到達しないので作らない
assert(farSurfaceNeeded(true, 600, TILE, FAR_R) === false, '低画質（半径600m）では farSurface を作らない')
// 中画質以上は半径によらず従来どおり作る
assert(farSurfaceNeeded(false, 600, TILE, FAR_R) === true, '中画質以上は farSurface を作る')
assert(farSurfaceNeeded(false, 1500, TILE, FAR_R) === true, '中画質（半径1500m）も farSurface を作る')
assert(farSurfaceNeeded(false, 3200, TILE, FAR_R) === true, '最高画質（半径3200m）も farSurface を作る')
// カスタムで lite のまま表示半径を大きくしたら LOD2 に到達するので作る
assert(farSurfaceNeeded(true, 1500, TILE, FAR_R) === true, 'lite＋半径1500m（カスタム）では farSurface を作る')
// 境界: 半径+710 が FAR_R と等しい所までは到達しない
assert(farSurfaceNeeded(true, FAR_R - TILE * 0.71, TILE, FAR_R) === false, '境界ちょうどでは作らない')
assert(farSurfaceNeeded(true, FAR_R - TILE * 0.71 + 1, TILE, FAR_R) === true, '境界を1m超えたら作る')

console.log('全て合格')
