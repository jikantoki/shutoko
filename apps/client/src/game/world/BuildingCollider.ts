/**
 * 建物の当たり判定。
 *
 * 車の近く（半径 300m）の建物タイルについて、足元の形（LOD1 の多角形）と高さを読み込んでおき、
 * 車体の四隅が建物の中に入ったら外へ押し出す。
 * 道路の上は建物より優先する（データのずれで建物が道路にはみ出していても、道路は走れる）。
 */
import type { TileInfo } from './Buildings.ts'
import { isRoadStructureBuilding } from './roadStructuresData.ts'
import { footprintCoversTollZone } from './tollZone.ts'

const CELL = 24
const RADIUS = 300

interface Footprint {
  xs: Float32Array
  zs: Float32Array
  height: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  /** 読み込み開始順。セル内の並びを全再構築時と同じに保つため（差分更新でも
   * 重なった建物のどちらを先に返すかが変わらない） */
  seq: number
}

interface Tile {
  list: Footprint[]
}

/** 押し出す向きと量 */
export interface BuildingPush {
  /** 外へ向かう単位ベクトル */
  nx: number
  nz: number
  /** めり込んだ深さ（m） */
  depth: number
}

export class BuildingCollider {
  private tiles = new Map<string, Tile | 'loading'>()
  private cells = new Map<number, Footprint[]>()
  private seq = 0
  /** 通信失敗したタイルの再試行時刻（HTTPエラーはデータ無しとして再試行しない） */
  private retryAt = new Map<string, number>()
  /** 読み込み中タイルのキャンセル用（遠方ジャンプで不要になった取得を止める） */
  private aborts = new Map<string, AbortController>()
  private lastX = 0
  private lastZ = 0
  private hasView = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private baseUrl: string,
    private index: () => TileInfo[],
    private tileSize: number,
  ) {}

  /** 車の近くのタイルを読み込み、遠いものを捨てる（0.5秒に1回くらい呼ぶ） */
  update(x: number, z: number): void {
    this.lastX = x
    this.lastZ = z
    this.hasView = true
    const ts = this.tileSize
    const want = new Set<string>()
    const now = performance.now()
    for (const t of this.index()) {
      const dx = (t.x + 0.5) * ts - x
      const dz = (t.z + 0.5) * ts - z
      const limit = RADIUS + ts * 0.71
      if (dx > limit || dx < -limit || dz > limit || dz < -limit) continue
      if (Math.hypot(dx, dz) - ts * 0.71 > RADIUS) continue
      const key = `${t.x}_${t.z}`
      want.add(key)
      if (!this.tiles.has(key) && now >= (this.retryAt.get(key) ?? 0)) {
        this.load(key, (t.lod2 ?? 0) > 0)
      }
    }
    for (const [key, tile] of this.tiles) {
      if (want.has(key)) continue
      this.tiles.delete(key)
      this.retryAt.delete(key)
      this.aborts.get(key)?.abort()
      this.aborts.delete(key)
      if (tile !== 'loading') this.removeFromCells(tile.list)
    }
    this.scheduleRetry()
  }

  /** 再試行時刻に巡回を待たず取り直す（低FPS・静止中でも判定が戻る） */
  private scheduleRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (!this.hasView || this.retryAt.size === 0) return
    const now = performance.now()
    let earliest = Infinity
    for (const at of this.retryAt.values()) earliest = Math.min(earliest, at)
    if (!Number.isFinite(earliest)) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.update(this.lastX, this.lastZ)
    }, Math.max(0, earliest - now))
  }

  private async load(key: string, hasLod2: boolean): Promise<void> {
    this.tiles.set(key, 'loading')
    const seq = ++this.seq
    const files = [`${this.baseUrl}/${key}.bin`]
    // LOD2 がある建物は別のファイル（_h）に箱の形が入っている
    if (hasLod2) files.push(`${this.baseUrl}/${key}_h.bin`)
    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null
    if (abort) this.aborts.set(key, abort)
    let networkError = false
    // 2ファイルは並行取得する（結果の並びはファイル順に保つため判定は不変）。
    // 完了した時点でセルへ登録するので、描画フレームや巡回は待たない。
    const parts = await Promise.all(files.map(async (f): Promise<Footprint[]> => {
      try {
        const res = await fetch(f, abort ? { signal: abort.signal } : undefined)
        if (!res.ok) return []
        return parse(await res.arrayBuffer(), seq)
      } catch {
        if (!abort?.signal.aborted) networkError = true
        return []
      }
    }))
    if (this.aborts.get(key) === abort) this.aborts.delete(key)
    if (this.tiles.get(key) !== 'loading') return // 読み込み中に遠くへ行った
    const list: Footprint[] = []
    for (const part of parts) for (const fp of part) list.push(fp)
    // 片方だけ読めた場合も中途半端な判定で固定せず、丸ごと取り直す
    if (networkError) {
      this.tiles.delete(key)
      this.retryAt.set(key, performance.now() + 5000)
      this.scheduleRetry()
      return
    }
    this.retryAt.delete(key)
    this.tiles.set(key, { list })
    this.addToCells(list)
  }

  /**
   * セル索引への差分追加・削除（2026-12-24）。以前はタイル1枚の増減でも
   * 全footprint×全セルを再構築していた。セル内の並びは seq（読み込み開始順）で
   * 全再構築時と同じに保つので、重なった建物の判定結果は変わらない。
   */
  private addToCells(list: Footprint[]): void {
    for (const f of list) {
      for (let cx = Math.floor(f.minX / CELL); cx <= Math.floor(f.maxX / CELL); cx++) {
        for (let cz = Math.floor(f.minZ / CELL); cz <= Math.floor(f.maxZ / CELL); cz++) {
          const k = (cx + 32768) * 65536 + (cz + 32768)
          let l = this.cells.get(k)
          if (!l) this.cells.set(k, (l = []))
          // seq の昇順を保つ位置へ入れる（同じタイル内は元の順序のまま末尾側へ）
          let at = l.length
          while (at > 0 && l[at - 1].seq > f.seq) at--
          l.splice(at, 0, f)
        }
      }
    }
  }

  private removeFromCells(list: Footprint[]): void {
    for (const f of list) {
      for (let cx = Math.floor(f.minX / CELL); cx <= Math.floor(f.maxX / CELL); cx++) {
        for (let cz = Math.floor(f.minZ / CELL); cz <= Math.floor(f.maxZ / CELL); cz++) {
          const k = (cx + 32768) * 65536 + (cz + 32768)
          const l = this.cells.get(k)
          if (!l) continue
          const at = l.indexOf(f)
          if (at >= 0) l.splice(at, 1)
          if (l.length === 0) this.cells.delete(k)
        }
      }
    }
  }

  /**
   * 点 (x, z)（高さ y）が建物の中なら、一番近い壁から外へ出る向きと深さを返す。
   */
  test(x: number, z: number, y: number): BuildingPush | null {
    const list = this.cells.get((Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768))
    if (!list) return null
    for (const f of list) {
      if (x < f.minX || x > f.maxX || z < f.minZ || z > f.maxZ) continue
      if (y > f.height + 0.3 || y < -1.5) continue
      if (!inside(f, x, z)) continue
      // 一番近い辺（比較は距離の二乗で。平方根は最後に1回だけ）
      let best2 = Infinity, bx = 0, bz = 0
      const n = f.xs.length
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = f.xs[j], az = f.zs[j]
        const sx = f.xs[i] - ax, sz = f.zs[i] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        const px = ax + sx * t, pz = az + sz * t
        const dx = px - x, dz = pz - z
        const d2 = dx * dx + dz * dz
        if (d2 < best2) {
          best2 = d2
          bx = px
          bz = pz
        }
      }
      if (best2 === Infinity) continue
      const best = Math.sqrt(best2)
      const d = best || 1e-3
      return { nx: (bx - x) / d, nz: (bz - z) / d, depth: best }
    }
    return null
  }
}

