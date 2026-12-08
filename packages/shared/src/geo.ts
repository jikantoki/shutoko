/**
 * 緯度経度 ⇔ ゲーム内座標（メートル）の変換。
 *
 * ゲーム内座標（Three.js と同じ向き）
 *   x: 東がプラス
 *   y: 上がプラス
 *   z: 南がプラス（北がマイナス）
 *
 * 原点は東京駅〜丸の内あたり。10km程度の範囲なら、この簡易計算（正距円筒）で誤差は数十cm以内。
 * 50km四方に広げるときは、平面直角座標系（第IX系）に置き換える。
 */

export const ORIGIN = { lat: 35.6795, lon: 139.7625 } as const

const DEG = Math.PI / 180
/** 緯度1度あたりの南北距離（m） */
const M_PER_DEG_LAT = 110_950
/** 経度1度あたりの東西距離（m）。原点の緯度で固定 */
const M_PER_DEG_LON = 111_320 * Math.cos(ORIGIN.lat * DEG)

export function lonLatToLocal(lon: number, lat: number): [number, number] {
  const x = (lon - ORIGIN.lon) * M_PER_DEG_LON
  const z = -(lat - ORIGIN.lat) * M_PER_DEG_LAT
  return [x, z]
}

export function localToLonLat(x: number, z: number): [number, number] {
  return [ORIGIN.lon + x / M_PER_DEG_LON, ORIGIN.lat - z / M_PER_DEG_LAT]
}
