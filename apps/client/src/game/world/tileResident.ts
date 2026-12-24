/**
 * タイル常駐管理の純粋ロジック（土地利用・鉄道の L3 対策、docs/r4-muse41.md）。
 *
 * エリア拡大前提で全域常駐を避けるため、詳細タイルは「近傍だけ構築し、
 * 遠方は破棄し、キャッシュには上限がある」形に統一する。ここには
 * THREE に依存しない判定だけを置き、tools/test-r4-muse41-landuse-rail.ts
 * で単体検証できるようにする。
 */

/** タイルキー "tx_tz"（tx = floor(x / cell), tz = floor(z / cell)） */
export function tileKey(tx: number, tz: number): string {
  return `${tx}_${tz}`
}

export function parseTileKey(key: string): [number, number] {
  const i = key.indexOf('_')
  return [Number(key.slice(0, i)), Number(key.slice(i + 1))]
}

/** 点が属するタイルキー */
export function tileKeyAt(x: number, z: number, cell: number): string {
  return tileKey(Math.floor(x / cell), Math.floor(z / cell))
}

/**
 * 中心 (cx, cz) から radius 以内に少しでも入るタイルキー一覧。
 * tileSet が与えられたら存在するタイルだけ返す（空セルを取得しない）。
 * 返り値は中心に近い順（構築キューをそのまま近傍優先にできる）。
 */
export function tilesInRadius(
  cell: number,
  tileSet: ReadonlySet<string> | null,
  cx: number,
  cz: number,
  radius: number,
): string[] {
  const tx0 = Math.floor((cx - radius) / cell)
  const tx1 = Math.floor((cx + radius) / cell)
  const tz0 = Math.floor((cz - radius) / cell)
  const tz1 = Math.floor((cz + radius) / cell)
  const found: { key: string; d2: number }[] = []
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) {
      const nx = Math.max(tx * cell, Math.min(cx, (tx + 1) * cell))
      const nz = Math.max(tz * cell, Math.min(cz, (tz + 1) * cell))
      const d2 = (nx - cx) ** 2 + (nz - cz) ** 2
      if (d2 > radius * radius) continue
      const key = tileKey(tx, tz)
      if (tileSet && !tileSet.has(key)) continue
      found.push({ key, d2 })
    }
  }
  found.sort((a, b) => a.d2 - b.d2)
  return found.map((f) => f.key)
}

/** タイル中心までの距離 */
export function tileCenterDistance(key: string, cell: number, cx: number, cz: number): number {
  const [tx, tz] = parseTileKey(key)
  return Math.hypot((tx + 0.5) * cell - cx, (tz + 0.5) * cell - cz)
}

/**
 * 上限つき LRU キャッシュ（L5: キャッシュ上限設定）。
 * 件数上限と推定バイト上限の両方で古い順に捨てる。捨てた分は
 * 再取得すれば済むもの（タイル JSON の compact 化済みデータ等）に使う。
 */
export class BoundedLruCache<V> {
  private map = new Map<string, { value: V; bytes: number }>()
  private totalBytes = 0
  evictions = 0

  constructor(
    readonly maxEntries: number,
    readonly maxBytes: number,
  ) {}

  get size(): number {
    return this.map.size
  }

  get bytes(): number {
    return this.totalBytes
  }

  get(key: string): V | undefined {
    const e = this.map.get(key)
    if (!e) return undefined
    // 最近使ったものを古い順の破棄から守る（境界を行き来しても再取得しない）
    this.map.delete(key)
    this.map.set(key, e)
    return e.value
  }

  has(key: string): boolean {
    return this.map.has(key)
  }

  set(key: string, value: V, bytes: number): void {
    const old = this.map.get(key)
    if (old) {
      this.totalBytes -= old.bytes
      this.map.delete(key)
    }
    this.map.set(key, { value, bytes })
    this.totalBytes += bytes
    while (this.map.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined || oldest === key) break
      const e = this.map.get(oldest)!
      this.totalBytes -= e.bytes
      this.map.delete(oldest)
      this.evictions++
    }
  }

  delete(key: string): boolean {
    const e = this.map.get(key)
    if (!e) return false
    this.totalBytes -= e.bytes
    return this.map.delete(key)
  }

  clear(): void {
    this.map.clear()
    this.totalBytes = 0
  }

  keys(): string[] {
    return [...this.map.keys()]
  }
}

/**
 * タイル境界をまたぐ要素の重複排除。
 * 大きなポリゴンは交わる全タイルに入っているため、最初に構築した
 * タイルが所有者になり、他タイルでは描かない（二重描画・z-fighting 回避）。
 * 所有タイルが破棄されたら、残っているタイルのうち1つを再構築対象として
 * 返す（欠落させない）。ジャンプ・復帰でも同じ経路で再所有される。
 */
export class TileDedup {
  private owner = new Map<number, string>()
  private members = new Map<string, Set<number>>()

