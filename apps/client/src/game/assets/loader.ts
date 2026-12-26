/**
 * 外部アセットの共通ローダー（GLBモデル・PBRテクスチャ・デカール・スカイボックス）。
 *
 * 使い方の原則:
 * - 起動時に preloadRegisteredAssets() を1回呼ぶ（Game.ts が道路・小物を
 *   組み立てる前に呼ぶ）。登録簿が空なら何もせずすぐ返る
 * - 各要素は cachedModelParts() / cachedPbrSet() / cachedSkyboxTexture() で
 *   読み込み済みアセットを引き、null なら今までどおり手続き生成する。
 *   同期のコンストラクタの中からでも使える形にしてある
 * - 読み込みに失敗したアセットは console.warn を出して null 扱い
 *   （ゲームは止めない。見た目が手続き生成に戻るだけ）
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import {
  ASSET_REGISTRY,
  modelEntry,
  pbrEntry,
  type ModelAssetEntry,
  type ModelTransform,
  type PbrAssetEntry,
} from './registry.ts'

/** public/ からの相対パスを実際のURLにする（サブパス配信でも壊れないよう BASE_URL を足す） */
export function assetUrl(path: string): string {
  return `${import.meta.env.BASE_URL}${path.replace(/^\//, '')}`
}

// ---------------------------------------------------------------
// GLBモデル
// ---------------------------------------------------------------

/** InstancedMesh 化できる形に分解したモデル部品（ジオメトリは正規化済み） */
export interface ModelPart {
  geometry: THREE.BufferGeometry
  material: THREE.Material
  /**
   * 詳細度（LOD）の段。0 = 一番細かい。メッシュ名の末尾 `_LOD1` / `_LOD2` から決まる
   * （名前に無ければ 0）。LOD を持つモデルは、置く側が距離で段を選ぶ（Props.ts の街路樹）
   */
  lod: number
}

/** メッシュ名から LOD の段を読む（末尾 _LOD<n>。無ければ 0） */
function lodOf(name: string): number {
  const m = /_LOD(\d+)$/.exec(name)
  return m ? Number(m[1]) : 0
}

/** 部品の中で一番粗い LOD の段 */
export function maxLodOf(parts: ModelPart[]): number {
  return parts.reduce((a, p) => Math.max(a, p.lod), 0)
}

/**
 * 葉（カード状の透過ポリゴン）用のマテリアル調整。
 * 両面描画の裏側で法線が反転して樹冠がまだらに黒くなるのを防ぐため、
 * 裏面でも法線を反転しない（法線は樹冠の外向きに焼いてある前提。
 * tools/assets/build-tree-glb.mjs 参照）。環境光の映り込みも控えめにする。
 */
function tuneFoliageMaterial(mat: THREE.Material): void {
  if (!(mat instanceof THREE.MeshStandardMaterial) || mat.userData.foliageTuned) return
  mat.userData.foliageTuned = true
  if (mat.alphaTest > 0) {
    mat.envMapIntensity = 0.35
    mat.side = THREE.DoubleSide
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_begin>',
        THREE.ShaderChunk.normal_fragment_begin.replace(
          'float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;',
          'float faceDirection = 1.0;',
        ),
      )
    }
    mat.customProgramCacheKey = () => 'foliage'
  } else {
    mat.envMapIntensity = 0.5
  }
}

const modelCache = new Map<string, Promise<ModelPart[] | null>>()
const modelReady = new Map<string, ModelPart[] | null>()

/**
 * モデルの向き・大きさ・原点を登録簿の指定どおりに正規化し、
 * メッシュごとに（ワールド変換を焼き込んだ）ジオメトリとマテリアルの組へ分解する。
 * 既存のインスタンシング（Props.ts のタイル単位 InstancedMesh、Signals.ts の
 * 部品単位 InstancedMesh）にそのまま乗せられる形。
 */
