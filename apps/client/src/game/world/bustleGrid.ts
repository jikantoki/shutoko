/**
 * 街の「にぎやかさ」の格子を作る純粋な計算（three.js などに依存しない）。
 * クライアント（Bustle.ts）とデータ生成ツール（tools/plateau/rooftop-billboards.ts）の両方で使う。
 * 決め方は Bustle.ts の説明を参照。
 */
/** 格子の大きさ（m） */
export const BUSTLE_CELL = 40

export interface ShopPoint {
  x: number
  z: number
  k: number
  t?: string
}

export interface BustleGrid {
  data: Uint8Array
  w: number
  h: number
  originX: number
  originZ: number
  cell: number
}

/** 店の種類の重み（k = Shops.ts の種類、t = OSM の shop / amenity の値） */
function weightOf(s: ShopPoint): number {
  const t = s.t ?? ''
  if (/^(electronics|computer|video_games|games|anime|hobby|model|mobile_phone|camera|music|video|toys|trading_cards)$/.test(t)) return 2.2
  if (/^(karaoke|amusement_arcade|gambling|nightclub|adult_gaming_centre|casino)$/.test(t)) return 2.6
  if (/^(bar|pub|izakaya|nightclub)$/.test(t)) return 1.6
  switch (s.k) {
    case 6: return 3.0 // ゲームセンター
    case 7: return 2.6 // パチンコ・スロット
    case 2: return 1.2 // 飲食
    case 3: return 1.3 // 小売
    case 0: return 0.7 // コンビニ
    case 4: return 0.8 // 薬局
    case 1: return 0.6 // スーパー
    case 5: return 0.3 // 銀行・郵便
    default: return 0.8
  }
}

/** 店の点から、にぎやかさの格子を作る（ブラウザでもツールでも使える純粋な計算） */
export function computeBustle(shops: ShopPoint[], cell = BUSTLE_CELL): BustleGrid | null {
  if (shops.length === 0) return null
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const s of shops) {
    if (s.x < minX) minX = s.x
    if (s.x > maxX) maxX = s.x
    if (s.z < minZ) minZ = s.z
    if (s.z > maxZ) maxZ = s.z
  }
  const pad = cell * 6
  const originX = Math.floor((minX - pad) / cell) * cell
  const originZ = Math.floor((minZ - pad) / cell) * cell
  const w = Math.ceil((maxX + pad - originX) / cell)
  const h = Math.ceil((maxZ + pad - originZ) / cell)
  if (w * h > 4_000_000) return cell < 160 ? computeBustle(shops, cell * 2) : null
  const raw = new Float32Array(w * h)
  for (const s of shops) {
    const ix = Math.floor((s.x - originX) / cell)
    const iz = Math.floor((s.z - originZ) / cell)
    if (ix < 0 || iz < 0 || ix >= w || iz >= h) continue
    raw[iz * w + ix] += weightOf(s)
  }
  // ぼかし（横・縦の2回に分けたガウス。半径3格子 = 約120m）
  const R = 3
  const sigma = 1.6
  const kern: number[] = []
  for (let k = -R; k <= R; k++) kern.push(Math.exp(-(k * k) / (2 * sigma * sigma)))
  const tmp = new Float32Array(w * h)
  for (let z = 0; z < h; z++) {
    for (let x = 0; x < w; x++) {
      let acc = 0
      for (let k = -R; k <= R; k++) {
        const xx = x + k
        if (xx >= 0 && xx < w) acc += raw[z * w + xx] * kern[k + R]
      }
      tmp[z * w + x] = acc
    }
  }
  const blur = new Float32Array(w * h)
  for (let z = 0; z < h; z++) {
    for (let x = 0; x < w; x++) {
      let acc = 0
      for (let k = -R; k <= R; k++) {
        const zz = z + k
        if (zz >= 0 && zz < h) acc += tmp[zz * w + x] * kern[k + R]
      }
      blur[z * w + x] = acc
    }
  }
  // 店のある所の中での順位で 0〜1 に（下位 90% は 0、上位 0.5% が 1）
  const nonzero: number[] = []
  for (let i = 0; i < blur.length; i++) if (blur[i] > 0.05) nonzero.push(blur[i])
  if (nonzero.length < 10) return null
  nonzero.sort((a, b) => a - b)
  const q = (p: number) => nonzero[Math.min(nonzero.length - 1, Math.floor(nonzero.length * p))]
  const lo = q(0.9)
  const hi = q(0.995)
  const data = new Uint8Array(w * h)
  for (let i = 0; i < blur.length; i++) {
    const t = Math.min(1, Math.max(0, (blur[i] - lo) / Math.max(hi - lo, 1e-6)))
    // なめらかに（中くらいの街は控えめ、上位だけ強く）
    data[i] = Math.round(t * t * (3 - 2 * t) * 255)
  }
  return { data, w, h, originX, originZ, cell }
}

/** 格子から位置 (x, z) のにぎやかさ（0〜1）を線形補間で引く。範囲外は 0 */
export function sampleBustle(g: BustleGrid, x: number, z: number): number {
  const fx = (x - g.originX) / g.cell - 0.5
  const fz = (z - g.originZ) / g.cell - 0.5
  const ix = Math.floor(fx)
  const iz = Math.floor(fz)
  const tx = fx - ix
  const tz = fz - iz
  const at = (cx: number, cz: number) =>
    cx < 0 || cz < 0 || cx >= g.w || cz >= g.h ? 0 : g.data[cz * g.w + cx] / 255
  const a = at(ix, iz) * (1 - tx) + at(ix + 1, iz) * tx
  const b = at(ix, iz + 1) * (1 - tx) + at(ix + 1, iz + 1) * tx
  return a * (1 - tz) + b * tz
}
