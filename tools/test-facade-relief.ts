/**
 * G5 近距離ファサードレリーフ（庇・出窓・段差・手すり・室外機）の検証。
 * - 画質ゲート（高画質以上だけ）・距離フェード（330〜400m）
 * - 低層フィルタ（3.2〜15m）・用途フィルタ（倉庫/工場/公共系は対象外）
 * - 決定的配置（入力順に依存しない）・種類別/合計のインスタンス上限
 * - 店看板を隠さない庇の高さ・店舗1階に段差/室外機を置かない
 * - 急斜面では付けない／中斜面では段差だけ落とす
 * - 航空写真平均色（P5）が部品色へ反映される
 * - LOD2（BLU3）三角形から壁面を抜き出す／高層・LOD1 では抜かない
 * 使い方: node tools/test-facade-relief.ts
 */
import {
  FACADE_RELIEF_CAPS,
  FACADE_SEGMENT_STRIDE,
  facadeReliefFade,
  facadeReliefQualityOk,
  generateFacadeRelief,
  isLowRise,
  mergeFacadeSegments,
  packFacadeSegments,
  parseFacadeSegments,
  type FacadeSegment,
} from '../apps/client/src/game/world/facadeRelief.ts'
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'
import { encodeRgb565 } from '../packages/shared/src/aerialTint.ts'

let fail = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) fail++
}

/** 中心 (mx,mz)・外向き法線 (nx,nz)・長さ len の壁面1枚 */
function facade(
  mx: number, mz: number, nx: number, nz: number, len: number,
  height: number, usage: number, extra: Partial<FacadeSegment> = {},
): FacadeSegment {
  const tx = -nz
  const tz = nx
  return {
    x1: mx - (tx * len) / 2, z1: mz - (tz * len) / 2,
    x2: mx + (tx * len) / 2, z2: mz + (tz * len) / 2,
    nx, nz,
    wallTop: height, height, usage, cls: usage === 1 ? 1 : usage === 2 ? 2 : 4,
    aerialWall: 0, cx: mx - nx * 4, cz: mz - nz * 4,
    ...extra,
  }
}

/** 幅w×奥行d・高さhの建物の4面 */
function building(
  cx: number, cz: number, w: number, d: number, h: number, usage: number,
  extra: Partial<FacadeSegment> = {},
): FacadeSegment[] {
  const base = { cx, cz, ...extra }
  return [
    facade(cx, cz - d / 2, 0, -1, w, h, usage, base),
    facade(cx, cz + d / 2, 0, 1, w, h, usage, base),
    facade(cx - w / 2, cz, -1, 0, d, h, usage, base),
    facade(cx + w / 2, cz, 1, 0, d, h, usage, base),
  ]
}

// ---- 画質ゲート・距離フェード・低層判定 ----
check('低画質（lod2Radius 0）は出さない', !facadeReliefQualityOk(0, false))
check('中画質（400）は出さない', !facadeReliefQualityOk(400, false))
check('高画質（800）は出す', facadeReliefQualityOk(800, false))
check('最高画質（1300）は出す', facadeReliefQualityOk(1300, false))
check('lite では高画質相当でも出さない', !facadeReliefQualityOk(800, true))
check('フェード: 330m以内は1', facadeReliefFade(0) === 1 && facadeReliefFade(330) === 1)
check('フェード: 365mで約半分', Math.abs(facadeReliefFade(365) - 0.5) < 0.01,
  `${facadeReliefFade(365).toFixed(3)}`)
check('フェード: 400m以上は0', facadeReliefFade(400) === 0 && facadeReliefFade(900) === 0)
check('低層は3.2〜15m', !isLowRise(3.1) && isLowRise(3.2) && isLowRise(15) && !isLowRise(15.1))

