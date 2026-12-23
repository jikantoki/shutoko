/**
 * 建物タイルから、描画用の形状データを作る。
 * ふだんは Web Worker（buildingWorker.ts）で動かし、Worker が使えない環境ではメインの処理で動かす。
 *
 *   BLU1（LOD1）… 足元の形＋高さから「豆腐」を組み立てる（用途クラス＋建物分類付き）
 *   BLU3（LOD2）… 変換ツールが作った三角形をそのまま使う（位置は 2cm 単位の整数）
 *   旧形式 BLD1 / BLD2（用途なし）・BLU2（分類なし）も読める。
 *   分類が無い旧データは用途と高さ・足元面積から推定する（確度C）
 *
 * 窓の位置はシェーダーで「面の向き」と位置から計算する。面の向き（法線）はここで三角形から求める。
 * （シェーダーで位置の変化から求めると、座標が大きい場所で誤差が出て窓がザラつくため）
 * seed = 建物の高さ(m) × 256 + 乱数上位4bit × 16 + 用途クラス(0〜11)。外壁パターンを選ぶのに使う。
 * seed2 = 建物ごとの16bit値。上位3bitが建物分類（一軒家／アパート寄り／
 * マンション寄り／その他）、次の2bitが規模、残り11bitが乱数（2026-12-23。
 * 以前は16bit全部が乱数だった。11bitでも壁色・窓格子の位相の繰り返しは目立たない）。
 * seed の乱数が4bit（16通り）しかなく壁色・窓格子の位相が繰り返して見えたため、
 * 足元の外接矩形の中心から作って足した。
 * データ形式は変えず、形状づくりのときに生成する。LOD1 は足元の外接矩形、
 * LOD2 は三角形でつながった頂点の塊（≒1棟）の外接矩形から作るので、
 * 中心が1m単位で一致する限り LOD 切替でも同じ値になる。
 */
import { ShapeUtils, Vector2 } from 'three'
import { insideLandmarkHide } from './landmarkRegistry.ts'
import { insideTollBoothZone } from './tollBoothsData.ts'
import { footprintCoversTollZone, triangleHitsTollZoneWide } from './tollZone.ts'
import { insideRoadStructure, isRoadStructureBuilding } from './roadStructuresData.ts'
import {
  buildingScale,
  classifyBuilding,
  packSeed2,
  unpackUsageField,
} from '../../../../../packages/shared/src/buildingClass.ts'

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
  /** 上位3bit分類＋2bit規模＋11bit乱数（壁色の色相・階高/窓間隔・格子の位相のばらつき用） */
  seed2: Uint16Array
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

/**
 * 建物ごとの16bit乱数。足元の外接矩形の中心（1m単位に丸める）から決める。
 * LOD1（足元の形）と LOD2（三角形の塊）で中心がそろえば同じ値になる。
 */
function buildingSeed2(cx: number, cz: number): number {
  let h = Math.imul(Math.round(cx) | 0, 73856093) ^ Math.imul(Math.round(cz) | 0, 19349663)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return h & 0xffff
}

/**
 * LOD2 の頂点ごとに seed2 を付ける。三角形でつながった頂点の塊を1棟とみなし、
 * その外接矩形の中心から乱数を決める（隣と頂点を共有する棟はまとめて1つになる）。
 */
function lod2Seed2(position: Uint16Array, index: Uint32Array, originX: number, originZ: number): Uint16Array {
  const vc = position.length / 3
  const parent = new Int32Array(vc)
  for (let i = 0; i < vc; i++) parent[i] = i
  const find = (a: number): number => {
    let r = a
    while (parent[r] !== r) r = parent[r]
    while (parent[a] !== r) { const nxt = parent[a]; parent[a] = r; a = nxt }
    return r
  }
  for (let t = 0; t + 2 < index.length; t += 3) {
    const ra = find(index[t]), rb = find(index[t + 1]), rc = find(index[t + 2])
    if (ra !== rb) parent[rb] = ra
    if (ra !== rc) parent[rc] = ra
  }
  const bounds = new Map<number, [number, number, number, number]>()
  for (let i = 0; i < vc; i++) {
    const r = find(i)
    const x = position[i * 3] * 0.02 + originX
    const z = position[i * 3 + 2] * 0.02 + originZ
    const b = bounds.get(r)
    if (!b) bounds.set(r, [x, x, z, z])
    else { if (x < b[0]) b[0] = x; if (x > b[1]) b[1] = x; if (z < b[2]) b[2] = z; if (z > b[3]) b[3] = z }
  }
  const out = new Uint16Array(vc)
  const cache = new Map<number, number>()
  for (let i = 0; i < vc; i++) {
    const r = find(i)
    let v = cache.get(r)
    if (v === undefined) {
      const b = bounds.get(r)!
      v = buildingSeed2((b[0] + b[1]) / 2, (b[2] + b[3]) / 2)
      cache.set(r, v)
    }
    out[i] = v
  }
  return out
}