export function normalizeModel(root: THREE.Object3D, transform: ModelTransform = {}): ModelPart[] {
  const wrap = new THREE.Group()
  wrap.add(root)
  if (transform.rotateXDeg) wrap.rotation.x = THREE.MathUtils.degToRad(transform.rotateXDeg)
  if (transform.rotateYDeg) wrap.rotation.y = THREE.MathUtils.degToRad(transform.rotateYDeg)
  wrap.updateMatrixWorld(true)
  // 大きさ・足元は一番細かい段（LOD0）だけで測る（粗い段は葉を大きくしてあり、はみ出すため）
  const lod0Box = () => {
    const b = new THREE.Box3()
    wrap.traverse((o) => {
      if (o instanceof THREE.Mesh && lodOf(o.name) === 0) b.expandByObject(o)
    })
    return b.isEmpty() ? new THREE.Box3().setFromObject(wrap) : b
  }
  let box = lod0Box()
  const size = box.getSize(new THREE.Vector3())
  let scale = transform.scale ?? 1
  if (transform.targetHeight && size.y > 0) scale = transform.targetHeight / size.y
  wrap.scale.setScalar(scale)
  wrap.updateMatrixWorld(true)
  box = lod0Box()
  const center = box.getCenter(new THREE.Vector3())
  const off = transform.offset ?? [0, 0, 0]
  // 原点は底面中心（足元）へ。groundOrigin: false のときはモデルの原点のまま
  const shift = new THREE.Vector3(
    (transform.groundOrigin === false ? 0 : -center.x) + off[0],
    (transform.groundOrigin === false ? 0 : -box.min.y) + off[1],
    (transform.groundOrigin === false ? 0 : -center.z) + off[2],
  )
  const parts: ModelPart[] = []
  wrap.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    const geo = o.geometry.clone()
    geo.applyMatrix4(o.matrixWorld)
    geo.translate(shift.x, shift.y, shift.z)
    geo.computeBoundingSphere()
    geo.computeBoundingBox()
    // タイル破棄時に共有ジオメトリを dispose しないための印（RoadBuilder 等が見る）
    geo.userData.sharedAsset = true
    const mats = Array.isArray(o.material) ? o.material : [o.material]
    const lod = lodOf(o.name)
    if (transform.foliage) mats.forEach(tuneFoliageMaterial)
    // マテリアルが複数あるメッシュはグループごとに分ける（InstancedMesh は1マテリアル前提）
    if (mats.length > 1 && geo.groups.length > 1) {
      for (const g of geo.groups) {
        const sub = geo.clone()
        sub.clearGroups()
        sub.setDrawRange(g.start, g.count)
        parts.push({ geometry: sub, material: mats[g.materialIndex ?? 0], lod })
      }
      geo.dispose()
    } else {
      parts.push({ geometry: geo, material: mats[0], lod })
    }
  })
  alignLodCenters(parts)
  return parts
}

/**
 * 粗い段（LOD1・LOD2）の水平位置を LOD0 にそろえる。
 * 元モデルによっては LOD が横に並べて置いてあり（ハナミズキは LOD1 が 4m、LOD2 が 8m 横にずれていた）、
 * そのまま使うと遠くの木だけ横に飛んで車道の上に出ていた
 */
function alignLodCenters(parts: ModelPart[]): void {
  const boxOf = (lod: number): THREE.Box3 => {
    const b = new THREE.Box3()
    for (const p of parts) {
      if (p.lod !== lod) continue
      p.geometry.computeBoundingBox()
      if (p.geometry.boundingBox) b.union(p.geometry.boundingBox)
    }
    return b
  }
  const base = boxOf(0)
  if (base.isEmpty()) return
  const c0 = base.getCenter(new THREE.Vector3())
  const done = new Set<THREE.BufferGeometry>()
  for (let lod = 1; lod <= maxLodOf(parts); lod++) {
    const b = boxOf(lod)
    if (b.isEmpty()) continue
    const c = b.getCenter(new THREE.Vector3())
    const dx = c0.x - c.x
    const dz = c0.z - c.z
    // 葉の付き方の違い程度（50cm 未満）のずれはそのまま
    if (Math.hypot(dx, dz) < 0.5) continue
    for (const p of parts) {
      if (p.lod !== lod || done.has(p.geometry)) continue
      done.add(p.geometry)
      p.geometry.translate(dx, 0, dz)
      p.geometry.computeBoundingSphere()
      p.geometry.computeBoundingBox()
    }
  }
}

/** 登録キーでGLBを読み込む（キャッシュあり）。未登録・失敗時は null */
export function loadModelParts(key: string): Promise<ModelPart[] | null> {
  const entry = modelEntry(key)
  if (!entry) return Promise.resolve(null)
  let hit = modelCache.get(key)
  if (!hit) {
    hit = loadModelEntry(entry)
      .then((parts) => {
        modelReady.set(key, parts)
        return parts
      })
      .catch((err) => {
        console.warn(`[assets] モデル ${key} (${entry.url}) の読み込みに失敗。手続き生成にフォールバックします`, err)
        modelReady.set(key, null)
        return null
      })
    modelCache.set(key, hit)
  }
  return hit
}

/** 同じ GLB を複数の登録で使うとき（街路樹の樹種ごと）に1回だけ読むためのキャッシュ */
const gltfCache = new Map<string, Promise<THREE.Group>>()