// ---- 低層・用途フィルタ ----
{
  const tall = generateFacadeRelief(building(0, 0, 14, 10, 16, 2))
  const shed = generateFacadeRelief(building(0, 0, 14, 10, 2.8, 2))
  const warehouse = generateFacadeRelief(building(0, 0, 14, 10, 9, 9))
  const factory = generateFacadeRelief(building(0, 0, 14, 10, 9, 10))
  const school = generateFacadeRelief(building(0, 0, 14, 10, 9, 7))
  check('16m・2.8m・倉庫・工場・学校には付けない',
    [tall, shed, warehouse, factory, school].every((r) => r.instances.length === 0))
  const low = generateFacadeRelief(building(0, 0, 14, 10, 9, 2))
  check('低層共同住宅には付く', low.instances.length > 10, `${low.instances.length}部品`)
  check('出窓・室外機・段差か手すりが出る',
    low.counts.bay > 0 && low.counts.ac > 0 &&
    (low.counts.steps > 0 || low.counts.railing > 0),
    JSON.stringify(low.counts))
}

// ---- 入口は建物に1か所だけ ----
{
  for (let i = 0; i < 20; i++) {
    const r = generateFacadeRelief(building(i * 40, 0, 14, 10, 9, 2))
    if (!(r.counts.steps === 0 || r.counts.steps === 3) || r.counts.railing > 6) {
      check(`入口は1か所だけ（建物${i}）`, false, JSON.stringify(r.counts))
      break
    }
    if (i === 19) check('入口は建物に1か所だけ（段差0か3段・手すり6部品以下）', true)
  }
}

// ---- 店舗: 看板を隠さない・1階を塞がない ----
{
  let awningMaxY = -Infinity
  let shopSteps = 0
  let acMinY = Infinity
  for (let i = 0; i < 30; i++) {
    const r = generateFacadeRelief(building(i * 40, 100, 16, 10, 9, 3))
    shopSteps += r.counts.steps
    for (const inst of r.instances) {
      if (inst.kind === 'awning') awningMaxY = Math.max(awningMaxY, inst.y)
      if (inst.kind === 'ac') acMinY = Math.min(acMinY, inst.y)
    }
  }
  check('店舗には段差を作らない（店先はShops担当）', shopSteps === 0)
  check('店先庇の付け根は2.25m以下（看板帯下端約2.5mより下）',
    awningMaxY <= 2.25, `最大${awningMaxY.toFixed(2)}m`)
  check('店舗の室外機は2階以上だけ', acMinY > 3, `最小${acMinY.toFixed(2)}m`)
}

// ---- 出窓・室外機が壁上端を超えない ----
{
  const r = generateFacadeRelief(building(0, 200, 16, 10, 6.2, 2))
  const over = r.instances.filter(
    (i) => (i.kind === 'bay' || i.kind === 'ac') && i.y + i.sy > 6.2 + 0.01)
  check('出窓・室外機は壁上端（6.2m）を超えない', over.length === 0,
    `超過${over.length}件`)
}

// ---- 決定的配置（再実行・入力順シャッフルで一致） ----
{
  const segs: FacadeSegment[] = []
  for (let i = 0; i < 60; i++) {
    segs.push(...building((i % 10) * 26, Math.floor(i / 10) * 24, 13, 9, 6 + (i % 4) * 3, 1 + (i % 3)))
  }
  const a = generateFacadeRelief(segs)
  const b = generateFacadeRelief(segs)
  const shuffled = generateFacadeRelief([...segs].reverse())
  check('同じ入力では同じ配置', JSON.stringify(a.instances) === JSON.stringify(b.instances))
  check('入力順を変えても同じ配置',
    JSON.stringify(a.instances) === JSON.stringify(shuffled.instances),
    `${a.instances.length}部品`)
}

// ---- 上限（密集タイルでも種類別・合計を超えない） ----
{
  const segs: FacadeSegment[] = []
  for (let i = 0; i < 500; i++) {
    segs.push(...building((i % 25) * 19, Math.floor(i / 25) * 19, 14, 10, 9 + (i % 3) * 3, 1 + (i % 4)))
  }
  const r = generateFacadeRelief(segs)
  const kinds = ['awning', 'bay', 'steps', 'railing', 'ac'] as const
  check('種類別上限を超えない',
    kinds.every((k) => r.counts[k] <= FACADE_RELIEF_CAPS[k]),
    JSON.stringify(r.counts))
  check('合計上限を超えない', r.instances.length <= FACADE_RELIEF_CAPS.total,
    `${r.instances.length}/${FACADE_RELIEF_CAPS.total}部品・${r.buildings}棟・${r.facades}面`)
  check('上限近くまで密度が出る（空っぽでない）', r.instances.length > 1500)
  check('密集しても多くの棟へ散る', r.buildings >= 140, `${r.buildings}棟`)
}