export function buildTile(key: string, buffer: ArrayBuffer): BuildingResult {
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4))
  const r =
    magic === 'BLD2' || magic === 'BLU2' || magic === 'BLU3'
      ? buildLod2(key, buffer, magic)
      : buildLod1(key, buffer, magic === 'BLU1')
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

function buildLod2(key: string, buffer: ArrayBuffer, magic: string): BuildingResult {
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
  // 頂点ごとの分類・規模（seed2 の上位ビットへ詰める分）
  const clsScale = new Uint16Array(vc)
  if (magic === 'BLD2') {
    // 旧形式は乱数の下位4bitが用途ではないので、不明（0）にそろえる
    for (let i = 0; i < vc; i++) seed[i] &= 0xfff0
  }
  for (let i = 0; i < vc; i++) {
    const height = Math.floor(seed[i] / 256)
    const usage = seed[i] & 15
    let cls: number
    if (magic === 'BLU3') {
      // BLU3 の seed 下位: 乱数1bit × 128 + 分類3bit × 16 + 用途
      cls = (seed[i] >> 4) & 7
    } else {
      // BLU2 / BLD2 は分類が無いため用途と高さから推定する（確度C）
      cls = classifyBuilding({ usage, usageKnown: false, height, area: 0 }).cls
    }
    clsScale[i] = packSeed2(0, cls, buildingScale(height, 0))
    // シェーダー側の seed 解釈（乱数4bit × 16 + 用途）にそろえ直す。
    // 乱数4bitは分類で上書きされていた分を高さと用途から作り直す
    const rand4 = (height * 7 + usage * 5 + cls * 3) & 15
    seed[i] = height * 256 + rand4 * 16 + usage
  }
  o += vc * 2
  if (o % 4) o += 4 - (o % 4)
  let index = new Uint32Array(buffer.slice(o, o + ic * 4))
  // ランドマーク登録簿の hide 楕円内にある三角形は描かない
  // （東京タワー・都庁など、型別生成器で作り直す建物と二重にしないため）。
  // 料金所ゾーン内の三角形も描かない（PLATEAU が料金所キャノピーを建物として
  // 拾って車線に被る分。料金所の見た目は TollBooths.ts が専用に作る）。
  // 高架・JCT の構造物そのものを建物として拾った棟（roadStructuresData.ts。
  // 京橋JCT付近・銀座南・八重洲など）の三角形も描かない
  {
    const kept: number[] = []
    for (let t = 0; t + 2 < index.length; t += 3) {
      let cx = 0
      let cz = 0
      let maxY = 0
      for (let k = 0; k < 3; k++) {
        const vi = index[t + k] * 3
        cx += position[vi] * 0.02 + originX
        cz += position[vi + 2] * 0.02 + originZ
        const y = position[vi + 1] * 0.02
        if (y > maxY) maxY = y
      }
      cx /= 3
      cz /= 3
      // 料金所ゾーンでも天端が22m超の三角形は残す（隣の高いビルの壁に穴を
      // 開けないため。キャノピー由来の建物は実測で高さ18.6m以下）。
      // 以前は重心の高さで判定していたため、高いビルの壁の三角形
      // （重心だけ22m以下）まで切れて穴が開く恐れがあった。天端で見る。
      // ゾーンは三角形単位用に広げたものを使う（tollBoothsData.ts の wide。
      // 狭いゾーンではキャノピーの側壁・屋根が外に残っていた）
      // 重心だけでなく三角形そのものがゾーンと交わるかでも見る
      // （大きな屋根三角形・壁の線分は重心が外でも車線に被るため。tollZone.ts）
      const toll =
        maxY <= 22 &&
        (insideTollBoothZone(cx, cz, true) ||
          triangleHitsTollZoneWide(
            [
              position[index[t] * 3] * 0.02 + originX,
              position[index[t + 1] * 3] * 0.02 + originX,
              position[index[t + 2] * 3] * 0.02 + originX,
            ],
            [
              position[index[t] * 3 + 2] * 0.02 + originZ,
              position[index[t + 1] * 3 + 2] * 0.02 + originZ,
              position[index[t + 2] * 3 + 2] * 0.02 + originZ,
            ],
          ))
      // 道路構造物は足元ポリゴンの中の、天端が構造物の高さ＋2m 以下の三角形だけ消す
      // （重なった隣の高いビルの壁は残す）
      const structure = !toll && maxY <= 26 ? insideRoadStructure(cx, cz) : null
      if (!insideLandmarkHide(cx, cz) && !toll && !(structure && maxY <= structure.h + 2)) {
        kept.push(index[t], index[t + 1], index[t + 2])
      }
    }
    if (kept.length !== index.length) index = new Uint32Array(kept)
  }
  o += ic * 4
  const beacons = new Float32Array(buffer.slice(o, o + bc * 12))
  const seed2raw = lod2Seed2(position, index, originX, originZ)
  const seed2 = new Uint16Array(vc)
  for (let i = 0; i < vc; i++) seed2[i] = clsScale[i] | (seed2raw[i] & 0x7ff)
  return { key, count, position, normal: new Int16Array(0), seed, seed2, index, scale: 0.02, originX, originZ, beacons, rooftops: new Float32Array(0) }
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
  const seed2 = new Uint16Array(verts)
  const index = new Uint32Array(tris * 3)
  const beacons: number[] = []
  const rooftops: number[] = []
  let vp = 0
  let ip = 0

  // 原点は最初の建物の位置（座標を小さくして、窓の計算の誤差を減らす）
  const originX = count > 0 ? Math.round(dv.getFloat32(8 + headSize, true)) : 0
  const originZ = count > 0 ? Math.round(dv.getFloat32(12 + headSize, true)) : 0
  const pushV = (x: number, y: number, z: number, sd: number, sd2: number) => {
    position[vp * 3] = x - originX
    position[vp * 3 + 1] = y
    position[vp * 3 + 2] = z - originZ
    seed[vp] = sd
    seed2[vp] = sd2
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
    const field = hasUsage ? unpackUsageField(dv.getUint16(o + 4, true)) : { usage: 0, cls: 0, scale: 0, confidence: 0 }
    const usage = field.usage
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
    // 高さ4m超22m以下のものだけを対象にする）。
    // 重心・頂点がゾーン外でも、足元ポリゴンがゾーンを実質的に覆う棟は消す
    // （玉川料金所の両方向をまたぐ細長い棟が残っていた。tollZone.ts）
    if (
      baseH > 4 &&
      baseH <= 22 &&
      (insideTollBoothZone(cx / n, cz / n) ||
        xs.some((x, i) => insideTollBoothZone(x, zs[i])) ||
        footprintCoversTollZone(xs, zs))
    )
      continue
    // 高架・JCT の構造物そのものを建物として拾った棟は描かない
    // （roadStructuresData.ts。中心と高さの一致で見分けるので隣の棟は消えない）
    if (isRoadStructureBuilding(cx / n, cz / n, baseH)) continue
    const sd = Math.min(255, Math.floor(baseH)) * 256 + (buildingRandom(xs, zs) & 0xf0) + usage
    // 分類が詰まっていない旧タイルは用途・高さ・足元面積から推定する（確度C）
    let cls = field.cls
    let scaleTier = field.scale
    if (cls === 0) {
      let area2 = 0
      for (let i = 0, j = n - 1; i < n; j = i++) area2 += xs[j] * zs[i] - xs[i] * zs[j]
      const c = classifyBuilding({ usage, usageKnown: false, height: baseH, area: Math.abs(area2) / 2 })
      cls = c.cls
      scaleTier = c.scale
    }
    // seed2 は足元の外接矩形の中心から（LOD2 の塊の外接矩形とそろえるため、縮める前に取る）
    const sd2 = packSeed2(
      buildingSeed2((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2),
      cls,
      scaleTier,
    )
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
      const b0 = pushV(p.x, 0, p.y, sd, sd2)
      const b1 = pushV(q.x, 0, q.y, sd, sd2)
      const t1 = pushV(q.x, h, q.y, sd, sd2)
      const t0 = pushV(p.x, h, p.y, sd, sd2)
      if (!ccw) index.set([b0, b1, t1, b0, t1, t0], ip)
      else index.set([b0, t1, b1, b0, t0, t1], ip)
      ip += 6
    }

    // ---- 屋根 ----
    const first = vp
    for (let i = 0; i < n; i++) pushV(pts[i].x, h, pts[i].y, sd, sd2)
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
    seed2,
    index: index.slice(0, ip),
    scale: 1,
    originX,
    originZ,
    beacons: new Float32Array(beacons),
    rooftops: new Float32Array(rooftops),
  }
}
