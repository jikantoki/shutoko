/**
 * 建物タイルから、描画用の形状データを作る。
 * ふだんは Web Worker（buildingWorker.ts）で動かし、Worker が使えない環境ではメインの処理で動かす。
 *
 *   BLU1（LOD1）… 足元の形＋高さから「豆腐」を組み立てる（用途クラス付き）
 *   BLU2（LOD2）… 変換ツールが作った三角形をそのまま使う（位置は 2cm 単位の整数）
 *   旧形式 BLD1 / BLD2（用途なし）も読める。その場合の用途は 0（不明）
 *
 * 窓の位置はシェーダーで「面の向き」と位置から計算する。面の向き（法線）はここで三角形から求める。
 * （シェーダーで位置の変化から求めると、座標が大きい場所で誤差が出て窓がザラつくため）
 * seed = 建物の高さ(m) × 256 + 乱数上位4bit × 16 + 用途クラス(0〜11)。外壁パターンを選ぶのに使う。
 */
import { ShapeUtils, Vector2 } from 'three'
import { insideLandmarkHide } from './landmarkRegistry.ts'
import { insideTollBoothZone } from './tollBoothsData.ts'

export interface BuildingRequest {
  key: string
  buffer: ArrayBuffer
}

export interface BuildingResult {
  key: string
  count: number
  /** LOD1 は Float32（m）、LOD2 は Uint16（2cm 単位。scale と origin で戻す） */
  position: Float32Array | Uint16Array
  /** 面の向き（-32767〜32767 で -1〜1） */
  normal: Int16Array
  seed: Uint16Array
  index: Uint32Array
  /** Uint16 の位置を m に戻すための倍率と原点（LOD1 は 1 と 0） */
  scale: number
  /** 位置の原点（m）。タイルの近くを原点にして、座標を小さく保つ */
  originX: number
  originZ: number
  /** 屋上の航空障害灯（高さ60m以上の建物）: x, y, z の並び */
  beacons: Float32Array
  /** 屋上設備の置き場所（LOD1 のみ）: 中心x, 屋上高さ, 中心z, 乱数, 中心から壁までの最短距離 の並び */
  rooftops: Float32Array
}

/**
 * 建物ごとの乱数（0〜255）。足元の中心から決めるので、LOD1 と LOD2 で同じ外壁パターンになる。
 * （tools/plateau/convert-bldg.ts の buildingRandom と同じ計算）
 */
function buildingRandom(xs: number[], zs: number[]): number {
  let cx = 0, cz = 0
  const n = xs.length
  for (let i = 0; i < n; i++) {
    cx += Math.fround(xs[i])
    cz += Math.fround(zs[i])
  }
  const h = Math.imul(Math.round(cx / n) | 0, 73856093) ^ Math.imul(Math.round(cz / n) | 0, 19349663)
  return (Math.imul(h ^ (h >>> 13), 1274126177) >>> 24) & 255
}

export function buildTile(key: string, buffer: ArrayBuffer): BuildingResult {
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4))
  const r = magic === 'BLD2' || magic === 'BLU2' ? buildLod2(key, buffer, magic === 'BLU2') : buildLod1(key, buffer, magic === 'BLU1')
  r.normal = computeNormals(r.position, r.index)
  return r
}

/**
 * 三角形の向きを頂点に配る。頂点は面（多角形）ごとに別々なので、結果はその面の向きになる。
 */
function computeNormals(pos: ArrayLike<number>, idx: Uint32Array): Int16Array {
  const vc = pos.length / 3
  const acc = new Float32Array(vc * 3)
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    // 外積（長さ＝面積の2倍。大きい三角形ほど重く数える）
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const i of [a, b, c]) {
      acc[i] += nx
      acc[i + 1] += ny
      acc[i + 2] += nz
    }
  }
  const out = new Int16Array(vc * 3)
  for (let i = 0; i < vc; i++) {
    const x = acc[i * 3], y = acc[i * 3 + 1], z = acc[i * 3 + 2]
    const l = Math.hypot(x, y, z) || 1
    out[i * 3] = Math.round((x / l) * 32767)
    out[i * 3 + 1] = Math.round((y / l) * 32767)
    out[i * 3 + 2] = Math.round((z / l) * 32767)
  }
  return out
}

