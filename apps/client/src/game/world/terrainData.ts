/**
 * 地形標高データの形式と読み取り（three に依存しない純粋な部分）。
 *
 * 形式は2つある。
 *
 * 1. 従来形式（23区本番がこれ）: data/terrain/heightmap.bin
 *    （メタJSON1行＋int16標高2面）か heightmap.json（base64入り）。
 *    全域を1ファイルで読み、2面とも常駐させる。
 * 2. タイル形式（一都三県向け。2026-12-23追加）: data/terrain/tiles/
 *    - manifest.json … 全域のメタ＋タイル分割と粗グリッドの定義
 *    - coarse.bin    … 地面の標高だけを粗くした全体グリッド（常駐。
 *                      sample() のフォールバックと建物シェーダーの
 *                      標高テクスチャに使う）
 *    - tile_{tx}_{tz}.bin … 20m間隔の詳細2面をタイル単位に切ったもの
 *                      （近傍だけ遅延読み込みする）
 *
 * 一都三県（metro-expanded、6511×4217セル）では従来形式が
 * heightmap.bin約110MB・json約146MBで GitHub の単一ファイル100MB制限を
 * 超え、クライアント常駐も int16×2面で約110MB＋標高テクスチャ約27MBに
 * なる。道路ネットワークのタイル方式（粗い全体グラフ＋半径3,500m常駐、
 * manifest がなければ従来形式）と同じ考え方で、地形も
 * 「粗い全体＋近傍の詳細」に分ける。manifest がなければ従来どおり
 * heightmap.bin / .json を読むので、23区の既存データはそのまま読める。
 *
 * 詳細タイルは隣と1セル分重ねる（+x / +z 側の縁を含む）。
 * sample() の双線形補間と地形メッシュの縁の頂点が、隣のタイルを
 * 読まなくてもタイル内だけで閉じるため。重なりの容量増は約1%。
 */

export interface HeightGridMeta {
  originX: number
  originZ: number
  spacing: number
  cols: number
  rows: number
}

export interface TerrainTilesManifest extends HeightGridMeta {
  version: 1
  /** 詳細タイル1辺のセル数（実寸は tileCells × spacing。既定250セル=5km） */
  tileCells: number
  tileCols: number
  tileRows: number
  /** 粗グリッド（地面の標高1面だけ。spacing は詳細の coarseFactor 倍） */
  coarse: { file: string; spacing: number; cols: number; rows: number }
  coarseFactor: number
  /** 地面の標高の最低・最高（cm）。標高テクスチャのスケール決定に使う */
  minCm: number
  maxCm: number
  source?: string
}

/** 詳細タイル1枚分（surface=地表面・水底、ground=地面。どちらも cm 単位 int16） */
export interface TerrainTileData {
  tx: number
  tz: number
  /** 全域グリッドでの左上セル位置 */
  ix0: number
  iz0: number
  cols: number
  rows: number
  surfaceCm: Int16Array
  groundCm: Int16Array
}

export const terrainTileKey = (tx: number, tz: number): string => `${tx}_${tz}`
export const terrainTileFileName = (tx: number, tz: number): string => `tile_${tx}_${tz}.bin`

/**
 * heightmap.bin 形式（メタJSON1行＋int16標高）を読む。
 * メタJSONの長さ次第で int16 の開始位置が奇数バイトになるため、
 * その場合だけ slice でコピーして先頭から読む（都区内全域化で実際に
 * 起きたアライメント例外の吸収。従来形式・粗グリッド・詳細タイル共通）。
 * 開始位置が偶数バイトならコピーせず元のバッファをそのまま見る
 * （従来形式は全域で約110MBあり、コピー自体が読み込みの山になる。
 * 生成側はヘッダを空白で詰めて偶数に揃えるため通常はこちら）。
 */
