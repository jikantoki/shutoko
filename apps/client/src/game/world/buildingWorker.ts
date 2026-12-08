/**
 * 建物の形状づくりを、画面の処理とは別のスレッドで行う Web Worker。
 * （重い計算でカクつかないように。中身は buildingGeometry.ts）
 */
import { buildTile, type BuildingRequest, type BuildingResult } from './buildingGeometry.ts'

self.onmessage = (ev: MessageEvent<BuildingRequest>) => {
  const r: BuildingResult = buildTile(ev.data.key, ev.data.buffer)
  ;(self as unknown as Worker).postMessage(r, [
    r.position.buffer,
    r.normal.buffer,
    r.uv.buffer,
    r.seed.buffer,
    r.index.buffer,
    r.beacons.buffer,
  ])
}
