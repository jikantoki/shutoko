/**
 * 航空写真の平均色（P5、2026-12-26）。
 *
 * 国土地理院の地理院タイル「全国最新写真（シームレス）」（seamlessphoto、
 * z14〜18）から建物の足元範囲の平均色をデータ生成時に求め、建物タイルの
 * 末尾に append-only の trailer として RGB565（壁・屋根の2色）を足す。
 * 実行時はタイル読み込みに相乗りするだけで、追加の取得はしない。
 *
 * 互換性:
 *   - 旧クライアント＋新データ: magic・件数・既存セクションの配置は変えず、
 *     trailer は旧形式の末尾の後ろに付くだけなので、旧クライアントは
 *     trailer を読まずにそのまま表示できる（壁・屋根は手続き色のまま）。
 *   - 新クライアント＋旧データ: trailer が無ければ全棟 0（=色なし）として
 *     手続き色へフォールバックする。壊れた trailer も同様に無視する。
 *   - 0 は「色なし」の予約値。真っ黒に近い色も 0 にはしない。
 *
 * trailer 形式（リトルエンディアン、旧形式の末尾直後から）:
 *   'AER1' / u16 version(=1) / u16 kind / u32 件数 /
 *   件数 × (u16 壁 RGB565, u16 屋根 RGB565)
 *   kind 1 = LOD1（BLU1）の建物ごと（タイル内の建物順）
 *   kind 2 = LOD2（BLU3）の頂点ごと（頂点順。生成側で足元へ対応付け済み）
 *
 * 出典表示は apps/client/src/pages/CreditsPage.vue（色付きデータを公開する
 * 前に必須。データがまだ無くても表示する）。
 */

export const AERIAL_TRAILER_MAGIC = 'AER1'
export const AERIAL_TRAILER_VERSION = 1
export const AERIAL_KIND_PER_BUILDING = 1
export const AERIAL_KIND_PER_VERTEX = 2
export const AERIAL_TRAILER_HEADER_BYTES = 12

/** trailer 全体のバイト数（件数 count 分） */
export function aerialTrailerBytes(count: number): number {
  return AERIAL_TRAILER_HEADER_BYTES + count * 4
}

/**
 * RGB（各0〜255）を RGB565 へ。0 は「色なし」の予約値なので、
 * 量子化で 0 になる真っ黒は最も暗い緑1段（0x0020）へ寄せる。
 */
export function encodeRgb565(r: number, g: number, b: number): number {
  const r5 = Math.max(0, Math.min(31, Math.round((r / 255) * 31)))
  const g6 = Math.max(0, Math.min(63, Math.round((g / 255) * 63)))
  const b5 = Math.max(0, Math.min(31, Math.round((b / 255) * 31)))
  const v = (r5 << 11) | (g6 << 5) | b5
  return v === 0 ? 0x0020 : v
}