function buildLod2(key: string, buffer: ArrayBuffer, hasUsage: boolean): BuildingResult {
  const dv = new DataView(buffer)
  const count = dv.getUint32(4, true)
  const originX = dv.getFloat32(8, true)
  const originZ = dv.getFloat32(12, true)
  const vc = dv.getUint32(16, true)
  const ic = dv.getUint32(20, true)
  const bc = dv.getUint32(24, true)
  let o = 28
  const position = new Uint16Array(buffer.slice(o, o + vc * 6))
  o += vc * 6
  const seed = new Uint16Array(buffer.slice(o, o + vc * 2))
  // 旧形式は乱数の下位4bitが用途ではないので、不明（0）にそろえる
  if (!hasUsage) for (let i = 0; i < vc; i++) seed[i] &= 0xfff0
  o += vc * 2
  if (o % 4) o += 4 - (o % 4)
  let index = new Uint32Array(buffer.slice(o, o + ic * 4))
  // ランドマーク登録簿の hide 楕円内にある三角形は描かない
  // （東京タワー・都庁など、型別生成器で作り直す建物と二重にしないため）。
  // 料金所ゾーン内の三角形も描かない（PLATEAU が料金所キャノピーを建物として
  // 拾って車線に被る分。料金所の見た目は TollBooths.ts が専用に作る）
  {
    const kept: number[] = []
    for (let t = 0; t + 2 < index.length; t += 3) {
      let cx = 0
      let cz = 0
      for (let k = 0; k < 3; k++) {
        const vi = index[t + k] * 3
        cx += position[vi] * 0.02 + originX
        cz += position[vi + 2] * 0.02 + originZ
      }
      // 料金所ゾーンでも高さ22m超の三角形は残す（隣の高いビルの壁に穴を開けないため。
      // キャノピー由来の建物は実測で高さ18.6m以下）
      const cy = (position[index[t] * 3 + 1] + position[index[t + 1] * 3 + 1] + position[index[t + 2] * 3 + 1]) * 0.02 / 3
      if (!insideLandmarkHide(cx / 3, cz / 3) && !(cy <= 22 && insideTollBoothZone(cx / 3, cz / 3))) {
        kept.push(index[t], index[t + 1], index[t + 2])
      }
    }
    if (kept.length !== index.length) index = new Uint32Array(kept)
  }
  o += ic * 4
  const beacons = new Float32Array(buffer.slice(o, o + bc * 12))
  return { key, count, position, normal: new Int16Array(0), seed, index, scale: 0.02, originX, originZ, beacons, rooftops: new Float32Array(0) }
}

