/**
 * 開口レリーフ（K11）とヒーロー車両詳細（K14）の検証（2026-12-26）。
 * 使い方: node tools/test-k11k14-openings-vehicle.ts
 *
 * K11: style15（立体駐車場）/16（大型倉庫）の CPU 判定がシェーダーの
 * 部分集合に収まること、スラブ・柱・内部の暗がり・常夜灯が上限内で
 * 決定的に生成されること、距離フェード（180〜240m）と画質ゲート
 * （高画質以上＝lod2Radius 401m以上）。
 * K14: ヒーロー詳細の距離ゲート（45〜90m・自車常時）、DRL の昼/夜の
 * 明るさ、パネルライン・ガラス粗さの CPU 参照式、三角形予算
 * （coachwork ヒーロー車種2万以下、K14 追加分160以下）。
 * 合成データの数値検証で、実画面の見え方・実機 fps は未確認。
 */
import {
  OPENING_RELIEF_CAPS,
  OPENING_RELIEF_FADE_START,
  OPENING_RELIEF_MAX_DIST,
  facadeReliefQualityOk,
  generateFacadeRelief,
  generateOpeningRelief,
  openingReliefFade,
  openingStyleFor,
  packFacadeSegments,
  parseFacadeSegments,
  type FacadeSegment,
} from '../apps/client/src/game/world/facadeRelief.ts'
import {
  DRL_NEAR_M,
  HERO_DETAIL_FADE_M,
  HERO_DETAIL_FULL_M,
  HERO_TRI_BUDGET,
  K14_ADDED_TRI_CAP,
  drlIntensity,
  glassRoughness,
  heroDetailFactor,
  panelLineDarkening,
} from '../apps/client/src/game/vehicles/vehicleDetailPolicy.ts'
import {
  PANEL_SEAM_MARK,
  buildCarModel,
  type ModelName,
} from '../apps/client/src/game/vehicles/CarFactory.ts'

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps

// ---------- K11: style 判定（シェーダーの部分集合） ----------
check(openingStyleFor({ usage: 11, height: 18, cls: 4, scale: 2 }) === 15,
  'K11 用途11・18m・規模2 は style15')
check(openingStyleFor({ usage: 11, height: 7, cls: 4, scale: 2 }) === 0,
  'K11 高さ8m未満は対象外')
check(openingStyleFor({ usage: 11, height: 40, cls: 4, scale: 3 }) === 0,
  'K11 高さ36m超は対象外')
check(openingStyleFor({ usage: 11, height: 18, cls: 3, scale: 2 }) === 0,
  'K11 住宅分類（マンション寄り）は対象外')
check(openingStyleFor({ usage: 11, height: 18, cls: 4, scale: 0 }) === 0,
  'K11 規模0は対象外')
check(openingStyleFor({ usage: 9, height: 20, cls: 4, scale: 3 }) === 16,
  'K11 用途9・規模3 は style16')
check(openingStyleFor({ usage: 3, height: 15, cls: 4, scale: 3 }) === 16,
  'K11 用途3・規模3 は style16')
check(openingStyleFor({ usage: 3, height: 15, cls: 4, scale: 2 }) === 0,
  'K11 用途3・規模2（地区ハッシュ依存）は付けない')
check(openingStyleFor({ usage: 9, height: 30, cls: 4, scale: 3 }) === 0,
  'K11 高さ28m超の倉庫は対象外')
check(openingStyleFor({ usage: 1, height: 10, cls: 1, scale: 1 }) === 0,
  'K11 住宅は対象外')

// ---------- K11: 合成壁面での生成 ----------
function seg(partial: Partial<FacadeSegment>): FacadeSegment {
  return {
    x1: -30, z1: 0, x2: 30, z2: 0, nx: 0, nz: 1,
    wallTop: 18, height: 18, usage: 11, cls: 4, aerialWall: 0,
    cx: 0, cz: -20, scale: 2, ...partial,
  }
}
const parking = generateOpeningRelief([seg({})])
check(parking.counts.slab > 0 && parking.counts.column > 0 &&
  parking.counts.interior > 0 && parking.counts.glow > 0,
  `K11 駐車場: スラブ${parking.counts.slab}・柱${parking.counts.column}・暗がり${parking.counts.interior}・常夜灯${parking.counts.glow}`)
