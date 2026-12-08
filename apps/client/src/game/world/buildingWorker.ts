/**
 * 建物タイル（足元の形＋高さ）から「豆腐」の形状データを作る Web Worker。
 * 重い計算（屋根の三角形分割など）を画面の処理と分けて、カクつきを防ぐ。
 */
import { ShapeUtils, Vector2 } from 'three'

export interface BuildingRequest {
  key: string
  buffer: ArrayBuffer
}

export interface BuildingResult {
  key: string
  count: number
  position: Float32Array
  normal: Int8Array
  uv: Float32Array
  seed: Float32Array
  index: Uint32Array
  /** 屋上の航空障害灯（高さ60m以上の建物）: x, y, z の並び */
  beacons: Float32Array
}

function hashKey(key: string): number {
  let h = 2166136261
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  return (h >>> 0) / 4294967296
}

self.onmessage = (ev: MessageEvent<BuildingRequest>) => {
  const { key, buffer } = ev.data
  const dv = new DataView(buffer)
  const count = dv.getUint32(4, true)

  // まず必要な頂点数を数える
  let o = 8
  let verts = 0
  let tris = 0
  for (let i = 0; i < count; i++) {
    const n = dv.getUint16(o, true)
    o += 4 + n * 8
    verts += n * 4 + n
    tris += n * 2 + (n - 2)
  }

  const position = new Float32Array(verts * 3)
  const normal = new Int8Array(verts * 3)
  const uv = new Float32Array(verts * 2)
  const seed = new Float32Array(verts)
  const index = new Uint32Array(tris * 3)
  const beacons: number[] = []
  let vp = 0 // 頂点の番号
  let ip = 0 // index の位置
  const base = hashKey(key)

  const pushV = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, sd: number) => {
    position[vp * 3] = x
    position[vp * 3 + 1] = y
    position[vp * 3 + 2] = z
    normal[vp * 3] = Math.round(nx * 127)
    normal[vp * 3 + 1] = Math.round(ny * 127)
    normal[vp * 3 + 2] = Math.round(nz * 127)
    uv[vp * 2] = u
    uv[vp * 2 + 1] = v
    seed[vp] = sd
    return vp++
  }

  o = 8
  const pts: Vector2[] = []
  for (let b = 0; b < count; b++) {
    const n = dv.getUint16(o, true)
    // 隣どうしで屋上の高さがぴったり同じだとチラつくので、建物ごとにほんの少しずらす
    // 建物ごとにばらばらの値（0〜1）
    const jitter = ((Math.imul(b + 1, 2654435761) >>> 0) % 10007) / 10007
    const h = dv.getUint16(o + 2, true) / 10 + jitter * 0.6
    o += 4
    pts.length = 0
    let area2 = 0
    let cx = 0
    let cz = 0
    for (let i = 0; i < n; i++) {
      const x = dv.getFloat32(o, true)
      const z = dv.getFloat32(o + 4, true)
      o += 8
      pts.push(new Vector2(x, z))
      cx += x
      cz += z
    }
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
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n]
      area2 += p.x * q.y - q.x * p.y
    }
    // seed = 建物の高さ（整数部分）＋ 乱数（小数部分）。シェーダーで外壁パターンを選ぶのに使う
    const sd = Math.floor(Math.min(h, 999)) + ((base + b * 0.6180339887) % 1)
    const ccw = area2 > 0

    // ---- 壁 ----
    let perim = 0
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n]
      const dx = q.x - p.x, dz = q.y - p.y
      const len = Math.hypot(dx, dz) || 1
      // 外向きの法線
      const nx = ccw ? dz / len : -dz / len
      const nz = ccw ? -dx / len : dx / len
      const b0 = pushV(p.x, 0, p.y, nx, 0, nz, perim, 0, sd)
      const b1 = pushV(q.x, 0, q.y, nx, 0, nz, perim + len, 0, sd)
      const t1 = pushV(q.x, h, q.y, nx, 0, nz, perim + len, h, sd)
      const t0 = pushV(p.x, h, p.y, nx, 0, nz, perim, h, sd)
      if (!ccw) {
        index.set([b0, b1, t1, b0, t1, t0], ip)
      } else {
        index.set([b0, t1, b1, b0, t0, t1], ip)
      }
      ip += 6
      perim += len
    }

    // ---- 屋根 ----
    const first = vp
    for (let i = 0; i < n; i++) pushV(pts[i].x, h, pts[i].y, 0, 1, 0, 0, -1, sd)
    let faces: number[][] = []
    try {
      faces = ShapeUtils.triangulateShape(pts, [])
    } catch {
      faces = []
    }
    for (const f of faces) {
      if (ip + 3 > index.length) break
      const a = pts[f[0]], bb = pts[f[1]], c = pts[f[2]]
      const cross = (bb.x - a.x) * (c.y - a.y) - (bb.y - a.y) * (c.x - a.x)
      if (cross < 0) index.set([first + f[0], first + f[1], first + f[2]], ip)
      else index.set([first + f[0], first + f[2], first + f[1]], ip)
      ip += 3
    }

    if (h >= 60) beacons.push(cx / n, h + 0.6, cz / n)
  }

  const result: BuildingResult = {
    key,
    count,
    position,
    normal,
    uv,
    seed,
    index: index.subarray(0, ip),
    beacons: new Float32Array(beacons),
  }
  ;(self as unknown as Worker).postMessage(result, [
    position.buffer,
    normal.buffer,
    uv.buffer,
    seed.buffer,
    result.index.buffer,
    result.beacons.buffer,
  ])
}