export function parseHeightmapBin<T extends object>(buf: ArrayBuffer): { meta: T; cm: Int16Array } {
  const head = new Uint8Array(buf, 0, Math.min(buf.byteLength, 8192))
  const nl = head.indexOf(10)
  if (nl < 0) throw new Error('heightmap.bin にメタJSONの行がありません')
  const meta = JSON.parse(new TextDecoder().decode(head.subarray(0, nl))) as T
  const start = nl + 1
  if (start % 2 === 0) {
    return { meta, cm: new Int16Array(buf, start, Math.floor((buf.byteLength - start) / 2)) }
  }
  return { meta, cm: new Int16Array(buf.slice(start)) }
}

/**
 * グリッドの双線形補間で地面の標高（m）を返す。範囲外は0。
 * 従来形式の sample() と同じ判定・同じ計算（後方互換のため変えない）。
 */
export function sampleGridCm(gridCm: Int16Array, meta: HeightGridMeta, x: number, z: number): number {
  const { originX, originZ, spacing, cols, rows } = meta
  const gx = (x - originX) / spacing
  const gz = (z - originZ) / spacing
  if (gx < 0 || gz < 0 || gx > cols - 1 || gz > rows - 1) return 0
  return bilinearCm(gridCm, cols, rows, gx, gz)
}

/**
 * 粗グリッド用。粗グリッドは全域の東端・南端の手前で終わることがある
 * （間引きで割り切れない分）ため、範囲の判定は呼び出し側で全域に対して
 * 行い、ここでは端のセルへ寄せて補間する。
 */
export function sampleCoarseCm(
  coarseCm: Int16Array,
  manifest: TerrainTilesManifest,
  x: number,
  z: number,
): number {
  const gx = Math.min(Math.max((x - manifest.originX) / manifest.coarse.spacing, 0), manifest.coarse.cols - 1)
  const gz = Math.min(Math.max((z - manifest.originZ) / manifest.coarse.spacing, 0), manifest.coarse.rows - 1)
  return bilinearCm(coarseCm, manifest.coarse.cols, manifest.coarse.rows, gx, gz)
}

function bilinearCm(gridCm: Int16Array, cols: number, rows: number, gx: number, gz: number): number {
  const ix = Math.min(Math.floor(gx), cols - 2)
  const iz = Math.min(Math.floor(gz), rows - 2)
  const fx = gx - ix
  const fz = gz - iz
  const a = gridCm[iz * cols + ix]
  const b = gridCm[iz * cols + ix + 1]
  const c = gridCm[(iz + 1) * cols + ix]
  const d = gridCm[(iz + 1) * cols + ix + 1]
  return (a * (1 - fx) * (1 - fz) + b * fx * (1 - fz) + c * (1 - fx) * fz + d * fx * fz) / 100
}

/** 詳細タイル (tx, tz) が受け持つ全域セルの範囲（+x/+z の縁1セルを含む） */
export function terrainTileRange(
  manifest: TerrainTilesManifest,
  tx: number,
  tz: number,
): { ix0: number; iz0: number; cols: number; rows: number } {
  const ix0 = tx * manifest.tileCells
  const iz0 = tz * manifest.tileCells
  return {
    ix0,
    iz0,
    cols: Math.min(manifest.tileCells + 1, manifest.cols - ix0),
    rows: Math.min(manifest.tileCells + 1, manifest.rows - iz0),
  }
}

/** 座標が属する詳細タイル（全域の範囲外なら null） */
export function terrainTileAt(
  manifest: TerrainTilesManifest,
  x: number,
  z: number,
): { tx: number; tz: number } | null {
  const gx = (x - manifest.originX) / manifest.spacing
  const gz = (z - manifest.originZ) / manifest.spacing
  if (gx < 0 || gz < 0 || gx > manifest.cols - 1 || gz > manifest.rows - 1) return null
  return {
    tx: Math.min(Math.floor(gx / manifest.tileCells), manifest.tileCols - 1),
    tz: Math.min(Math.floor(gz / manifest.tileCells), manifest.tileRows - 1),
  }
}

