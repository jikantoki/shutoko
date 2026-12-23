/**
 * 街の「にぎやかさ」（繁華街らしさ）の地図。
 *
 * 秋葉原・新宿・渋谷・池袋のような繁華街は、ビルの外壁そのものが看板で埋まっている。
 * どこがそういう街かを、OSM の店の密度と種類から決め、0〜1 の値の
 * 格子（40m 四方）にする。建物シェーダー（buildingMaterial.ts）がこの値をテクスチャで読み、
 * にぎやかな所ほど、上の階のテナントの窓文字・縦長の壁看板・壁一面の広告・派手な外壁を増やす。
 *
 * 格子は生成側（tools/osm/tile_points.py）が shops/bustle.json に焼き込んである
 * （{w, h, originX, originZ, cell, data: base64(Uint8Array)}）。
 * エリア拡大に備え、全域の店（shops.json）をクライアントで一括読みして
 * 計算することはしない（docs/development.md L2）。焼き込みが無ければ null
 * （どこも 0 のまま）。
 *
 * 決め方（生成側の計算。bustleGrid.ts computeBustle と同じ）:
 *   1. 店を種類で重み付けして格子に数える（ゲームセンター・パチンコ・カラオケ・電器・
 *      ホビーは重く、銀行・郵便は軽い。秋葉原・歌舞伎町らしさを出すため）
 *   2. 半径 約120m のぼかしをかける（店の点がまばらでも、通り一帯がにぎやかになる）
 *   3. 店のある格子の中での順位（パーセンタイル）で 0〜1 に直す。下位 90% は 0、上位 0.5% が 1
 *      （データ範囲を23区全域に広げても、相対的な順位なので同じ基準で効く）
 */
import * as THREE from 'three'
import { loadJsonCached } from './dataCache.ts'

export { BUSTLE_CELL, computeBustle, sampleBustle, type BustleGrid } from './bustleGrid.ts'
import type { BustleGrid } from './bustleGrid.ts'

/** にぎやかさの格子を建物シェーダー用のテクスチャにする（線形補間で境目をなめらかに） */
export function bustleTexture(g: BustleGrid): THREE.DataTexture {
  const tex = new THREE.DataTexture(g.data, g.w, g.h, THREE.RedFormat, THREE.UnsignedByteType)
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return tex
}

interface BakedBustle {
  w: number
  h: number
  originX: number
  originZ: number
  cell: number
  /** Uint8Array を base64 にしたもの（w*h バイト） */
  data: string
}

/**
 * 焼き込み済みのにぎやかさ格子（shops/bustle.json）を読む。
 * url は shops.json の URL が渡る前提で、同じフォルダの bustle.json を引く。
 * 無ければ・形が合わなければ null（全域 shops.json は読まない）。
 */
export async function loadBustle(url: string): Promise<BustleGrid | null> {
  const bustleUrl = url.replace(/[^/?#]+(\?[^#]*)?(#.*)?$/, 'bustle.json')
  const raw = await loadJsonCached<BakedBustle>(bustleUrl)
  if (!raw) return null
  const { w, h, originX, originZ, cell, data } = raw
  if (
    !Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0 ||
    !Number.isFinite(originX) || !Number.isFinite(originZ) ||
    !Number.isFinite(cell) || cell <= 0 || typeof data !== 'string'
  ) {
    return null
  }
  let bytes: Uint8Array
  try {
    const bin = atob(data)
    bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  } catch {
    return null
  }
  if (bytes.length < w * h) return null
  return { data: bytes.subarray(0, w * h), w, h, originX, originZ, cell }
}