/** RGB565 を 0〜1 の RGB へ（0 は [0,0,0]。色なし判定は値そのもので行う） */
export function decodeRgb565(v: number): [number, number, number] {
  const r5 = (v >> 11) & 31
  const g6 = (v >> 5) & 63
  const b5 = v & 31
  // ビット複製で 255 ちょうどまで届くようにする
  return [((r5 << 3) | (r5 >> 2)) / 255, ((g6 << 2) | (g6 >> 4)) / 255, ((b5 << 3) | (b5 >> 2)) / 255]
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 足元範囲の平均色（航空写真で見えているのは主に屋根）から、屋根色と
 * 壁色を分けて作る。
 *   屋根: 平均色そのまま。ただし緑が支配的なら樹木の被りとみなして
 *         彩度を落とす（屋根が緑一色になるのを防ぐ）。
 *   壁:   航空写真からは壁が見えないため、色相の気配だけ残して彩度を
 *         大きく落とし、明るさを壁らしい範囲（輝度0.27〜0.66）へ寄せる。
 *         暗い瓦屋根の家が真っ黒な壁にならず、明るい屋根の建物は
 *         明るい壁になる、という程度の対応に留める。
 */
export function deriveWallRoof565(avg: readonly [number, number, number]): { wall: number; roof: number } {
  const r = Math.max(0, Math.min(255, avg[0])) / 255
  const g = Math.max(0, Math.min(255, avg[1])) / 255
  const b = Math.max(0, Math.min(255, avg[2])) / 255
  const lum = luminance(r, g, b)
  const greenDominant = g > r * 1.12 && g > b * 1.12 && g > 0.08
  const mixGray = (amt: number): [number, number, number] => [
    r + (lum - r) * amt,
    g + (lum - g) * amt,
    b + (lum - b) * amt,
  ]
  const roofC = greenDominant ? mixGray(0.45) : [r, g, b]
  const desat = mixGray(greenDominant ? 0.85 : 0.6)
  const targetLum = Math.max(0.27, Math.min(0.66, 0.27 + lum * 0.5))
  const scale = targetLum / Math.max(luminance(desat[0], desat[1], desat[2]), 0.03)
  const wallC = desat.map((c) => Math.max(0, Math.min(0.88, c * scale)))
  return {
    wall: encodeRgb565(wallC[0] * 255, wallC[1] * 255, wallC[2] * 255),
    roof: encodeRgb565(roofC[0] * 255, roofC[1] * 255, roofC[2] * 255),
  }
}

export interface RobustAverage {
  /** 平均色（各0〜255） */
  avg: [number, number, number]
  /** 外れ値を除いて平均に使った標本数 */
  kept: number
  /** 有効な標本の総数 */
  total: number
}

/**
 * 影・樹木・隣の建物の写り込みに引っ張られない平均色。
 * 単純な方法として、チャンネルごとの中央値に近い順に全体の7割だけを
 * 残して平均する（中央値トリム平均）。決定的で、標本の並び順にも
 * 依存しない（同距離は元の順序で安定させる）。
 * 真っ黒（写真が無い場所の埋め色）は標本から除く。
 * samples は RGB の平坦な並び（各0〜255）。
 */
export function robustAverageColor(samples: ArrayLike<number>): RobustAverage | null {
  const px: [number, number, number][] = []
  for (let i = 0; i + 2 < samples.length; i += 3) {
    const r = samples[i], g = samples[i + 1], b = samples[i + 2]
    if (Math.max(r, g, b) <= 2) continue
    px.push([r, g, b])
  }
  if (px.length === 0) return null
  if (px.length < 8) {
    const avg: [number, number, number] = [0, 0, 0]
    for (const p of px) { avg[0] += p[0]; avg[1] += p[1]; avg[2] += p[2] }
    return { avg: [avg[0] / px.length, avg[1] / px.length, avg[2] / px.length], kept: px.length, total: px.length }
  }
  const median = (ch: 0 | 1 | 2): number => {
    const sorted = px.map((p) => p[ch]).sort((a, b) => a - b)
    const mid = sorted.length >> 1
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  }
  const mr = median(0), mg = median(1), mb = median(2)
  const order = px
    .map((p, i) => ({ i, d: (p[0] - mr) ** 2 + (p[1] - mg) ** 2 + (p[2] - mb) ** 2 }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
  const keep = Math.max(1, Math.ceil(px.length * 0.7))
  const avg: [number, number, number] = [0, 0, 0]
  for (let k = 0; k < keep; k++) {
    const p = px[order[k].i]
    avg[0] += p[0]; avg[1] += p[1]; avg[2] += p[2]
  }
  return { avg: [avg[0] / keep, avg[1] / keep, avg[2] / keep], kept: keep, total: px.length }
}

/** 点が多角形（x, z の平坦な並び）の中か。辺の上も中とみなす */
export function pointInPolygon(x: number, z: number, poly: ArrayLike<number>): boolean {
  const n = poly.length / 2
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2], zi = poly[i * 2 + 1]
    const xj = poly[j * 2], zj = poly[j * 2 + 1]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  if (inside) return true
  return distanceToPolygonEdge(x, z, poly) <= 1e-6
}

/** 点から多角形の辺までの最短距離（m） */
export function distanceToPolygonEdge(x: number, z: number, poly: ArrayLike<number>): number {
  const n = poly.length / 2
  let best = Infinity
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = poly[j * 2], az = poly[j * 2 + 1]
    const bx = poly[i * 2], bz = poly[i * 2 + 1]
    const vx = bx - ax, vz = bz - az
    const len2 = vx * vx + vz * vz
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len2)) : 0
    const dx = x - (ax + vx * t), dz = z - (az + vz * t)
    const d = Math.hypot(dx, dz)
    if (d < best) best = d
  }
  return best
}

