/**
 * 車のボディに映り込む景色。
 *
 * プレイヤーの車の位置に「6方向を撮るカメラ（キューブカメラ）」を置き、周りの景色（近くのビル・道路・空）を
 * 小さな画像に撮って、全部の車のボディの映り込みに使う。何を写さないかは呼ぶ側（Game）が hide で決める。
 * 6方向を毎フレーム全部撮ると重いので、少しずつ順番に撮る（Game は2フレームに1方向。12フレームで1周）。
 * 遠くの MOB にもプレイヤーの位置で撮った景色が映るが、近くの車ほど自然に見える。
 */
import * as THREE from 'three'

export class CarReflection {
  readonly target: THREE.WebGLCubeRenderTarget
  private camera: THREE.CubeCamera
  private face = 0
  private ready = false

  constructor(
    size: number,
    /** 1フレームに撮る方向の数 */
    private facesPerFrame: number,
  ) {
    this.target = new THREE.WebGLCubeRenderTarget(size, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      stencilBuffer: true, // 掘割の地面の穴あけに使う
    })
    // 空（半径9000mの球）まで写るように遠くまで
    this.camera = new THREE.CubeCamera(1, 9500, this.target)
  }

  /** 映り込みの画像（6方向そろうまでは null） */
  get texture(): THREE.CubeTexture | null {
    return this.ready ? (this.target.texture as unknown as THREE.CubeTexture) : null
  }

  /**
   * 少しだけ撮る。hide に渡したもの（自分の車）は写さない。
   * 6方向そろうたびに、映り込み用の画像を作り直すよう three.js に知らせる。
   */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, pos: THREE.Vector3, hide: THREE.Object3D[]): void {
    const cam = this.camera
    if (this.face === 0) {
      cam.position.copy(pos)
      cam.updateMatrixWorld()
    }
    if (cam.coordinateSystem !== renderer.coordinateSystem) {
      cam.coordinateSystem = renderer.coordinateSystem
      cam.updateCoordinateSystem()
    }
    const prevTarget = renderer.getRenderTarget()
    const prevFace = renderer.getActiveCubeFace()
    const prevMip = renderer.getActiveMipmapLevel()
    // 影は本番の描画で作り直すので、ここでは作り直さない（重いため）。
    // needsUpdate もここで消費すると、物を隠した状態の影マップが本番で
    // 使われてしまうため、保存して本番描画へ残す
    const shadowAuto = renderer.shadowMap.autoUpdate
    const shadowNeedsUpdate = renderer.shadowMap.needsUpdate
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = false
    const vis = hide.map((o) => o.visible)
    for (const o of hide) o.visible = false

    for (let k = 0; k < this.facesPerFrame; k++) {
      renderer.setRenderTarget(this.target, this.face)
      renderer.render(scene, cam.children[this.face] as THREE.Camera)
      this.face++
      if (this.face === 6) {
        this.face = 0
        this.ready = true
        this.target.texture.needsPMREMUpdate = true
        break
      }
    }

    hide.forEach((o, i) => (o.visible = vis[i]))
    renderer.shadowMap.autoUpdate = shadowAuto
    renderer.shadowMap.needsUpdate = shadowNeedsUpdate
    renderer.setRenderTarget(prevTarget, prevFace, prevMip)
  }

  dispose(): void {
    this.target.dispose()
  }
}
