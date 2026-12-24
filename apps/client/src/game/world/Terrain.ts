/**
 * 地形（標高）。国土地理院の標高タイル（DEM5A）から作ったグリッド
 * （tools/terrain/extract_terrain.py の heightmap）を使う。
 *
 * - 地面はこのグリッドから作るメッシュ（掘割の部分はステンシルで穴があく）
 * - sample() で任意の場所の地面の標高が分かる（鉄道の擁壁や橋脚の足元など）
 * - 建物はシェーダーで標高ぶん持ち上げる（heightTexture を使う）
 *
 * 読み込みは2形式（形式の定義は terrainData.ts）:
 * - 従来形式: heightmap.bin / heightmap.json の全域を常駐（23区本番）
 * - タイル形式: tiles/manifest.json があれば、粗い全体グリッドを常駐し、
 *   20m間隔の詳細タイルは近傍だけ遅延読み込みする（一都三県向け。
 *   全域常駐だと約110MB＋テクスチャ約27MBになるため）。
 *   sample() は同期呼び出しなので、詳細タイルがまだ無い場所は
 *   粗グリッドの値で答え、詳細は update() で先読みする。
 */
import * as THREE from 'three'
import { releaseAfterUpload } from './gpuOnly.ts'
import { terrainTint } from './natureMath.ts'
import { groundTexture } from './textures.ts'
import { applyPbrToMaterial, cachedPbrSet } from '../assets/loader.ts'
import { loadBinaryCached } from '../storage/adapter.ts'
import {
  DataLoadGuardError,
  LEGACY_TERRAIN_MAX_BYTES,
  assertLegacyFallbackAllowed,
  fetchBytesGuarded,
  manifestFingerprint,
  probeManifest,
} from '../storage/fetchGuard.ts'
import {
  TERRAIN_COARSE_MAX_BYTES,
  TERRAIN_TILE_MAX_BYTES,
  legacyTerrainBytes,
  parseHeightmapBin,
  parseTerrainTilesManifest,
  sampleGridCm,
  sampleTileCm,
  sampleTiledCm,
  terrainTileFileName,
  terrainTileKey,
  terrainTilesInRadius,
  type HeightGridMeta,
  type TerrainTileData,
  type TerrainTilesManifest,
} from './terrainData.ts'

interface HeightmapMeta extends HeightGridMeta {
  /** 標高（cm 単位の int16 が2面分）を base64 にしたもの */
  data: string
}

/** 建物シェーダーに足す、地形の高さを読むための GLSL */
export const TERRAIN_GLSL = /* glsl */ `
  uniform sampler2D terrainMap;
  uniform vec2 terrainOrigin;
  uniform vec2 terrainSize;
  uniform float terrainBase;
  uniform float terrainScale;
  float terrainHeight(vec2 xz) {
    vec2 uv = (xz - terrainOrigin) / terrainSize;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
    return texture2D(terrainMap, uv).r * terrainScale + terrainBase;
  }
`

const TILE = 1000
/**
 * 詳細タイルを先読みする半径（m）。道路ネットワークの常駐半径3,500mと
 * 地形メッシュの最大半径（最高画質の roadRadius 3,200m）を覆い、
 * 地域再読み込みまでの移動（2,000m）でも足元が粗グリッドに戻らない幅。
 * 5kmタイルで半径4,500mは最大9枚・約2.3MB（通常は4枚前後・約1MB）
 */
const DETAIL_RADIUS = 4500
/** 詳細タイルを捨てる距離（m）。先読み半径より大きく取り、境界で読み直さない */
const DETAIL_DROP_RADIUS = 7500

interface TerrainSource {
  meta: HeightGridMeta
  /** 従来形式: 全域2面。タイル形式では null */
  surfaceCm: Int16Array | null
  groundCm: Int16Array | null
  /** タイル形式: manifest＋粗グリッド＋読み込み済み詳細タイル */
  manifest: TerrainTilesManifest | null
  coarseCm: Int16Array | null
  baseUrl: string
  /** 永続キャッシュの世代（manifest ETag / 指紋。従来形式では空） */
  generation?: string
}

