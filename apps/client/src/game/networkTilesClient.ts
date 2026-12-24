/**
 * 道路ネットワークのタイル遅延読み込み（クライアント側）。
 *
 * data/road/tiles/manifest.json があれば、粗い全体グラフ（幹線のみ）＋
 * 中心から半径 RESIDENT_RADIUS のタイルだけを読み込んで部分構築する。
 * manifest が無い・壊れている場合は、従来形式 network.bin の大きさを
 * 先に確かめ、閾値以下（23区級）のときだけ null を返して従来方式へ
 * 落とす。閾値超え・容量不明では巨大取得へ落ちず DataLoadGuardError
 * を投げる（L9。呼び出し側の失敗表示＋再読み込みに乗る）。
 *
 * タイル・粗グラフの .bin は OPFS / IndexedDB の永続キャッシュ経由で
 * 取得する（Muse40）。世代は manifest の ETag（無ければ指紋）で、
 * 旧世代のタイルは返さない。manifest 自体は保存せず毎回取り直す。
 *
 * 初期常駐の外へ走っても再読み込みしない。走行中は regionStream.ts が
 * 同じ RoadNetwork へ詳細タイルを裏で先読み・統合し、遠ざかった詳細だけ
 * 破棄する。配達・ナビ等の継続状態はメモリ上のまま途切れず、手動リロード
 * 等をまたぐ場合だけ regionResume.ts が保存・復元する。
 */
import {
  NetworkTileLoader,
  type NetworkData,
  type NetworkTilesManifest,
} from '@shutoko/shared'
import { loadNetworkCached } from './storage/adapter.ts'
import {
  DataLoadGuardError,
  LEGACY_NETWORK_MAX_BYTES,
  assertLegacyFallbackAllowed,
  manifestFingerprint,
  probeManifest,
  type ManifestParseResult,
  type ManifestProbe,
} from './storage/fetchGuard.ts'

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

/** タイル1枚・粗グラフの受信上限（manifest bytes が無い場合の安全弁） */
export const NETWORK_TILE_MAX_BYTES = 4 * 1024 * 1024
export const NETWORK_COARSE_MAX_BYTES = 32 * 1024 * 1024

interface TileFetchContext {
  generation: string
  bytesByFile: Map<string, number>
}

/**
 * タイル・粗グラフを永続キャッシュ経由で取得して復号する。
 * manifest の bytes と世代（ETag/指紋）で検証し、破損・旧世代は
 * 取り直す（adapter.loadNetworkCached）。失敗時は null。
 */
async function fetchBin(
  url: string,
  file: string,
  ctx: TileFetchContext | null,
  maxBytes: number,
): Promise<NetworkData | null> {
  const bytes = ctx?.bytesByFile.get(file)
  return loadNetworkCached(url, {
    ...(ctx ? { generation: ctx.generation } : {}),
    ...(bytes !== undefined ? { bytes } : {}),
    maxBytes: bytes !== undefined ? Math.max(bytes, 1) : maxBytes,
  })
}

function tileFetchContext(
  manifest: NetworkTilesManifest,
  etag: string | null,
): TileFetchContext {
  const bytesByFile = new Map<string, number>()
  if (manifest.coarse.bytes !== undefined) bytesByFile.set(manifest.coarse.file, manifest.coarse.bytes)
  for (const t of manifest.tiles) {
    if (t.bytes !== undefined) bytesByFile.set(t.file, t.bytes)
  }
  const generation = etag
    ? `road-etag:${etag}`
    : `road-${manifestFingerprint([
        manifest.area ?? '',
        manifest.totalEdges,
        manifest.totalAllEdges,
        manifest.coarse.file,
        manifest.coarse.edges,
        manifest.coarse.bytes ?? -1,
        manifest.tiles.length,
        ...manifest.tiles.map((t) => `${t.key}:${t.edges}:${t.bytes ?? -1}`),
      ])}`
  return { generation, bytesByFile }
}

/** manifest の検証。版違いは unsupported、それ以外は corrupt に分ける */
export function parseTilesManifest(raw: unknown): ManifestParseResult<NetworkTilesManifest> {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, kind: 'corrupt', reason: 'manifest がオブジェクトではありません' }
  }
  const manifest = raw as NetworkTilesManifest
  if (manifest.version !== 1) {
    return {
      ok: false, kind: 'unsupported',
      reason: `manifest の版 ${String(manifest.version)} は未対応です`,
    }
  }
  if (!Array.isArray(manifest.tiles)) return { ok: false, kind: 'corrupt', reason: 'tiles がありません' }
  if (!manifest.coarse?.file || !Number.isFinite(manifest.totalEdges)) {
    return { ok: false, kind: 'corrupt', reason: 'coarse / totalEdges がありません' }
  }
  // tileSize が 0・NaN 等だとタイル列挙が無限ループ／空振りになる
  if (!Number.isFinite(manifest.tileSize) || manifest.tileSize <= 0 || manifest.tileSize > 100_000) {
    return { ok: false, kind: 'corrupt', reason: 'tileSize が不正です' }
  }
  if (!Number.isFinite(manifest.totalAllEdges) || manifest.totalEdges < 0 || manifest.totalAllEdges < 0) {
    return { ok: false, kind: 'corrupt', reason: 'エッジ数が不正です' }
  }
  for (const t of manifest.tiles) {
    if (!t || typeof t.key !== 'string' || !t.key || typeof t.file !== 'string' || !t.file) {
      return { ok: false, kind: 'corrupt', reason: 'タイル項目が不正です' }
    }
    if (!Number.isFinite(t.edges) || t.edges < 0) {
      return { ok: false, kind: 'corrupt', reason: 'タイルのエッジ数が不正です' }
    }
    if (t.bytes !== undefined && (!Number.isFinite(t.bytes) || t.bytes < 0)) {
      return { ok: false, kind: 'corrupt', reason: 'タイルのバイト数が不正です' }
    }
  }
  return { ok: true, manifest }
}

