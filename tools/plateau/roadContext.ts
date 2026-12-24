/** 車道の区間（空間索引つき）と地面の標高を用意する。road-overlap.ts・refit-shells.ts で共通 */
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  parseHeightmapBin,
  sampleCoarseCm,
  type TerrainTilesManifest,
} from '../../apps/client/src/game/world/terrainData.ts'
import { readRoadSegments, roadSegmentsSource } from './road-segments.ts'

const SEGMENTS = 'work/plateau/road-segments.bin'

export function loadRoadContext(dataDir: string) {
  // 全域の道路網は約6GB使うので、別プロセスで区間だけ抜き出してキャッシュする
  const netPath = join(dataDir, 'road/network.bin')
  const st = statSync(netPath)
  const source = `${st.size}:${Math.round(st.mtimeMs)}`
  if (roadSegmentsSource(SEGMENTS) !== source) {
    console.log('道路ネットワークから車道の区間を抜き出します（約1分・メモリ約6GB）')
    execFileSync(process.execPath, ['--max-old-space-size=5900', join(import.meta.dirname, 'road-segments.ts'), netPath, SEGMENTS, source], { stdio: 'inherit' })
  }
  const roads = readRoadSegments(SEGMENTS)
  roads.segs.buildIndex()
  // 建物が実際に描かれる高さ（標高テクスチャの元）と同じ粗いグリッドで引く
  const manifest = JSON.parse(readFileSync(join(dataDir, 'terrain/tiles/manifest.json'), 'utf8')) as TerrainTilesManifest
  const b = readFileSync(join(dataDir, 'terrain/tiles', manifest.coarse.file))
  const coarse = parseHeightmapBin(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer).cm
  return { ...roads, ground: (x: number, z: number) => sampleCoarseCm(coarse, manifest, x, z) }
}