  /** tileKey の要素 id 一覧を登録し、このタイルが描くべき id だけ返す */
  claim(tileKey: string, ids: Iterable<number>): number[] {
    const set = new Set(ids)
    this.members.set(tileKey, set)
    const mine: number[] = []
    for (const id of set) {
      if (!this.owner.has(id)) {
        this.owner.set(id, tileKey)
        mine.push(id)
      } else if (this.owner.get(id) === tileKey) {
        mine.push(id)
      }
    }
    return mine
  }

  /**
   * タイルを破棄する。所有していた要素のうち、他の常駐タイルにも
   * 入っているものは所有権を移し、そのタイルキーを再構築対象として返す。
   */
  release(tileKey: string): string[] {
    const set = this.members.get(tileKey)
    this.members.delete(tileKey)
    if (!set) return []
    const rebuild = new Set<string>()
    for (const id of set) {
      if (this.owner.get(id) !== tileKey) continue
      this.owner.delete(id)
      for (const [other, otherSet] of this.members) {
        if (otherSet.has(id)) {
          this.owner.set(id, other)
          rebuild.add(other)
          break
        }
      }
    }
    return [...rebuild]
  }

  /** 登録済みタイルキー（常駐でなくなった登録の掃除用） */
  keys(): string[] {
    return [...this.members.keys()]
  }

  get ownedCount(): number {
    return this.owner.size
  }

  get tileCount(): number {
    return this.members.size
  }
}

/**
 * 折れ線（[x, y, z, ...]）をセル境界で切り分け、セルごとの小片にする。
 * 鉄道区間は長いものが何十kmもあり、そのまま1タイルへ入れると
 * 遠方タイルの表示判定で近傍部分まで消えてしまうため、境界で切って
 * 各小片を自分のセルへ入れる。境界点は線形補間で共有するので
 * 小片の合計長は元の長さと一致する（欠落・重複なし）。
 * 返り値: セルキー -> 小片の pts 配列（[x, y, z, ...]）の配列
 */
export function splitPolylineByCell(pts: ArrayLike<number>, cell: number): Map<string, number[][]> {
  const out = new Map<string, number[][]>()
  const pushPiece = (key: string, piece: number[]) => {
    if (piece.length < 6) return
    let arr = out.get(key)
    if (!arr) out.set(key, (arr = []))
    arr.push(piece)
  }
  for (let i = 0; i + 5 < pts.length; i += 3) {
    let ax = pts[i]
    let ay = pts[i + 1]
    let az = pts[i + 2]
    const bx = pts[i + 3]
    const by = pts[i + 4]
    const bz = pts[i + 5]
    // 線分がセル境界をまたぐたびに切る（最大でまたぐセル数ぶん）
    for (let guard = 0; guard < 10000; guard++) {
      const keyA = tileKeyAt(ax, az, cell)
      const keyB = tileKeyAt(bx, bz, cell)
      if (keyA === keyB) {
        pushPiece(keyA, [ax, ay, az, bx, by, bz])
        break
      }
      // 次の境界までのパラメータ t（x 方向・z 方向の小さい方）
      const dx = bx - ax
      const dz = bz - az
      let t = 1
      if (dx > 0) t = Math.min(t, ((Math.floor(ax / cell) + 1) * cell - ax) / dx)
      else if (dx < 0) t = Math.min(t, (Math.floor(ax / cell) * cell - ax) / dx)
      if (dz > 0) t = Math.min(t, ((Math.floor(az / cell) + 1) * cell - az) / dz)
      else if (dz < 0) t = Math.min(t, (Math.floor(az / cell) * cell - az) / dz)
      // 境界ちょうどに居る場合は微小に進めて無限ループを避ける
      if (!(t > 0)) t = 1e-12
      if (t >= 1) {
        pushPiece(keyA, [ax, ay, az, bx, by, bz])
        break
      }
      const mx = ax + dx * t
      const my = ay + (by - ay) * t
      const mz = az + dz * t
      pushPiece(keyA, [ax, ay, az, mx, my, mz])
      // 境界の向こう側へ僅かに寄せて次セルの判定を安定させる
      ax = mx + dx * 1e-12
      ay = my
      az = mz + dz * 1e-12
    }
  }
  // 連続する小片（同じセル・端点一致）を1本につなぎ直す。
  // つながないと橋脚・電柱の間隔が線分ごとにリセットされてしまう。
  for (const [key, pieces] of out) {
    const merged: number[][] = []
    for (const piece of pieces) {
      const last = merged[merged.length - 1]
      if (
        last &&
        Math.abs(last[last.length - 3] - piece[0]) < 1e-6 &&
        Math.abs(last[last.length - 1] - piece[2]) < 1e-6
      ) {
        for (let j = 3; j < piece.length; j++) last.push(piece[j])
      } else {
        merged.push([...piece])
      }
    }
    out.set(key, merged)
  }
  return out
}