check(parking.instances.every((i) => i.z >= -0.01 && i.z <= 0.85),
  'K11 部品は壁面から0.85m以内（視差の段差だけ）')
check(parking.instances.filter((i) => i.kind === 'glow')
  .every((i) => i.shape === 'glow' && i.r > 1 && i.b > 1),
  'K11 常夜灯はHDR発光色の glow 形状')
const parking2 = generateOpeningRelief([seg({})])
check(JSON.stringify(parking.instances) === JSON.stringify(parking2.instances),
  'K11 生成は決定的（同じ入力で同じ配置）')

const warehouse = generateOpeningRelief([seg({
  usage: 9, height: 20, wallTop: 20, scale: 3,
})])
check(warehouse.counts.slab >= 3 && warehouse.counts.column > 0 &&
  warehouse.counts.glow > 0,
  `K11 倉庫: スラブ${warehouse.counts.slab}・柱${warehouse.counts.column}・常夜灯${warehouse.counts.glow}`)
check(warehouse.instances.every((i) => i.y + i.sy <= 5.85),
  'K11 倉庫の部材は開口帯（5.85m以下）に収まる')

// 低層・対象外には開口部品を付けず、低層部品も中層開口対象には付けない
check(generateOpeningRelief([seg({ usage: 1, height: 6, wallTop: 6, cls: 1, scale: 0 })])
  .instances.length === 0, 'K11 低層住宅に開口部品なし')
check(generateFacadeRelief([seg({ usage: 3, height: 20, wallTop: 20, scale: 3 })])
  .instances.length === 0, 'K11 中層倉庫に低層部品（庇等）なし')

// 上限: 巨大な壁面を大量に渡してもタイル上限を超えない
const many: FacadeSegment[] = []
for (let i = 0; i < 200; i++) {
  many.push(seg({ cx: i * 100, cz: -20, x1: i * 100 - 30, x2: i * 100 + 30 }))
  many.push(seg({
    cx: i * 100, cz: 80, x1: i * 100 - 30, x2: i * 100 + 30, z1: 100, z2: 100,
    usage: 9, height: 20, wallTop: 20, scale: 3,
  }))
}
const capped = generateOpeningRelief(many)
check(capped.instances.length <= OPENING_RELIEF_CAPS.total &&
  capped.counts.slab <= OPENING_RELIEF_CAPS.slab &&
  capped.counts.column <= OPENING_RELIEF_CAPS.column &&
  capped.counts.interior <= OPENING_RELIEF_CAPS.interior &&
  capped.counts.glow <= OPENING_RELIEF_CAPS.glow,
  `K11 上限内（合計${capped.instances.length}/${OPENING_RELIEF_CAPS.total}）`)

// 距離・画質ゲート
check(OPENING_RELIEF_MAX_DIST === 240 && OPENING_RELIEF_FADE_START === 180,
  'K11 表示距離は240m（180mからフェード）')
check(near(openingReliefFade(100), 1) && near(openingReliefFade(240), 0) &&
  openingReliefFade(210) > 0.4 && openingReliefFade(210) < 0.6,
  'K11 距離フェード 180〜240m')
check(!facadeReliefQualityOk(400, false) && facadeReliefQualityOk(800, false) &&
  !facadeReliefQualityOk(1300, true),
  'K11 画質ゲートは高画質以上のみ（中400m・低画質は出ない）')

// セグメント転送で scale が保たれる
const roundTrip = parseFacadeSegments(packFacadeSegments([seg({ scale: 3 })]))
check(roundTrip[0].scale === 3, 'K11 セグメント pack/parse で規模が保たれる')

