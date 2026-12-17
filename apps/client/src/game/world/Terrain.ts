/**
 * 地形（標高）。国土地理院の標高タイル（DEM5A）から作ったグリッド
 * （tools/terrain/extract_terrain.py の heightmap.json）を使う。
 *
 * - 地面はこのグリッドから作るメッシュ（掘割の部分はステンシルで穴があく）
 * - sample() で任意の場所の地面の標高が分かる（鉄道の擁壁や橋脚の足元など）
 * - 建物はシェーダーで標高ぶん持ち上げる（heightTexture を使う）
 */
import * as THREE from 'three'
import { releaseAfterUpload } from './gpuOnly.ts'
import { groundTexture } from './textures.ts'
import { applyPbrToMaterial, cachedPbrSet } from '../assets/loader.ts'

interface HeightmapMeta {
  originX: number
  originZ: number
  spacing: number
  cols: number
  rows: number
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

export class Terrain {
  readonly root = new THREE.Group()
  /** タイルの定義（中心とグリッド範囲）。メッシュは近づいた分だけ作る */
  private tileDefs: { cx: number; cz: number; ix0: number; iz0: number; ix1: number; iz1: number }[] = []
  private built = new Map<number, THREE.Mesh>()
  private pendingWorkCount = 0
  private material: THREE.MeshStandardMaterial | null = null
  /**
   * 地面の標高（cm 単位の int16。範囲拡大を見越した軽量化で、以前の
   * Float32Array 2面から半分にした。23区全域で約24MB→約12MB、
   * 川崎・横浜・千葉等まで広げると数倍になるため保持形式が効く。
   * sample() とメッシュ生成で m に直して使う）
   */
  private groundCm: Int16Array
  /** 地形メッシュ用の標高（水域の中は水底。cm 単位の int16） */
  private surfaceCm: Int16Array
  private texture: THREE.DataTexture | null = null
  private textureBase = -2
  private textureScale = 102

  private constructor(
    private meta: HeightmapMeta,
    surfaceCm: Int16Array,
    groundCm: Int16Array,
  ) {
    this.surfaceCm = surfaceCm
    this.groundCm = groundCm
    this.prepareTiles()
  }

