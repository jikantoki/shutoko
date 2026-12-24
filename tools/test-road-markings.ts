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
  ROAD_STUD_STEP_M,
  busLaneBands,
  guideMarkingBrightness,
  reflectorColorForSide,
  roadLodForDistance,
  roadStudPositions,
  signalSignGlow,
  straightArrowAllowed,
  vmsMessageForHash,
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
// 路面反射鋲: 左外側・車線境界は白、右外側は橙。幅外へ出さない
const studs = roadStudPositions([-3.5, 0, 3.5], 3.5, 12)
assert(studs.length === 4, '3車線では反射鋲を4列置く')
assert(studs[0].lat === -5.25 && studs[0].color === 'white', '左外側線の鋲は白')
assert(studs[1].lat === -1.75 && studs[2].lat === 1.75, '車線境界の鋲は境界線上')
assert(studs[3].lat === 5.25 && studs[3].color === 'orange', '右外側線の鋲は橙')
assert(roadStudPositions([0], 3.5, 3).length === 0, '幅に収まらない鋲は置かない')
assert(ROAD_STUD_STEP_M >= 12 && ROAD_STUD_STEP_M <= 20, '反射鋲は過密でない間隔')
assert(guideMarkingBrightness(0) < guideMarkingBrightness(1), '路面標示は夜に少し浮く')
assert(signalSignGlow(0) === 0.12 && signalSignGlow(1) > 0.4, '交差点名板は夜に発光が増える')
// バスレーン: 左端車線だけ。対面通行は両方向、片側1車線は塗らない
const busTwoWay = busLaneBands(14, 4, false, 1)
assert(busTwoWay.length === 2 && busTwoWay[0].lat0 === -6.5 && busTwoWay[1].lat1 === 6.5, '対面通行のバス専用帯は両方向の左端車線')
assert(busLaneBands(10, 3, true, 2).length === 1, '一方通行のバス優先帯は左端車線だけ')
assert(busLaneBands(7, 2, false, 1).length === 0, '片側1車線ではカラー舗装しない')
assert(busLaneBands(14, 4, false, 0).length === 0, 'バスレーンでない道路は塗らない')
assert(vmsMessageForHash(0.1) === '安全運転' && vmsMessageForHash(0.6) === '車間距離' && vmsMessageForHash(0.9) === '前方注意', '電光掲示板は一般的な注意喚起だけ')
console.log('all OK')
