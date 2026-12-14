/**
 * 街の「にぎやかさ」（繁華街らしさ）の地図。
 *
 * 秋葉原・新宿・渋谷・池袋のような繁華街は、ビルの外壁そのものが看板で埋まっている。
 * どこがそういう街かを、OSM の店（shops.json）の密度と種類から決め、0〜1 の値の
 * 格子（40m 四方）にする。建物シェーダー（buildingMaterial.ts）がこの値をテクスチャで読み、
 * にぎやかな所ほど、上の階のテナントの窓文字・縦長の壁看板・壁一面の広告・派手な外壁を増やす。
 *
 * 決め方:
 *   1. 店を種類で重み付けして格子に数える（ゲームセンター・パチンコ・カラオケ・電器・
 *      ホビーは重く、銀行・郵便は軽い。秋葉原・歌舞伎町らしさを出すため）
 *   2. 半径 約120m のぼかしをかける（店の点がまばらでも、通り一帯がにぎやかになる）
 *   3. 店のある格子の中での順位（パーセンタイル）で 0〜1 に直す。下位 90% は 0、上位 0.5% が 1
 *      （データ範囲を23区全域に広げても、相対的な順位なので同じ基準で効く）
 */
import * as THREE from 'three'
import { loadJsonCached } from './dataCache.ts'

/** 格子の大きさ（m） */
export const BUSTLE_CELL = 40

interface ShopPoint {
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
  if (w * h > 4_000_000) return null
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

/** にぎやかさの格子を建物シェーダー用のテクスチャにする（線形補間で境目をなめらかに） */
export function bustleTexture(g: BustleGrid): THREE.DataTexture {
  const tex = new THREE.DataTexture(g.data, g.w, g.h, THREE.RedFormat, THREE.UnsignedByteType)
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return tex
}

/** shops.json を読んで、にぎやかさの格子を作る（読めなければ null = どこも 0 のまま） */
export async function loadBustle(url: string): Promise<BustleGrid | null> {
  const data = await loadJsonCached<{ shops: ShopPoint[] }>(url)
  if (!data?.shops) return null
  return computeBustle(data.shops)
}
