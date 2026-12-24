/**
 * 道路データを Node 側で読む（ルートの解決と、検証用の地域交通データの切り出し）。
 *
 * 全域（一都三県・約180万本）を Node で構築すると 6GB を超えて落ちるため、
 * ゲーム本体と同じ「粗グラフ＋近傍タイル」の部分構築だけを使う。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DATA_DIR, REPO_ROOT } from './paths.mjs'
import {
  RoadNetwork, decodeNetwork, encodeNetwork, mergeNetworkData, networkTilesInRadius,
} from '../../../packages/shared/src/index.ts'

const TILES = join(DATA_DIR, 'road', 'tiles')

const decodeFile = (path) => {
  const b = readFileSync(path)
  return decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
}

export function hasRoadData() {
  return existsSync(join(TILES, 'manifest.json'))
}

/** 道路データの版。ルート解決結果・地域データの作り直し判定と、比較時の同条件判定に使う */
export function roadDataHash() {
  return createHash('sha256').update(readFileSync(join(TILES, 'manifest.json'))).digest('hex').slice(0, 16)
}

export function loadManifest() {
  return JSON.parse(readFileSync(join(TILES, 'manifest.json'), 'utf8'))
}

function tilesAround(manifest, centers) {
  const keys = new Set()
  for (const c of centers) {
    for (const key of networkTilesInRadius(c.x, c.z, c.radius, manifest.tileSize)) keys.add(key)
  }
  return manifest.tiles.filter((t) => keys.has(t.key)).map((t) => decodeFile(join(TILES, t.file)))
}

/** 粗グラフ＋指定範囲の詳細タイルで RoadNetwork を部分構築する（ゲーム本体と同じ条件） */
export function loadPartialNetwork(centers) {
  const manifest = loadManifest()
  const coarse = decodeFile(join(TILES, manifest.coarse.file))
  const data = mergeNetworkData(manifest, coarse, tilesAround(manifest, centers))
  return new RoadNetwork(data, {
    partial: true, totalEdges: manifest.totalEdges, totalAllEdges: manifest.totalAllEdges,
  })
}

/**
 * オフライン交通（ブラウザ内 Worker）用の、地域だけの network.bin を作る。
 *
 * 全域の network.bin は Worker のヒープ上限（4GB）に収まらず、交通が1台も出ない
 * （docs/r3-claude-automated-qa.md「見つけた不具合」）。QA では測定範囲の周りだけを
 * 渡して交通を成立させる。エッジ番号は全域と同じなので、画面側の道路と食い違わない。
 */
export function regionalNetworkFile(centers, cacheDir) {
  const key = createHash('sha256').update(JSON.stringify(centers.map((c) => [Math.round(c.x), Math.round(c.z), c.radius]))).digest('hex').slice(0, 12)
  const out = join(cacheDir, `network-${roadDataHash()}-${key}.bin`)
  if (existsSync(out)) return out
  const manifest = loadManifest()
  const merged = mergeNetworkData(manifest, null, tilesAround(manifest, centers))
  const ids = new Set(merged.edges.map((e) => e.id))
  for (const e of merged.edges) e.next = e.next.filter((id) => ids.has(id))
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(`${out}.tmp`, Buffer.from(encodeNetwork(merged)))
  renameSync(`${out}.tmp`, out)
  return out
}

export { RoadNetwork, REPO_ROOT }