function buildLod1(key: string, buffer: ArrayBuffer, hasUsage: boolean): BuildingResult {
  const dv = new DataView(buffer)
  const count = dv.getUint32(4, true)

  // まず必要な頂点数を数える（壁は四角形ごとに4頂点、屋根は n 頂点）
  let o = 8
  let verts = 0
  let tris = 0
  const headSize = hasUsage ? 6 : 4
  for (let i = 0; i < count; i++) {
    const n = dv.getUint16(o, true)
    o += headSize + n * 8
    verts += n * 4 + n
    tris += n * 2 + (n - 2)
  }

  const position = new Float32Array(verts * 3)
  const seed = new Uint16Array(verts)
  const index = new Uint32Array(tris * 3)
  const beacons: number[] = []
  const rooftops: number[] = []
  let vp = 0
  let ip = 0

  // 原点は最初の建物の位置（座標を小さくして、窓の計算の誤差を減らす）
  const originX = count > 0 ? Math.round(dv.getFloat32(8 + headSize, true)) : 0
  const originZ = count > 0 ? Math.round(dv.getFloat32(12 + headSize, true)) : 0
  const pushV = (x: number, y: number, z: number, sd: number) => {
    position[vp * 3] = x - originX
    position[vp * 3 + 1] = y
    position[vp * 3 + 2] = z - originZ
    seed[vp] = sd
    return vp++
  }

  o = 8
  const pts: Vector2[] = []
  const xs: number[] = []
  const zs: number[] = []
  for (let b = 0; b < count; b++) {
    const n = dv.getUint16(o, true)
    // 建物ごとにばらばらの値（0〜1）。屋上の高さと壁の位置をほんの少しずらして、重なりのチラつきを防ぐ
    const jitter = ((Math.imul(b + 1, 2654435761) >>> 0) % 10007) / 10007
    const baseH = dv.getUint16(o + 2, true) / 10
    const usage = hasUsage ? dv.getUint16(o + 4, true) & 15 : 0
    const h = baseH + jitter * 0.6
    o += headSize
    pts.length = 0
    xs.length = 0
    zs.length = 0
    let cx = 0
    let cz = 0
    for (let i = 0; i < n; i++) {
      const x = dv.getFloat32(o, true)
      const z = dv.getFloat32(o + 4, true)
      o += 8
      pts.push(new Vector2(x, z))
      xs.push(x)
      zs.push(z)
      cx += x
      cz += z
    }
    // ランドマーク登録簿の hide 楕円内にある建物は描かない（型別生成器で作り直す）
    if (insideLandmarkHide(cx / n, cz / n)) continue
    // 料金所ゾーンに足元が重なる建物は描かない（PLATEAU が料金所キャノピーを
    // 建物として拾って車線に被る分。実測では高さ6.5〜18.6m・17棟。高架下の低い
    // 建物と、推定配置がずれて隣にかかった高いビルを消さないよう、
    // 高さ4m超22m以下のものだけを対象にする）
    if (baseH > 4 && baseH <= 22 && (insideTollBoothZone(cx / n, cz / n) || xs.some((x, i) => insideTollBoothZone(x, zs[i])))) continue
    const sd = Math.min(255, Math.floor(baseH)) * 256 + (buildingRandom(xs, zs) & 0xf0) + usage
    // 隣の建物と壁がぴったり重なるとチラつくので、建物ごとに少しだけ内側へ縮める（3〜33cm）
    const shrink = 0.03 + jitter * 0.3
    const mx = cx / n, mz = cz / n
    for (const p of pts) {
      const dx = mx - p.x, dz = mz - p.y
      const d = Math.hypot(dx, dz)
      if (d > shrink * 4) {
        p.x += (dx / d) * shrink
        p.y += (dz / d) * shrink
      }
    }
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n]
      area2 += p.x * q.y - q.x * p.y
    }
    const ccw = area2 > 0

    // ---- 壁 ----
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n]
      const b0 = pushV(p.x, 0, p.y, sd)
      const b1 = pushV(q.x, 0, q.y, sd)
      const t1 = pushV(q.x, h, q.y, sd)
      const t0 = pushV(p.x, h, p.y, sd)
      if (!ccw) index.set([b0, b1, t1, b0, t1, t0], ip)
      else index.set([b0, t1, b1, b0, t0, t1], ip)
      ip += 6
    }

    // ---- 屋根 ----
    const first = vp
    for (let i = 0; i < n; i++) pushV(pts[i].x, h, pts[i].y, sd)
    let faces: number[][] = []
    try {
      faces = ShapeUtils.triangulateShape(pts.slice(), [])
    } catch {
      faces = []
    }
    for (const f of faces) {
      if (ip + 3 > index.length) break
      const a = pts[f[0]], bb = pts[f[1]], c = pts[f[2]]
      if (!a || !bb || !c) continue
      const cross = (bb.x - a.x) * (c.y - a.y) - (bb.y - a.y) * (c.x - a.x)
      if (cross < 0) index.set([first + f[0], first + f[1], first + f[2]], ip)
      else index.set([first + f[0], first + f[2], first + f[1]], ip)
      ip += 3
    }

    if (h >= 60) beacons.push(mx, h + 0.6, mz)
    if (h >= 8) {
      // 屋上設備を置くための情報。広さは頂点までの最大距離ではなく
      // 中心から壁（辺）までの最短距離にする（細長い建物で設備が屋上からはみ出さないため）
      let rad = Infinity
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n]
        const abx = b.x - a.x, abz = b.y - a.y
        const len2 = abx * abx + abz * abz
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((mx - a.x) * abx + (mz - a.y) * abz) / len2)) : 0
        rad = Math.min(rad, Math.hypot(mx - (a.x + abx * t), mz - (a.y + abz * t)))
      }
      rooftops.push(mx, h, mz, jitter, Number.isFinite(rad) ? rad : 0)
    }
  }

  return {
    key,
    count,
    position,
    normal: new Int16Array(0),
    seed,
    index: index.slice(0, ip),
    scale: 1,
    originX,
    originZ,
    beacons: new Float32Array(beacons),
    rooftops: new Float32Array(rooftops),
  }
}