export class Terrain {
  readonly root = new THREE.Group()
  /** メッシュタイルの定義（中心とグリッド範囲）。メッシュは近づいた分だけ作る */
  private tileDefs: { cx: number; cz: number; ix0: number; iz0: number; ix1: number; iz1: number }[] = []
  /** メッシュタイル格子の列数（update の範囲走査用。tileDefs は行優先） */
  private tileGridCols = 0
  /** メッシュタイル中心の間隔（m。spacing 次第で TILE と少しずれる） */
  private tilePitch = TILE
  private built = new Map<number, THREE.Mesh>()
  /** sample() の直近詳細タイル（近傍を連続で引く配置・物理の高速化） */
  private lastSampleTile: TerrainTileData | null = null
  private uniformsCache: Record<string, THREE.IUniform> | null = null
  private disposed = false
  private pendingWorkCount = 0
  private material: THREE.MeshStandardMaterial | null = null
  /**
   * 地面の標高（cm 単位の int16。範囲拡大を見越した軽量化で、以前の
   * Float32Array 2面から半分にした。23区全域で約24MB→約12MB。
   * タイル形式では全域を持たず、粗グリッド＋近傍の詳細タイルだけを持つ）
   */
  private groundCm: Int16Array | null
  /** 地形メッシュ用の標高（水域の中は水底。cm 単位の int16。従来形式のみ） */
  private surfaceCm: Int16Array | null
  private manifest: TerrainTilesManifest | null
  private coarseCm: Int16Array | null
  private generation = ''
  private dataTiles = new Map<string, TerrainTileData>()
  private loadingTiles = new Set<string>()
  /** 直近に詳細タイル先読みを洗い直した中心と半径 */
  private lastEnsure: { x: number; z: number; radius: number } | null = null
  private failedTiles = new Map<string, number>()
  private baseUrl: string
  private texture: THREE.DataTexture | null = null
  private textureBase = -2
  private textureScale = 102

  private constructor(
    private meta: HeightGridMeta,
    source: TerrainSource,
  ) {
    this.surfaceCm = source.surfaceCm
    this.groundCm = source.groundCm
    this.manifest = source.manifest
    this.coarseCm = source.coarseCm
    this.baseUrl = source.baseUrl
    this.generation = source.generation ?? ''
    this.prepareTiles()
  }

  /**
   * center は常駐中心（スポーン地点・保存位置）。タイル形式では
   * その周りの詳細タイルを先に読む。省略時は原点付近。
   */
  static async load(baseUrl: string, center?: { x: number; z: number }): Promise<Terrain | null> {
    try {
      const tiled = await Terrain.loadTiled(baseUrl, center ?? { x: 0, z: 0 })
      if (tiled) return tiled
    } catch (e) {
      // 巨大読込ガード（L9）は従来形式へ落とさず、そのまま失敗表示へ。
      // それ以外（粗グリッド破損等）は従来形式が残っていればそちらで
      // 続ける（23区へタイルを足した直後の切り戻しも効く）
      if (e instanceof DataLoadGuardError) throw e
      console.warn('[地形] タイル形式が読めなかったため従来形式に切り替えます。', e)
    }
    try {
      // heightmap.bin（1行目がメタJSON、続けてint16の標高）があればそちらを読む。
      // base64入りJSONより約4割小さく、解析も速い（npm run data:terrain-bin で作る）
      let meta!: HeightmapMeta
      let cm!: Int16Array
      let binOk = false
      try {
        // 上限つきストリーム読み。一都三県級の全域 heightmap（約110MB）は
        // ここで打ち切り、heightmap.json（さらに大きい）へも落ちない
        const binBytes = await fetchBytesGuarded(`${baseUrl}/heightmap.bin`, {
          maxBytes: LEGACY_TERRAIN_MAX_BYTES,
          retries: 0,
          label: '地形データ',
        })
        const parsed = parseHeightmapBin<HeightmapMeta>(
          binBytes.buffer.slice(binBytes.byteOffset, binBytes.byteOffset + binBytes.byteLength) as ArrayBuffer,
        )
        meta = parsed.meta
        cm = parsed.cm
        binOk = true
      } catch (e) {
        if (e instanceof DataLoadGuardError && e.code === 'response-too-large') throw e
        console.warn('[地形] heightmap.bin が読めなかったため heightmap.json に切り替えます。', e)
      }
      if (!binOk) {
        const jsonBytes = await fetchBytesGuarded(`${baseUrl}/heightmap.json`, {
          // base64 で約1.33倍になる分だけ上限を広げる
          maxBytes: Math.floor(LEGACY_TERRAIN_MAX_BYTES * 1.4),
          retries: 0,
          label: '地形データ',
        })
        meta = JSON.parse(new TextDecoder().decode(jsonBytes)) as HeightmapMeta
        const bin = atob(meta.data)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        cm = new Int16Array(bytes.buffer)
      }
      const n = meta.cols * meta.rows
      // 元データ自体が cm 単位の int16 2面なので、そのまま保持する
      // （Float32 へ広げると保持メモリが2倍になる。範囲拡大対策）
      if (cm.length < n * 2) throw new Error(`heightmap の標高が不足しています（${cm.length} < ${n * 2}）`)
      return new Terrain(meta, {
        meta,
        surfaceCm: cm.subarray(0, n),
        groundCm: cm.subarray(n, n * 2),
        manifest: null,
        coarseCm: null,
        baseUrl,
      })
    } catch (e) {
      if (e instanceof DataLoadGuardError && e.code === 'response-too-large') throw e
      console.warn('[地形] 標高データ（data/terrain/heightmap）が読み込めませんでした。npm run data:terrain で作成してください。', e)
      return null
    }
  }

