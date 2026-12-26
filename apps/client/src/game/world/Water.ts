/**
 * 海・川・運河・池の水面。
 * 形は tools/osm/extract_water.py が OpenStreetMap から作り、2km四方の
 * タイルへ切り分けた水面ポリゴン（島や中州は穴になっている）を三角分割して描く。
 * エリア拡大に備え全域一括読み込みはせず、プレイヤー近傍のタイルだけを
 * 遅延読み込みして常駐させ、離れたタイルは捨てる（2026-12-23 方針。
 * 従来は全域一括の三角分割で約6〜7秒固まっていた）。
 * 水面の高さは標高データ作成時にポリゴンごとに決まる（海は海抜0.1m、
 * 皇居のお堀など高い場所の水はその場所の高さ）。橋や高架は水面の上に来る。
 *
 * 見た目は Unity / Unreal の水に寄せた構成（2026-12-17、万世橋・中央大橋の
 * スクリーンショットで「均一な青い面に波紋テクスチャの繰り返し」と指摘）:
 * - 法線はスケール・向き・流速の違う3枚重ね＋微細波で、繰り返し模様を隠す。
 *   遠くでは法線を寝かせてエイリアシングのきらめきを防ぐ
 * - フレネル（F0=0.02）で、浅い角度では空・対岸を映し、真上からは水の色が見える
 * - 空の映り込みは空シェーダーと同じ色（天頂・地平線・夕焼け・街明かり）を
 *   解析的に計算するので、太陽の位置・時刻・天気と常に対になる
 * - 太陽・月のきらめき（グリッター）を反射方向のローブで足す
 * - 高・最高画質では平面反射（WaterReflection.ts）で対岸のビル・橋・車も映す
 * - 岸際は輪に沿った泡帯（buildShoreRibbon）で、波打ち際の泡と境界のぼかしを出す
 * - 水の色は深い色と浅い色の大規模なまだらで、運河の緑がかった濁りを出す
 * 2026-12-24 Muse 18 全面刷新: 法線は water/ 以下の専用生成
 * （方向性スペクトル＋FBM）に替え、各レイヤーを画面フットプリントで
 * フェードさせて格子・モアレを消し、分散は粗さへ移す。詳細は
 * docs/r2-muse-water.md。シェーダー本体は water/waterGlsl.ts。
 * 影（橋の下の暗さ）は標準マテリアルのまま受けるため、onBeforeCompile で
 * 法線と反射だけを差し替える。画質段階は waterShader.ts の WaterTier。
 */
import * as THREE from 'three'
import {
  loadWaterLegacy,
  loadWaterManifest,
  loadWaterTile,
  waterTilesInRadius,
  type WaterData,
  type WaterManifest,
} from './waterData.ts'
import {
  buildShoreRibbon,
  buildWaterEdgeGrid,
  clampWaterTier,
  ringSignedArea,
  waterCalmFactor,
  waterKind5,
  waterNearGrid,
  waterPolygonShape,
  waterTierParams,
  WATER_KIND5_CODE,
  type WaterTier,
} from './waterShader.ts'
import { waterSurfaceNormalTexture } from './water/waterNormalTexture.ts'
import { CAUSTIC_OCTAVES, CAUSTIC_WIDTH_M } from './water/waterShallow.ts'
import {
  WATER_CAUSTIC_FRAGMENT,
  WATER_CAUSTIC_VERTEX,
  WATER_COLOR_MAIN,
  WATER_FOAM_FRAGMENT,
  WATER_FOAM_VERTEX,
  WATER_FRAGMENT_PARS,
  WATER_NORMAL_MAIN,
  WATER_REFLECTION_MAIN,
  WATER_ROUGHNESS_MAIN,
  WATER_VERTEX_DISPLACE,
  WATER_VERTEX_MAIN,
  WATER_VERTEX_PARS,
} from './water/waterGlsl.ts'
import type { SkyState } from './DayNight.ts'