async function loadModelEntry(entry: ModelAssetEntry): Promise<ModelPart[]> {
  let scene = gltfCache.get(entry.url)
  if (!scene) {
    scene = new GLTFLoader().loadAsync(assetUrl(entry.url)).then((g) => g.scene)
    gltfCache.set(entry.url, scene)
  }
  const src = await scene
  // nodePrefix があれば、その名前で始まるメッシュだけを抜き出す（ジオメトリ・マテリアルは共有のまま）
  const root = new THREE.Group()
  src.updateMatrixWorld(true)
  src.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    if (entry.nodePrefix && !o.name.startsWith(entry.nodePrefix)) return
    const m = new THREE.Mesh(o.geometry, o.material)
    m.name = o.name
    o.matrixWorld.decompose(m.position, m.quaternion, m.scale)
    root.add(m)
  })
  const parts = normalizeModel(root, entry.transform)
  if (parts.length === 0) throw new Error('メッシュが含まれていません')
  return parts
}

/**
 * 読み込み済みモデルの部品を同期で引く（preloadRegisteredAssets の後で使う）。
 * 未登録・未読み込み・失敗時は null。その場合は手続き生成すること。
 * fallbackKey を渡すと、キーが無いときにそちらも見る（例: tree/3 → tree/default）。
 */
export function cachedModelParts(key: string, fallbackKey?: string): ModelPart[] | null {
  return modelReady.get(key) ?? (fallbackKey ? (modelReady.get(fallbackKey) ?? null) : null)
}

/** 部品ごとに InstancedMesh を作り、同じ行列を全てに適用する補助 */
/** 正規化後のモデルの高さ（m）。街灯のように置き場所ごとに高さを変える要素が使う */
export function modelPartsHeight(parts: ModelPart[]): number {
  let min = Infinity
  let max = -Infinity
  for (const part of parts) {
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox()
    const bb = part.geometry.boundingBox
    if (!bb) continue
    min = Math.min(min, bb.min.y)
    max = Math.max(max, bb.max.y)
  }
  return max > min ? max - min : 0
}

export function instancedMeshesForParts(
  parts: Pick<ModelPart, 'geometry' | 'material'>[],
  matrices: THREE.Matrix4[],
  opts: { castShadow?: boolean; receiveShadow?: boolean } = {},
): THREE.InstancedMesh[] {
  return parts.map((part) => {
    const mesh = new THREE.InstancedMesh(part.geometry, part.material, matrices.length)
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m))
    mesh.instanceMatrix.needsUpdate = true
    mesh.castShadow = opts.castShadow ?? false
    mesh.receiveShadow = opts.receiveShadow ?? true
    mesh.computeBoundingSphere()
    return mesh
  })
}

// ---------------------------------------------------------------
// PBRテクスチャ
// ---------------------------------------------------------------

/** 読み込み済みPBR一式（無いマップは undefined） */
export interface PbrSet {
  map?: THREE.Texture
  /** detail 変調（平均0.5のグレースケール。heroPbr.ts が色へ掛ける） */
  detailMap?: THREE.Texture
  normalMap?: THREE.Texture
  roughnessMap?: THREE.Texture
  metalnessMap?: THREE.Texture
  aoMap?: THREE.Texture
  normalScale: number
}

const pbrCache = new Map<string, Promise<PbrSet | null>>()
const pbrReady = new Map<string, PbrSet | null>()

function loadTexture(url: string, srgb: boolean, repeat: [number, number]): Promise<THREE.Texture> {
  return new THREE.TextureLoader().loadAsync(assetUrl(url)).then((tex) => {
    // ベースカラーだけ sRGB。法線・粗さ・金属度・AO はリニアのまま
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    tex.repeat.set(repeat[0], repeat[1])
    tex.anisotropy = 8
    return tex
  })
}

/** 登録キーでPBR一式を読み込む（キャッシュあり）。未登録・失敗時は null */
export function loadPbrSet(key: string): Promise<PbrSet | null> {
  const entry = pbrEntry(key)
  if (!entry) return Promise.resolve(null)
  let hit = pbrCache.get(key)
  if (!hit) {
    hit = loadPbrEntry(entry)
      .then((set) => {
        pbrReady.set(key, set)
        return set
      })
      .catch((err) => {
        console.warn(`[assets] PBRテクスチャ ${key} の読み込みに失敗。手続き生成にフォールバックします`, err)
        pbrReady.set(key, null)
        return null
      })
    pbrCache.set(key, hit)
  }
  return hit
}

