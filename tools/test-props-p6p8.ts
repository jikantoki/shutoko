/**
 * P6–P8（実在の街灯・駐輪場/ベンチ形状・橋の高欄）の純粋判定テスト。
 * 使い方: node tools/test-props-p6p8.ts
 */
import {
  REAL_LAMP_SUPPRESS_M,
  REAL_LAMP_TILE_CAP,
  RealLampIndex,
  dedupeLampPoints,
  parseStreetLampTile,
  suppressFallbackLamps,
} from '../apps/client/src/game/world/streetLamps.ts'
import {
  BENCH_BACK_PLANKS,
  BENCH_SEAT_PLANKS,
  PARKED_BIKES_CAP,
  SHARE_BIKES_CAP,
  benchParts,
  bicycleParkingParts,
  parkedBikeParts,
  propPartsBounds,
  propPartsForKind,
} from '../apps/client/src/game/world/propShapes.ts'
import {
  BRIDGE_RAILING_SPECS,
  bridgeRailingPosts,
  bridgeRailingType,
} from '../apps/client/src/game/world/guardrail.ts'

let fail = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) fail++
}

// ---- P6: 実位置と等間隔の併用 ----
// 実位置が無ければ等間隔そのまま（データ未配置・低画質）
{
  const fb = [{ x: 0, z: 0 }, { x: 34, z: 0 }, { x: 68, z: 0 }]
  check('実位置なしは等間隔そのまま', suppressFallbackLamps(fb, []).length === 3)
}
// 実位置の近く（抑制半径未満）の等間隔だけ落ち、遠い分は残る（暗くならない）
{
  const fb = [0, 34, 68, 102, 136].map((x) => ({ x, z: 0 }))
  const kept = suppressFallbackLamps(fb, [{ x: 36, z: 2 }])
  check('実位置の近くの等間隔だけ抑制', kept.map((p) => p.x).join(',') === '0,68,102,136',
    kept.map((p) => p.x).join(','))
  check('抑制半径は等間隔34mの半分強', REAL_LAMP_SUPPRESS_M > 17 && REAL_LAMP_SUPPRESS_M < 34)
}
// 境界ちょうどは残す（>= で残す約束）
{
  const kept = suppressFallbackLamps([{ x: REAL_LAMP_SUPPRESS_M, z: 0 }], [{ x: 0, z: 0 }])
  check('抑制半径ちょうどは残る', kept.length === 1)
}
// 実位置同士の重複（3m未満）は1本に
{
  const pts = dedupeLampPoints([{ x: 0, z: 0 }, { x: 1, z: 1 }, { x: 10, z: 0 }, { x: 10.5, z: 0 }])
  check('実位置の二重登録を間引く', pts.length === 2, `${pts.length}本`)
}
// タイル索引: 足し引き・近傍判定・矩形列挙・二重投入防止
{
  const idx = new RealLampIndex()
  check('空索引は近傍なし', !idx.hasNear(0, 0, 100) && idx.size === 0)
  const added = idx.addTile('0_0', [{ x: 10, z: 10 }, { x: 11, z: 10 }, { x: 500, z: 500 }])
  check('タイル内の重複を除いて入る', added === 2 && idx.size === 2, `${added}本`)
  check('同じタイルの二重投入は無効', idx.addTile('0_0', [{ x: 20, z: 20 }]) === 0 && idx.size === 2)
  check('近傍判定（抑制半径）', idx.hasNear(25, 10, REAL_LAMP_SUPPRESS_M) && !idx.hasNear(60, 10, REAL_LAMP_SUPPRESS_M))
  check('矩形列挙はタイル内だけ', idx.pointsInRect(0, 0, 1000, 1000).length === 2
    && idx.pointsInRect(1000, 0, 2000, 1000).length === 0)
  // 隣タイルの境界重複も落とす
  const added2 = idx.addTile('1_0', [{ x: 500, z: 501 }, { x: 1500, z: 10 }])
  check('タイル境界の重複を落とす', added2 === 1, `${added2}本`)
  check('タイルを外すと消える', idx.removeTile('0_0') === 2 && idx.size === 1 && !idx.hasNear(10, 10, 5))
  check('無いタイルの削除は0', idx.removeTile('9_9') === 0)
}
// タイルJSONの検証と上限
{
  check('壊れたタイルは空', parseStreetLampTile(null).length === 0
    && parseStreetLampTile({ lamps: 'x' }).length === 0
    && parseStreetLampTile({ lamps: [[1], ['a', 2], [3, 4]] }).length === 1)
  const many = { lamps: Array.from({ length: REAL_LAMP_TILE_CAP + 500 }, (_, i) => [i, 0]) }
  check('タイル上限で切る', parseStreetLampTile(many).length === REAL_LAMP_TILE_CAP)
}