/** 水の色（昼・夜・夕焼け）。深い色と、浅瀬・濁りの色 */
const DAY_DEEP = new THREE.Color(0x0a2e42)
const DAY_SHALLOW = new THREE.Color(0x1d5a52)
const NIGHT_DEEP = new THREE.Color(0x081a29)
const NIGHT_SHALLOW = new THREE.Color(0x102f33)
const SUNSET_DEEP = new THREE.Color(0x1c2c40)
const SUNSET_SHALLOW = new THREE.Color(0x2c4a4a)
/** 雨の日の水（空の灰色を映して彩度が落ちる） */
const RAIN_DEEP = new THREE.Color(0x1a242c)
const RAIN_SHALLOW = new THREE.Color(0x2a3a3a)
/** ブルーアワーの水（空の深い青を映す） */
const BLUEHOUR_DEEP = new THREE.Color(0x10233c)
const BLUEHOUR_SHALLOW = new THREE.Color(0x1c3a44)

function buildGeometry(data: WaterData): THREE.BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const calm: number[] = []
  const kind: number[] = []
  const flow: number[] = []
  const indices: number[] = []

  const ring = (flat: number[]): THREE.Vector2[] => {
    const pts: THREE.Vector2[] = []
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const v = new THREE.Vector2(flat[i], flat[i + 1])
      if (pts.length === 0 || !pts[pts.length - 1].equals(v)) pts.push(v)
    }
    return pts
  }
  const ringArea = (pts: THREE.Vector2[]): number => {
    let a = 0
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const q = pts[(i + 1) % pts.length]
      a += p.x * q.y - q.x * p.y
    }
    return Math.abs(a / 2)
  }

  for (const poly of data.polygons) {
    const contour = ring(poly.outer)
    // 小さく細長い穴（桟橋など）があると三角分割が壊れるので除く
    const holes = poly.holes.map(ring).filter((h) => h.length >= 3 && ringArea(h) >= 500)
    if (contour.length < 3) continue
    // triangulateShape は外側が時計回り・穴が反時計回りの前提（逆だと穴が埋まる）
    if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
    for (const hole of holes) if (THREE.ShapeUtils.isClockWise(hole)) hole.reverse()
    const verts = [...contour, ...holes.flat()]
    const base = positions.length / 3
    const y = poly.y ?? 0.1
    const area = poly.area ?? Math.abs(ringSignedArea(poly.outer))
    const calmFactor = waterCalmFactor(area, y)
    // 水域種別と流れ方向は面積・高さ・形状からの推定
    // （データに種別属性が無いため。docs/r2-muse-water.md 参照）
    const shape = waterPolygonShape(poly.outer)
    const kindCode = WATER_KIND5_CODE[waterKind5(area, y, shape.elongation)]
    for (const v of verts) {
      positions.push(v.x, y, v.y)
      normals.push(0, 1, 0)
      uvs.push(v.x / 28, v.y / 28)
      calm.push(calmFactor)
      kind.push(kindCode)
      flow.push(shape.axisX, shape.axisZ)
    }
    for (const face of THREE.ShapeUtils.triangulateShape(contour, holes)) {
      const [a, b, c] = face.map((i) => verts[i])
      // 上向き（法線が +y）になるように頂点の順をそろえる
      const crossY = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)
      if (Math.abs(crossY) < 1e-6) continue
      if (crossY > 0) indices.push(base + face[0], base + face[1], base + face[2])
      else indices.push(base + face[0], base + face[2], base + face[1])
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setAttribute('aCalm', new THREE.Float32BufferAttribute(calm, 1))
  geo.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1))
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 2))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