// ---- 斜面（浮き防止） ----
{
  const seg = building(0, 300, 14, 10, 9, 2)
  const steep = generateFacadeRelief(seg, { groundAt: (x, z) => (x + z) * 0.35 })
  check('急斜面（壁両端で高低差4m超）では付けない', steep.instances.length === 0,
    `${steep.instances.length}部品`)
  const slope = generateFacadeRelief(seg, { groundAt: (x) => x * 0.09 })
  check('中斜面では段差を落として壁付け部品は残す',
    slope.counts.steps === 0 && slope.counts.ac + slope.counts.bay > 0,
    JSON.stringify(slope.counts))
}

// ---- 航空写真平均色（P5）の反映 ----
{
  const tinted = building(0, 400, 14, 10, 9, 2, { aerialWall: encodeRgb565(205, 85, 60) })
  const plain = building(0, 400, 14, 10, 9, 2)
  const a = generateFacadeRelief(tinted)
  const b = generateFacadeRelief(plain)
  const bayA = a.instances.find((i) => i.kind === 'bay')
  const bayB = b.instances.find((i) => i.kind === 'bay')
  check('出窓の枠色が航空写真の壁色へ寄る',
    !!bayA && !!bayB && bayA.r > bayB.r + 0.05,
    bayA && bayB ? `tint r=${bayA.r.toFixed(2)} / plain r=${bayB.r.toFixed(2)}` : '出窓なし')
  check('色が変わっても配置は同じ', a.instances.length === b.instances.length)
}

// ---- 同一直線上の細切れ辺の統合 ----
{
  const whole = [facade(0, 500, 0, 1, 12, 9, 2, { cx: 0, cz: 496 })]
  const split = [
    facade(-4.05, 500, 0, 1, 3.9, 9, 2, { cx: 0, cz: 496 }),
    facade(0, 500, 0, 1, 3.8, 9, 2, { cx: 0, cz: 496 }),
    facade(4.05, 500, 0, 1, 3.9, 9, 2, { cx: 0, cz: 496 }),
  ]
  const merged = mergeFacadeSegments(split)
  check('細切れの壁下辺が1面にまとまる', merged.length === 1 && Math.abs(merged[0].len - 12) < 0.01,
    merged.length ? `${merged.length}面・${merged[0].len.toFixed(2)}m` : '0面')
  check('統合しても配置は一枚壁と同じ',
    JSON.stringify(generateFacadeRelief(split).instances) ===
    JSON.stringify(generateFacadeRelief(whole).instances))
}

// ---- 回転した壁面（45度）でも外向きに付く ----
{
  const n = Math.SQRT1_2
  const seg = [facade(600, 600, n, n, 14, 9, 2, { cx: 596, cz: 596 })]
  const r = generateFacadeRelief(seg)
  const outward = r.instances.every((i) => (i.x - 600) * n + (i.z - 600) * n > -0.15)
  check('45度回転した壁でも部品は外側に出る', r.instances.length > 0 && outward,
    `${r.instances.length}部品`)
}

// ---- pack/parse 往復 ----
{
  const segs = building(10, 20, 12, 9, 9, 2)
  const back = parseFacadeSegments(packFacadeSegments(segs))
  check('pack/parse往復で一致',
    back.length === segs.length &&
    Math.abs(back[0].x1 - segs[0].x1) < 1e-4 && back[0].usage === 2)
}