// ---------- K14: ゲートと明るさ ----------
check(HERO_DETAIL_FULL_M === 45 && HERO_DETAIL_FADE_M === 90 && DRL_NEAR_M === 90,
  'K14 ヒーロー詳細は45〜90m、DRL は90m以内')
check(heroDetailFactor(true, 10) === 1 && heroDetailFactor(true, 90) === 0 &&
  heroDetailFactor(false, 10) === 0 && heroDetailFactor(true, 500, true) === 1,
  'K14 詳細ゲート（高画質・近距離・自車常時）')
const dayDrl = drlIntensity(0, false)
const nightOnDrl = drlIntensity(1, true)
const nightOffDrl = drlIntensity(1, false)
check(dayDrl > 0.55 && dayDrl < 0.75,
  `K14 DRL 昼は消灯ヘッドライトより明るい（倍率${dayDrl.toFixed(2)}・絶対値約${(dayDrl * 2).toFixed(2)}）`)
check(nightOnDrl < dayDrl * 0.5 && nightOnDrl > 0.15,
  `K14 DRL はヘッドライト点灯時に減光（${nightOnDrl.toFixed(2)}）`)
check(nightOffDrl < dayDrl && nightOffDrl > nightOnDrl,
  'K14 DRL 夜・消灯時は中間の明るさ')
check(near(panelLineDarkening(0), 1) && near(panelLineDarkening(1), 0.45),
  'K14 パネルラインは近距離で0.45倍まで沈む')
check(near(glassRoughness(0), 0.06) && glassRoughness(1) < 0.04,
  `K14 ガラス粗さは近距離で締まる（${glassRoughness(1).toFixed(3)}）`)

// ---------- K14: 三角形予算と形状 ----------
function triCount(g: { index: unknown; attributes: { position: { count: number } } }): number {
  const idx = g.index as { count: number } | null
  return idx ? idx.count / 3 : g.attributes.position.count / 3
}
function totalTri(name: ModelName): { total: number; drl: number; seamVerts: number } {
  const g = buildCarModel(name)
  const total = triCount(g.body) + triCount(g.glass) + triCount(g.rearGlass) +
    triCount(g.heads) + triCount(g.drl) + triCount(g.lights) + triCount(g.fog) +
    triCount(g.wheel) * 4
  const color = g.body.attributes.color
  let seamVerts = 0
  for (let i = 0; i < color.count; i++) {
    const d = Math.hypot(
      color.getX(i) - PANEL_SEAM_MARK.r,
      color.getY(i) - PANEL_SEAM_MARK.g,
      color.getZ(i) - PANEL_SEAM_MARK.b)
    if (d < 0.012) seamVerts++
  }
  return { total, drl: triCount(g.drl), seamVerts }
}
for (const name of ['sedan', 'kei', 'minivan', 'coupe'] as ModelName[]) {
  const { total, drl, seamVerts } = totalTri(name)
  check(total <= HERO_TRI_BUDGET,
    `K14 ヒーロー ${name} は${Math.round(total)}三角形（予算${HERO_TRI_BUDGET}）`)
  check(drl === 24, `K14 ${name} の DRL は2箱24三角形`)
  check(seamVerts > 0, `K14 ${name} にパネルライン印の頂点がある（${seamVerts}）`)
}
for (const name of ['sport-sedan', 'kei-wagon', 'luxury-minivan', 'taxi'] as ModelName[]) {
  const { total, drl } = totalTri(name)
  check(drl === 24 && total <= HERO_TRI_BUDGET + 3000,
    `K14 ${name} は${Math.round(total)}三角形・DRL 24三角形（既存超過分は従来どおり）`)
}
check(K14_ADDED_TRI_CAP === 160, 'K14 追加分の上限は160三角形/台')
const bike = totalTri('bike')
check(bike.drl === 0, 'K14 バイクには DRL を付けない')

console.log(failures === 0 ? '\n全てOK' : `\n${failures}件NG`)
process.exit(failures === 0 ? 0 : 1)
