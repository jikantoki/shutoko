/**
 * G7（電線の本数・たるみ・引き込み線・金物）の純粋判定テスト。
 * 使い方: node tools/test-utility-wires.ts
 */
import {
  BASE_WIRE_COUNT,
  DETAIL_DENSITY_FLOOR,
  DROP_MAX_DIST,
  DROP_MIN_DIST,
  DROP_RATE,
  INSULATOR_POINTS,
  MAX_BASE_WIRES_PER_TILE,
  MAX_DETAIL_WIRES_PER_TILE,
  MAX_DROPS_PER_SHOP_TILE,
  MAX_POLE_HW_PER_TILE,
  SAG_MAX,
  SAG_MIN,
  WIRE_CLEARANCE_M,
  WIRE_DETAIL_VIEW_DIST,
  WIRE_VIEW_DIST,
  attachmentsFor,
  cappedCount,
  clampSagForClearance,
  detailThreshold,
  expresswayClearanceOk,
  hasUtilityPoles,
  isArterial,
  pointSegmentDist,
  poleScaleFor,
  sagFor,
  segmentIntersectT,
  serviceDropWanted,
  transformerVariantFor,
  wireCountFor,
  wireDetailEnabled,
  type WireRoadKind,
} from '../apps/client/src/game/world/utilityWires.ts'

let fail = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) fail++
}

// 決定的な疑似乱数（テスト自体も再現可能に）
const seeds = Array.from({ length: 2000 }, (_, i) => {
  let h = Math.imul(i + 1, 2654435761)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
})

// ---- 道路種別ごとの電線本数 ----
{
  const range = (kind: WireRoadKind) => {
    const counts = seeds.map((s) => wireCountFor(kind, s))
    return [Math.min(...counts), Math.max(...counts)] as const
  }
  check('trunk は6〜7本', range('trunk').join('-') === '6-7', range('trunk').join('-'))
  check('primary は6〜7本', range('primary').join('-') === '6-7', range('primary').join('-'))
  check('secondary は5〜7本', range('secondary').join('-') === '5-7', range('secondary').join('-'))
  check('tertiary は4〜5本', range('tertiary').join('-') === '4-5', range('tertiary').join('-'))
  check('residential は3〜5本', range('residential').join('-') === '3-5', range('residential').join('-'))
  check('motorway / service は電柱なし', wireCountFor('motorway', 0.5) === 0
    && wireCountFor('service', 0.5) === 0
    && !hasUtilityPoles('motorway') && !hasUtilityPoles('service')
    && hasUtilityPoles('primary') && hasUtilityPoles('residential'))
  check('幹線判定', isArterial('trunk') && isArterial('primary') && isArterial('secondary')
    && !isArterial('tertiary') && !isArterial('residential'))
  // 平均本数も格の順に並ぶ
  const avg = (kind: WireRoadKind) => seeds.reduce((a, s) => a + wireCountFor(kind, s), 0) / seeds.length
  check('平均本数は幹線 > 生活道路', avg('primary') > avg('secondary')
    && avg('secondary') > avg('tertiary') && avg('tertiary') > avg('residential'),
    [avg('primary'), avg('secondary'), avg('tertiary'), avg('residential')].map((v) => v.toFixed(2)).join(' > '))
  // 決定的（同じ seed は同じ本数）
  check('本数は決定的', seeds.every((s) => wireCountFor('secondary', s) === wireCountFor('secondary', s)))
}