function inside(f: Footprint, x: number, z: number): boolean {
  let c = false
  const n = f.xs.length
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const zi = f.zs[i], zj = f.zs[j]
    if (zi > z !== zj > z && x < ((f.xs[j] - f.xs[i]) * (z - zi)) / (zj - zi) + f.xs[i]) c = !c
  }
  return c
}

/** BLD1（足元の形と高さ）を読む */
function parse(buf: ArrayBuffer, seq: number): Footprint[] {
  const dv = new DataView(buf)
  // LOD1 の足元（BLU1 = 用途クラスつきの今の形式、BLD1 = 旧形式）
  const magic = buf.byteLength >= 8 ? String.fromCharCode(...new Uint8Array(buf, 0, 4)) : ''
  if (magic !== 'BLD1' && magic !== 'BLU1') return []
  const headLen = magic === 'BLU1' ? 6 : 4
  const count = dv.getUint32(4, true)
  const out: Footprint[] = []
  let o = 8
  for (let b = 0; b < count; b++) {
    const n = dv.getUint16(o, true)
    const height = dv.getUint16(o + 2, true) / 10
    o += headLen
    const xs = new Float32Array(n), zs = new Float32Array(n)
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < n; i++) {
      xs[i] = dv.getFloat32(o, true)
      zs[i] = dv.getFloat32(o + 4, true)
      o += 8
      minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i])
      minZ = Math.min(minZ, zs[i]); maxZ = Math.max(maxZ, zs[i])
    }
    // 高架・JCT の構造物を建物として拾った棟は当たり判定にも入れない
    // （描画側 buildingGeometry と同じ表で除く。路面の上の箱に押し出されないため）
    let cx = 0, cz = 0
    for (let i = 0; i < n; i++) { cx += xs[i]; cz += zs[i] }
    if (n > 0 && isRoadStructureBuilding(cx / n, cz / n, height)) continue
    // 料金所キャノピーを建物として拾った棟も入れない（描画側 buildingGeometry と
    // 同じ条件。高さ4m超22m以下で足元が料金所ゾーンを覆う棟。tollZone.ts）
    if (height > 4 && height <= 22 && footprintCoversTollZone(xs, zs)) continue
    out.push({ xs, zs, height, minX, maxX, minZ, maxZ, seq })
  }
  return out
}