  /**
   * タイル形式を読む。manifest がなければ null（従来形式へ）。
   * manifest はあるのに粗グリッドが壊れていれば例外（呼び出し側で
   * 従来形式へ切り替える）。詳細タイルの個別失敗は粗グリッドで
   * 続けられるため、ここでは止めない（update で再試行する）。
   */
  private static async loadTiled(
    baseUrl: string,
    center: { x: number; z: number },
  ): Promise<Terrain | null> {
    const probe = await probeManifest(
      `${baseUrl}/tiles/manifest.json`,
      // spacing が分からないとメッシュタイルのセル数は決まらないため、
      // ここでは寸法だけ検証し、またぎ判定は取得後に行う
      (raw) => parseTerrainTilesManifest(raw, 0),
    )
    if (probe.status !== 'ok') {
      // manifest 欠落・破損・旧版・通信失敗。従来形式の大きさを確認し、
      // 閾値以下（23区級）か、従来形式自体が無いときだけ従来経路へ。
      // 閾値超え・容量不明は巨大取得へ落ちずエラーにする（L9）
      const reason = probe.status === 'missing'
        ? `manifest がありません（HTTP ${probe.httpStatus}）`
        : probe.status === 'unavailable'
          ? `manifest を取得できませんでした（${probe.reason}）`
          : probe.reason
      await assertLegacyFallbackAllowed(
        [`${baseUrl}/heightmap.bin`, `${baseUrl}/heightmap.json`],
        {
          maxBytes: Math.floor(LEGACY_TERRAIN_MAX_BYTES * 1.4),
          label: '地形データ',
          reason,
          allowMissing: true,
        },
      )
      if (probe.status !== 'missing') {
        console.warn(`[地形] タイル形式が使えません（${reason}）。従来形式で読み込みます。`)
      }
      return null
    }
    const manifest = probe.manifest
    // メッシュタイル（1km）が詳細タイルをまたぐと地表面を引けない
    if (manifest.tileCells % Math.round(TILE / manifest.spacing) !== 0) {
      console.warn('[地形] tiles/manifest.json の形式が想定と違うため従来形式に切り替えます。')
      return null
    }
    const generation = probe.etag
      ? `terrain-etag:${probe.etag}`
      : `terrain-${manifestFingerprint([
          manifest.cols, manifest.rows, manifest.tileCells,
          manifest.coarse.file, manifest.coarse.cols, manifest.coarse.rows,
          manifest.minCm, manifest.maxCm, manifest.source ?? '',
        ])}`
    const coarseBytes = await loadBinaryCached(
      `${baseUrl}/tiles/${manifest.coarse.file}`,
      { generation, maxBytes: TERRAIN_COARSE_MAX_BYTES },
    )
    if (!coarseBytes) {
      // 粗グリッドが取れないとき、全域が大きいなら従来形式へ落とさない
      if (legacyTerrainBytes(manifest) > LEGACY_TERRAIN_MAX_BYTES) {
        throw new DataLoadGuardError(
          'response-unavailable', `${baseUrl}/tiles/${manifest.coarse.file}`,
          '地形データの粗グリッドを取得できませんでした。全域データの読み込みは大きすぎるため止めました。再読み込みしてください',
        )
      }
      throw new Error(`粗グリッド ${manifest.coarse.file} が取得できませんでした`)
    }
    const coarse = parseHeightmapBin<HeightGridMeta & { faces?: number }>(
      coarseBytes.buffer.slice(
        coarseBytes.byteOffset, coarseBytes.byteOffset + coarseBytes.byteLength,
      ) as ArrayBuffer,
    )
    const coarseN = manifest.coarse.cols * manifest.coarse.rows
    if (coarse.cm.length < coarseN) {
      throw new Error(`粗グリッドの標高が不足しています（${coarse.cm.length} < ${coarseN}）`)
    }
    const terrain = new Terrain(manifest, {
      meta: manifest,
      surfaceCm: null,
      groundCm: null,
      manifest,
      coarseCm: coarse.cm.subarray(0, coarseN),
      baseUrl,
      generation,
    })
    // 足元の詳細タイルは配置・メッシュ生成の前に揃える
    await terrain.ensureDataTiles(center.x, center.z, DETAIL_RADIUS)
    return terrain
  }