export class Water {
  /** 水面本体＋岸際の泡帯 */
  readonly mesh: THREE.Group
  private material: THREE.MeshStandardMaterial
  private foamMaterial: THREE.ShaderMaterial
  private causticMaterial: THREE.ShaderMaterial
  private tier: WaterTier = 1
  /** 常駐タイル（キー -> メッシュ群と近傍判定グリッド） */
  private tiles = new Map<string, { group: THREE.Group; edgeGrid: Set<string> }>()
  /** 取得中・構築待ちのタイルキー（旧形式の全域分は '__legacy'） */
  private pending = new Set<string>()
  private buildQueue: { key: string; data: WaterData }[] = []
  /** 取得・構築に失敗したタイルの再試行時刻（毎フレーム叩かない） */
  private failedTiles = new Map<string, number>()
  private disposed = false
  private tileSet: ReadonlySet<string>
  private lastFocus: { x: number; z: number; radius: number } | null = null
  /** 水面シェーダーと泡帯で共有する uniform（同じオブジェクトを両方に渡す） */
  private uniforms = {
    uWaterTime: { value: 0 },
    uSunDirW: { value: new THREE.Vector3(0, 1, 0) },
    uMoonDirW: { value: new THREE.Vector3(0, 1, 0) },
    uZenithW: { value: new THREE.Color() },
    uHorizonW: { value: new THREE.Color() },
    uSunColorW: { value: new THREE.Color() },
    uDeepColorW: { value: NIGHT_DEEP.clone() },
    uShallowColorW: { value: NIGHT_SHALLOW.clone() },
    uDayW: { value: 0 },
    uNightW: { value: 1 },
    uSunsetW: { value: 0 },
    uTwilightW: { value: 0 },
    uCloudW: { value: 0 },
    uRainW: { value: 0 },
    uMoonW: { value: 0 },
    uReflectStrengthW: { value: 1 },
    uPlanarTexW: { value: null as THREE.Texture | null },
    uPlanarMatrixW: { value: new THREE.Matrix4() },
    uPlanarStrengthW: { value: 0 },
    // 風ベクトル（吹いていく向き×風速m/s）。既定は北西風2.4m/s相当で、
    // setWind で環境側から実風を渡せる（後方互換API）
    uWindW: { value: new THREE.Vector2(1.7, 1.7) },
    // 頂点波の振幅（P10。最高画質だけ1、それ以外0）と
    // 浅瀬コースティクス（P9）の強さ・格子オクターブ数
    uWaveAmpW: { value: 0 },
    uCausticStrengthW: { value: 0 },
    uCausticOctavesW: { value: 0 },
  }

