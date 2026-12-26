/**
 * 建物の形状づくりを、画面の処理とは別のスレッドで行う Web Worker。
 * （重い計算でカクつかないように。中身は buildingGeometry.ts）
 *
 * 1枚のタイルで例外が出ても Worker 全体を落とさない。失敗はそのタイルの
 * エラーとして返し、メイン側が再試行間隔を置いて取り直す（2026-12-24。
 * 以前は例外で Worker が無効化され、メイン再生成でも同じ例外→再取得の
 * ループになって残作業が減らなかった）。
 */
import { buildTile, type BuildingRequest, type BuildingResponse } from './buildingGeometry.ts'

self.onmessage = (ev: MessageEvent<BuildingRequest>) => {
  const { key, buffer, ack } = ev.data
  if (ack) (self as unknown as Worker).postMessage({ key, started: true })
  let r: BuildingResponse
  try {
    r = buildTile(key, buffer)
  } catch (e) {
    r = { key, error: String(e) }
    ;(self as unknown as Worker).postMessage(r)
    return
  }
  ;(self as unknown as Worker).postMessage(r, [r.position.buffer, r.normal.buffer, r.seed.buffer, r.seed2.buffer, r.aerial.buffer, r.index.buffer, r.beacons.buffer, r.rooftops.buffer, r.facades.buffer])
}