// ---- 取り付け位置 ----
{
  for (const n of [3, 4, 5, 6, 7]) {
    const at = attachmentsFor(n)
    check(`${n}本の取り付け位置が${n}個`, at.length === n)
    // 左右対称（x を反転した点が必ずある）
    check(`${n}本は左右対称`, at.every(([x, y]) => at.some(([x2, y2]) => x2 === -x && y2 === y)))
    // 高さは腕木の範囲（8.55〜9.9m）、横ずれは腕木の半幅以内
    check(`${n}本は腕木の範囲内`, at.every(([x, y]) => Math.abs(x) <= 0.85 && y >= 8.55 && y <= 9.9))
  }
  check('0本は空', attachmentsFor(0).length === 0)
  // 5本は従来配置そのまま
  check('5本は従来配置', JSON.stringify(attachmentsFor(5))
    === JSON.stringify([[-0.85, 9.9], [0.85, 9.9], [0, 9.25], [-0.65, 8.55], [0.65, 8.55]]))
  // 碍子は全取り付け位置を覆う
  const all = new Set([3, 4, 5, 6, 7].flatMap((n) => attachmentsFor(n).map(([x, y]) => `${x},${y}`)))
  check('碍子が全取り付け位置にある', [...all].every((k) =>
    INSULATOR_POINTS.some(([x, y]) => `${x},${y}` === k)), `${INSULATOR_POINTS.length}個`)
  check('基本分は5本まで', BASE_WIRE_COUNT === 5)
}

// ---- たるみ ----
{
  const sags = seeds.flatMap((s) => [20, 38, 60, 90].map((span) => sagFor(span, s)))
  check('たるみは上下限の内側', Math.min(...sags) >= SAG_MIN && Math.max(...sags) <= SAG_MAX,
    `${Math.min(...sags).toFixed(2)}〜${Math.max(...sags).toFixed(2)}m`)
  check('区間が長いほどたるむ', sagFor(90, 0.5) > sagFor(38, 0.5) && sagFor(38, 0.5) > sagFor(10, 0.5))
  check('たるみにばらつきがある', sagFor(38, 0) < sagFor(38, 1))
  check('引き込み線は張り気味', sagFor(20, 0.5, true) < sagFor(20, 0.5))
  check('たるみは決定的', sagFor(38, 0.37) === sagFor(38, 0.37))
  // 路面クリアランス: 中央の地面が高い所ではたるみが抑えられ、最低点が保たれる
  const clamped = clampSagForClearance(0.85, 9, 9, 3.0)
  check('クリアランスでたるみを抑える', 9 - clamped >= 3.0 + WIRE_CLEARANCE_M - 1e-9, `${clamped.toFixed(2)}m`)
  check('余裕があればたるみそのまま', clampSagForClearance(0.4, 10, 10, 0) === 0.4)
  check('両端が低くても負にならない', clampSagForClearance(0.85, 5, 5, 4.9) >= 0.04)
}

// ---- 画質・距離ゲート ----
{
  // quality.ts の propDensity: 低0.05 / 中0.35 / 高0.7 / 最高1
  check('低画質では詳細分なし', !wireDetailEnabled(0.05))
  check('中画質以上で詳細分あり', wireDetailEnabled(0.35) && wireDetailEnabled(0.7) && wireDetailEnabled(1))
  check('詳細しきい値は低画質密度より上', detailThreshold(0) > 0.05
    && detailThreshold(0) === DETAIL_DENSITY_FLOOR)
  check('詳細しきい値は電柱より小さくならない', detailThreshold(0.5) === 0.5
    && detailThreshold(0.1) === DETAIL_DENSITY_FLOOR)
  // 中画質では電柱が出る区間（しきい値<0.35）で詳細分も出る
  check('中画質で電柱と一緒に詳細分が出る', detailThreshold(0.3) < 0.35)
  check('詳細分は近距離だけ', WIRE_DETAIL_VIEW_DIST < WIRE_VIEW_DIST
    && WIRE_DETAIL_VIEW_DIST <= 500 && WIRE_VIEW_DIST === 750,
    `詳細${WIRE_DETAIL_VIEW_DIST}m / 基本${WIRE_VIEW_DIST}m`)
}

// ---- 上限（キャップ） ----
{
  check('上限で切り取る', cappedCount(99999, MAX_BASE_WIRES_PER_TILE) === MAX_BASE_WIRES_PER_TILE
    && cappedCount(10, MAX_BASE_WIRES_PER_TILE) === 10
    && cappedCount(0, 10) === 0 && cappedCount(-5, 10) === 0 && cappedCount(NaN, 10) === 0)
  check('上限が妥当な範囲', MAX_BASE_WIRES_PER_TILE >= 1000 && MAX_DETAIL_WIRES_PER_TILE >= 300
    && MAX_DETAIL_WIRES_PER_TILE < MAX_BASE_WIRES_PER_TILE
    && MAX_POLE_HW_PER_TILE >= 100 && MAX_DROPS_PER_SHOP_TILE >= 50)
  // 頂点数の上限見積もり（1区間=3分割=6頂点）
  const verts = (MAX_BASE_WIRES_PER_TILE + MAX_DETAIL_WIRES_PER_TILE) * 6
  check('タイルあたり電線頂点数が有界', verts <= 20000, `${verts}頂点`)
}

