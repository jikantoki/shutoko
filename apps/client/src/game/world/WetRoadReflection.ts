/**
 * 雨で濡れた路面への車の映り込み（平面反射）。
 *
 * プレイヤーの足元の高さに水平な反射面（透明な板）を置き、カメラをその面で
 * 鏡写しにした位置から「車だけ」を小さな画像に撮って、板に投影テクスチャとして
 * 貼る。建物・看板・道路そのものは写さない（車の映り込みが主目的で、シーン全体を
 * もう一度描くと重いため）。板はプレイヤーについて回り、端は距離でフェードする。
 * 濡れ具合（wet 0〜1）で濃さを変えるので、雨が止んで路面が乾くにつれて消える。
 *
 * 路面は完全な平面ではない（坂・カーブ）ので、反射面はプレイヤーの足元の高さの
 * 水平面で近似する。遠くや高さの違う道路では板が路面から浮く／沈む分だけ
 * 映り込みがずれるが、距離フェードで目立たなくしている。
 */
import * as THREE from 'three'
import { wetReflectionStrength } from '../glare.ts'

export class WetRoadReflection {
  readonly root = new THREE.Group()
  private target: THREE.WebGLRenderTarget
  private virtualCamera = new THREE.PerspectiveCamera()
  private material: THREE.ShaderMaterial
  private mesh: THREE.Mesh
  private textureMatrix = new THREE.Matrix4()
  /** 投影テクスチャ行列のうち板の位置に依らない部分（板が動いても映り込みが世界に張り付くように） */
  private baseMatrix = new THREE.Matrix4()
  /** 反射面の広さ（m、四方） */
  private extent: number
  private tmpDir = new THREE.Vector3()
  /** 反射面より下を写さないためのクリッピング面（毎フレーム作り直さない） */
  private clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  /** 濡れ具合の履歴から「今降っているか」を推定するための前回値 */
  private lastWet = -1
  private lastTime = -1
  private raining = 0
  private tmpLook = new THREE.Vector3()
  private tmpUp = new THREE.Vector3()

