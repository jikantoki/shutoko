/**
 * 建物分類（一軒家／アパート寄り／マンション寄り／その他）と規模の検証。
 * - 分類ルール（用途・構造・階数・高さ・面積・OSM種類、確度3段階）
 * - LOD1 用途フィールドの詰め込み（下位4bitは従来用途のまま＝旧クライアント互換）
 * - buildingGeometry が BLU1（分類つき）・旧BLU1（分類なし→推定）・
 *   BLU3（LOD2分類つき）・BLU2（分類なし→推定）を読めること
 * 使い方: node tools/test-building-class.ts
 */
import {
  BLDG_CLASS_APARTMENT,
  BLDG_CLASS_HOUSE,
  BLDG_CLASS_MANSION,
  BLDG_CLASS_OTHER,
  buildingScale,
  classifyBuilding,
  packSeed2,
  packUsageField,
  unpackUsageField,
} from '../packages/shared/src/buildingClass.ts'
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// ---- 分類ルール ----
// A: 用途＋構造＋階数が揃う
check('木造・共同住宅・2階はアパート寄りA',
  classifyBuilding({ usage: 2, usageKnown: true, height: 6, area: 200, floors: 2, structure: 'wood' }).cls === BLDG_CLASS_APARTMENT &&
  classifyBuilding({ usage: 2, usageKnown: true, height: 6, area: 200, floors: 2, structure: 'wood' }).confidence === 2)
check('非木造・共同住宅・5階はマンション寄りA',
  classifyBuilding({ usage: 2, usageKnown: true, height: 15, area: 500, floors: 5, structure: 'nonwood' }).cls === BLDG_CLASS_MANSION)
check('耐火・共同住宅・3階はマンション寄り',
  classifyBuilding({ usage: 2, usageKnown: true, height: 9, area: 300, floors: 3, structure: 'fireproof' }).cls === BLDG_CLASS_MANSION)
check('木造・共同住宅・3階はアパート寄り',
  classifyBuilding({ usage: 2, usageKnown: true, height: 9, area: 250, floors: 3, structure: 'wood' }).cls === BLDG_CLASS_APARTMENT)
// B: 用途＋高さ・面積
check('共同住宅・高さ6mはアパート寄りB',
  classifyBuilding({ usage: 2, usageKnown: true, height: 6, area: 180 }).cls === BLDG_CLASS_APARTMENT &&
  classifyBuilding({ usage: 2, usageKnown: true, height: 6, area: 180 }).confidence === 1)
check('共同住宅・高さ30mはマンション寄りB',
  classifyBuilding({ usage: 2, usageKnown: true, height: 30, area: 600 }).cls === BLDG_CLASS_MANSION)
check('住宅・低層は一軒家',
  classifyBuilding({ usage: 1, usageKnown: true, height: 7, area: 90, floors: 2 }).cls === BLDG_CLASS_HOUSE)
check('住宅でも高層・大足元はマンション寄りへ',
  classifyBuilding({ usage: 1, usageKnown: true, height: 20, area: 600, floors: 7 }).cls === BLDG_CLASS_MANSION)
check('店舗・業務・工場はその他',
  [3, 4, 9, 10].every((u) => classifyBuilding({ usage: u, usageKnown: true, height: 12, area: 500 }).cls === BLDG_CLASS_OTHER))
// C: 用途推定（23区・横浜相当）
check('用途推定の住宅・低層は一軒家C',
  classifyBuilding({ usage: 1, usageKnown: false, height: 7, area: 80 }).cls === BLDG_CLASS_HOUSE &&
  classifyBuilding({ usage: 1, usageKnown: false, height: 7, area: 80 }).confidence === 0)
check('用途推定の共同住宅・中層はマンション寄りC',
  classifyBuilding({ usage: 2, usageKnown: false, height: 18, area: 500 }).cls === BLDG_CLASS_MANSION)
check('用途不明・低層小足元は一軒家C',
  classifyBuilding({ usage: 0, usageKnown: false, height: 6, area: 80 }).cls === BLDG_CLASS_HOUSE)
check('用途不明・高層はその他C',
  classifyBuilding({ usage: 0, usageKnown: false, height: 40, area: 800 }).cls === BLDG_CLASS_OTHER)
// OSM 種類タグ
check('OSM house は一軒家',
  classifyBuilding({ usage: 1, usageKnown: true, height: 7, area: 90, osmKind: 1 }).cls === BLDG_CLASS_HOUSE)
check('OSM apartments・低層はアパート寄り',
  classifyBuilding({ usage: 2, usageKnown: true, height: 6, area: 250, osmKind: 2 }).cls === BLDG_CLASS_APARTMENT)
check('OSM apartments・高層はマンション寄り',
  classifyBuilding({ usage: 2, usageKnown: true, height: 25, area: 700, osmKind: 2 }).cls === BLDG_CLASS_MANSION)
check('OSM residential・中層大足元はマンション寄り',
  classifyBuilding({ usage: 1, usageKnown: true, height: 15, area: 600, osmKind: 3 }).cls === BLDG_CLASS_MANSION)

// ---- 規模 ----
check('規模: 低層小足元=0 / 中層=1 / 高層=2 / 超高層・大足元=3',
  buildingScale(6, 80) === 0 && buildingScale(12, 200) === 1 &&
  buildingScale(25, 500) === 2 && buildingScale(60, 500) === 3 && buildingScale(10, 5000) === 3)

