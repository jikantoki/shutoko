/**
 * 景観設備の配置判定（structureVariant.ts）の検証。
 * 伸縮継手が橋脚周期に同期すること、遮音壁の種類分布、路面補修デカールの
 * 密度、ランドマーク表示半径の単調性を確認する。
 *
 * 使い方: node tools/test-structure-variant.ts
 */
import {
  barrierVariant,
  isExpansionJoint,
  landmarkViewRadius,
  pierForm,
  roadPatchAt,
  structureHash,
} from '../apps/client/src/game/world/structureVariant.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// 決定的であること
assert(structureHash(3, 4, 5) === structureHash(3, 4, 5), 'structureHash は決定的')
assert(structureHash(3, 4, 5) >= 0 && structureHash(3, 4, 5) < 1, 'structureHash は0〜1')

// 伸縮継手: 36m周期の位置だけ、72〜108m間隔
let joints = 0
let last = -Infinity
let minGap = Infinity
let maxGap = 0
for (let s = 0; s <= 36000; s += 36) {
  if (!isExpansionJoint(42, s)) continue
  joints++
  if (last > -Infinity) {
    minGap = Math.min(minGap, s - last)
    maxGap = Math.max(maxGap, s - last)
  }
  last = s
}
assert(joints > 300 && joints < 520, `伸縮継手の数 ${joints}（36kmで72〜108m間隔）`)
assert(minGap >= 72 && maxGap <= 108, `伸縮継手の間隔 ${minGap}〜${maxGap}m`)
assert(!isExpansionJoint(42, 50), '36m周期でない位置には置かない')

// 遮音壁の種類分布（透光が主、金属と透明板が混ざる）
const counts = [0, 0, 0]
for (let block = 0; block < 3000; block++) counts[barrierVariant(7, 1, block)]++
assert(counts[0] > counts[1] && counts[0] > counts[2], `遮音壁の分布 ${counts.join('/')}`)
assert(counts[1] > 300 && counts[2] > 300, '金属・透明板も十分混ざる')

// 橋脚形式: 狭いデッキは2柱式にしない
assert(pierForm(1, 360, 8, 3.5) === 0, '狭いデッキは単柱')
let twin = 0
for (let s = 0; s < 36000; s += 36) if (pierForm(9, s, 14, 3.5) === 1) twin++
assert(twin > 100 && twin < 900, `広いデッキの2柱式 ${twin}/1000`)

// 路面補修デカール密度（37m周期で間引き）
let patches = 0
for (let s = 0; s < 37000; s += 37) if (roadPatchAt(5, s, true)) patches++
assert(patches > 250 && patches < 650, `補修デカール ${patches}/1000（首都高）`)

// ランドマーク表示半径
assert(landmarkViewRadius(3000, 30, false) === 3000, '低い建物は従来半径')
assert(landmarkViewRadius(3000, 634, true) > landmarkViewRadius(3000, 333, true), '高いほど遠くまで')
assert(landmarkViewRadius(3000, 634, true) <= 12000, '伸ばしすぎない')

console.log('全て合格')