  /** 地面の標高（m）。範囲外は 0。タイル形式で詳細が未読み込みの場所は粗グリッドの値 */
  sample(x: number, z: number): number {
    if (this.manifest && this.coarseCm) {
      // 配置・物理は近傍を連続で引くため、直近の詳細タイル内なら
      // タイル検索（キー文字列と Map 引き）を省く。受け持ち範囲は
      // 詳細タイルのセル範囲ちょうど（縁の1セル重なりは含めない。
      // 含めると隣タイルの値と補間の閉じ方が変わるため）
      const t = this.lastSampleTile
      if (t) {
        const gx = (x - this.manifest.originX) / this.manifest.spacing
        const gz = (z - this.manifest.originZ) / this.manifest.spacing
        const cells = this.manifest.tileCells
        if (gx >= t.ix0 && gx < t.ix0 + cells && gz >= t.iz0 && gz < t.iz0 + cells &&
            gx <= this.manifest.cols - 1 && gz <= this.manifest.rows - 1) {
          return sampleTileCm(this.manifest, t, x, z)
        }
      }
      const v = sampleTiledCm(this.manifest, this.coarseCm, this.dataTiles, x, z)
      // 次回のために、座標の属する詳細タイルを覚える（無ければ消す）
      const gx = (x - this.manifest.originX) / this.manifest.spacing
      const gz = (z - this.manifest.originZ) / this.manifest.spacing
      if (gx >= 0 && gz >= 0 && gx <= this.manifest.cols - 1 && gz <= this.manifest.rows - 1) {
        const tx = Math.min(Math.floor(gx / this.manifest.tileCells), this.manifest.tileCols - 1)
        const tz = Math.min(Math.floor(gz / this.manifest.tileCells), this.manifest.tileRows - 1)
        this.lastSampleTile = this.dataTiles.get(terrainTileKey(tx, tz)) ?? null
      } else {
        this.lastSampleTile = null
      }
      return v
    }
    return sampleGridCm(this.groundCm!, this.meta, x, z)
  }

  /** 建物シェーダー用の標高テクスチャと uniform（同じオブジェクトを返す） */
  uniforms(): Record<string, THREE.IUniform> {
    if (this.uniformsCache) return this.uniformsCache
    if (!this.texture) {
      // テクスチャの元は従来形式では全域の地面、タイル形式では粗グリッド。
      // 建物タイルは表示半径内だけ作られるが、シェーダーは全域の座標で
      // 引くため、テクスチャ自体は全域分を1枚で持つ（粗ければ小さい）
      const srcCm = this.manifest ? this.coarseCm! : this.groundCm!
      const cols = this.manifest ? this.manifest.coarse.cols : this.meta.cols
      const rows = this.manifest ? this.manifest.coarse.rows : this.meta.rows
      // 標高テクスチャのスケールは範囲内の最低・最高標高に合わせる。
      // 以前は -2〜100m 固定で、横浜・大宮方面の丘陵や一都三県の山間部
      // （100m超）では建物の持ち上げが飽和してしまう
      let minCm: number
      let maxCm: number
      if (this.manifest) {
        minCm = this.manifest.minCm
        maxCm = this.manifest.maxCm
      } else {
        minCm = Infinity
        maxCm = -Infinity
        for (let i = 0; i < srcCm.length; i++) {
          const v = srcCm[i]
          if (v < minCm) minCm = v
          if (v > maxCm) maxCm = v
        }
      }
      this.textureBase = Math.min(-2, Math.floor(minCm / 100))
      this.textureScale = Math.max(1, Math.ceil(maxCm / 100) - this.textureBase)
      // 8bitテクスチャは標高範囲が広いと刻みが粗くなる（一都三県は
      // -2〜320mで約1.26m刻みになり、建物が最大0.63m浮く／沈む）。
      // 刻みが0.5mを超える範囲では half float テクスチャにして刻みを消す。
      // 線形補間できない環境では従来の8bitに落とす
      const step8 = this.textureScale / 255
      if (step8 > 0.5 && halfFloatLinearSupported()) {
        const data = new Uint16Array(cols * rows)
        for (let i = 0; i < data.length; i++) {
          const v = Math.max(0, Math.min(1, (srcCm[i] / 100 - this.textureBase) / this.textureScale))
          data[i] = THREE.DataUtils.toHalfFloat(v)
        }
        this.texture = new THREE.DataTexture(data, cols, rows, THREE.RedFormat, THREE.HalfFloatType)
      } else {
        const data = new Uint8Array(cols * rows)
        for (let i = 0; i < data.length; i++) {
          data[i] = Math.max(0, Math.min(255, Math.round((srcCm[i] / 100 - this.textureBase) / step8)))
        }
        this.texture = new THREE.DataTexture(data, cols, rows, THREE.RedFormat)
      }
      this.texture.magFilter = THREE.LinearFilter
      this.texture.minFilter = THREE.LinearFilter
      this.texture.wrapS = this.texture.wrapT = THREE.ClampToEdgeWrapping
      this.texture.needsUpdate = true
    }
    const spacing = this.manifest ? this.manifest.coarse.spacing : this.meta.spacing
    const cols = this.manifest ? this.manifest.coarse.cols : this.meta.cols
    const rows = this.manifest ? this.manifest.coarse.rows : this.meta.rows
    this.uniformsCache = {
      terrainMap: { value: this.texture },
      terrainOrigin: { value: new THREE.Vector2(this.meta.originX, this.meta.originZ) },
      terrainSize: { value: new THREE.Vector2((cols - 1) * spacing, (rows - 1) * spacing) },
      terrainBase: { value: this.textureBase },
      terrainScale: { value: this.textureScale },
    }
    return this.uniformsCache
  }

