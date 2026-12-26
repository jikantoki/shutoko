/**
 * 送電鉄塔・送電線（K9）と物流密度（K10、2026-12-26）の検証。
 * 使い方: node tools/test-k9k10-power-logistics.ts
 *
 * 合成データで、鉄塔配置（高さ推定・腕金の向き・重複除去）、連続する
 * 鉄塔間の径間と弛度、画質ゲートとタイル上限、タイル化パイプラインが
 * power を落とさず線をタイル境界で切ること、物流配置の前面整列
 * （バース列・トラック直角・コンテナ列平行）・面外/道路への食い込み
 * なし・上限を数値で確かめる。実データでの件数・見え方・実機 fps は
 * 未確認（power は tile_points.py 再実行後にだけ出る）。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  conductorOffsets,
  conductorPoint,
  filterPowerByGate,
  parseVoltage,
  planPower,
  powerGate,
  spanSag,
  towerHeightForVoltage,
  type PowerItem,
} from '../apps/client/src/game/world/powerPlan.ts'
import { buildTowerGeometry } from '../apps/client/src/game/world/PowerLines.ts'
import {
  logisticsCaps,
  partInsidePolygon,
  planLogistics,
} from '../apps/client/src/game/world/logisticsPlan.ts'

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}
const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) < eps

// ---------- K9: 鉄塔と径間 ----------
// 一直線の送電線（簡略化で線の頂点は両端だけ）＋鉄塔3基（300m間隔）
const items: PowerItem[] = [
  { id: 1, t: 'w', k: 'line', x: 300, z: 0, pts: [0, 0, 600, 0], tags: { voltage: '154000', cables: '6' } },
  { id: 2, t: 'n', k: 'tower', x: 0, z: 0 },
  { id: 3, t: 'n', k: 'tower', x: 300, z: 2 },
  { id: 4, t: 'n', k: 'tower', x: 600, z: 0, tags: { height: '52' } },
  { id: 5, t: 'n', k: 'tower', x: 300, z: 2 }, // 近接重複
  { id: 6, t: 'w', k: 'substation', x: 700, z: 0, pts: [680, -20, 720, -20, 720, 20, 680, 20] }, // 対象外
  { id: 7, t: 'n', k: 'tower' }, // 壊れたレコード
  { id: 8, t: 'w', k: 'minor_line', x: 100, z: 500, pts: [0, 500, 200, 500], tags: { voltage: '6600' } },
]
const plan = planPower({ items })
check(plan.towers.length === 3, `鉄塔3基（重複・対象外・壊れた分は除外）実測=${plan.towers.length}`)
const lineSpans = plan.spans.filter((s) => !s.minor)
check(lineSpans.length === 2, `連続する鉄塔間で径間2つ 実測=${lineSpans.length}`)
check(lineSpans.every((s) => near(s.len, 300, 1)), `径間長300m 実測=${lineSpans.map((s) => s.len.toFixed(1)).join(',')}`)
check(lineSpans.every((s) => near(s.sag, 7.5, 0.1)), `弛度は径間の2.5%（7.5m）実測=${lineSpans[0]?.sag}`)
check(plan.towers[0].height === towerHeightForVoltage(154000),
  `heightタグ無しは電圧推定（154kV→${towerHeightForVoltage(154000)}m）実測=${plan.towers[0].height}`)
check(plan.towers[2].height === 52, `heightタグ優先 実測=${plan.towers[2].height}`)
check(plan.towers.every((t) => near(Math.abs(t.armDz), 1, 0.02) && near(Math.abs(t.armDx), 0, 0.02)),
  '腕金は線方向（x）と直交（z方向）')
check(plan.towers.every((t) => t.circuits === 2 && t.armHalf === 6),
  'cables=6→2回線・腕金片側6m（154kV）')
const minorSpans = plan.spans.filter((s) => s.minor)
check(minorSpans.length === 1 && minorSpans[0].circuits === 1, `minor_line 径間1つ・1回線 実測=${minorSpans.length}`)
check(planPower(null).towers.length === 0 && planPower({ items: [] }).spans.length === 0,
  '不在データは0件（フォールバック）')
check(parseVoltage({ voltage: '154000;66000' }) === 154000, 'voltage 複合タグは最大値')
check(spanSag(100) === 2.5 && spanSag(1000) === 10 && spanSag(10) === 0.5, '弛度の上下限')

// 導体: 2回線=架空地線1+両側3段=7本、1回線=4本、minor=3本。中央で弛度分垂れる
check(conductorOffsets(6, 2, false).length === 7, '2回線の導体7本（地線含む）')
check(conductorOffsets(6, 1, false).length === 4, '1回線の導体4本')
check(conductorOffsets(1.5, 1, true).length === 3, 'minor_line の導体3本')
const mid = conductorPoint({ x: 0, z: 0, h: 40 }, { x: 300, z: 0, h: 40 }, 7.5, 0.5)
check(near(mid.y, 32.5) && near(mid.x, 150), `径間中央は弛度分垂れる（y=${mid.y}）`)
const end = conductorPoint({ x: 0, z: 0, h: 40 }, { x: 300, z: 0, h: 46 }, 7.5, 1)
check(near(end.y, 46), '端点は取付高さどおり')

// 鉄塔の無い長い線は仮想支持点で割る（径間<=420m）
const longPlan = planPower({
  items: [{ id: 1, t: 'w', k: 'line', x: 1000, z: 0, pts: [0, 0, 2000, 0], tags: { voltage: '275000' } }],
})
check(longPlan.spans.length === 5 && longPlan.spans.every((s) => s.len <= 420),
  `鉄塔なし2000m線は径間5つに分割 実測=${longPlan.spans.length}`)

// ゲート（中以上）とタイル上限
check(!powerGate('low').enabled && !powerGate('mid', true).enabled, '低画質・lite では無効')
check(powerGate('mid').towerCapPerTile === 24 && powerGate('mid').viewDist === 900, '中: 鉄塔上限24/500mタイル・900m')
check(powerGate('ultra').spanCapPerTile === 96 && powerGate('ultra').viewDist === 1700, '最高: 径間上限96・1700m')
const denseItems: PowerItem[] = []
for (let i = 0; i < 80; i++) {
  denseItems.push({
    id: 100 + i, t: 'n', k: 'tower', x: i * 10, z: 0,
    tags: { voltage: i < 10 ? '500000' : '66000' },
  })
}
const densePlan = planPower({ items: denseItems })
const kept = filterPowerByGate(densePlan.towers, densePlan.spans, powerGate('mid'))
check(kept.towers.length === 24, `密集タイルは上限24基 実測=${kept.towers.length}`)
check(kept.towers.filter((t) => t.voltage === 500000).length === 10, '上限選別は高電圧優先')
check(filterPowerByGate(densePlan.towers, [], powerGate('low')).towers.length === 0, '低画質では0基')

// 鉄塔ジオメトリ（ラチス。インスタンス1個で描く）
const towerGeo = buildTowerGeometry()
const tris = (towerGeo.index ? towerGeo.index.count : towerGeo.attributes.position.count) / 3
check(tris > 200 && tris <= 1600, `鉄塔ジオメトリ ${tris}三角形`)
towerGeo.computeBoundingBox()
const bb = towerGeo.boundingBox!
check(near(bb.max.y, 1.04, 0.02) && near(bb.max.x, 0.87, 0.03),
  `単位鉄塔 高さ${bb.max.y.toFixed(2)}・腕金半幅${bb.max.x.toFixed(2)}`)
towerGeo.dispose()

// ---------- K9: タイル化パイプライン（power を落とさない・線を境界で切る） ----------
const tilePy = readFileSync(new URL('./osm/tile_points.py', import.meta.url), 'utf-8')
check(/POWER_KINDS = \{[^}]*'tower'[^}]*'line'[^}]*'minor_line'/.test(tilePy),
  'tile_points.py が tower/line/minor_line をタイルに残す')
const extractPy = readFileSync(new URL('./osm/extract_extras.py', import.meta.url), 'utf-8')
check(/power.*tower\|line\|minor_line/.test(extractPy), 'extract_extras.py が power を抽出する')
{
  const dir = mkdtempSync(join(tmpdir(), 'k9-power-'))
  writeFileSync(join(dir, 'power.json'), JSON.stringify({
    items: [
      { id: 1, t: 'n', k: 'tower', x: 100, z: 100, tags: { voltage: '154000', name: '落とす' } },
      // 1kmタイル境界（x=1000）を跨ぐ線
      { id: 2, t: 'w', k: 'line', x: 1000, z: 100, pts: [800, 100, 1200, 100], tags: { voltage: '154000', cables: '6' } },
      { id: 3, t: 'w', k: 'substation', x: 100, z: 300, pts: [80, 280, 120, 280, 120, 320, 80, 320] },
    ],
  }))
  execFileSync('python3', [new URL('./osm/tile_points.py', import.meta.url).pathname, dir], { stdio: 'pipe' })
  const manifest = JSON.parse(readFileSync(join(dir, 'power-tiles', 'manifest.json'), 'utf-8'))
  check(manifest.total === 3 && manifest.tiles['0_0'] === 2 && manifest.tiles['1_0'] === 1,
    `power-tiles: 鉄塔1+線チャンク2（境界で分割）・substation除外 実測=${JSON.stringify(manifest.tiles)}`)
  const tile0 = JSON.parse(readFileSync(join(dir, 'power-tiles', '0_0.json'), 'utf-8'))
  const tower = tile0.items.find((i: PowerItem) => i.k === 'tower')
  check(tower?.tags?.voltage === '154000' && !tower?.tags?.name, 'タグは描画に使う分だけ残す')
  const chunk = tile0.items.find((i: PowerItem) => i.k === 'line')
  check(chunk && Math.max(...chunk.pts!.filter((_: number, i: number) => i % 2 === 0)) <= 1000,
    '線チャンクはタイル境界で切れている')
}

// ---------- K10: 物流配置 ----------
check(logisticsCaps('low') === null && logisticsCaps('mid', true) === null, '低画質・lite では物流配置なし')
check(logisticsCaps('mid')!.containers === 900 && logisticsCaps('ultra')!.containers === 900,
  'コンテナ上限900を維持')

// 前面200m×奥行き120mの工業面（前面は下辺 z=0、道路は z<0 側と想定）
const rect = [0, 0, 200, 0, 200, 120, 0, 120]
const caps = logisticsCaps('ultra')!
const logi = planLogistics(rect, caps)
check(logi.frontage !== null && near(logi.frontage.len, 200), `前面は最長辺200m 実測=${logi.frontage?.len}`)
check(logi.counts.berths > 20, `バース列 ${logi.counts.berths}基`)
check(logi.counts.trucks > 10, `トラック ${logi.counts.trucks}台`)
check(logi.counts.containers > 20, `コンテナ ${logi.counts.containers}個`)
check(logi.counts.vehicles > 3, `作業車両 ${logi.counts.vehicles}台`)
// 全部品が面内（道路側 z<0 へ食い込まない）
check(logi.parts.every((p) => partInsidePolygon(rect, p.x, p.z, p.yaw, p.sx, p.sz, 0)),
  '全部品の footprint が面内')
const cornerMinZ = Math.min(...logi.parts.flatMap((p) => {
  const cos = Math.cos(p.yaw)
  const sin = Math.sin(p.yaw)
  return [[p.sx / 2, p.sz / 2], [p.sx / 2, -p.sz / 2], [-p.sx / 2, p.sz / 2], [-p.sx / 2, -p.sz / 2]]
    .map(([lx, lz]) => p.z - lx * sin + lz * cos)
}))
check(cornerMinZ >= 0, `道路側への食い込みなし（最小z=${cornerMinZ.toFixed(2)}）`)
// 整列: バース・コンテナは前面平行（yaw≈0 or π）、トラック長手は前面直角
const yawMod = (y: number): number => Math.abs(Math.sin(y))
check(logi.parts.filter((p) => p.kind === 'berth' || p.kind === 'container')
  .every((p) => yawMod(p.yaw) < 1e-9), 'バース・コンテナ列は前面と平行')
check(logi.parts.filter((p) => p.kind === 'truck')
  .every((p) => Math.abs(Math.cos(p.yaw)) < 1e-9), 'トラックは前面と直角に付く')
// トラックはドック列（z=30）より前面側にいる
check(logi.parts.filter((p) => p.kind === 'truck').every((p) => p.z < 30),
  'トラックはエプロン側（ドックより前面側）')
// 決定的（同じ入力で同じ配置）
const logi2 = planLogistics(rect, caps)
check(JSON.stringify(logi.parts) === JSON.stringify(logi2.parts), '配置は決定的')

// 回転した面（30度）でも前面整列・面内
const ang = Math.PI / 6
const rot = (x: number, z: number): [number, number] => [
  x * Math.cos(ang) - z * Math.sin(ang),
  x * Math.sin(ang) + z * Math.cos(ang),
]
const rotRect = [rot(0, 0), rot(200, 0), rot(200, 120), rot(0, 120)].flat()
const rotLogi = planLogistics(rotRect, caps)
check(rotLogi.counts.berths > 20 && rotLogi.parts.every(
  (p) => partInsidePolygon(rotRect, p.x, p.z, p.yaw, p.sx, p.sz, 0),
), `30度回転面でもバース${rotLogi.counts.berths}基・全部品面内`)
check(rotLogi.parts.filter((p) => p.kind === 'container')
  .every((p) => near(Math.abs(Math.sin(p.yaw + ang)), 0, 1e-9) || near(Math.abs(Math.sin(p.yaw - ang)), 0, 1e-9)),
  '回転面でもコンテナ列は前面と平行')

// 上限: 巨大な面でも caps を超えない
const huge = [0, 0, 900, 0, 900, 500, 0, 500]
const cappedLogi = planLogistics(huge, caps)
check(cappedLogi.counts.containers <= 900 && cappedLogi.counts.berths <= caps.berths &&
  cappedLogi.counts.trucks <= caps.trucks && cappedLogi.counts.vehicles <= caps.vehicles,
  `巨大面でも上限内（コンテナ${cappedLogi.counts.containers}・バース${cappedLogi.counts.berths}・` +
  `トラック${cappedLogi.counts.trucks}・作業車両${cappedLogi.counts.vehicles}）`)
const smallCaps = planLogistics(rect, { containers: 5, berths: 3, trucks: 2, vehicles: 1, density: 1 })
check(smallCaps.counts.containers <= 5 && smallCaps.counts.berths <= 3 &&
  smallCaps.counts.trucks <= 2 && smallCaps.counts.vehicles <= 1, '残り上限（タイル共有）も守る')

// 対象外: 小さい面・前面が短い面
check(planLogistics([0, 0, 30, 0, 30, 30, 0, 30], caps).parts.length === 0, '小さい面には置かない')
check(planLogistics([], caps).parts.length === 0, '空の外形は空')

console.log(
  `INFO: 鉄塔${plan.towers.length}基・径間${plan.spans.length}（minor含む）/ 物流 200x120m面: ` +
  `バース${logi.counts.berths}・トラック${logi.counts.trucks}・コンテナ${logi.counts.containers}・作業車両${logi.counts.vehicles}`,
)
if (failures > 0) {
  console.log(`NG ${failures}件`)
  process.exit(1)
}
console.log('ALL OK')