// ---- LOD2（BLU3）三角形からの壁面抽出 ----
function lod2BoxTile(height: number, usage: number, cls: number): ArrayBuffer {
  // 足元 x20..32, z20..28 の箱。壁4面＋屋根を三角形化する
  const quads: [number, number, number][][] = []
  const wall = (x1: number, z1: number, x2: number, z2: number) =>
    quads.push([[x1, 0, z1], [x2, 0, z2], [x2, height, z2], [x1, height, z1]])
  wall(20, 20, 32, 20)
  wall(32, 28, 20, 28)
  wall(20, 28, 20, 20)
  wall(32, 20, 32, 28)
  quads.push([[20, height, 20], [32, height, 20], [32, height, 28], [20, height, 28]])
  const vc = quads.length * 4
  const ic = quads.length * 6
  const posBytes = vc * 6
  const seedBytes = vc * 2
  const pad = (4 - ((28 + posBytes + seedBytes) % 4)) % 4
  const buf = new ArrayBuffer(28 + posBytes + seedBytes + pad + ic * 4)
  const dv = new DataView(buf)
  ;[...'BLU3'].forEach((ch, i) => dv.setUint8(i, ch.charCodeAt(0)))
  dv.setUint32(4, 1, true)
  dv.setFloat32(8, 0, true)
  dv.setFloat32(12, 0, true)
  dv.setUint32(16, vc, true)
  dv.setUint32(20, ic, true)
  dv.setUint32(24, 0, true)
  let v = 0
  quads.forEach((quad, qi) => {
    quad.forEach(([x, y, z]) => {
      const o = 28 + v * 6
      dv.setUint16(o, Math.round(x / 0.02), true)
      dv.setUint16(o + 2, Math.round(y / 0.02), true)
      dv.setUint16(o + 4, Math.round(z / 0.02), true)
      dv.setUint16(28 + posBytes + v * 2, height * 256 + cls * 16 + usage, true)
      v++
    })
    const io = 28 + posBytes + seedBytes + pad + qi * 24
    ;[0, 1, 2, 0, 2, 3].forEach((k, i) => dv.setUint32(io + i * 4, qi * 4 + k, true))
  })
  return buf
}
{
  const r = buildTile('0_0@2', lod2BoxTile(9, 2, 2))
  const segs = parseFacadeSegments(r.facades)
  check('LOD2低層の壁4面を抜き出す', segs.length === 4,
    `${r.facades.length / FACADE_SEGMENT_STRIDE}面`)
  const outward = segs.every((s) => {
    const mx = (s.x1 + s.x2) / 2
    const mz = (s.z1 + s.z2) / 2
    return (mx - s.cx) * s.nx + (mz - s.cz) * s.nz > 0
  })
  check('抜き出した壁の法線は外向き', outward)
  const relief = generateFacadeRelief(segs)
  const inside = relief.instances.filter(
    (i) => i.x > 20.3 && i.x < 31.7 && i.z > 20.3 && i.z < 27.7)
  check('LOD2壁面から生成した部品は建物の外に出る',
    relief.instances.length > 0 && inside.length === 0,
    `${relief.instances.length}部品・内部${inside.length}件`)
  const tall = buildTile('0_0@2', lod2BoxTile(30, 2, 3))
  check('LOD2高層（30m）は壁面を抜かない', tall.facades.length === 0)
}
{
  // LOD1（BLU1）には付けない
  const buf = new ArrayBuffer(8 + 6 + 4 * 8)
  const dv = new DataView(buf)
  ;[...'BLU1'].forEach((ch, i) => dv.setUint8(i, ch.charCodeAt(0)))
  dv.setUint32(4, 1, true)
  dv.setUint16(8, 4, true)
  dv.setUint16(10, 90, true)
  dv.setUint16(12, 2, true)
  ;[[20, 20], [32, 20], [32, 28], [20, 28]].forEach(([x, z], i) => {
    dv.setFloat32(14 + i * 8, x, true)
    dv.setFloat32(18 + i * 8, z, true)
  })
  const r = buildTile('0_0', buf)
  check('LOD1タイルは壁面を返さない', r.facades.length === 0)
}

console.log(fail === 0 ? '全て合格' : `${fail} 件失敗`)
process.exit(fail === 0 ? 0 : 1)