  /**
   * 近くのタイルだけメッシュを作って表示し、遠いものは捨てる。
   * 以前は全域分のメッシュを読み込み時に全部作っていた（現行範囲で約40MB、
   * 都区内全域では約165MBの頂点データ）ため、iPhone のタブメモリ上限に
   * 触れる主因の一つだった。標高グリッド自体（sample 用）は保持する。
   * タイル形式では、メッシュの元になる詳細タイルの先読みと破棄もここで行う。
   */
  /**
   * 最終処理ダイアログ用: 直近の update でまだ生成できていない
   * メッシュタイル数＋取得中の詳細タイル数。詳細タイルの取得中を
   * 数えないと、メッシュ生成待ちが無い瞬間に「完了」扱いになり、
   * 直後に届いた詳細タイルで生成待ちが増える（早すぎる完了）。
   */
  get pendingWork(): number {
    return this.pendingWorkCount + this.loadingTiles.size
  }

  /** GPUリソースを解放する（シーンから外すのは呼び出し側） */
  dispose(): void {
    this.disposed = true
    for (const mesh of this.built.values()) {
      this.root.remove(mesh)
      mesh.geometry.dispose()
    }
    this.built.clear()
    this.material?.dispose()
    this.texture?.dispose()
    this.texture = null
    this.uniformsCache = null
    this.dataTiles.clear()
    this.lastSampleTile = null
    this.pendingWorkCount = 0
  }

  /** メモリ計測用: 保持している地形メッシュタイル数 */
  get retainedTileCount(): number {
    return this.built.size
  }

  /** メモリ計測用: 保持している標高データのおおよそのバイト数 */
  get residentDataBytes(): number {
    let bytes = (this.surfaceCm?.byteLength ?? 0) + (this.groundCm?.byteLength ?? 0)
    bytes += this.coarseCm?.byteLength ?? 0
    for (const t of this.dataTiles.values()) {
      bytes += t.surfaceCm.byteLength + t.groundCm.byteLength
    }
    return bytes
  }

