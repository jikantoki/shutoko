/**
 * 航空写真の平均色（P5）の検証。
 * - RGB565 の往復と「0 = 色なし」の予約
 * - 中央値トリム平均が影・樹木の外れ値に引っ張られないこと
 * - 足元内側だけの標本化（辺の写り込みを避ける）と写真なし時の無色
 * - 壁色・屋根色の分離（暗い屋根でも壁は真っ黒にならない等）
 * - trailer の append-only 互換（旧データ→無色、新データの旧部分は不変、
 *   壊れた trailer は無視）
 * - buildingGeometry が BLU1 / BLU3 の trailer を頂点属性へ配ること
 * 使い方: node tools/test-aerial-tint.ts
 */
import {
  AERIAL_KIND_PER_BUILDING,
  AERIAL_KIND_PER_VERTEX,
  appendAerialTrailer,
  decodeRgb565,
  deriveWallRoof565,
  encodeRgb565,
  parseAerialTrailer,
  robustAverageColor,
  sampleFootprintColor,
} from '../packages/shared/src/aerialTint.ts'
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol

// ---- RGB565 往復 ----
for (const [r, g, b] of [[255, 0, 0], [0, 255, 0], [0, 0, 255], [128, 96, 64], [240, 238, 230], [12, 14, 16]] as const) {
  const v = encodeRgb565(r, g, b)
  const [dr, dg, db] = decodeRgb565(v)
  check(`RGB565往復 ${r},${g},${b}`, v !== 0 && near(dr * 255, r, 9) && near(dg * 255, g, 5) && near(db * 255, b, 9),
    `${Math.round(dr * 255)},${Math.round(dg * 255)},${Math.round(db * 255)}`)
}
check('真っ黒でも 0（色なし）にならない', encodeRgb565(0, 0, 0) !== 0)

// ---- 中央値トリム平均 ----
{
  // 屋根色 70点 + 樹木の緑 20点 + 影 10点。単純平均は緑と影に引っ張られる
  const samples: number[] = []
  for (let i = 0; i < 70; i++) samples.push(150 + (i % 5), 140, 130)
  for (let i = 0; i < 20; i++) samples.push(40, 110, 35)
  for (let i = 0; i < 10; i++) samples.push(15, 15, 18)
  const robust = robustAverageColor(samples)
  const plain = [0, 1, 2].map((ch) => samples.filter((_, i) => i % 3 === ch).reduce((a, b) => a + b, 0) / 100)
  check('トリム平均は屋根色に近い', !!robust && near(robust.avg[0], 152, 4) && near(robust.avg[1], 140, 4),
    robust ? `robust=${robust.avg.map(Math.round)} plain=${plain.map(Math.round)} kept=${robust.kept}/${robust.total}` : 'null')
  check('真っ黒だけなら無色', robustAverageColor([0, 0, 0, 1, 1, 1]) === null)
  check('標本なしは無色', robustAverageColor([]) === null)
}

// ---- 足元標本化 ----
{
  // 20×10m の足元。内側は屋根色、辺から1m以内と外側は道路の灰色
  const poly = [0, 0, 20, 0, 20, 10, 0, 10]
  const getPixel = (x: number, z: number): [number, number, number] =>
    x >= 1 && x <= 19 && z >= 1 && z <= 9 ? [160, 80, 60] : [90, 90, 90]
  const s = sampleFootprintColor(poly, getPixel)
  check('足元内側だけを拾う', !!s && near(s.avg[0], 160, 6) && near(s.avg[1], 80, 6),
    s ? `avg=${s.avg.map(Math.round)} points=${s.points}` : 'null')
  check('写真が無ければ無色', sampleFootprintColor(poly, () => null) === null)
  // 小さい足元（3×3m）は緩和して拾う
  const small = sampleFootprintColor([0, 0, 3, 0, 3, 3, 0, 3], () => [200, 190, 170])
  check('小さい足元でも拾う', !!small && near(small.avg[0], 200, 3), small ? `avg=${small.avg.map(Math.round)}` : 'null')
  // 決定的（同じ入力で同じ結果）
  const again = sampleFootprintColor(poly, getPixel)
  check('標本化は決定的', JSON.stringify(s) === JSON.stringify(again))
}

// ---- 壁・屋根の分離 ----
{
  const dark = deriveWallRoof565([38, 38, 42])
  const [wr, wg, wb] = decodeRgb565(dark.wall)
  const [rr] = decodeRgb565(dark.roof)
  check('暗い屋根でも壁は中明度', wr > 0.22 && wr < 0.5 && near(wr, wg, 0.05), `wall=${[wr, wg, wb].map((c) => c.toFixed(2))}`)
  check('屋根は平均色のまま暗い', rr < 0.22, `roofR=${rr.toFixed(2)}`)
  const green = deriveWallRoof565([55, 120, 45])
  const [gr, gg] = decodeRgb565(green.wall)
  check('緑支配でも壁は緑一色にならない', gg - gr < 0.12, `wallR=${gr.toFixed(2)} wallG=${gg.toFixed(2)}`)
  const white = deriveWallRoof565([235, 233, 228])
  const [lr] = decodeRgb565(white.wall)
  check('明るい屋根は明るい壁', lr > 0.55, `wallR=${lr.toFixed(2)}`)
  const red = deriveWallRoof565([160, 70, 55])
  const [cr, , cb] = decodeRgb565(red.wall)
  check('赤い屋根は暖色の気配が残る', cr > cb + 0.04, `wallR=${cr.toFixed(2)} wallB=${cb.toFixed(2)}`)
}