// ---- 引き込み線（建物が近い所だけ） ----
{
  check('近すぎ・遠すぎは張らない', !serviceDropWanted(DROP_MIN_DIST - 1, 0)
    && !serviceDropWanted(DROP_MAX_DIST + 1, 0) && !serviceDropWanted(100, 0))
  check('範囲内は割合で張る', serviceDropWanted(15, 0) && !serviceDropWanted(15, 0.99))
  const rate = seeds.filter((s) => serviceDropWanted(15, s)).length / seeds.length
  check('引き込み率は設定どおり', Math.abs(rate - DROP_RATE) < 0.03, rate.toFixed(3))
  check('引き込み判定は決定的', serviceDropWanted(15, 0.2) === serviceDropWanted(15, 0.2))
}

// ---- 電柱の高さ・変圧器密度 ----
{
  const scaleRange = (kind: WireRoadKind) => {
    const v = seeds.map((s) => poleScaleFor(kind, s))
    return [Math.min(...v), Math.max(...v)] as const
  }
  check('幹線の電柱は背が高い', scaleRange('primary')[0] >= 1.04 && scaleRange('residential')[1] <= 1.02,
    `primary ${scaleRange('primary').map((v) => v.toFixed(2)).join('-')} / residential ${scaleRange('residential').map((v) => v.toFixed(2)).join('-')}`)
  const canRate = (kind: WireRoadKind, cans: number) =>
    seeds.filter((s) => transformerVariantFor(kind, s) === cans).length / seeds.length
  check('変圧器は幹線ほど多い', canRate('primary', 0) < canRate('secondary', 0)
    && canRate('secondary', 0) < canRate('residential', 0),
    `缶なし primary ${(canRate('primary', 0) * 100).toFixed(0)}% / residential ${(canRate('residential', 0) * 100).toFixed(0)}%`)
  check('2缶は幹線中心', canRate('primary', 2) > 0.15 && canRate('residential', 2) < 0.08,
    `primary ${(canRate('primary', 2) * 100).toFixed(0)}% / residential ${(canRate('residential', 2) * 100).toFixed(0)}%`)
  check('変圧器判定は決定的', transformerVariantFor('secondary', 0.3) === transformerVariantFor('secondary', 0.3))
}

// ---- 高速道路クリアランス ----
{
  // 路面10mの高架: 上を通るなら15.5m以上、下なら7.8m以下
  check('高架の上はクリアランス以上', expresswayClearanceOk(16, 10) && !expresswayClearanceOk(14, 10))
  check('高架の下は桁下以下', expresswayClearanceOk(7.5, 10) && !expresswayClearanceOk(8.5, 10))
  check('桁に当たる高さは不可', !expresswayClearanceOk(10, 10) && !expresswayClearanceOk(11, 10))
  // 地表の高速（路面0m）を9mの電線が越えるのは可
  check('地表高速の上は可', expresswayClearanceOk(9, 0))
  // 交点判定
  check('交点の位置', segmentIntersectT(0, 0, 40, 0, 10, -10, 10, 10) === 0.25)
  check('交わらなければ null', segmentIntersectT(0, 0, 40, 0, 10, 5, 10, 10) === null
    && segmentIntersectT(0, 0, 40, 0, 0, 5, 40, 5) === null)
  check('点と線分の距離', pointSegmentDist(10, 3, 0, 0, 40, 0) === 3
    && pointSegmentDist(-5, 0, 0, 0, 40, 0) === 5)
}

console.log(fail ? `\n${fail}件 NG` : '\n全件 ok')
process.exit(fail ? 1 : 0)