/** タイルmanifestを分類つきで取得する（一時的な失敗だけ再試行） */
export function probeTilesManifest(
  baseUrl: string,
): Promise<ManifestProbe<NetworkTilesManifest>> {
  return probeManifest(`${baseUrl}/road/tiles/manifest.json`, parseTilesManifest)
}

/** タイルmanifestを読む。なければ・壊れていれば null（互換用） */
export async function fetchTilesManifest(
  baseUrl: string,
): Promise<NetworkTilesManifest | null> {
  const probe = await probeTilesManifest(baseUrl)
  return probe.status === 'ok' ? probe.manifest : null
}

function probeReason(probe: Exclude<ManifestProbe<NetworkTilesManifest>, { status: 'ok' }>): string {
  switch (probe.status) {
    case 'missing': return `manifest がありません（HTTP ${probe.httpStatus}）`
    case 'corrupt': return `manifest が壊れています（${probe.reason}）`
    case 'unsupported': return probe.reason
    case 'unavailable': return `manifest を取得できませんでした（${probe.reason}）`
  }
}

/**
 * manifest が使えないときの従来形式フォールバック判定。
 * network.bin の大きさが閾値以下と確認できたときだけ戻り、
 * 閾値超え・容量不明では DataLoadGuardError を投げる（L9）。
 */
async function assertNetworkFallbackAllowed(
  baseUrl: string,
  probe: Exclude<ManifestProbe<NetworkTilesManifest>, { status: 'ok' }>,
): Promise<void> {
  await assertLegacyFallbackAllowed(`${baseUrl}/road/network.bin`, {
    maxBytes: LEGACY_NETWORK_MAX_BYTES,
    label: '道路データ',
    reason: probeReason(probe),
  })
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
 * manifest が無い場合は従来形式の大きさを確認し、閾値以下のときだけ
 * null（呼び出し側の従来方式へ）。粗グラフが取れず全域が大きい場合も
 * 巨大取得へ落ちず DataLoadGuardError を投げる（L9）。
 * 代償: 生活道路とその渋滞表示は出ない（幹線＋ランプのみの地図になる）。
 */
export async function loadCoarseNetwork(
  baseUrl: string,
  manifest?: NetworkTilesManifest | null,
): Promise<CoarseNetworkResult | null> {
  let m = manifest ?? null
  let etag: string | null = null
  if (!m) {
    const probe = await probeTilesManifest(baseUrl)
    if (probe.status !== 'ok') {
      await assertNetworkFallbackAllowed(baseUrl, probe)
      return null
    }
    m = probe.manifest
    etag = probe.etag
  }
  const ctx = tileFetchContext(m, etag)
  const data = await fetchBin(
    `${baseUrl}/road/tiles/${m.coarse.file}`, m.coarse.file, ctx, NETWORK_COARSE_MAX_BYTES,
  )
  if (!data) {
    if (m.totalEdges > VIEW_COARSE_EDGE_THRESHOLD) {
      throw new DataLoadGuardError(
        'response-unavailable', `${baseUrl}/road/tiles/${m.coarse.file}`,
        '道路データの粗グラフを取得できませんでした。全域データの読み込みは大きすぎるため止めました。再読み込みしてください',
      )
    }
    return null
  }
  console.info(
    `[観覧地図] 粗グラフのみで構築: エッジ ${data.edges.length} 本（全域 ${m.totalEdges} 本）`,
  )
  return { data, manifest: m }
}

/**
 * タイル分割データがあれば近傍分だけ読み込む。
 * manifest が使えない場合は従来形式の大きさを確認し、閾値以下
 * （23区級）のときだけ null を返して呼び出し側の従来方式へ落とす。
 * 閾値超え・容量不明・粗グラフ取得失敗（大規模時）は
 * DataLoadGuardError を投げ、巨大取得へ落ちない（L9）。
 * baseUrl は data フォルダ（末尾スラッシュなし）。
 */
export async function loadTileNetwork(
  baseUrl: string,
  center: { x: number; z: number },
  onRatio?: (ratio: number) => void,
  extraCenters: { x: number; z: number }[] = [],
): Promise<TileNetworkResult | null> {
  const probe = await probeTilesManifest(baseUrl)
  if (probe.status !== 'ok') {
    await assertNetworkFallbackAllowed(baseUrl, probe)
    console.warn(
      `[道路タイル] ${probeReason(probe)}。従来形式（閾値以下）で読み込みます`,
    )
    return null
  }
  const manifest = probe.manifest
  const ctx = tileFetchContext(manifest, probe.etag)
  const loader = new NetworkTileLoader(
    manifest,
    (_key, file) => fetchBin(`${baseUrl}/road/tiles/${file}`, file, ctx, NETWORK_TILE_MAX_BYTES),
    () => fetchBin(
      `${baseUrl}/road/tiles/${manifest.coarse.file}`,
      manifest.coarse.file, ctx, NETWORK_COARSE_MAX_BYTES,
    ),
  )
  onRatio?.(0.1)
  const coarse = await loader.loadCoarse()
  if (!coarse) {
    if (manifest.totalEdges > VIEW_COARSE_EDGE_THRESHOLD) {
      throw new DataLoadGuardError(
        'response-unavailable', `${baseUrl}/road/tiles/${manifest.coarse.file}`,
        '道路データの粗グラフを取得できませんでした。全域データの読み込みは大きすぎるため止めました。再読み込みしてください',
      )
    }
    return null
  }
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
