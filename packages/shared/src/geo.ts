/**
 * 緯度経度 ⇔ ゲーム内座標（メートル）の変換。
 *
 * ゲーム内座標（Three.js と同じ向き）
 *   x: 東がプラス
 *   y: 上がプラス
 *   z: 南がプラス（北がマイナス）
 *
 * 原点は東京駅〜丸の内あたり。10km程度の範囲なら、この簡易計算（正距円筒）で誤差は数十cm以内。
 * 当初は50km四方で平面直角座標系（第IX系）へ置き換える想定だったが、現在の一都三県
 * （東西約125km・南北約78km）でもこの変換のまま本番稼働している。全データと保存位置が
 * 同じ変換で揃っているため内部整合は保たれるが、原点から離れるほど実距離との東西
 * スケールのずれが大きくなる。置き換えは全データ再生成＋保存位置移行が要る（README参照）。
 * 新規データ生成も tools/area.json の origin と同じ変換を使うこと。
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
