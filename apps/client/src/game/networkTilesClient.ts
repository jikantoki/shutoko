/**
 * 道路ネットワークのタイル遅延読み込み（クライアント側）。
 *
 * data/road/tiles/manifest.json があれば、粗い全体グラフ（幹線のみ）＋
 * 中心から半径 RESIDENT_RADIUS のタイルだけを読み込んで部分構築する。
 * なければ null を返し、呼び出し側は従来どおり network.bin 全域を読む。
 *
 * 常駐範囲を大きく外れたら、位置を sessionStorage に残して再読み込みし、
 * 新しい中心で組み立て直す（RoadNetwork を保持する部品が多いため、
 * その場での差し替えではなく地域単位の再構築にしている）。
 */
import {
  NetworkTileLoader,
  decodeNetwork,
  type NetworkData,
  type NetworkTilesManifest,
} from '@shutoko/shared'

/** 近傍タイルを常駐させる半径（m） */
export const RESIDENT_RADIUS = 3500
/** 中心からこれだけ離れたら地域を読み込み直す（m） */
export const REGION_RELOAD_DIST = 2000

const REGION_POS_KEY = 'shutoko.regionPos'
const REGION_JUMP_KEY = 'shutoko.regionJump'

export interface RegionPos {
  x: number
  y: number
  z: number
  h: number
}

export function saveRegionPos(pos: RegionPos): void {
  try {
    sessionStorage.setItem(REGION_POS_KEY, JSON.stringify(pos))
  } catch {
    // 保存できなくても再読み込み自体は続ける
  }
}

/** 地域再読み込みで残した位置（読んだら消す） */
export function takeRegionPos(): RegionPos | null {
  try {
    const raw = sessionStorage.getItem(REGION_POS_KEY)
    if (!raw) return null
    sessionStorage.removeItem(REGION_POS_KEY)
    const p = JSON.parse(raw) as RegionPos
    if ([p.x, p.y, p.z, p.h].every((v) => Number.isFinite(v))) return p
  } catch {
    // 壊れた保存値は無視する
  }
  return null
}

export interface RegionJump {
  edgeId: number
  s: number
  x: number
  z: number
  name: string
  distance: number
}

export function saveRegionJump(jump: RegionJump): void {
  try {
    sessionStorage.setItem(REGION_JUMP_KEY, JSON.stringify(jump))
  } catch {
    // 保存できなくても再読み込み自体は続ける
  }
}

export function takeRegionJump(): RegionJump | null {
  try {
    const raw = sessionStorage.getItem(REGION_JUMP_KEY)
    if (!raw) return null
    sessionStorage.removeItem(REGION_JUMP_KEY)
    const j = JSON.parse(raw) as RegionJump
    if (Number.isFinite(j.edgeId) && Number.isFinite(j.x) && Number.isFinite(j.z)) return j
  } catch {
    // 壊れた保存値は無視する
  }
  return null
}

export interface TileNetworkResult {
  data: NetworkData
  manifest: NetworkTilesManifest
  center: { x: number; z: number }
  residentTiles: number
  residentEdges: number
}

async function fetchBin(url: string): Promise<NetworkData | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return decodeNetwork(await res.arrayBuffer())
  } catch {
    return null
  }
}

/**
 * タイル分割データがあれば近傍分だけ読み込む。なければ null。
 * baseUrl は data フォルダ（末尾スラッシュなし）。
 */
export async function loadTileNetwork(
  baseUrl: string,
  center: { x: number; z: number },
  onRatio?: (ratio: number) => void,
): Promise<TileNetworkResult | null> {
  let manifest: NetworkTilesManifest
  try {
    const res = await fetch(`${baseUrl}/road/tiles/manifest.json`)
    if (!res.ok) return null
    manifest = (await res.json()) as NetworkTilesManifest
    if (manifest.version !== 1 || !Array.isArray(manifest.tiles)) return null
  } catch {
    return null
  }
  const loader = new NetworkTileLoader(
    manifest,
    (_key, file) => fetchBin(`${baseUrl}/road/tiles/${file}`),
    () => fetchBin(`${baseUrl}/road/tiles/${manifest.coarse.file}`),
  )
  onRatio?.(0.1)
  const coarse = await loader.loadCoarse()
  if (!coarse) return null
  onRatio?.(0.4)
  await loader.ensureAround(center.x, center.z, RESIDENT_RADIUS, RESIDENT_RADIUS)
  onRatio?.(1)
  const stats = loader.stats()
  console.info(
    `[道路タイル] 常駐 ${stats.residentTiles} タイル / エッジ ${stats.residentEdges} 本` +
      `（全域 ${manifest.totalEdges} 本、中心 ${Math.round(center.x)},${Math.round(center.z)}）`,
  )
  return {
    data: loader.data(),
    manifest,
    center,
    residentTiles: stats.residentTiles,
    residentEdges: stats.residentEdges,
  }
}