  update(x: number, z: number, radius: number): void {
    if (this.disposed) return
    if (this.manifest) {
      // 詳細タイルはメッシュ半径より広く先読みし、遠いものは捨てる。
      // 読み込みは非同期で、届くまでの sample() は粗グリッドで答える
      void this.ensureDataTiles(x, z, Math.max(radius + TILE, DETAIL_RADIUS))
      this.dropDataTiles(x, z)
    }
    const r = radius + TILE * 0.71
    // 破棄にはヒステリシスを持たせ、境界で作り直しを繰り返さない
    const dropR = r + TILE
    let budget = 4 // 1回の update で作る上限（初回は足元から近い順）
    const want: { i: number; d: number }[] = []
    // 全メッシュタイル（一都三県で約1.1万枚）を毎回走査すると
    // 定常でも約0.4ms/回かかるため、破棄半径にかかる格子範囲だけ見る。
    // 範囲の外に残った生成済みタイルは中心距離が必ず dropR 以上なので捨てる
    const cols = this.tileGridCols
    const rows = cols > 0 ? Math.ceil(this.tileDefs.length / cols) : 0
    const tx0 = Math.max(0, Math.floor((x - dropR - this.meta.originX) / this.tilePitch) - 1)
    const tx1 = Math.min(cols - 1, Math.floor((x + dropR - this.meta.originX) / this.tilePitch) + 1)
    const tz0 = Math.max(0, Math.floor((z - dropR - this.meta.originZ) / this.tilePitch) - 1)
    const tz1 = Math.min(rows - 1, Math.floor((z + dropR - this.meta.originZ) / this.tilePitch) + 1)
    for (const [i, mesh] of this.built) {
      const tx = i % cols
      const tz = Math.floor(i / cols)
      if (tx < tx0 || tx > tx1 || tz < tz0 || tz > tz1) {
        this.root.remove(mesh)
        mesh.geometry.dispose()
        this.built.delete(i)
      }
    }
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const i = tz * cols + tx
        if (i >= this.tileDefs.length) continue
        const t = this.tileDefs[i]
        const d = Math.hypot(t.cx - x, t.cz - z)
        const mesh = this.built.get(i)
        if (mesh) {
          if (d >= dropR) {
            this.root.remove(mesh)
            mesh.geometry.dispose()
            this.built.delete(i)
          } else {
            mesh.visible = d < r
          }
        } else if (d < r) {
          want.push({ i, d })
        }
      }
    }
    want.sort((a, b) => a.d - b.d)
    let builtNow = 0
    for (const { i } of want) {
      if (!this.hasSurfaceData(i)) {
        // 詳細タイルが届くまでメッシュは作らない（粗グリッドで作ると
        // 水底が埋まり、届いた後に作り直すまで残るため）
        continue
      }
      if (budget-- <= 0) break
      this.buildTile(i)
      builtNow++
    }
    this.pendingWorkCount = want.length - builtNow
  }

  /** メッシュタイル i の地表面データが手元にあるか（従来形式は常にある） */
  private hasSurfaceData(i: number): boolean {
    if (!this.manifest) return true
    const { ix0, iz0 } = this.tileDefs[i]
    const tx = Math.min(Math.floor(ix0 / this.manifest.tileCells), this.manifest.tileCols - 1)
    const tz = Math.min(Math.floor(iz0 / this.manifest.tileCells), this.manifest.tileRows - 1)
    return this.dataTiles.has(terrainTileKey(tx, tz))
  }

  /** 中心から半径内の詳細タイルを読み込む（読み込み中・失敗直後は除く） */
  private async ensureDataTiles(cx: number, cz: number, radius: number): Promise<void> {
    if (!this.manifest) return
    const now = Date.now()
    // update のたびに洗い直さない。先読み半径はメッシュ半径より
    // 290m以上広いため、中心が200m未満しか動いていなければ
    // メッシュ生成に必要な詳細タイルは前回の範囲で足りる。
    // 失敗タイルの再試行時刻が来たら洗い直す
    const last = this.lastEnsure
    const retryDue = [...this.failedTiles.values()].some((t) => t <= now)
    if (last && !retryDue && last.radius === radius &&
        Math.hypot(cx - last.x, cz - last.z) < 200) return
    this.lastEnsure = { x: cx, z: cz, radius }
    const jobs: Promise<void>[] = []
    for (const { tx, tz } of terrainTilesInRadius(this.manifest, cx, cz, radius)) {
      const key = terrainTileKey(tx, tz)
      if (this.dataTiles.has(key) || this.loadingTiles.has(key)) continue
      // 失敗したタイルは少し待ってから再試行する（毎フレーム叩かない）
      if ((this.failedTiles.get(key) ?? 0) > now) continue
      this.loadingTiles.add(key)
      jobs.push(
        this.fetchDataTile(tx, tz)
          .then((tile) => {
            if (this.disposed) return
            this.dataTiles.set(key, tile)
            this.failedTiles.delete(key)
          })
          .catch((e) => {
            console.warn(`[地形] 詳細タイル ${terrainTileFileName(tx, tz)} が読めませんでした。粗グリッドで続け、後で再試行します。`, e)
            this.failedTiles.set(key, Date.now() + 10_000)
          })
          .finally(() => this.loadingTiles.delete(key)),
      )
    }
    await Promise.all(jobs)
  }

  private async fetchDataTile(tx: number, tz: number): Promise<TerrainTileData> {
    // 永続キャッシュ経由（世代は manifest ETag/指紋）。失敗時は
    // ensureDataTiles 側で粗グリッドのまま続け、10秒後に再試行する
    const bytes = await loadBinaryCached(
      `${this.baseUrl}/tiles/${terrainTileFileName(tx, tz)}`,
      { generation: this.generation, maxBytes: TERRAIN_TILE_MAX_BYTES },
    )
    if (!bytes) throw new Error('詳細タイルが取得できませんでした')
    const { meta, cm } = parseHeightmapBin<{
      tx: number; tz: number; ix0: number; iz0: number; cols: number; rows: number
    }>(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    const n = meta.cols * meta.rows
    if (meta.tx !== tx || meta.tz !== tz || cm.length < n * 2) {
      throw new Error(`詳細タイルの寸法が manifest と合いません（${meta.cols}×${meta.rows}）`)
    }
    return {
      tx, tz, ix0: meta.ix0, iz0: meta.iz0, cols: meta.cols, rows: meta.rows,
      surfaceCm: cm.subarray(0, n),
      groundCm: cm.subarray(n, n * 2),
    }
  }

  private dropDataTiles(cx: number, cz: number): void {
    if (!this.manifest) return
    const tileSize = this.manifest.tileCells * this.manifest.spacing
    for (const [key, tile] of this.dataTiles) {
      const x0 = this.manifest.originX + tile.tx * tileSize
      const z0 = this.manifest.originZ + tile.tz * tileSize
      const dx = Math.max(x0 - cx, 0, cx - (x0 + tileSize))
      const dz = Math.max(z0 - cz, 0, cz - (z0 + tileSize))
      if (Math.hypot(dx, dz) > DETAIL_DROP_RADIUS) {
        this.dataTiles.delete(key)
        if (this.lastSampleTile === tile) this.lastSampleTile = null
      }
    }
  }

  /** メッシュタイル定義と共有マテリアルだけ用意する（メッシュは update で作る） */
  private prepareTiles(): void {
    const { originX, originZ, spacing, cols, rows } = this.meta
    const material = new THREE.MeshStandardMaterial({
      map: groundTexture(),
      color: 0x9a9ca2,
      // 標高・斜面・向きによる頂点色（buildTile で付ける）
      vertexColors: true,
      roughness: 1,
      // 掘割の部分はステンシルで穴があく（道路・鉄道のマスク）
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
    })
    // 外部PBR（texture/ground）があれば法線・粗さ等も差し替える
    const groundPbr = cachedPbrSet('texture/ground')
    if (groundPbr) applyPbrToMaterial(material, groundPbr)
    this.material = material
    const cellsPerTile = Math.round(TILE / spacing)
    this.tilePitch = cellsPerTile * spacing
    this.tileGridCols = Math.ceil((cols - 1) / cellsPerTile)
    for (let tz = 0; tz * cellsPerTile < rows - 1; tz++) {
      for (let tx = 0; tx * cellsPerTile < cols - 1; tx++) {
        const ix0 = tx * cellsPerTile
        const iz0 = tz * cellsPerTile
        const ix1 = Math.min(ix0 + cellsPerTile, cols - 1)
        const iz1 = Math.min(iz0 + cellsPerTile, rows - 1)
        this.tileDefs.push({
          cx: originX + ((ix0 + ix1) / 2) * spacing,
          cz: originZ + ((iz0 + iz1) / 2) * spacing,
          ix0, iz0, ix1, iz1,
        })
      }
    }
  }

  private buildTile(i: number): void {
    const { originX, originZ, spacing, cols, rows } = this.meta
    const { ix0, iz0, ix1, iz1 } = this.tileDefs[i]
    const w = ix1 - ix0 + 1
    const h = iz1 - iz0 + 1
    // 地表面の標高の出どころ: 従来形式は全域グリッド、タイル形式は
    // このメッシュタイルを含む詳細タイル（hasSurfaceData で確認済み。
    // メッシュタイル50セルは詳細タイル250セルの内側に収まる）。
    // 頂点ごとに閉包を呼ばず、配列と添字計算で直接読む
    let surfaceCm: Int16Array
    let stride: number
    let baseGx = 0
    let baseGz = 0
    // 勾配計算で隣のセルを読むときの範囲（詳細タイルの外は読まない）
    let gxMin = 0
    let gxMax = cols - 1
    let gzMin = 0
    let gzMax = rows - 1
    if (this.manifest) {
      const tx = Math.min(Math.floor(ix0 / this.manifest.tileCells), this.manifest.tileCols - 1)
      const tz = Math.min(Math.floor(iz0 / this.manifest.tileCells), this.manifest.tileRows - 1)
      const tile = this.dataTiles.get(terrainTileKey(tx, tz))!
      surfaceCm = tile.surfaceCm
      stride = tile.cols
      baseGx = tile.ix0
      baseGz = tile.iz0
      gxMin = tile.ix0
      gxMax = tile.ix0 + tile.cols - 1
      gzMin = tile.iz0
      gzMax = tile.iz0 + tile.rows - 1
    } else {
      surfaceCm = this.surfaceCm!
      stride = cols
    }
    const gradSpan = 2 * Math.max(spacing, 1)
    const pos = new Float32Array(w * h * 3)
    const uv = new Float32Array(w * h * 2)
    const col = new Float32Array(w * h * 3)
    for (let j = 0; j < h; j++) {
      const gz = iz0 + j
      const z = originZ + gz * spacing
      const rowIdx = (gz - baseGz) * stride - baseGx
      // 勾配の隣セルへの添字ずれ（範囲の端では自分自身を読む＝従来の clamp と同じ）
      const dzUp = gz < gzMax ? stride : 0
      const dzDown = gz > gzMin ? stride : 0
      for (let k = 0; k < w; k++) {
        const gx = ix0 + k
        const x = originX + gx * spacing
        const v = j * w + k
        const idx = rowIdx + gx
        const y = surfaceCm[idx] / 100 - 0.02
        pos[v * 3] = x
        pos[v * 3 + 1] = y
        pos[v * 3 + 2] = z
        uv[v * 2] = x / 6
        uv[v * 2 + 1] = z / 6
        // 頂点色: 標高・斜面・斜面の向き・低周波のむら（natureMath.terrainTint）。
        // 勾配は中央差分で取るので、メッシュタイル境界の頂点でも隣タイルと
        // 同じ値になり、色の継ぎ目が出ない。高さ自体は一切変えない
        const gradX = (surfaceCm[idx + (gx < gxMax ? 1 : 0)] - surfaceCm[idx - (gx > gxMin ? 1 : 0)])
          / 100 / gradSpan
        const gradZ = (surfaceCm[idx + dzUp] - surfaceCm[idx - dzDown]) / 100 / gradSpan
        const slope = Math.hypot(gradX, gradZ)
        const tint = terrainTint(y, slope, gradX, gradZ, x, z)
        col[v * 3] = tint[0]
        col[v * 3 + 1] = tint[1]
        col[v * 3 + 2] = tint[2]
      }
    }
    const idx = new Uint32Array((w - 1) * (h - 1) * 6)
    let n = 0
    for (let j = 0; j < h - 1; j++) {
      for (let k = 0; k < w - 1; k++) {
        const a = j * w + k
        const b = a + 1
        const c = a + w
        const d = c + 1
        idx[n++] = a; idx[n++] = c; idx[n++] = b
        idx[n++] = b; idx[n++] = c; idx[n++] = d
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
    geo.computeVertexNormals()
    geo.computeBoundingSphere()
    // 地形タイルの頂点も GPU に送ったら捨てる（標高の問い合わせは sample() のグリッドで答える）
    releaseAfterUpload(geo)
    const mesh = new THREE.Mesh(geo, this.material!)
    mesh.renderOrder = -5
    mesh.receiveShadow = true
    this.root.add(mesh)
    this.built.set(i, mesh)
  }
}

let halfFloatLinear: boolean | null = null
/** half float テクスチャを線形補間できるか（標高テクスチャの刻み対策） */
function halfFloatLinearSupported(): boolean {
  if (halfFloatLinear !== null) return halfFloatLinear
  try {
    const gl = document.createElement('canvas').getContext('webgl2')
    halfFloatLinear = !!gl?.getExtension('OES_texture_half_float_linear')
  } catch {
    halfFloatLinear = false
  }
  return halfFloatLinear
}

/**
 * 道路ネットワークの各点の高さに、地形の標高を足す。
 * 一般道は地面に沿わせ（80mの範囲で平均）、高架・トンネル・掘割は
 * 橋の下の川や谷で路面が沈まないよう、400mの範囲で平均した標高を足す。
 * MOB の位置はエッジと距離で届くので、描画側のネットワークに足すだけで合う。
 * タイル形式では常駐中心から遠いエッジは粗グリッドの標高になるため、
 * 標高込みで焼いたネットワーク（data.terrain がある）では呼ばれない
 * 前提で使う（Game.ts 側で判定している）。
 */
export function applyTerrainToNetwork(
  net: { edges: { xs: Float32Array; ys: Float32Array; zs: Float32Array; cum: Float32Array; bridge: boolean; tunnel: boolean }[] },
  terrain: Terrain,
): void {
  for (const e of net.edges) {
    const n = e.xs.length
    if (n === 0) continue
    const heights = new Float64Array(n)
    let structure = e.bridge || e.tunnel
    for (let i = 0; i < n; i++) {
      heights[i] = terrain.sample(e.xs[i], e.zs[i])
      if (Math.abs(e.ys[i]) > 1.5) structure = true
    }
    const window = structure ? 400 : 80
    // 距離に沿った移動平均（台形近似の累積を使う）
    const cum = new Float64Array(n)
    for (let i = 1; i < n; i++) {
      cum[i] = cum[i - 1] + ((heights[i - 1] + heights[i]) / 2) * (e.cum[i] - e.cum[i - 1])
    }
    let lo = 0
    let hi = 0
    for (let i = 0; i < n; i++) {
      while (e.cum[lo] < e.cum[i] - window / 2) lo++
      if (hi < i) hi = i
      while (hi + 1 < n && e.cum[hi + 1] <= e.cum[i] + window / 2) hi++
      const span = Math.max(e.cum[hi] - e.cum[lo], 1e-6)
      e.ys[i] += hi > lo ? (cum[hi] - cum[lo]) / span : heights[i]
    }
  }
}