// ---- trailer 互換 ----
function makeLod1(): Uint8Array {
  // BLU1: 2棟（四角形と三角形）
  const buildings = [
    { n: 4, h: 120, field: 2, pts: [0, 0, 10, 0, 10, 8, 0, 8] },
    { n: 3, h: 60, field: 1, pts: [20, 0, 28, 0, 24, 7] },
  ]
  const size = 8 + buildings.reduce((a, b) => a + 6 + b.pts.length * 4, 0)
  const buf = new Uint8Array(size)
  const dv = new DataView(buf.buffer)
  buf.set([0x42, 0x4c, 0x55, 0x31], 0) // BLU1
  dv.setUint32(4, buildings.length, true)
  let o = 8
  for (const b of buildings) {
    dv.setUint16(o, b.n, true)
    dv.setUint16(o + 2, b.h, true)
    dv.setUint16(o + 4, b.field, true)
    o += 6
    for (const v of b.pts) { dv.setFloat32(o, v, true); o += 4 }
  }
  return buf
}
{
  const base = makeLod1()
  const entries = new Uint16Array([encodeRgb565(200, 180, 160), encodeRgb565(90, 70, 60), 0, 0])
  const withTrailer = appendAerialTrailer(base, AERIAL_KIND_PER_BUILDING, entries)
  check('trailer 追加で旧部分は1バイトも変わらない',
    withTrailer.length === base.length + 12 + 8 &&
    base.every((v, i) => withTrailer[i] === v))
  const parsed = parseAerialTrailer(withTrailer, base.length, AERIAL_KIND_PER_BUILDING, 2)
  check('trailer 往復', !!parsed && [...parsed].join() === [...entries].join())
  check('旧データ（trailer無し）は無色', parseAerialTrailer(base, base.length, AERIAL_KIND_PER_BUILDING, 2) === null)
  check('kind違いは無視', parseAerialTrailer(withTrailer, base.length, AERIAL_KIND_PER_VERTEX, 2) === null)
  check('件数違いは無視', parseAerialTrailer(withTrailer, base.length, AERIAL_KIND_PER_BUILDING, 3) === null)
  check('途中で切れた trailer は無視',
    parseAerialTrailer(withTrailer.subarray(0, withTrailer.length - 3), base.length, AERIAL_KIND_PER_BUILDING, 2) === null)

  // buildingGeometry: trailer あり/なし
  const plain = buildTile('0_0', base.buffer.slice(0) as ArrayBuffer)
  check('旧BLU1は全頂点無色（手続き色へ）', plain.aerial.length === plain.seed.length * 2 && plain.aerial.every((v) => v === 0),
    `verts=${plain.seed.length}`)
  const tinted = buildTile('0_0', withTrailer.buffer.slice(0) as ArrayBuffer)
  const firstWall = tinted.aerial[0]
  const lastWall = tinted.aerial[tinted.aerial.length - 2]
  check('BLU1の色が棟ごとに頂点へ配られる', firstWall === entries[0] && lastWall === 0,
    `first=${firstWall} last=${lastWall}`)
  check('trailer の有無で形状は変わらない',
    tinted.position.length === plain.position.length && tinted.index.length === plain.index.length &&
    [...tinted.seed].join() === [...plain.seed].join())
}

function makeLod2(): Uint8Array {
  // BLU3: 頂点4・三角形2・障害灯0
  const vc = 4, ic = 6, bc = 0
  let size = 28 + vc * 6 + vc * 2
  if (size % 4) size += 4 - (size % 4)
  size += ic * 4 + bc * 12
  const buf = new Uint8Array(size)
  const dv = new DataView(buf.buffer)
  buf.set([0x42, 0x4c, 0x55, 0x33], 0) // BLU3
  dv.setUint32(4, 1, true)
  dv.setFloat32(8, 0, true)
  dv.setFloat32(12, 0, true)
  dv.setUint32(16, vc, true)
  dv.setUint32(20, ic, true)
  dv.setUint32(24, bc, true)
  const pos = [0, 0, 0, 500, 0, 0, 500, 500, 0, 0, 500, 0] // 2cm単位（10m四方・高さ10m）
  pos.forEach((v, i) => dv.setUint16(28 + i * 2, v, true))
  for (let i = 0; i < vc; i++) dv.setUint16(28 + vc * 6 + i * 2, 10 * 256 + 2, true)
  let o = 28 + vc * 8
  if (o % 4) o += 4 - (o % 4)
  ;[0, 1, 2, 0, 2, 3].forEach((v, i) => dv.setUint32(o + i * 4, v, true))
  return buf
}
{
  const base = makeLod2()
  const plain = buildTile('0_0@2', base.buffer.slice(0) as ArrayBuffer)
  check('旧BLU3は全頂点無色', plain.aerial.length === 8 && plain.aerial.every((v) => v === 0))
  const entries = new Uint16Array(8)
  for (let i = 0; i < 4; i++) { entries[i * 2] = encodeRgb565(180, 170, 150); entries[i * 2 + 1] = encodeRgb565(70, 65, 60) }
  const withTrailer = appendAerialTrailer(base, AERIAL_KIND_PER_VERTEX, entries)
  const tinted = buildTile('0_0@2', withTrailer.buffer.slice(0) as ArrayBuffer)
  check('BLU3の色が頂点ごとに配られる', [...tinted.aerial].join() === [...entries].join())
  check('BLU3でも旧部分は不変', base.every((v, i) => withTrailer[i] === v))
}

console.log(failures === 0 ? '全てOK' : `${failures}件NG`)
process.exit(failures === 0 ? 0 : 1)