// ---- 詰め込み ----
{
  const packed = packUsageField(2, { cls: BLDG_CLASS_MANSION, scale: 2, confidence: 2 })
  check('用途フィールド下位4bitは従来用途のまま（旧クライアント互換）', (packed & 15) === 2)
  const u = unpackUsageField(packed)
  check('用途フィールドの往復', u.usage === 2 && u.cls === 3 && u.scale === 2 && u.confidence === 2)
  const s2 = packSeed2(0xffff, BLDG_CLASS_APARTMENT, 1, 9)
  check('seed2 上位3bit分類・次2bit規模・次5bit公共施設種別・残り6bit乱数',
    Math.floor(s2 / 8192) === 2 && Math.floor((s2 % 8192) / 2048) === 1 &&
    ((s2 >> 6) & 31) === 9 && (s2 & 0x3f) === 0x3f)
}

// ---- タイル読み取り ----
function lod1Tile(field: number, height = 6): ArrayBuffer {
  // 10m四方の足元1棟
  const buf = new ArrayBuffer(8 + 6 + 4 * 8)
  const dv = new DataView(buf)
  new Uint8Array(buf).set([0x42, 0x4c, 0x55, 0x31], 0) // 'BLU1'
  dv.setUint32(4, 1, true)
  dv.setUint16(8, 4, true)
  dv.setUint16(10, height * 10, true)
  dv.setUint16(12, field, true)
  const pts = [0, 0, 10, 0, 10, 10, 0, 10]
  pts.forEach((v, i) => dv.setFloat32(14 + i * 4, v, true))
  return buf
}
{
  // 分類つき（アパート寄り・規模1）
  const r = buildTile('0_0', lod1Tile(packUsageField(2, { cls: 2, scale: 1, confidence: 2 })))
  check('BLU1 分類つき: seed2 にアパート寄り・規模1が入る',
    r.seed2.length > 0 && Math.floor(r.seed2[0] / 8192) === 2 && Math.floor((r.seed2[0] % 8192) / 2048) === 1)
  check('BLU1 分類つき: seed の用途は共同住宅のまま', (r.seed[0] & 15) === 2)
  // 旧形式（用途だけ）→ 推定でアパート寄り（共同住宅・6m）
  const old = buildTile('0_0', lod1Tile(2))
  check('BLU1 旧形式: 用途と高さからアパート寄りを推定',
    Math.floor(old.seed2[0] / 8192) === BLDG_CLASS_APARTMENT)
  // 旧形式・住宅・6m → 一軒家
  const house = buildTile('0_0', lod1Tile(1))
  check('BLU1 旧形式: 住宅・低層は一軒家を推定',
    Math.floor(house.seed2[0] / 8192) === BLDG_CLASS_HOUSE)
}
function lod2Tile(magic: string, seedLow: number): ArrayBuffer {
  // 三角形1枚（頂点3・高さ15m）
  const vc = 3, ic = 3
  const posBytes = vc * 6, seedBytes = vc * 2
  const pad = (posBytes + seedBytes) % 4 === 0 ? 0 : 4 - ((posBytes + seedBytes) % 4)
  const buf = new ArrayBuffer(28 + posBytes + seedBytes + pad + ic * 4)
  const dv = new DataView(buf)
  new Uint8Array(buf).set([...magic].map((c) => c.charCodeAt(0)), 0)
  dv.setUint32(4, 1, true)
  dv.setFloat32(8, 0, true)
  dv.setFloat32(12, 0, true)
  dv.setUint32(16, vc, true)
  dv.setUint32(20, ic, true)
  dv.setUint32(24, 0, true)
  const pos = [0, 0, 0, 500, 0, 0, 500, 750, 500] // 2cm単位（10m・15m）
  pos.forEach((v, i) => dv.setUint16(28 + i * 2, v, true))
  for (let i = 0; i < vc; i++) dv.setUint16(28 + posBytes + i * 2, 15 * 256 + seedLow, true)
  const io = 28 + posBytes + seedBytes + pad
  ;[0, 1, 2].forEach((v, i) => dv.setUint32(io + i * 4, v, true))
  return buf
}
{
  // BLU3: 分類3（マンション寄り）×16 + 用途2
  const r = buildTile('0_0', lod2Tile('BLU3', 3 * 16 + 2))
  check('BLU3: seed2 にマンション寄りが入る', Math.floor(r.seed2[0] / 8192) === BLDG_CLASS_MANSION)
  check('BLU3: seed は乱数4bit＋用途の形にそろえ直される',
    Math.floor(r.seed[0] / 256) === 15 && (r.seed[0] & 15) === 2)
  // BLU2: 乱数4bit×16 + 用途2、高さ15m → 推定でマンション寄り
  const old = buildTile('0_0', lod2Tile('BLU2', 9 * 16 + 2))
  check('BLU2 旧形式: 用途と高さからマンション寄りを推定',
    Math.floor(old.seed2[0] / 8192) === BLDG_CLASS_MANSION)
}

console.log(failures === 0 ? '全て合格' : `${failures} 件失敗`)
process.exit(failures === 0 ? 0 : 1)