  private constructor(
    private baseUrl: string,
    private manifest: WaterManifest | null,
    legacyData: WaterData | null,
  ) {
    this.tileSet = new Set(manifest?.tiles ?? [])
    this.mesh = new THREE.Group()
    const uniforms = this.uniforms
    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      // つるつるに近い面。映り込みの主役は下の解析反射＋平面反射で、
      // 環境マップは夜の街明かりの補助として弱く残す
      roughness: 0.14,
      metalness: 0,
      normalMap: waterSurfaceNormalTexture(),
      normalScale: new THREE.Vector2(1, 1),
      envMapIntensity: 0.35,
      // 地形と近いので、遠くでちらつかないように手前に寄せる
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      // 掘割（地面に開いた穴）の部分では水面も描かない（地面と同じステンシル）
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
    })
    this.material.defines = { WATER_TIER: this.tier }
    this.material.customProgramCacheKey = () => `water-${this.tier}`
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${WATER_VERTEX_PARS}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${WATER_VERTEX_DISPLACE}`)
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>\n${WATER_VERTEX_MAIN}`,
        )
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${WATER_FRAGMENT_PARS}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${WATER_COLOR_MAIN}`)
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>\n${WATER_ROUGHNESS_MAIN}`,
        )
        .replace('#include <normal_fragment_maps>', WATER_NORMAL_MAIN)
        .replace(
          '#include <opaque_fragment>',
          `${WATER_REFLECTION_MAIN}\n#include <opaque_fragment>`,
        )
    }

    this.foamMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
      uniforms: {
        fogColor: { value: new THREE.Color() },
        fogDensity: { value: 0 },
        uWaterTime: uniforms.uWaterTime,
        uDayW: uniforms.uDayW,
        uNightW: uniforms.uNightW,
        uSunsetW: uniforms.uSunsetW,
        uTwilightW: uniforms.uTwilightW,
        uHorizonW: uniforms.uHorizonW,
        uRainW: uniforms.uRainW,
        uWaveAmpW: uniforms.uWaveAmpW,
      },
      vertexShader: WATER_FOAM_VERTEX,
      fragmentShader: WATER_FOAM_FRAGMENT,
    })
    // 浅瀬コースティクス帯（P9）。加算合成で水面の上に薄く重ねる。
    // 低画質では material.visible=false で描画自体を止める
    this.causticMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: true,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
      uniforms: {
        fogColor: { value: new THREE.Color() },
        fogDensity: { value: 0 },
        uWaterTime: uniforms.uWaterTime,
        uWaveAmpW: uniforms.uWaveAmpW,
        uDayW: uniforms.uDayW,
        uNightW: uniforms.uNightW,
        uSunsetW: uniforms.uSunsetW,
        uCloudW: uniforms.uCloudW,
        uRainW: uniforms.uRainW,
        uShallowColorW: uniforms.uShallowColorW,
        uCausticStrengthW: uniforms.uCausticStrengthW,
        uCausticOctavesW: uniforms.uCausticOctavesW,
      },
      vertexShader: WATER_CAUSTIC_VERTEX,
      fragmentShader: WATER_CAUSTIC_FRAGMENT,
    })
    this.applyTierParams()
    // 旧形式（manifest 無し）では全域分を1タイルとして構築キューへ入れる。
    // 新規データでは近傍タイルだけを update で読み込む
    if (legacyData) {
      this.pending.add('__legacy')
      this.buildQueue.push({ key: '__legacy', data: legacyData })
    }
  }

  /** タイル1枚分の水面＋泡帯メッシュを作って常駐させる */
  private buildTile(key: string, data: WaterData): void {
    if (this.tiles.has(key)) return
    const group = new THREE.Group()
    const surface = new THREE.Mesh(buildGeometry(data), this.material)
    surface.renderOrder = -4
    surface.receiveShadow = true
    group.add(surface)
    // 岸際の泡帯（タイル境界の人工の切断面には張らない）
    const ribbon = buildShoreRibbon(data.polygons, 2.4, this.manifest?.cell ?? 0)
    if (ribbon.indices.length > 0) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(ribbon.positions, 3))
      geo.setAttribute('aShore', new THREE.Float32BufferAttribute(ribbon.shore, 1))
      geo.setIndex(ribbon.indices)
      geo.computeBoundingSphere()
      const foam = new THREE.Mesh(geo, this.foamMaterial)
      foam.renderOrder = -2
      group.add(foam)
    }
    // 浅瀬コースティクス帯（岸から12m。距離勾配のため行を細かくする）
    const caustic = buildShoreRibbon(
      data.polygons, CAUSTIC_WIDTH_M, this.manifest?.cell ?? 0,
      [0, 0.05, 0.12, 0.25, 0.45, 0.7, 1],
    )
    if (caustic.indices.length > 0) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(caustic.positions, 3))
      geo.setAttribute('aShore', new THREE.Float32BufferAttribute(caustic.shore, 1))
      geo.setIndex(caustic.indices)
      geo.computeBoundingSphere()
      const mesh = new THREE.Mesh(geo, this.causticMaterial)
      mesh.renderOrder = -3
      group.add(mesh)
    }
    this.mesh.add(group)
    this.tiles.set(key, { group, edgeGrid: buildWaterEdgeGrid(data.polygons) })
  }

  private dropTile(key: string): void {
    const tile = this.tiles.get(key)
    if (!tile) return
    this.mesh.remove(tile.group)
    tile.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose()
    })
    this.tiles.delete(key)
  }

  /**
   * プレイヤー近傍のタイルを常駐させる。中心がセル半分以上動いたときだけ
   * 必要なタイルを洗い直し、離れたタイルは捨てる。構築は1フレームの
   * 予算（約8ms）内で少しずつ行い、読み込みで固まらないようにする。
   */
  private updateTiles(focus: THREE.Vector3, viewDistance: number): void {
    // 構築キューを予算内で消化する（最低1枚は進める）
    const deadline = performance.now() + 8
    while (this.buildQueue.length > 0) {
      const item = this.buildQueue.shift()!
      this.pending.delete(item.key)
      try {
        this.buildTile(item.key, item.data)
        this.failedTiles.delete(item.key)
      } catch (e) {
        // 構築に失敗したタイルは少し待ってから取得し直す（例外を
        // update の外へ漏らすと残りのキューもそのフレームで止まる）
        console.warn(`[水面] タイル ${item.key} の構築に失敗しました。後で再試行します。`, e)
        this.failedTiles.set(item.key, Date.now() + 10_000)
      }
      if (performance.now() >= deadline) break
    }
    if (!this.manifest) return
    const cell = this.manifest.cell
    // 海の水平線が途切れないよう、視距離より広め・最低6kmを常駐させる
    const radius = Math.max(6000, viewDistance + cell)
    const last = this.lastFocus
    // 失敗タイルの再試行時刻が来ていたら、中心が動いていなくても洗い直す
    const retryDue = [...this.failedTiles.values()].some((t) => t <= Date.now())
    if (last && !retryDue && Math.hypot(focus.x - last.x, focus.z - last.z) < cell / 2 &&
        Math.abs(radius - last.radius) < 1) return
    this.lastFocus = { x: focus.x, z: focus.z, radius }
    const now = Date.now()
    const wanted = new Set(waterTilesInRadius(this.manifest, this.tileSet, focus.x, focus.z, radius))
    for (const key of wanted) {
      if (this.tiles.has(key) || this.pending.has(key)) continue
      if ((this.failedTiles.get(key) ?? 0) > now) continue
      this.pending.add(key)
      void loadWaterTile(this.baseUrl, key).then((data) => {
        if (this.disposed) {
          this.pending.delete(key)
          return
        }
        if (!data) {
          this.pending.delete(key)
          this.failedTiles.set(key, Date.now() + 10_000)
          return
        }
        this.failedTiles.delete(key)
        // 取得中に常駐範囲の外へ出ていたら構築しない（戻ったら
        // waterData のキャッシュからすぐ組み直せる）
        if (!this.inKeepRange(key)) {
          this.pending.delete(key)
          return
        }
        this.buildQueue.push({ key, data })
      })
    }
    // 常駐範囲＋1セル分より外のタイルは捨てる（境界での出入りを繰り返さない）
    const keep = new Set(
      waterTilesInRadius(this.manifest, this.tileSet, focus.x, focus.z, radius + cell),
    )
    for (const key of [...this.tiles.keys()]) {
      if (!keep.has(key)) this.dropTile(key)
    }
    // 構築待ちのまま範囲外になった分も捨てる。pending からも必ず外す
    // （外し忘れると、そのタイルは二度と取得されず水面が欠けたままになる）
    this.buildQueue = this.buildQueue.filter((item) => {
      if (keep.has(item.key)) return true
      this.pending.delete(item.key)
      return false
    })
  }

  /** タイルが現在の常駐範囲（取得半径＋1セル）に入っているか */
  private inKeepRange(key: string): boolean {
    if (!this.manifest || !this.lastFocus) return true
    const cell = this.manifest.cell
    const [tx, tz] = key.split('_').map(Number)
    const nx = Math.max(tx * cell, Math.min(this.lastFocus.x, (tx + 1) * cell))
    const nz = Math.max(tz * cell, Math.min(this.lastFocus.z, (tz + 1) * cell))
    return Math.hypot(nx - this.lastFocus.x, nz - this.lastFocus.z) <= this.lastFocus.radius + cell
  }

  /**
   * 水面データを開く。manifest（タイル形式）があればそれだけ読み、
   * タイル本体は近傍だけ遅延読み込みする。無ければ旧 water.json へ
   * フォールバックする。どちらも無ければ null（水面なしでゲームは動く）。
   */
  static async load(baseUrl: string): Promise<Water | null> {
    const manifest = await loadWaterManifest(baseUrl)
    if (manifest) return new Water(baseUrl, manifest, null)
    const legacy = await loadWaterLegacy(baseUrl)
    return legacy ? new Water(baseUrl, null, legacy) : null
  }

  /** 最終処理ダイアログ用: 取得中・構築待ちの水面タイル数 */
  get pendingWork(): number {
    return this.pending.size
  }

  /** GPUリソースを解放する（シーンから外すのは呼び出し側） */
  dispose(): void {
    this.disposed = true
    for (const key of [...this.tiles.keys()]) this.dropTile(key)
    this.buildQueue = []
    this.pending.clear()
    this.failedTiles.clear()
    // 法線テクスチャは textures.ts の共有キャッシュなので捨てない
    this.material.dispose()
    this.foamMaterial.dispose()
    this.causticMaterial.dispose()
  }

  /** 画質段階（0=低〜3=最高）。変わったときだけシェーダーを作り直す */
  setTier(tier: WaterTier): void {
    const t = clampWaterTier(tier)
    if (t === this.tier) return
    this.tier = t
    this.material.defines = { WATER_TIER: t }
    this.material.needsUpdate = true
    this.applyTierParams()
  }

  /** 画質段階ごとのコースティクス・頂点波の有効化（P9/P10） */
  private applyTierParams(): void {
    const params = waterTierParams(this.tier)
    this.uniforms.uCausticStrengthW.value = params.causticStrength
    this.uniforms.uCausticOctavesW.value = CAUSTIC_OCTAVES[this.tier]
    this.uniforms.uWaveAmpW.value = params.vertexWaves ? 1 : 0
    if (this.causticMaterial) this.causticMaterial.visible = params.causticStrength > 0
  }

  /** 平面反射の画像と行列・濃さを渡す（null / 0 で解析反射だけに戻る） */
  setPlanar(texture: THREE.Texture | null, matrix: THREE.Matrix4 | null, strength: number): void {
    this.uniforms.uPlanarTexW.value = texture
    if (matrix) this.uniforms.uPlanarMatrixW.value.copy(matrix)
    this.uniforms.uPlanarStrengthW.value = texture ? strength : 0
  }

  /**
   * 風を渡す（後方互換API）。dirX/dirZ は風が吹いていく向き
   * （x=東、z=南）、speedMps は風速。呼ばなければ北西風2.4m/s相当の
   * 既定値で動く。環境側（Weather/Game）が実風を持つ場合は
   * 毎フレームではなく変化時に呼べばよい。
   */
  setWind(dirX: number, dirZ: number, speedMps: number): void {
    const len = Math.hypot(dirX, dirZ)
    const speed = Number.isFinite(speedMps) ? Math.min(30, Math.max(0, speedMps)) : 2.4
    if (len < 1e-6) {
      this.uniforms.uWindW.value.set(0, 0)
      return
    }
    this.uniforms.uWindW.value.set((dirX / len) * speed, (dirZ / len) * speed)
  }

  /** (x,z) の近くに水面があるか（平面反射を撮るかの判定） */
  nearWater(x: number, z: number, radiusM: number): boolean {
    for (const tile of this.tiles.values()) {
      if (waterNearGrid(tile.edgeGrid, x, z, radiusM)) return true
    }
    return false
  }

  update(time: number, sky: SkyState, focus?: THREE.Vector3, viewDistance = 2600): void {
    if (this.disposed) return
    if (focus) this.updateTiles(focus, viewDistance)
    else if (this.buildQueue.length > 0) this.updateTiles(new THREE.Vector3(), viewDistance)
    const u = this.uniforms
    u.uWaterTime.value = time
    u.uSunDirW.value.copy(sky.sunDir)
    u.uMoonDirW.value.copy(sky.moonDir)
    u.uZenithW.value.copy(sky.zenith)
    u.uHorizonW.value.copy(sky.horizon)
    // 太陽のきらめきは雲で弱まる（sunDisc 自体も雲で弱めてある）
    u.uSunColorW.value.copy(sky.sunDisc)
    u.uDayW.value = sky.day
    u.uNightW.value = sky.night
    u.uSunsetW.value = sky.sunset
    u.uTwilightW.value = sky.twilight
    u.uCloudW.value = sky.cloud
    u.uRainW.value = sky.rain
    u.uMoonW.value = sky.moon
    u.uDeepColorW.value
      .copy(NIGHT_DEEP)
      .lerp(DAY_DEEP, sky.day)
      .lerp(SUNSET_DEEP, sky.sunset * 0.55)
      .lerp(BLUEHOUR_DEEP, sky.twilight * 0.6)
      .lerp(RAIN_DEEP, sky.rain * 0.7)
    u.uShallowColorW.value
      .copy(NIGHT_SHALLOW)
      .lerp(DAY_SHALLOW, sky.day)
      .lerp(SUNSET_SHALLOW, sky.sunset * 0.55)
      .lerp(BLUEHOUR_SHALLOW, sky.twilight * 0.6)
      .lerp(RAIN_SHALLOW, sky.rain * 0.7)
    // 夜でも真っ黒にならないよう、色の分だけほんのり光らせる
    this.material.emissive.copy(u.uDeepColorW.value).multiplyScalar(0.1)
    this.material.emissive.r += 0.05 * sky.sunset + 0.015 * sky.night
    this.material.emissive.g += 0.02 * sky.sunset + 0.008 * sky.night
    this.material.envMapIntensity = 0.35 - 0.15 * sky.cloud + 0.1 * sky.sunset
  }
}
