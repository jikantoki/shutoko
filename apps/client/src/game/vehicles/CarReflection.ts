/**
 * 車のボディに映り込む景色。
 *
 * プレイヤーの車の位置に「6方向を撮るカメラ（キューブカメラ）」を置き、周りの景色（近くのビル・道路・空）を
 * 小さな画像に撮って、全部の車のボディの映り込みに使う。何を写さないかは呼ぶ側（Game）が hide で決める。
 * 6方向を毎フレーム全部撮ると重いので、少しずつ順番に撮る（Game は2フレームに1方向。12フレームで1周）。
 * 遠くの MOB にもプレイヤーの位置で撮った景色が映るが、近くの車ほど自然に見える。
 *
 * Muse 19 の改善:
 * - 撮影位置を平滑化し、面ごとに少しずつ追従させる（継ぎ目の跳びと
 *   高速移動時の反射の遅れの両方を抑える。初回とワープ時は即座に合わせる）
 * - 近平面を 1m → 2.2m にし、自車や近すぎる壁の残像を映り込ませない
 * - HalfFloat・リニア色空間を明示（トーンマッピングは描画先が画面でない
 *   とき three.js が適用しないため、HDR のまま PMREM に渡る）
 * - 描画状態（描画先・影・クリア色）の保存と復元を完全にする
 * - 6方向そろう前は texture が null。その間は carVisuals の解析環境反射が
 *   映り込みを担うので、起動直後や画質切替直後も黒潰れしない
 */
import * as THREE from 'three'

export class CarReflection {
  readonly target: THREE.WebGLCubeRenderTarget
  private camera: THREE.CubeCamera
  private face = 0
  private ready = false
  /** 平滑化した撮影位置（確保は初回のみ） */
  private smoothPos = new THREE.Vector3()
  private hasPos = false
  private clearColor = new THREE.Color()
  private visScratch: boolean[] = []

  constructor(
    size: number,
    /** 1フレームに撮る方向の数 */
    private facesPerFrame: number,
  ) {
    this.target = new THREE.WebGLCubeRenderTarget(size, {
      type: THREE.HalfFloatType,
      colorSpace: THREE.LinearSRGBColorSpace,
      generateMipmaps: false,
      // 大きい反射画像では MSAA で街灯・窓明かりのエイリアシングを抑える
      samples: size >= 256 ? 2 : 0,
      stencilBuffer: true, // 掘割の地面の穴あけに使う
    })
    // 空（半径9000mの球）まで写るように遠くまで。近平面は自車の残像回避に2.2m
    this.camera = new THREE.CubeCamera(2.2, 9500, this.target)
  }

  /** 映り込みの画像（6方向そろうまでは null。解析環境反射が代替する） */
  get texture(): THREE.CubeTexture | null {
    return this.ready ? (this.target.texture as unknown as THREE.CubeTexture) : null
  }

  /** 6方向そろって映り込みが使えるか */
  get isReady(): boolean {
    return this.ready
  }

  /** 1フレームに撮る方向の数を変える（画質の動的調整用・任意） */
  setFacesPerFrame(faces: number): void {
    this.facesPerFrame = Math.max(1, Math.min(6, Math.round(faces)))
  }

  /**
   * 少しだけ撮る。hide に渡したもの（自分の車）は写さない。
   * 6方向そろうたびに、映り込み用の画像を作り直すよう three.js に知らせる。
   */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, pos: THREE.Vector3, hide: THREE.Object3D[]): void {
    const cam = this.camera
    // 撮影位置の平滑化: 面ごとに目標へ寄せることで、1周（最大12フレーム）の
    // 間の移動遅れを減らしつつ、面同士の位置の跳び（継ぎ目）を小さくする。
    // ワープ級の跳び（60m超）は即座に合わせる
    if (!this.hasPos || this.smoothPos.distanceToSquared(pos) > 3600) {
      this.smoothPos.copy(pos)
      this.hasPos = true
    } else {
      this.smoothPos.lerp(pos, 0.45)
    }
    cam.position.copy(this.smoothPos)
    cam.updateMatrixWorld()
    if (cam.coordinateSystem !== renderer.coordinateSystem) {
      cam.coordinateSystem = renderer.coordinateSystem
      cam.updateCoordinateSystem()
    }
    const prevTarget = renderer.getRenderTarget()
    const prevFace = renderer.getActiveCubeFace()
    const prevMip = renderer.getActiveMipmapLevel()
    const prevAutoClear = renderer.autoClear
    renderer.getClearColor(this.clearColor)
    const prevClearAlpha = renderer.getClearAlpha()
    // 影は本番の描画で作り直すので、ここでは作り直さない（重いため）。
    // needsUpdate もここで消費すると、物を隠した状態の影マップが本番で
    // 使われてしまうため、保存して本番描画へ残す
    const shadowAuto = renderer.shadowMap.autoUpdate
    const shadowNeedsUpdate = renderer.shadowMap.needsUpdate
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = false
    // hide の表示状態は確保なしで退避する（最大でも数十個）
    const vis = this.visScratch
    vis.length = hide.length
    for (let i = 0; i < hide.length; i++) {
      vis[i] = hide[i].visible
      hide[i].visible = false
    }

    // 撮影中に例外が出ても必ず戻す。戻し損ねると、次からは「元から非表示」
    // として退避され、自車・MOB・信号・標識が消えたままになる
    try {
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
    } finally {
      hide.forEach((o, i) => (o.visible = vis[i]))
      renderer.shadowMap.autoUpdate = shadowAuto
      renderer.shadowMap.needsUpdate = shadowNeedsUpdate
      renderer.autoClear = prevAutoClear
      renderer.setClearColor(this.clearColor, prevClearAlpha)
      renderer.setRenderTarget(prevTarget, prevFace, prevMip)
    }
  }

  dispose(): void {
    this.target.dispose()
    this.ready = false
    this.hasPos = false
  }
}