  /**
   * size: 反射画像の横の解像度（縦は半分）
   * extent: 反射面の広さ（m）。大きいほど遠くの車まで映るが、画像が粗くなる
   */
  constructor(size: number, extent: number) {
    this.extent = extent
    this.target = new THREE.WebGLRenderTarget(size, Math.max(64, Math.floor(size / 2)), {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    })
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        tReflect: { value: this.target.texture },
        uTextureMatrix: { value: this.textureMatrix },
        /** 映り込みの濃さ（濡れ具合×昼夜で決める） */
        uStrength: { value: 0 },
        /** 路面の濡れ 0〜1（水たまりの大きさ） */
        uWet: { value: 0 },
        /** 今降っている強さ 0〜1（濡れの増え方から推定。波紋は雨中だけ） */
        uRaining: { value: 0 },
        uNight: { value: 0 },
        /** 雨が直接当たらない度合い 0〜1（トンネル内・高架下。setShelter で設定） */
        uShelter: { value: 0 },
        uTime: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
        uExtent: { value: extent },
      },
      vertexShader: /* glsl */ `
        uniform mat4 uTextureMatrix;
        varying vec4 vUv4;
        varying vec3 vWorld;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vUv4 = uTextureMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tReflect;
        uniform float uStrength;
        uniform float uWet;
        uniform float uRaining;
        uniform float uNight;
        uniform float uShelter;
        uniform float uTime;
        float aspHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float aspNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(aspHash(i), aspHash(i + vec2(1.0, 0.0)), u.x),
                     mix(aspHash(i + vec2(0.0, 1.0)), aspHash(i + vec2(1.0, 1.0)), u.x), u.y);
        }
        uniform vec3 uCenter;
        uniform float uExtent;
        varying vec4 vUv4;
        varying vec3 vWorld;
        void main() {
          if (uStrength <= 0.001) discard;
          // 雨粒の波紋で少しだけ歪ませる（濡れた路面らしい揺らぎ）
          vec2 ripple = vec2(
            sin(vWorld.x * 2.1 + uTime * 2.3) + sin(vWorld.z * 1.7 - uTime * 1.9),
            cos(vWorld.z * 2.3 + uTime * 2.0) + cos(vWorld.x * 1.5 + uTime * 1.6)
          ) * 0.0016;
          vec2 uv = vUv4.xy / max(vUv4.w, 1e-4) + ripple;
          if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
          // 縦方向に少しにじませて、濡れた路面の伸びた映り込みらしくする
          // 濡れるほど縦の伸びが長くなる（水膜の鏡面反射）
          float stretch = 0.003 + 0.011 * uWet;
          vec4 col = texture2D(tReflect, uv) * 0.4;
          col += texture2D(tReflect, uv + vec2(0.0, stretch * 0.4)) * 0.2;
          col += texture2D(tReflect, uv - vec2(0.0, stretch * 0.4)) * 0.2;
          col += texture2D(tReflect, uv + vec2(0.0, stretch)) * 0.1;
          col += texture2D(tReflect, uv - vec2(0.0, stretch)) * 0.1;
          if (col.a <= 0.001) discard;
          // 灯りの芯の明るさの頭を抑える（映り込みが白飛びして
          // ブルームでにじまないよう、明るい所ほど圧縮する）
          col.rgb = col.rgb / (1.0 + col.rgb * 0.55);
          // 反射面の端と、カメラから遠い所はフェードする
          float dCenter = length(vWorld.xz - uCenter.xz);
          float fade = 1.0 - smoothstep(uExtent * 0.32, uExtent * 0.5, dCenter);
          // 浅い角度で見るほど強く映る（フレネル）
          vec3 viewDir = normalize(cameraPosition - vWorld);
          float fresnel = pow(1.0 - max(viewDir.y, 0.0), 1.6);
          // 水たまりのムラ: 全面が鏡ではなく、溜まった所だけ強く映る。
          // ワールド座標の値ノイズ2オクターブ（周期約7mと約2.3m）で途切れを作る。
          // 閾値は濡れ具合で動き、乾くにつれて水たまりが縮んでいく。
          // 濃さの上限（wetReflectionStrength）とソフトクリップは従来どおり
          vec2 puddleP = vWorld.xz;
          // 水たまりの形: 周期の合わない値ノイズ2スケール＋方向性のある伸び。
          // 正弦波の積だと規則的な格子模様になるため使わない。
          // 排水性舗装（首都高）は雨水が空隙へ抜けるので、全面が鏡にはならず
          // 低所と排水不良部だけが強く映る（asphaltCore.puddleMask と同じ考え方）
          float puddleN = aspNoise(puddleP * 0.13) * 0.55
            + aspNoise(puddleP * 0.045 + 31.7) * 0.30
            + aspNoise(vec2(puddleP.x * 0.05 + puddleP.y * 0.11,
                            puddleP.y * 0.05 - puddleP.x * 0.11)) * 0.15;
          float wetEff = uWet * (1.0 - 0.85 * uShelter);
          float puddleLo = 1.25 - wetEff * 0.75;
          float puddleCore = smoothstep(puddleLo, puddleLo + 0.28, puddleN);
          // 水たまりの外は薄く湿って映るだけ（下限は濡れ具合で変わる）
          float puddleMask = (0.10 + 0.22 * wetEff) + 0.78 * puddleCore;
          float a = col.a * uStrength * fade * (0.35 + 0.65 * fresnel) * puddleMask;
          // 雨粒の波紋リング（雨が降っている間だけ。水たまりの中に限る）。
          // セルごとに中心と位相をずらし、2つの大きさで規則性を消す
          float ring = 0.0;
          if (uRaining > 0.03) {
            for (int ri = 0; ri < 2; ri++) {
              float scale = ri == 0 ? 2.6 : 4.7;
              vec2 cellP = puddleP * scale + float(ri) * 13.7;
              vec2 cellId = floor(cellP);
              float cellH = fract(sin(dot(cellId, vec2(127.1, 311.7))) * 43758.5453);
              vec2 cellC = cellId + 0.5 + (vec2(cellH, fract(cellH * 7.31)) - 0.5) * 0.6;
              float ringR = fract(uTime * (0.45 + cellH * 0.3) + cellH * 3.7);
              ring += smoothstep(0.05, 0.0, abs(length(cellP - cellC) - ringR * 0.48))
                * (1.0 - ringR) * 0.5;
            }
            ring *= puddleCore * uRaining;
          }
          vec3 outCol = col.rgb + vec3(0.55, 0.62, 0.72) * ring * (0.1 + 0.08 * uNight);
          float outA = max(a, ring * uStrength * fade * 0.4);
          gl_FragColor = vec4(outCol, outA);
        }
      `,
    })
    const geo = new THREE.PlaneGeometry(extent, extent)
    geo.rotateX(-Math.PI / 2)
    this.mesh = new THREE.Mesh(geo, this.material)
    this.mesh.frustumCulled = false
    // 路面（不透明）の後、ガラス等の透明物の前に描く
    this.mesh.renderOrder = 1
    this.root.add(this.mesh)
    this.root.visible = false
  }

  /**
   * 反射画像を撮り直して板の位置・濃さを更新する。
   * keep: 写すもの（車のルート）。それ以外のシーン直下の物は一時的に隠す
   * （ライトは残す）。wet: 路面の濡れ 0〜1、night: 夜 0〜1。
   */
  /**
   * 濡れ具合の履歴から「今降っているか」を推定する。
   * Game 側の wet は雨で増え雨上がりにゆっくり減るので、増えている間が雨中。
   * 雨量そのものを渡す API が無いための推定（docs/muse-nature.md の接続要望）。
   */
  private noteWet(wet: number, night: number, time: number): void {
    if (this.lastWet >= 0 && time > this.lastTime) {
      const dt = Math.min(time - this.lastTime, 0.25)
      const rise = (wet - this.lastWet) / Math.max(dt, 1e-3)
      // wet の増加速度は雨の立ち上がりで最大約0.5/秒。平滑化して波紋の点滅を防ぐ
      const target = Math.min(1, Math.max(0, rise * 2.2))
      this.raining += (target - this.raining) * (1 - Math.exp(-dt * 3))
    } else if (wet <= 0.01) {
      this.raining = 0
    }
    this.lastWet = wet
    this.lastTime = time
    this.material.uniforms.uWet.value = wet
    this.material.uniforms.uRaining.value = this.raining
    this.material.uniforms.uNight.value = night
  }

  update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    center: THREE.Vector3,
    keep: THREE.Object3D[],
    wet: number,
    night: number,
    time: number,
  ): void {
    const strength = wetReflectionStrength(wet, night)
    this.material.uniforms.uStrength.value = strength
    this.material.uniforms.uTime.value = time
    this.noteWet(wet, night, time)
    this.root.visible = strength > 0.01
    if (!this.root.visible) return

    const planeY = center.y + 0.03
    this.mesh.position.set(center.x, planeY, center.z)
    this.mesh.updateMatrixWorld()
    ;(this.material.uniforms.uCenter.value as THREE.Vector3).copy(center)

    // カメラを反射面（水平面）で鏡写しにする
    const vc = this.virtualCamera
    vc.fov = camera.fov
    vc.aspect = camera.aspect
    vc.near = camera.near
    vc.far = Math.min(camera.far, this.extent * 4)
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

    // 投影テクスチャ用の行列（板のローカル座標 → 反射画像の uv）
    this.baseMatrix.set(
      0.5, 0, 0, 0.5,
      0, 0.5, 0, 0.5,
      0, 0, 0.5, 0.5,
      0, 0, 0, 1,
    )
    this.baseMatrix.multiply(vc.projectionMatrix)
    this.baseMatrix.multiply(vc.matrixWorldInverse)
    this.textureMatrix.copy(this.baseMatrix).multiply(this.mesh.matrixWorld)

    // 車とライトだけを写す
    const keepSet = new Set<THREE.Object3D>(keep)
    const hidden: THREE.Object3D[] = []
    for (const child of scene.children) {
      if (child === this.root || keepSet.has(child)) continue
      if ((child as THREE.Light).isLight) continue
      if (child.visible) {
        child.visible = false
        hidden.push(child)
      }
    }
    const prevTarget = renderer.getRenderTarget()
    const prevShadowAuto = renderer.shadowMap.autoUpdate
    // needsUpdate をここで消費すると、車とライトだけの影マップが本番で
    // 使われて建物の影が消えるため、保存して本番描画へ残す
    const prevShadowNeedsUpdate = renderer.shadowMap.needsUpdate
    const prevClearAlpha = renderer.getClearAlpha()
    const prevClipping = renderer.clippingPlanes
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = false
    // 反射面より下にある物（下の道路の車など）は写さない
    this.clipPlane.constant = -planeY
    renderer.clippingPlanes = [this.clipPlane]
    // 例外が出ても、隠した物と描画の設定は必ず戻す
    try {
      renderer.setRenderTarget(this.target)
      renderer.setClearAlpha(0)
      renderer.clear(true, true, false)
      renderer.render(scene, vc)
    } finally {
      renderer.clippingPlanes = prevClipping
      renderer.setClearAlpha(prevClearAlpha)
      renderer.shadowMap.autoUpdate = prevShadowAuto
      renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate
      renderer.setRenderTarget(prevTarget)
      for (const o of hidden) o.visible = true
    }
  }

  /**
   * 雨が直接当たらない度合い（トンネル内・高架下は1に近い）。
   * 任意接続: 呼ばなければ従来どおり全面が濡れる扱い。
   */
  setShelter(shelter: number): void {
    this.material.uniforms.uShelter.value = Math.min(1, Math.max(0, shelter))
  }

  /** 濃さだけ更新する（反射画像を撮らないフレーム用） */
  setStrength(wet: number, night: number, time: number, center: THREE.Vector3): void {
    const strength = wetReflectionStrength(wet, night)
    this.material.uniforms.uStrength.value = strength
    this.material.uniforms.uTime.value = time
    this.noteWet(wet, night, time)
    this.root.visible = strength > 0.01
    if (this.root.visible) {
      this.mesh.position.set(center.x, center.y + 0.03, center.z)
      this.mesh.updateMatrixWorld()
      this.textureMatrix.copy(this.baseMatrix).multiply(this.mesh.matrixWorld)
      ;(this.material.uniforms.uCenter.value as THREE.Vector3).copy(center)
    }
  }

  dispose(): void {
    this.target.dispose()
    this.material.dispose()
    this.mesh.geometry.dispose()
  }
}