/** 中心から半径 radius（m）にかかる詳細タイルの一覧 */
export function terrainTilesInRadius(
  manifest: TerrainTilesManifest,
  cx: number,
  cz: number,
  radius: number,
): { tx: number; tz: number }[] {
  const tileSize = manifest.tileCells * manifest.spacing
  const out: { tx: number; tz: number }[] = []
  const tx0 = Math.max(0, Math.floor((cx - radius - manifest.originX) / tileSize))
  const tx1 = Math.min(manifest.tileCols - 1, Math.floor((cx + radius - manifest.originX) / tileSize))
  const tz0 = Math.max(0, Math.floor((cz - radius - manifest.originZ) / tileSize))
  const tz1 = Math.min(manifest.tileRows - 1, Math.floor((cz + radius - manifest.originZ) / tileSize))
  for (let tz = tz0; tz <= tz1; tz++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      // タイル矩形と円の交わりで絞る（四隅の余分な読み込みを避ける）
      const x0 = manifest.originX + tx * tileSize
      const z0 = manifest.originZ + tz * tileSize
      const dx = Math.max(x0 - cx, 0, cx - (x0 + tileSize))
      const dz = Math.max(z0 - cz, 0, cz - (z0 + tileSize))
      if (Math.hypot(dx, dz) <= radius) out.push({ tx, tz })
    }
  }
  return out
}

/**
 * タイル形式の標高（m）。詳細タイルが読み込み済みなら20m間隔の正確な値、
 * まだなら粗グリッドの値、全域の範囲外は0（従来形式と同じ）。
 * sample() は同期で呼ばれる（配置・物理）ため、読み込み待ちはせず
 * 粗い値で答えて、詳細は update() 側で先読みする。
 */
export function sampleTiledCm(
  manifest: TerrainTilesManifest,
  coarseCm: Int16Array,
  tiles: Map<string, TerrainTileData>,
  x: number,
  z: number,
): number {
  const at = terrainTileAt(manifest, x, z)
  if (!at) return 0
  const tile = tiles.get(terrainTileKey(at.tx, at.tz))
  if (!tile) return sampleCoarseCm(coarseCm, manifest, x, z)
  return sampleTileCm(manifest, tile, x, z)
}

/**
 * 読み込み済み詳細タイル1枚から地面の標高（m）を引く。
 * 呼び出し側が「このタイルの受け持ち範囲内」と分かっているとき用
 * （Terrain.sample の直近タイルキャッシュ。範囲外の座標を渡すと
 * 補間がタイル外のセルを読むため、判定は呼び出し側の責任）。
 */
export function sampleTileCm(
  manifest: TerrainTilesManifest,
  tile: TerrainTileData,
  x: number,
  z: number,
): number {
  const gx = (x - manifest.originX) / manifest.spacing - tile.ix0
  const gz = (z - manifest.originZ) / manifest.spacing - tile.iz0
  return bilinearCm(tile.groundCm, tile.cols, tile.rows, gx, gz)
}

/** 全域2面から詳細タイル1枚を切り出す（生成側の分割と同じ切り方。検証用） */
export function sliceTerrainTile(
  manifest: TerrainTilesManifest,
  surfaceCm: Int16Array,
  groundCm: Int16Array,
  tx: number,
  tz: number,
): TerrainTileData {
  const { ix0, iz0, cols, rows } = terrainTileRange(manifest, tx, tz)
  const surface = new Int16Array(cols * rows)
  const ground = new Int16Array(cols * rows)
  for (let r = 0; r < rows; r++) {
    const src = (iz0 + r) * manifest.cols + ix0
    surface.set(surfaceCm.subarray(src, src + cols), r * cols)
    ground.set(groundCm.subarray(src, src + cols), r * cols)
  }
  return { tx, tz, ix0, iz0, cols, rows, surfaceCm: surface, groundCm: ground }
}