async function loadPbrEntry(entry: PbrAssetEntry): Promise<PbrSet> {
  const repeat = entry.repeat ?? [1, 1]
  const [map, detailMap, normalMap, roughnessMap, metalnessMap, aoMap] = await Promise.all([
    entry.maps.map ? loadTexture(entry.maps.map, true, repeat) : undefined,
    entry.maps.detailMap ? loadTexture(entry.maps.detailMap, false, repeat) : undefined,
    entry.maps.normalMap ? loadTexture(entry.maps.normalMap, false, repeat) : undefined,
    entry.maps.roughnessMap ? loadTexture(entry.maps.roughnessMap, false, repeat) : undefined,
    entry.maps.metalnessMap ? loadTexture(entry.maps.metalnessMap, false, repeat) : undefined,
    entry.maps.aoMap ? loadTexture(entry.maps.aoMap, false, repeat) : undefined,
  ])
  return { map, detailMap, normalMap, roughnessMap, metalnessMap, aoMap, normalScale: entry.normalScale ?? 1 }
}

/** 読み込み済みPBR一式を同期で引く。未登録・失敗時は null */
export function cachedPbrSet(key: string): PbrSet | null {
  return pbrReady.get(key) ?? null
}

/** PBR一式を MeshStandardMaterial に適用する（あるマップだけ差し替える） */
export function applyPbrToMaterial(mat: THREE.MeshStandardMaterial, set: PbrSet): void {
  if (set.map) mat.map = set.map
  if (set.normalMap) {
    mat.normalMap = set.normalMap
    mat.normalScale.setScalar(set.normalScale)
  }
  if (set.roughnessMap) mat.roughnessMap = set.roughnessMap
  if (set.metalnessMap) mat.metalnessMap = set.metalnessMap
  if (set.aoMap) mat.aoMap = set.aoMap
  mat.needsUpdate = true
}

// ---------------------------------------------------------------
// デカール・スカイボックス
// ---------------------------------------------------------------

const decalCache = new Map<string, Promise<THREE.Texture | null>>()

/** デカール画像を読む（sRGB・透過想定）。未登録・失敗時は null */
export function loadDecalTexture(key: string): Promise<THREE.Texture | null> {
  const entry = ASSET_REGISTRY[key]
  if (entry?.kind !== 'decal') return Promise.resolve(null)
  let hit = decalCache.get(key)
  if (!hit) {
    hit = new THREE.TextureLoader()
      .loadAsync(assetUrl(entry.url))
      .then((tex) => {
        tex.colorSpace = THREE.SRGBColorSpace
        tex.anisotropy = 8
        return tex
      })
      .catch((err) => {
        console.warn(`[assets] デカール ${key} (${entry.url}) の読み込みに失敗`, err)
        return null
      })
    decalCache.set(key, hit)
  }
  return hit
}

let skyboxReady: THREE.Texture | null = null

async function loadSkybox(): Promise<void> {
  const entry = ASSET_REGISTRY['skybox/day']
  if (entry?.kind !== 'skybox') return
  try {
    const tex = await new THREE.TextureLoader().loadAsync(assetUrl(entry.url))
    tex.colorSpace = THREE.SRGBColorSpace
    tex.mapping = THREE.EquirectangularReflectionMapping
    skyboxReady = tex
  } catch (err) {
    console.warn(`[assets] スカイボックス (${entry.url}) の読み込みに失敗。手続き生成の空のままにします`, err)
  }
}

/** 読み込み済みスカイボックス（skybox/day）。未登録・失敗時は null */
export function cachedSkyboxTexture(): THREE.Texture | null {
  return skyboxReady
}

// ---------------------------------------------------------------
// 起動時の先読み
// ---------------------------------------------------------------

/**
 * 登録簿にあるアセットを全部先読みする。Game.ts が道路・小物・信号を
 * 組み立てる前に1回呼ぶ。登録が空なら何もせずすぐ返る（現状はこちら）。
 * 個々のアセットが失敗しても全体は止めない（その要素だけ手続き生成）。
 */
export async function preloadRegisteredAssets(): Promise<void> {
  const jobs: Promise<unknown>[] = []
  for (const [key, entry] of Object.entries(ASSET_REGISTRY)) {
    if (!entry.license || !entry.source) {
      console.warn(`[assets] ${key} は license / source が未記入です。LICENSES.md と合わせて記録してください`)
    }
    if (entry.kind === 'model') jobs.push(loadModelParts(key))
    // lazy な PBR（G14 hero 等）は起動時に読まず、使う側が必要なときに
    // loadPbrSet で遅延読み込みする（高画質以上でだけ読むため）
    else if (entry.kind === 'pbr' && !entry.lazy) jobs.push(loadPbrSet(key))
    else if (entry.kind === 'skybox' && key === 'skybox/day') jobs.push(loadSkybox())
    // デカールは貼る側が必要になったときに loadDecalTexture で読む
  }
  await Promise.all(jobs)
}
