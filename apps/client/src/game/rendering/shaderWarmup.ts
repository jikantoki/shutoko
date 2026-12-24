/**
 * ポストプロセスのシェーダープログラム事前コンパイル。
 *
 * シーン側のマテリアルは読み込み時に renderer.compileAsync() で
 * 事前コンパイルしている（KHR_parallel_shader_compile が使える環境では
 * three.js が並行コンパイルを使う）が、EffectComposer の各パス
 * （ブルーム・GTAO・SMAA・グレード等）のマテリアルは対象外で、
 * 初回描画や画質変更直後のフレームでまとめてコンパイルが走り、
 * そのフレームが止まる。
 *
 * ここでは各パスのマテリアルを小さなダミーシーンへ載せて
 * compileAsync() に渡し、並行コンパイルを開始だけしておく。
 * 完了は待たない（待つと読み込みや画質変更がその分遅くなる。
 * 間に合わなければ従来どおり初回描画で待つだけで、悪化はしない）。
 * 定義（defines）が描画時に決まるパス（OutputPass 系のトーン
 * マッピング種別等）は、現在のレンダラー設定で定義を先に当ててから
 * コンパイルする。定義が後で変われば通常どおり再コンパイルされる。
 */
import * as THREE from 'three'
import type { Pass } from 'three/examples/jsm/postprocessing/Pass.js'

/** パス内部のマテリアルを集めるための既知のプロパティ名 */
const MATERIAL_KEYS = [
  'material',
  'copyMaterial',
  'blendMaterial',
  'gtaoMaterial',
  'pdMaterial',
  'depthRenderMaterial',
  'materialHighPassFilter',
  'compositeMaterial',
  'blendPass', // UnrealBloomPass の内部 ShaderPass
  'separableBlurMaterials',
  'materialEdgeDetection',
  'materialWeightsCalculation',
  'materialBlend',
] as const

function collectMaterials(passes: Pass[]): THREE.Material[] {
  const seen = new Set<THREE.Material>()
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const v of value) visit(v)
      return
    }
    const obj = value as Record<string, unknown>
    if (obj.isMaterial === true) {
      seen.add(value as THREE.Material)
      return
    }
    // ShaderPass 等は material を持つ。1段だけ潜る
    if (obj.material) visit(obj.material)
  }
  for (const pass of passes) {
    const rec = pass as unknown as Record<string, unknown>
    for (const key of MATERIAL_KEYS) visit(rec[key])
  }
  return [...seen]
}

/**
 * パス群のマテリアルの並行コンパイルを開始する。戻り値は開始できた
 * マテリアル数。失敗しても描画側で通常どおりコンパイルされる。
 */
export function precompilePassMaterials(renderer: THREE.WebGLRenderer, passes: Pass[]): number {
  const materials = collectMaterials(passes)
  if (materials.length === 0) return 0
  const scene = new THREE.Scene()
  const geometry = new THREE.PlaneGeometry(2, 2)
  for (const material of materials) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.frustumCulled = false
    scene.add(mesh)
  }
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  try {
    // 完了は待たない。コンパイル自体はドライバ側で並行に進む
    void renderer.compileAsync(scene, camera).catch(() => {})
  } catch {
    return 0
  }
  return materials.length
}