  static async load(baseUrl: string): Promise<Terrain | null> {
    try {
      // heightmap.bin（1行目がメタJSON、続けてint16の標高）があればそちらを読む。
      // base64入りJSONより約4割小さく、解析も速い（npm run data:terrain-bin で作る）
      let meta!: HeightmapMeta
      let cm!: Int16Array
      const binRes = await fetch(`${baseUrl}/heightmap.bin`).catch(() => null)
      let binOk = false
      if (binRes?.ok) {
        try {
          const buf = await binRes.arrayBuffer()
          const head = new Uint8Array(buf, 0, Math.min(buf.byteLength, 4096))
          const nl = head.indexOf(10)
          if (nl < 0) throw new Error('heightmap.bin にメタJSONの行がありません')
          meta = JSON.parse(new TextDecoder().decode(head.subarray(0, nl))) as HeightmapMeta
          // メタJSONの長さ次第で int16 の開始位置が奇数バイトになる。
          // そのまま Int16Array(buf, nl + 1) を作ると例外になり、地形全体が
          // 読めなくなって建物・看板等が標高0に置かれ、道路だけ標高ぶん浮く
          // （都区内全域化の heightmap.bin はヘッダ189バイトで実際に起きた）。
          // slice でコピーして先頭から読むことでアライメントを吸収する
          cm = new Int16Array(buf.slice(nl + 1))
          binOk = true
        } catch (e) {
          console.warn('[地形] heightmap.bin が読めなかったため heightmap.json に切り替えます。', e)
        }
      }
      if (!binOk) {
        const res = await fetch(`${baseUrl}/heightmap.json`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        meta = (await res.json()) as HeightmapMeta
        const bin = atob(meta.data)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        cm = new Int16Array(bytes.buffer)
      }
      const n = meta.cols * meta.rows
      // 元データ自体が cm 単位の int16 2面なので、そのまま保持する
      // （Float32 へ広げると保持メモリが2倍になる。範囲拡大対策）
      if (cm.length < n * 2) throw new Error(`heightmap の標高が不足しています（${cm.length} < ${n * 2}）`)
      return new Terrain(meta, cm.subarray(0, n), cm.subarray(n, n * 2))
    } catch (e) {
      console.warn('[地形] 標高データ（data/terrain/heightmap）が読み込めませんでした。npm run data:terrain で作成してください。', e)
      return null
    }
  }

  /** 地面の標高（m）。範囲外は 0 */
  sample(x: number, z: number): number {
    return this.sampleGrid(this.groundCm, x, z)
  }

  private sampleGrid(gridCm: Int16Array, x: number, z: number): number {
    const { originX, originZ, spacing, cols, rows } = this.meta
    const gx = (x - originX) / spacing
    const gz = (z - originZ) / spacing
    if (gx < 0 || gz < 0 || gx > cols - 1 || gz > rows - 1) return 0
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

  /** 建物シェーダー用の標高テクスチャと uniform */
  uniforms(): Record<string, THREE.IUniform> {
    if (!this.texture) {
      const { cols, rows } = this.meta
      // 標高テクスチャは8bitのため、範囲内の最低・最高標高に合わせて
      // スケールを決める。以前は -2〜100m 固定で、横浜・大宮方面の丘陵や
      // 一都三県の山間部（100m超）では建物の持ち上げが飽和してしまう。
      // 23区全域では最高約60mのため、刻みも従来0.4mより細かくなる
      let minCm = Infinity
      let maxCm = -Infinity
      for (let i = 0; i < this.groundCm.length; i++) {
        const v = this.groundCm[i]
        if (v < minCm) minCm = v
        if (v > maxCm) maxCm = v
      }
      this.textureBase = Math.min(-2, Math.floor(minCm / 100))
      this.textureScale = Math.max(1, Math.ceil(maxCm / 100) - this.textureBase)
      const step = this.textureScale / 255
      const data = new Uint8Array(cols * rows)
      for (let i = 0; i < data.length; i++) {
        data[i] = Math.max(0, Math.min(255, Math.round((this.groundCm[i] / 100 - this.textureBase) / step)))
      }
      this.texture = new THREE.DataTexture(data, cols, rows, THREE.RedFormat)
      this.texture.magFilter = THREE.LinearFilter
      this.texture.minFilter = THREE.LinearFilter
      this.texture.wrapS = this.texture.wrapT = THREE.ClampToEdgeWrapping
      this.texture.needsUpdate = true
    }
    const { originX, originZ, spacing, cols, rows } = this.meta
    return {
      terrainMap: { value: this.texture },
      terrainOrigin: { value: new THREE.Vector2(originX, originZ) },
      terrainSize: { value: new THREE.Vector2((cols - 1) * spacing, (rows - 1) * spacing) },
      terrainBase: { value: this.textureBase },
      terrainScale: { value: this.textureScale },
    }
  }

  /**
   * 近くのタイルだけメッシュを作って表示し、遠いものは捨てる。
   * 以前は全域分のメッシュを読み込み時に全部作っていた（現行範囲で約40MB、
   * 都区内全域では約165MBの頂点データ）ため、iPhone のタブメモリ上限に
   * 触れる主因の一つだった。標高グリッド自体（sample 用）は保持する。
   */
/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  /** メモリ計測用: 保持している地形タイル数 */
  get retainedTileCount(): number {
    return this.built.size
  }

  update(x: number, z: number, radius: number): void {
    const r = radius + TILE * 0.71
    // 破棄にはヒステリシスを持たせ、境界で作り直しを繰り返さない
    const dropR = r + TILE
    let budget = 4 // 1回の update で作る上限（初回は足元から近い順）
    const want: { i: number; d: number }[] = []
    for (let i = 0; i < this.tileDefs.length; i++) {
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
    want.sort((a, b) => a.d - b.d)
    let builtNow = 0
    for (const { i } of want) {
      if (budget-- <= 0) break
      this.buildTile(i)
      builtNow++
    }
    this.pendingWorkCount = want.length - builtNow
  }

  /** タイル定義と共有マテリアルだけ用意する（メッシュは update で作る） */
  private prepareTiles(): void {
    const { originX, originZ, spacing, cols, rows } = this.meta
    const material = new THREE.MeshStandardMaterial({
      map: groundTexture(),
      color: 0x9a9ca2,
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
    const { originX, originZ, spacing, cols } = this.meta
    const { ix0, iz0, ix1, iz1 } = this.tileDefs[i]
    const w = ix1 - ix0 + 1
    const h = iz1 - iz0 + 1
    const pos = new Float32Array(w * h * 3)
    const uv = new Float32Array(w * h * 2)
    for (let j = 0; j < h; j++) {
      for (let k = 0; k < w; k++) {
        const gx = ix0 + k
        const gz = iz0 + j
        const x = originX + gx * spacing
        const z = originZ + gz * spacing
        const v = j * w + k
        pos[v * 3] = x
        pos[v * 3 + 1] = this.surfaceCm[gz * cols + gx] / 100 - 0.02
        pos[v * 3 + 2] = z
        uv[v * 2] = x / 6
        uv[v * 2 + 1] = z / 6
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

/**
 * 道路ネットワークの各点の高さに、地形の標高を足す。
 * 一般道は地面に沿わせ（80mの範囲で平均）、高架・トンネル・掘割は
 * 橋の下の川や谷で路面が沈まないよう、400mの範囲で平均した標高を足す。
 * MOB の位置はエッジと距離で届くので、描画側のネットワークに足すだけで合う。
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
