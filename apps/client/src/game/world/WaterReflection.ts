/**
 * 水面への平面反射（高・最高画質のみ）。
 *
 * 海・大きな川の水面の高さ（海抜0.1m）の水平面でカメラを鏡写しにして、
 * 空・建物・橋（道路）・大型施設・車だけを小さな画像に撮り、水面シェーダー
 * （Water.ts）が投影テクスチャとして貼る。運河・川では対岸のビルや橋が
 * 水面に映るのが実物の見た目の要で、解析的な空反射だけでは出ない。
 *
 * 撮るのは水域の近くにいるときだけ（Game が waterNear で判定し、
 * 高は3フレームに1回・最高は2フレームに1回）。反射面より下は
 * クリッピング面で切るので、水面下の地面や対岸の下半分は写らない。
 * 水面の高さが違う場所（皇居のお堀など）では水面シェーダー側で
 * 平面反射を混ぜず、解析的な空反射だけにする。
 */
import * as THREE from 'three'

/** 平面反射の面の高さ（海・大きな川の水面の標高） */
export const WATER_PLANAR_Y = 0.1

export class WaterReflection {
  readonly texture: THREE.Texture
  /** ワールド座標 → 反射画像の uv（投影テクスチャ行列） */
  readonly textureMatrix = new THREE.Matrix4()
  private target: THREE.WebGLRenderTarget
  private virtualCamera = new THREE.PerspectiveCamera()
  private baseMatrix = new THREE.Matrix4()
  // 毎フレームの確保を避けるための再利用オブジェクト
  private keepSet = new Set<THREE.Object3D>()
  private hidden: THREE.Object3D[] = []
  private clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -WATER_PLANAR_Y)
  private clipPlanes = [this.clipPlane]
  private tmpDir = new THREE.Vector3()
  private tmpLook = new THREE.Vector3()
  private tmpUp = new THREE.Vector3()

  /** size: 反射画像の横の解像度（縦は半分） */
  constructor(size: number) {
    this.target = new THREE.WebGLRenderTarget(size, Math.max(64, Math.floor(size / 2)), {
      type: THREE.HalfFloatType,
      // HalfFloat のミップ生成は環境依存で不完全になりうるため無効のまま、
      // ぼかしは水面シェーダーの縦タップ（粗さ連動）で行う
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: true,
    })
    this.texture = this.target.texture
    this.texture.minFilter = THREE.LinearFilter
    this.texture.magFilter = THREE.LinearFilter
    this.texture.anisotropy = 4
  }

  /**
   * 反射画像を撮り直す。keep: 写すもの（空・建物・道路・車など）。
   * それ以外のシーン直下の物は一時的に隠す（ライトは残す）。
   */
  update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    keep: THREE.Object3D[],
  ): void {
    const planeY = WATER_PLANAR_Y
    const vc = this.virtualCamera
    vc.fov = camera.fov
    vc.aspect = camera.aspect
    vc.near = 0.5
    // 建物の表示距離（高2,000m・最高3,000m）の先まで映り込みが要る
    vc.far = Math.min(camera.far, 4200)
    vc.position.set(camera.position.x, 2 * planeY - camera.position.y, camera.position.z)
    camera.getWorldDirection(this.tmpDir)
    this.tmpLook.copy(camera.position).add(this.tmpDir)
    this.tmpLook.y = 2 * planeY - this.tmpLook.y
    this.tmpUp.set(0, -1, 0).applyQuaternion(camera.quaternion)
    this.tmpUp.y = -this.tmpUp.y
    vc.up.copy(this.tmpUp)
    vc.lookAt(this.tmpLook)
    vc.updateMatrixWorld()
    vc.updateProjectionMatrix()

    // 投影テクスチャ用の行列（ワールド座標 → 反射画像の uv）
    this.baseMatrix.set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0.5, 0.5,
      0, 0, 0, 1,
    )
    this.baseMatrix.multiply(vc.projectionMatrix)
    this.baseMatrix.multiply(vc.matrixWorldInverse)
    this.textureMatrix.copy(this.baseMatrix)

    const keepSet = this.keepSet
    keepSet.clear()
    for (const o of keep) keepSet.add(o)
    const hidden = this.hidden
    hidden.length = 0
    for (const child of scene.children) {
      if (keepSet.has(child)) continue
      if ((child as THREE.Light).isLight) continue
      if (child.visible) {
        child.visible = false
        hidden.push(child)
      }
    }
    const prevTarget = renderer.getRenderTarget()
    const prevShadowAuto = renderer.shadowMap.autoUpdate
    // needsUpdate をここで消費すると、物を隠した状態の影マップが本番で
    // 使われて建物の影が消えるため、保存して本番描画へ残す
    const prevShadowNeedsUpdate = renderer.shadowMap.needsUpdate
    const prevClearAlpha = renderer.getClearAlpha()
    const prevClipping = renderer.clippingPlanes
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = false
    // 反射面より下にある物（水面下の地面・下の道路）は写さない
    renderer.clippingPlanes = this.clipPlanes
    // 例外が出ても、隠した物と描画の設定は必ず戻す
    try {
      renderer.setRenderTarget(this.target)
      renderer.setClearAlpha(0)
      renderer.clear(true, true, true)
      renderer.render(scene, vc)
    } finally {
      renderer.clippingPlanes = prevClipping
      renderer.setClearAlpha(prevClearAlpha)
      renderer.shadowMap.autoUpdate = prevShadowAuto
      renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate
      renderer.setRenderTarget(prevTarget)
      for (const o of hidden) o.visible = true
      hidden.length = 0
      keepSet.clear()
    }
  }

  dispose(): void {
    this.target.dispose()
  }
}
