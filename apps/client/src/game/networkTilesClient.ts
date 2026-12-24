/**
 * 道路ネットワークのタイル遅延読み込み（クライアント側）。
 *
 * data/road/tiles/manifest.json があれば、粗い全体グラフ（幹線のみ）＋
 * 中心から半径 RESIDENT_RADIUS のタイルだけを読み込んで部分構築する。
 * なければ null を返し、呼び出し側は従来どおり network.bin 全域を読む。
 *
 * 初期常駐の外へ走っても再読み込みしない。走行中は regionStream.ts が
 * 同じ RoadNetwork へ詳細タイルを裏で先読み・統合し、遠ざかった詳細だけ
 * 破棄する。配達・ナビ等の継続状態はメモリ上のまま途切れず、手動リロード
 * 等をまたぐ場合だけ regionResume.ts が保存・復元する。
 */
import {
  NetworkTileLoader,
  decodeNetwork,
  type NetworkData,
  type NetworkTilesManifest,
} from '@shutoko/shared'

/** 近傍タイルを常駐させる半径（m） */
export const RESIDENT_RADIUS = 3500
/**
 * 旧・地域再読み込み距離（互換用に残す定数）。連続走行化後は通常走行・
 * ジャンプで再読み込みしないため、判定には使わない。
 */
export const REGION_RELOAD_DIST = 3000
/** 復元する目的地まわりで追加常駐させる半径（m。目的地エッジと接続部用） */
export const RESUME_DEST_RADIUS = 700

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
  /** 走行中の先読みに使うローダー（初期タイル・粗グラフの復号データ入り） */
  loader: NetworkTileLoader
  /** 粗グラフのエッジID（破棄対象にしない） */
  coarseEdgeIds: Set<number>
  /** 初期常駐タイルキー */
  residentTileKeys: string[]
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

/** タイルmanifestを読む。なければ・壊れていれば null（従来方式へフォールバック） */
export async function fetchTilesManifest(
  baseUrl: string,
): Promise<NetworkTilesManifest | null> {
  try {
    const res = await fetch(`${baseUrl}/road/tiles/manifest.json`)
    if (!res.ok) return null
    const manifest = (await res.json()) as NetworkTilesManifest
    if (manifest.version !== 1 || !Array.isArray(manifest.tiles)) return null
    if (!manifest.coarse?.file || !Number.isFinite(manifest.totalEdges)) return null
    // tileSize が 0・NaN 等だとタイル列挙が無限ループ／空振りになる。
    // 壊れた manifest は従来方式へフォールバックさせる
    if (!Number.isFinite(manifest.tileSize) || manifest.tileSize <= 0 || manifest.tileSize > 100_000) return null
    if (!Number.isFinite(manifest.totalAllEdges) || manifest.totalEdges < 0 || manifest.totalAllEdges < 0) return null
    for (const t of manifest.tiles) {
      if (!t || typeof t.key !== 'string' || !t.key || typeof t.file !== 'string' || !t.file) return null
      if (!Number.isFinite(t.edges) || t.edges < 0) return null
    }
    return manifest
  } catch {
    return null
  }
}

/**
 * 観覧画面（/view）で粗グラフだけを使う全域エッジ数のしきい値。
 * 23区（464,310本）は従来どおり全域構築で生活道路まで出し、東京都内全域
 * （943,742本・構築ヒープ増分約1.7GB）や一都三県級では粗グラフのみにして
 * スマホ観覧のメモリ落ちと初期ダウンロード量を避けるための線引き。
 */
export const VIEW_COARSE_EDGE_THRESHOLD = 600_000

export type ViewMapOverride = 'coarse' | 'full' | null

/** /view が粗グラフのみで構築すべきか（override は ?viewMap=coarse|full の明示指定） */
export function shouldUseCoarseForView(
  manifest: NetworkTilesManifest | null,
  override: ViewMapOverride = null,
): boolean {
  if (!manifest) return false
  if (override === 'coarse') return true
  if (override === 'full') return false
  return manifest.totalEdges > VIEW_COARSE_EDGE_THRESHOLD
}

export interface CoarseNetworkResult {
  data: NetworkData
  manifest: NetworkTilesManifest
}

/**
 * 粗い全体グラフだけを読み込む（/view 用。タイルは読まない）。
 * manifest が無い・粗グラフが取れない場合は null で、呼び出し側は
 * 従来どおり network.bin 全域へフォールバックする。
 * 代償: 生活道路とその渋滞表示は出ない（幹線＋ランプのみの地図になる）。
 */
export async function loadCoarseNetwork(
  baseUrl: string,
  manifest?: NetworkTilesManifest | null,
): Promise<CoarseNetworkResult | null> {
  const m = manifest ?? (await fetchTilesManifest(baseUrl))
  if (!m) return null
  const data = await fetchBin(`${baseUrl}/road/tiles/${m.coarse.file}`)
  if (!data) return null
  console.info(
    `[観覧地図] 粗グラフのみで構築: エッジ ${data.edges.length} 本（全域 ${m.totalEdges} 本）`,
  )
  return { data, manifest: m }
}

/**
 * タイル分割データがあれば近傍分だけ読み込む。なければ null。
 * baseUrl は data フォルダ（末尾スラッシュなし）。
 */
export async function loadTileNetwork(
  baseUrl: string,
  center: { x: number; z: number },
  onRatio?: (ratio: number) => void,
  extraCenters: { x: number; z: number }[] = [],
): Promise<TileNetworkResult | null> {
  const manifest = await fetchTilesManifest(baseUrl)
  if (!manifest) return null
  const loader = new NetworkTileLoader(
    manifest,
    (_key, file) => fetchBin(`${baseUrl}/road/tiles/${file}`),
    () => fetchBin(`${baseUrl}/road/tiles/${manifest.coarse.file}`),
  )
  onRatio?.(0.1)
  const coarse = await loader.loadCoarse()
  if (!coarse) return null
  onRatio?.(0.4)
  // 主中心（プレイヤー周辺）に加え、復元するナビ・配達の目的地まわりも
  // 小さな半径で常駐させる。目的地のエッジが常駐外だと経路探索が
  // 「目的地の道路が見つかりません」で失敗し、案内を再開できないため
  await loader.ensureAreas([
    { x: center.x, z: center.z, radius: RESIDENT_RADIUS },
    ...extraCenters.map((c) => ({ x: c.x, z: c.z, radius: RESUME_DEST_RADIUS })),
  ])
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
    loader,
    coarseEdgeIds: new Set(coarse.edges.map((e) => e.id)),
    residentTileKeys: loader.residentKeys(),
  }
}
