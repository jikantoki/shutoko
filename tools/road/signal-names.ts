/**
 * 交差点名の英語表記（name:en）だけを network.bin に入れ直す。
 *
 *   node tools/road/signal-names.ts <c1_area.geojson> <network.bin>
 *
 * 道路の形・高さ・規制は一切変えない。道路データ全体を作り直すと時間がかかるうえ、
 * 高さなどの結果も変わりうるので、看板の英語名だけ直したいときに使う。
 * 信号の点は、同じ計算で作った座標と日本語名の両方が一致するものに当てはめる。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { lonLatToLocal } from '../../packages/shared/src/geo.ts'
import { encodeNetwork } from '../../packages/shared/src/networkCodec.ts'
import { readNetworkFile } from '../network-file.ts'

const [geojsonPath, binPath] = process.argv.slice(2)
if (!geojsonPath || !binPath) {
  console.error('使い方: node tools/road/signal-names.ts <c1_area.geojson> <network.bin>')
  process.exit(1)
}

interface PointFeature {
  geometry: { type: string; coordinates: [number, number] }
  properties: { kind?: string; name?: string; 'name:en'?: string }
}
const features = (JSON.parse(readFileSync(geojsonPath, 'utf8')) as { features: PointFeature[] }).features
const key = (name: string, x: number, z: number) => `${name}|${Math.round(x * 10)}|${Math.round(z * 10)}`
const en = new Map<string, string>()
for (const f of features) {
  const p = f.properties
  if (f.geometry.type !== 'Point' || p.kind !== 'traffic_signals' || !p.name || !p['name:en']) continue
  const [x, z] = lonLatToLocal(f.geometry.coordinates[0], f.geometry.coordinates[1])
  // 座標は 1cm に丸めて保存されているので、丸めの境目をまたいだ隣の升目にも入れておく
  for (const dx of [-0.02, 0, 0.02]) for (const dz of [-0.02, 0, 0.02]) en.set(key(p.name, x + dx, z + dz), p['name:en'])
}
if (!en.size) {
  console.error(`${geojsonPath} に英語名がありません（先に tools/osm/extract_osm.py を --signal-names 付きで実行してください）`)
  process.exit(1)
}

const data = readNetworkFile(binPath)
let named = 0, done = 0
for (const p of data.points) {
  if (p.kind !== 'traffic_signals' || !p.name) continue
  named++
  const v = en.get(key(p.name, p.x, p.z))
  if (v) {
    p.en = v
    done++
  } else delete p.en
}
writeFileSync(binPath, encodeNetwork(data))
console.log(`名前のある信号 ${named} か所のうち ${done} か所に英語名を入れました → ${binPath}`)
