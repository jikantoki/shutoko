/**
 * 路面標示・道路設備の判定ルール検証（Muse34）。
 * 使い方: node tools/test-road-markings.ts
 */
import {
  MARKING_LOD_NAME,
  ZEBRA_MIN_WIDTH_M,
  chevronSide,
  chevronSpacingM,
  markingVisibleAtLod,
  reflectorColorForSide,
  roadLodForDistance,
  straightArrowAllowed,
  zebraStripeU,
} from '../apps/client/src/game/world/roadMarkings/markingRules.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// LOD: marking は中距離まで維持、detail は近距離のみ
assert(markingVisibleAtLod(MARKING_LOD_NAME, 0), 'marking は LOD0 で表示')
assert(markingVisibleAtLod(MARKING_LOD_NAME, 1), 'marking は LOD1（中距離）でも表示')
assert(!markingVisibleAtLod(MARKING_LOD_NAME, 2), 'marking は LOD2 で非表示')
assert(markingVisibleAtLod('detail', 0) && !markingVisibleAtLod('detail', 1), 'detail は LOD0 のみ')
// LOD ヒステリシス: 境界付近で点滅しない
assert(roadLodForDistance(920, 900, 1600, 0) === 0, '境界+20mでは LOD0 を維持')
assert(roadLodForDistance(950, 900, 1600, 0) === 1, '境界+50mで LOD1 へ')
assert(roadLodForDistance(880, 900, 1600, 1) === 1, '戻り側も帯の中では LOD1 を維持')
assert(roadLodForDistance(850, 900, 1600, 1) === 0, '帯を抜けたら LOD0 へ')
assert(roadLodForDistance(1620, 900, 1600, 1) === 1, 'far境界でもヒステリシス')
assert(roadLodForDistance(300, 350, 1600, -1) === 0, '低画質350mでも近距離は LOD0')
assert(roadLodForDistance(1000, 350, 1600, -1) === 1, '低画質でも中距離は marking 維持の LOD1')

// ゼブラ: 最小幅と斜線の鏡像
assert(ZEBRA_MIN_WIDTH_M >= 0.6, 'ゼブラ最小幅は切れ端を出さない幅')
assert(zebraStripeU(3, 2) === 1, '右ゴアのUは道路座標/3')
assert(zebraStripeU(-3, -2) === 1, '左ゴアのUは反転して鏡像')
assert(zebraStripeU(6, 2) - zebraStripeU(3, 2) === 1, '斜線密度は横位置によらず一定')

// 反射板の色規則: 左白・右橙
assert(reflectorColorForSide(-1) === 'white', '左側反射板は白')
assert(reflectorColorForSide(1) === 'orange', '右側反射板は橙')

// シェブロン: 曲率で密度を変え、左右を間違えない
assert(chevronSpacingM(0.1) === null, '緩いカーブにはシェブロンを置かない')
assert(chevronSpacingM(0.25) === 28, '中程度のカーブは28m間隔')
assert(chevronSpacingM(0.32) === 14, '急カーブは14m間隔')
assert(chevronSpacingM(0.45) === 7, '特に急なカーブは7m間隔で連続')
assert(chevronSide(0.3).side === 1 && chevronSide(0.3).dir === 'L', '左カーブは右外側に左向き板')
assert(chevronSide(-0.3).side === -1 && chevronSide(-0.3).dir === 'R', '右カーブは左外側に右向き板')

// 交差点直進矢印: 直進可の流出がある場合のみ
assert(straightArrowAllowed([{ angle: 0.1, bannedAlways: false }]), '直進流出があれば矢印を出す')
assert(!straightArrowAllowed([{ angle: 0.1, bannedAlways: true }]), '直進禁止なら矢印を出さない')
assert(!straightArrowAllowed([{ angle: 1.5, bannedAlways: false }]), 'T字路突き当たりでは直進矢印を出さない')
assert(!straightArrowAllowed([]), '流出不明では矢印を出さない')
console.log('all OK')
