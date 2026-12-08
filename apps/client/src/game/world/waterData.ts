/**
 * 海・川の水面データ（water.json）の読み込み。
 * 3D の水面（Water.ts）と地図（ミニマップ・全体地図）で共用するので、
 * 一度だけ取得して使い回す。
 */

export interface WaterData {
  polygons: { outer: number[]; holes: number[][]; /** 水面の高さ（標高 m）。地形データ作成時に書き足される */ y?: number }[]
}

let cache: Promise<WaterData | null> | null = null

/** water.json を読み込む。なければ null（水面なしでゲームは動く） */
export function loadWaterData(url: string): Promise<WaterData | null> {
  cache ??= (async () => {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as WaterData
    } catch (e) {
      console.warn(
        '[水面] 水面データ（data/water/water.json）が読み込めませんでした。npm run data:water で作成してください。',
        e,
      )
      return null
    }
  })()
  return cache
}