export interface FootprintSample extends RobustAverage {
  /** 格子で拾った標本点の数（写真が無くて捨てた分を含む） */
  points: number
}

/**
 * 足元多角形の内側を格子状に標本化して平均色を求める。
 * 辺のすぐ内側は隣の地面・影・壁の写り込みが多いので、まず辺から
 * 1.2m 内側だけを拾い、標本が足りなければ 0.6m、0m と緩める。
 * 格子の間隔は面積から決め（標本は最大でおよそ900点、小さい建物でも
 * 0.5m間隔）、開始位置は外接矩形の角から決定的に決まる。
 * getPixel はゲーム内座標 (x, z) の写真の色（各0〜255）か、写真が
 * 無い場所では null を返す。
 */
export function sampleFootprintColor(
  poly: ArrayLike<number>,
  getPixel: (x: number, z: number) => readonly [number, number, number] | null,
): FootprintSample | null {
  const n = poly.length / 2
  if (n < 3) return null
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  let area2 = 0
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const x = poly[i * 2], z = poly[i * 2 + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
    area2 += poly[j * 2] * z - x * poly[j * 2 + 1]
  }
  const area = Math.abs(area2) / 2
  if (!(area > 0)) return null
  const step = Math.max(0.5, Math.sqrt(area / 900))
  for (const erosion of [1.2, 0.6, 0]) {
    const samples: number[] = []
    let points = 0
    for (let z = minZ + step / 2; z <= maxZ; z += step) {
      for (let x = minX + step / 2; x <= maxX; x += step) {
        if (!pointInPolygon(x, z, poly)) continue
        if (erosion > 0 && distanceToPolygonEdge(x, z, poly) < erosion) continue
        points++
        const c = getPixel(x, z)
        if (c) samples.push(c[0], c[1], c[2])
      }
    }
    const robust = robustAverageColor(samples)
    // 内側だけの標本が十分（12点以上）ならそれを使う。小さい建物は
    // 緩めた条件で3点以上あれば使う。どちらも無ければ次の緩和へ
    if (robust && (robust.total >= 12 || (erosion === 0 && robust.total >= 3))) {
      return { ...robust, points }
    }
    if (erosion === 0) return robust ? { ...robust, points } : null
  }
  return null
}

/** trailer を組み立てる。entries は (壁, 屋根) の並び */
export function buildAerialTrailer(kind: number, entries: Uint16Array): Uint8Array {
  const count = entries.length / 2
  const out = new Uint8Array(aerialTrailerBytes(count))
  const dv = new DataView(out.buffer)
  for (let i = 0; i < 4; i++) out[i] = AERIAL_TRAILER_MAGIC.charCodeAt(i)
  dv.setUint16(4, AERIAL_TRAILER_VERSION, true)
  dv.setUint16(6, kind, true)
  dv.setUint32(8, count, true)
  for (let i = 0; i < entries.length; i++) {
    dv.setUint16(AERIAL_TRAILER_HEADER_BYTES + i * 2, entries[i], true)
  }
  return out
}

/** 旧形式のバイト列の末尾に trailer を足した新しいバイト列を返す */
export function appendAerialTrailer(base: Uint8Array, kind: number, entries: Uint16Array): Uint8Array {
  const trailer = buildAerialTrailer(kind, entries)
  const out = new Uint8Array(base.length + trailer.length)
  out.set(base, 0)
  out.set(trailer, base.length)
  return out
}

/**
 * 旧形式の末尾（offset）にある trailer を読む。無い・壊れている・
 * kind や件数が合わない場合は null（呼び出し側は手続き色へ戻す）。
 * 例外は投げない。
 */
export function parseAerialTrailer(
  buffer: ArrayBuffer | Uint8Array,
  offset: number,
  kind: number,
  count: number,
): Uint16Array | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  if (offset < 0 || offset + aerialTrailerBytes(count) > bytes.length) return null
  for (let i = 0; i < 4; i++) {
    if (bytes[offset + i] !== AERIAL_TRAILER_MAGIC.charCodeAt(i)) return null
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint16(offset + 4, true) !== AERIAL_TRAILER_VERSION) return null
  if (dv.getUint16(offset + 6, true) !== kind) return null
  if (dv.getUint32(offset + 8, true) !== count) return null
  const out = new Uint16Array(count * 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = dv.getUint16(offset + AERIAL_TRAILER_HEADER_BYTES + i * 2, true)
  }
  return out
}