/**
 * 地面の標高を coarseFactor ごとに間引いて粗グリッドを作る
 * （生成側 split_heightmap_tiles.py と同じ間引き。検証用）。
 * 平均ではなく間引きなのは、粗グリッドの格子点では元の値と一致させ、
 * sample() の誤差を格子点からの距離だけで決まる形にするため。
 */
export function makeCoarseCm(
  manifest: Pick<TerrainTilesManifest, 'cols' | 'rows' | 'coarseFactor'>,
  groundCm: Int16Array,
): { cols: number; rows: number; cm: Int16Array } {
  const f = manifest.coarseFactor
  const cols = Math.floor((manifest.cols - 1) / f) + 1
  const rows = Math.floor((manifest.rows - 1) / f) + 1
  const cm = new Int16Array(cols * rows)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cm[r * cols + c] = groundCm[r * f * manifest.cols + c * f]
    }
  }
  return { cols, rows, cm }
}

/** 詳細タイル1枚の受信上限（250セル四方×2面×2バイト=約250KB＋ヘッダ） */
export const TERRAIN_TILE_MAX_BYTES = 1024 * 1024
/** 粗グリッドの受信上限（一都三県で約3.4MB） */
export const TERRAIN_COARSE_MAX_BYTES = 16 * 1024 * 1024

/**
 * タイル manifest の検証（取得側ガード用。Muse40）。
 * 版違いは unsupported、それ以外の形崩れは corrupt に分ける。
 * meshTileCells はメッシュタイル1辺のセル数（Terrain の TILE/spacing）。
 * 詳細タイルがメッシュタイルをまたぐ形は従来どおり弾く。
 */
export function parseTerrainTilesManifest(
  raw: unknown,
  meshTileCells: number,
): { ok: true; manifest: TerrainTilesManifest }
  | { ok: false; kind: 'corrupt' | 'unsupported'; reason: string } {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, kind: 'corrupt', reason: 'manifest がオブジェクトではありません' }
  }
  const m = raw as TerrainTilesManifest
  if (m.version !== 1) {
    return { ok: false, kind: 'unsupported', reason: `manifest の版 ${String(m.version)} は未対応です` }
  }
  const positive = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0
  if (
    !positive(m.cols) || m.cols <= 1 || !positive(m.rows) || m.rows <= 1 ||
    !positive(m.tileCells) || !positive(m.tileCols) || !positive(m.tileRows) ||
    !positive(m.spacing) || !positive(m.coarseFactor) ||
    !m.coarse?.file || !positive(m.coarse.cols) || !positive(m.coarse.rows) ||
    !positive(m.coarse.spacing) ||
    !Number.isFinite(m.originX) || !Number.isFinite(m.originZ) ||
    !Number.isFinite(m.minCm) || !Number.isFinite(m.maxCm)
  ) {
    return { ok: false, kind: 'corrupt', reason: 'manifest の寸法が不正です' }
  }
  if (meshTileCells > 0 && m.tileCells % meshTileCells !== 0) {
    return { ok: false, kind: 'corrupt', reason: '詳細タイルがメッシュタイルをまたぎます' }
  }
  // 粗グリッド・詳細タイルが上限を超える寸法は、取得前に弾く
  if (m.coarse.cols * m.coarse.rows * 2 > TERRAIN_COARSE_MAX_BYTES) {
    return { ok: false, kind: 'corrupt', reason: '粗グリッドが大きすぎます' }
  }
  if ((m.tileCells + 1) * (m.tileCells + 1) * 4 > TERRAIN_TILE_MAX_BYTES) {
    return { ok: false, kind: 'corrupt', reason: '詳細タイルが大きすぎます' }
  }
  return { ok: true, manifest: m }
}

/** 従来形式（全域2面）のバイト数見積もり。フォールバック判定用 */
export function legacyTerrainBytes(manifest: TerrainTilesManifest): number {
  return manifest.cols * manifest.rows * 4
}