// ---- P7: ベンチ・駐輪場の形状 ----
{
  const bench = benchParts()
  const bounds = propPartsBounds(bench)
  check('ベンチは座面3枚+背もたれ2枚+脚6部品',
    bench.length === BENCH_SEAT_PLANKS + BENCH_BACK_PLANKS + 6, `${bench.length}部品`)
  check('ベンチ寸法は幅1.8m・高さ0.9m級',
    Math.abs(bounds.w - 1.8) < 0.01 && bounds.h > 0.8 && bounds.h < 1.0,
    `${bounds.w.toFixed(2)}x${bounds.h.toFixed(2)}x${bounds.d.toFixed(2)}m`)
}
{
  const bike = parkedBikeParts()
  const bounds = propPartsBounds(bike)
  check('自転車1台の寸法は長さ1.7m・高さ1.05m級',
    bounds.d > 1.5 && bounds.d < 1.9 && bounds.h > 0.95 && bounds.h < 1.15,
    `${bounds.w.toFixed(2)}x${bounds.h.toFixed(2)}x${bounds.d.toFixed(2)}m / ${bike.length}部品`)
  const parking = bicycleParkingParts(PARKED_BIKES_CAP)
  const perBike = bike.length
  check('駐輪場は上限6台+ラック4部品+地面枠',
    parking.length === PARKED_BIKES_CAP * perBike + 5, `${parking.length}部品`)
  check('台数を増やしても上限で止まる',
    bicycleParkingParts(100).length === parking.length)
  check('シェアサイクルは上限5台',
    bicycleParkingParts(100, true).length === SHARE_BIKES_CAP * perBike + 5)
  const pb = propPartsBounds(parking)
  check('駐輪場の幅は3.6m以内・高さ1.15m以内', pb.w <= 3.6 && pb.h <= 1.15,
    `${pb.w.toFixed(2)}x${pb.h.toFixed(2)}m`)
  check('対象外の種類は従来形状（null）',
    propPartsForKind(0) === null && propPartsForKind(2) === null
    && propPartsForKind(1) !== null && propPartsForKind(4) !== null && propPartsForKind(5) !== null)
  // 1タイル（500m）に駐輪場が密集してもインスタンス数はPOI数で頭打ち
  // （部品は統合ジオメトリ側。描画命令は種類×タイル）
  const triPerParking = parking.reduce((n, p) => n + (p.kind === 'cyl' ? 40 : 12), 0)
  check('駐輪場1か所の三角形数は1500未満', triPerParking < 1500, `${triPerParking} tris`)
}

// ---- P8: 橋の高欄 ----
{
  const t = (kind: string, bridge = true, tunnel = false) => bridgeRailingType({ kind, bridge, tunnel })
  check('国道・主要都道の橋は steel', t('trunk') === 'steel' && t('primary') === 'steel')
  check('都道・区道クラスの橋は standard', t('secondary') === 'standard' && t('tertiary') === 'standard')
  check('生活道路・施設内の橋は slim', t('residential') === 'slim' && t('service') === 'slim')
  check('高速道路の橋は対象外（壁のまま）', t('motorway') === null)
  check('橋でない・トンネルは対象外', t('primary', false) === null && t('primary', true, true) === null)
  for (const spec of Object.values(BRIDGE_RAILING_SPECS)) {
    check(`${spec.type}: 横桟は上から下へ・地覆より上`,
      spec.railHeights.every((h, i) => h > spec.curbTop && (i === 0 || h < spec.railHeights[i - 1])))
    check(`${spec.type}: 上端は0.85〜1.15m`,
      spec.railHeights[0] >= 0.85 && spec.railHeights[0] <= 1.15)
  }
  check('型で横桟本数・支柱間隔が変わる',
    BRIDGE_RAILING_SPECS.steel.railHeights.length === 3
    && BRIDGE_RAILING_SPECS.standard.railHeights.length === 2
    && BRIDGE_RAILING_SPECS.steel.postStep < BRIDGE_RAILING_SPECS.slim.postStep)
  // 支柱位置: 間隔の倍数に揃い、区間端の近くには立てない
  const posts = bridgeRailingPosts(0, 100, 2)
  check('支柱は2mおきで端を避ける', posts.length === 49 && posts[0] === 2 && posts[posts.length - 1] === 98,
    `${posts.length}本`)
  check('短い区間・不正入力は空',
    bridgeRailingPosts(0, 0.5, 2).length === 0 && bridgeRailingPosts(10, 0, 2).length === 0
    && bridgeRailingPosts(0, 100, 0).length === 0)
  // piece境界をまたいでも支柱が二重にならない（倍数揃え）
  const a = bridgeRailingPosts(0, 150, 2.5)
  const b = bridgeRailingPosts(150, 300, 2.5)
  check('piece境界で支柱が重ならない', new Set([...a, ...b]).size === a.length + b.length)
}

if (fail) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全件合格')
