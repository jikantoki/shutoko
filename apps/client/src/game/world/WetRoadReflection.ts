/**
 * 雨で濡れた路面への映り込み（平面反射）。
 *
 * プレイヤーの足元の高さに水平な反射面（透明な板）を置き、カメラをその面で
 * 鏡写しにした位置から小さな画像を撮って、板に投影テクスチャとして貼る。
 * 板はプレイヤーについて回り、端は距離でフェードし、水たまりのムラ
 * （puddle mask）の中でだけ強く映る。濡れ具合（wet 0〜1）で濃さを変えるので、
 * 雨が止んで路面が乾くにつれて消える。
 *
 * G3（2026-12-26）: 画質「高」「最高」では車だけでなく空・近くの建物の塊・
 * 街路樹も映す。対象・解像度・更新間隔・近距離ゲート・追加描画命令の上限は
 * wetRoadReflectionPolicy.ts が決める（高512×256を3フレームに1回・260m以内、
 * 最高1024×512を2フレームに1回・380m以内。カメラが止まっていれば
 * staleFrames まで撮り直しを待つ）。低・中とカスタム256では従来どおり
 * 車だけを映す（このクラス内でも画質を判定し、拡張対象は落とす）。
 * 粒子・歩行者・HUD・水面・道路・看板・小物・遠方MOB本体は映さない。
 * 反射面自身は撮影中必ず隠すので、自分自身への再帰はない。
 *
 * 路面は完全な平面ではない（坂・カーブ）ので、反射面はプレイヤーの足元の高さの
 * 水平面で近似する。遠くや高さの違う道路では板が路面から浮く／沈む分だけ
 * 映り込みがずれるが、距離フェードで目立たなくしている。
 */
import * as THREE from 'three'
import { wetReflectionStrength } from '../glare.ts'
import {
  selectWetReflectCandidates,
  shouldCaptureWetReflection,
  wetReflectDistanceIncluded,
  wetReflectKindIncluded,
  wetReflectTagIncluded,
  wetReflectionPlan,
  type WetReflectCandidate,
  type WetReflectKind,
  type WetReflectionPlan,
} from './wetRoadReflectionPolicy.ts'

export {
  shouldCaptureWetReflection,
  wetReflectionPlan,
  type WetReflectKind,
  type WetReflectionPlan,
} from './wetRoadReflectionPolicy.ts'

/**
 * 反射に映す物1系統。object はシーン直下のルートを渡すこと
 * （env.sky / buildings.root / props.group / traffic.root など）。
 * filterByTag は樹木と小物が混ざる Props.group 用で、
 * userData.wetReflect='tree'/'hedge' の印が付いた物だけを映す。
 */
export interface WetReflectionSource {
  object: THREE.Object3D
  kind: WetReflectKind
  filterByTag?: boolean
}

export interface WetReflectionUpdateOptions {
  /** 映す系統。省略時は keep の全てを車として扱う（従来互換） */
  sources?: readonly WetReflectionSource[]
  /** フレーム番号。更新間隔の判定に使う（省略時は時刻で見る） */
  frameNo?: number
  /** 間隔・移動量によらず撮り直す（ジャンプ直後・画質変更直後など） */
  forceCapture?: boolean
}

/** 直近の撮影の費用の目安（性能表示・合成検証用） */
export interface WetReflectionStats {
  captures: number
  lastDrawCalls: number
  lastAddedDrawCalls: number
  lastKeptObjects: number
  lastDroppedObjects: number
  lastVisitedNodes: number
}

type Candidate = WetReflectCandidate<THREE.Object3D>

export class WetRoadReflection {
  readonly root = new THREE.Group()
  readonly stats: WetReflectionStats = {
    captures: 0, lastDrawCalls: 0, lastAddedDrawCalls: 0,
    lastKeptObjects: 0, lastDroppedObjects: 0, lastVisitedNodes: 0,
  }
  private plan: WetReflectionPlan
  private target: THREE.WebGLRenderTarget
  private virtualCamera = new THREE.PerspectiveCamera()
  private material: THREE.ShaderMaterial
  private mesh: THREE.Mesh
  private textureMatrix = new THREE.Matrix4()
  /** 投影テクスチャ行列のうち板の位置に依らない部分（板が動いても映り込みが世界に張り付くように） */
  private baseMatrix = new THREE.Matrix4()
  /** 反射面の広さ（m、四方） */
  private extent: number
  /** 板ジオメトリ本来の広さ（resize で拡縮する基準） */
  private readonly baseExtent: number
  private tmpDir = new THREE.Vector3()
  /** 反射面より下を写さないためのクリッピング面（毎フレーム作り直さない） */
  private clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  private clipPlanes = [this.clipPlane]
  /** 濡れ具合の履歴から「今降っているか」を推定するための前回値 */
  private lastWet = -1
  private lastTime = -1
  private raining = 0
  private tmpLook = new THREE.Vector3()
  private tmpUp = new THREE.Vector3()
  private tmpSphere = new THREE.Sphere()
  private tmpScale = new THREE.Vector3()
  /** 撮影中か（onBeforeRender 等からの再入で自分を撮らない） */
  private capturing = false
  private disposed = false
  private hasCapture = false
  private lastCaptureFrame = -1
  private lastCaptureTime = -1
  private lastCamPos = new THREE.Vector3()
  private lastCamQuat = new THREE.Quaternion()
  // 撮影ごとの確保を避ける再利用配列
  private hidden: THREE.Object3D[] = []
  private candidates: Candidate[] = []
  private candidatePool: Candidate[] = []
  private stackNodes: THREE.Object3D[] = []
  private stackFlags: boolean[] = []
  private sourceRoots = new Set<THREE.Object3D>()
  /** source の中で候補にならなかった描画物（撮影中だけ隠す） */
  private nonCandidates: THREE.Object3D[] = []
  /** distanceOk が最後に判定した物の近さ（候補の優先順位用） */
  private candidateDistance = 0

  /**
   * size: 反射画像の横の解像度（縦は半分）。512以上で建物・樹木・空まで映す。
   * extent: 反射面の広さ（m）。省略時は画質ごとの既定（高170・最高260）。
   */
  constructor(size: number, extent?: number) {
    this.plan = wetReflectionPlan(size)
    this.extent = extent !== undefined && Number.isFinite(extent) && extent > 0
      ? extent
      : this.plan.extent
    this.baseExtent = this.extent
    this.target = this.makeTarget()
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
        uExtent: { value: this.extent },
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
    const geo = new THREE.PlaneGeometry(this.extent, this.extent)
    geo.rotateX(-Math.PI / 2)
    this.mesh = new THREE.Mesh(geo, this.material)
    this.mesh.frustumCulled = false
    // 路面（不透明）の後、ガラス等の透明物の前に描く
    this.mesh.renderOrder = 1
    this.mesh.userData.wetReflect = 'wet-road'
    this.root.userData.wetReflect = 'wet-road'
    this.root.add(this.mesh)
    this.root.visible = false
  }

  /** 現在の画質計画（解像度・間隔・近距離ゲート等） */
  get reflectionPlan(): WetReflectionPlan {
    return this.plan
  }

  private makeTarget(): THREE.WebGLRenderTarget {
    const target = new THREE.WebGLRenderTarget(this.plan.width, this.plan.height, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    })
    target.texture.minFilter = THREE.LinearFilter
    target.texture.magFilter = THREE.LinearFilter
    target.texture.anisotropy = 4
    return target
  }

  /**
   * 画質変更・リサイズ時の大きさ変更。反射画像は画質で固定なので
   * ウィンドウのリサイズでは呼ぶ必要はない（縦横比は撮影ごとに
   * カメラから取り直す）。画質が変わったら作り直しの代わりに呼べる。
   * 変わったら true。
   */
  resize(size: number, extent?: number): boolean {
    if (this.disposed) return false
    const plan = wetReflectionPlan(size)
    const nextExtent = extent !== undefined && Number.isFinite(extent) && extent > 0
      ? extent
      : plan.extent
    if (plan.width === this.plan.width && plan.height === this.plan.height
      && nextExtent === this.extent && plan.tier === this.plan.tier) return false
    this.plan = plan
    this.extent = nextExtent
    this.target.dispose()
    this.target = this.makeTarget()
    this.material.uniforms.tReflect.value = this.target.texture
    this.material.uniforms.uExtent.value = this.extent
    const s = this.extent / this.baseExtent
    this.mesh.scale.set(s, 1, s)
    this.hasCapture = false
    this.lastCaptureFrame = -1
    this.lastCaptureTime = -1
    return true
  }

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

  /**
   * 反射画像を撮り直して板の位置・濃さを更新する。
   * keep: 従来互換の「車のルート」一覧。options.sources を渡した場合は
   * そちらが正で、keep は無視する。wet: 路面の濡れ 0〜1、night: 夜 0〜1。
   * 更新間隔・カメラ移動量の条件を満たさないフレームは撮影せず、
   * 板の位置と濃さだけ更新する（setStrength と同じ）。
   */
  update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    center: THREE.Vector3,
    keep: THREE.Object3D[],
    wet: number,
    night: number,
    time: number,
    options: WetReflectionUpdateOptions = {},
  ): void {
    if (this.disposed) return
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

    const movedM = this.hasCapture ? camera.position.distanceTo(this.lastCamPos) : Infinity
    const turnedRad = this.hasCapture ? camera.quaternion.angleTo(this.lastCamQuat) : Infinity
    const capture = !this.capturing && (options.forceCapture === true
      || shouldCaptureWetReflection(this.plan, {
        frameNo: options.frameNo,
        lastFrameNo: this.lastCaptureFrame,
        time,
        lastTime: this.lastCaptureTime,
        movedM,
        turnedRad,
      }))
    if (!capture) {
      if (this.hasCapture) {
        this.textureMatrix.copy(this.baseMatrix).multiply(this.mesh.matrixWorld)
      } else {
        // まだ一度も撮っていない板は、空の画像を貼って見せない
        this.root.visible = false
      }
      return
    }

    // カメラを反射面（水平面）で鏡写しにする
    const vc = this.virtualCamera
    vc.fov = camera.fov
    vc.aspect = camera.aspect
    vc.near = camera.near
    // 近距離ゲートの先は遠平面でも切る（建物・樹木・遠方MOBの灯火の上限）
    vc.far = this.plan.farPlane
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

    const sources: readonly WetReflectionSource[] = options.sources
      ?? keep.map((object) => ({ object, kind: 'car' as const }))
    this.collectCandidates(sources, center)
    const selection = selectWetReflectCandidates(this.candidates, this.plan)
    this.stats.lastDrawCalls = selection.drawCalls
    this.stats.lastAddedDrawCalls = selection.addedDrawCalls
    this.stats.lastKeptObjects = selection.kept.length
    this.stats.lastDroppedObjects = selection.dropped.length

    // 映さない物を一時的に隠す: シーン直下で source でない物（ライト除く）、
    // source の中で選ばれなかった描画物、反射面自身（再帰防止）
    const hidden = this.hidden
    hidden.length = 0
    const hide = (o: THREE.Object3D): void => {
      if (o.visible) {
        o.visible = false
        hidden.push(o)
      }
    }
    hide(this.root)
    for (const child of scene.children) {
      if (child === this.root || this.sourceRoots.has(child)) continue
      if ((child as THREE.Light).isLight) continue
      hide(child)
    }
    for (const c of selection.dropped) hide(c.object)
    for (const o of this.nonCandidates) hide(o)

    // 空の球（半径9000m）は遠平面で切れてしまうので、撮影中だけ
    // 遠平面の内側へ縮める。空シェーダーは方向だけで色を決めるため
    // 一様な拡縮では見た目が変わらない。終わったら必ず戻す。
    let sky: THREE.Object3D | null = null
    const skyScale = this.tmpScale
    for (const c of selection.kept) {
      if (c.kind !== 'sky') continue
      const mesh = c.object as THREE.Mesh
      const geo = mesh.geometry as THREE.BufferGeometry | undefined
      if (!geo) continue
      if (!geo.boundingSphere) geo.computeBoundingSphere()
      const radius = (geo.boundingSphere?.radius ?? 0)
        * Math.max(Math.abs(mesh.scale.x), Math.abs(mesh.scale.y), Math.abs(mesh.scale.z))
      const limit = this.plan.farPlane * 0.85
      if (radius > limit && radius > 0) {
        sky = mesh
        skyScale.copy(mesh.scale)
        mesh.scale.multiplyScalar(limit / radius)
        mesh.updateMatrixWorld()
      }
      break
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
    // 反射面より下にある物（下の道路の車・建物の下半分）は写さない
    this.clipPlane.constant = -planeY
    renderer.clippingPlanes = this.clipPlanes
    this.capturing = true
    // 例外が出ても、隠した物と描画の設定は必ず戻す
    try {
      renderer.setRenderTarget(this.target)
      renderer.setClearAlpha(0)
      renderer.clear(true, true, false)
      renderer.render(scene, vc)
    } finally {
      this.capturing = false
      renderer.clippingPlanes = prevClipping
      renderer.setClearAlpha(prevClearAlpha)
      renderer.shadowMap.autoUpdate = prevShadowAuto
      renderer.shadowMap.needsUpdate = prevShadowNeedsUpdate
      renderer.setRenderTarget(prevTarget)
      if (sky) {
        sky.scale.copy(skyScale)
        sky.updateMatrixWorld()
      }
      for (const o of hidden) o.visible = true
      hidden.length = 0
      this.root.visible = strength > 0.01
    }
    this.hasCapture = true
    this.lastCaptureTime = time
    if (options.frameNo !== undefined) this.lastCaptureFrame = options.frameNo
    this.lastCamPos.copy(camera.position)
    this.lastCamQuat.copy(camera.quaternion)
    this.stats.captures++
  }


  /**
   * source を走査して映す候補を集める。空→車→建物→樹木の順に見るので、
   * 走査上限（maxVisitedNodes）に当たっても車と空は先に確保される。
   * 元から非表示の物（前方優先表示で消えている建物・スカイボックス時の空等）は
   * そのまま映さない。
   */
  private collectCandidates(sources: readonly WetReflectionSource[], center: THREE.Vector3): void {
    this.candidates.length = 0
    this.nonCandidates.length = 0
    this.sourceRoots.clear()
    let visited = 0
    const order: WetReflectKind[] = ['sky', 'car', 'building', 'tree', 'hedge']
    for (const kind of order) {
      for (const source of sources) {
        if (source.kind !== kind) continue
        if (!wetReflectKindIncluded(kind, this.plan)) continue
        const rootTag = source.object.userData.wetReflect as unknown
        if (!wetReflectTagIncluded(rootTag, kind, false)) continue
        this.sourceRoots.add(source.object)
        if (!source.object.visible) continue
        const filterByTag = source.filterByTag === true
        const stack = this.stackNodes
        const flags = this.stackFlags
        stack.length = 0
        flags.length = 0
        stack.push(source.object)
        flags.push(false)
        while (stack.length > 0) {
          if (visited >= this.plan.maxVisitedNodes) {
            stack.length = 0
            break
          }
          const node = stack.pop() as THREE.Object3D
          const inherited = flags.pop() as boolean
          visited++
          if (!node.visible) continue
          const tag = node.userData.wetReflect as unknown
          // 除外の印が付いた系統は丸ごと映さない（遠方MOB本体・水面等）
          if (typeof tag === 'string' && tag !== ''
            && !wetReflectTagIncluded(tag, kind, false)) {
            if (node !== source.object) this.nonCandidates.push(node)
            continue
          }
          const tagMatch = inherited
            || (typeof tag === 'string' && (tag === kind || (kind === 'tree' && tag === 'hedge')))
          const drawable = this.isDrawable(node)
          if (drawable) {
            if (this.isParticleLike(node)
              || (filterByTag && !tagMatch)
              || !this.distanceOk(node, kind, center)) {
              this.nonCandidates.push(node)
            } else {
              const idx = this.candidates.length
              let cand = this.candidatePool[idx]
              if (!cand) {
                cand = { object: node, kind, distance: 0, drawCalls: 1 }
                this.candidatePool[idx] = cand
              }
              cand.object = node
              cand.kind = kind
              cand.distance = this.candidateDistance
              cand.drawCalls = this.drawCallsOf(node)
              this.candidates.push(cand)
            }
          }
          for (let i = node.children.length - 1; i >= 0; i--) {
            stack.push(node.children[i])
            flags.push(tagMatch)
          }
        }
      }
    }
    this.stats.lastVisitedNodes = visited
  }


  private isDrawable(node: THREE.Object3D): boolean {
    const o = node as THREE.Mesh
    return o.isMesh === true || (node as THREE.Line).isLine === true
      || (node as THREE.Points).isPoints === true || (node as THREE.Sprite).isSprite === true
  }

  /** 粒子・スプライトはどの系統の下でも映さない（雨粒・花びら・ビーコン等） */
  private isParticleLike(node: THREE.Object3D): boolean {
    return (node as THREE.Points).isPoints === true || (node as THREE.Sprite).isSprite === true
  }

  private drawCallsOf(node: THREE.Object3D): number {
    const mat = (node as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
    return Array.isArray(mat) ? Math.max(1, mat.length) : 1
  }

  /**
   * 距離ゲートの判定。候補になった物の近さは candidateDistance に残す。
   * 包み球は InstancedMesh / BatchedMesh 自身の物（インスタンス込み）を優先し、
   * 無ければジオメトリの物をワールドへ移す。全体カリングを切った
   * BatchedMesh（街路樹・遠方MOB灯火）は1個ずつ視錐台で切れるので、
   * ここでは距離0として通し、遠平面で上限を付ける。
   */
  private distanceOk(node: THREE.Object3D, kind: WetReflectKind, center: THREE.Vector3): boolean {
    this.candidateDistance = 0
    if (kind === 'sky' || kind === 'car') return true
    const mesh = node as THREE.InstancedMesh
    if (mesh.isInstancedMesh && mesh.count === 0) return false
    const batched = node as THREE.BatchedMesh
    if (batched.isBatchedMesh && batched.instanceCount === 0) return false
    let sphere: THREE.Sphere | null = null
    if ((mesh.isInstancedMesh || batched.isBatchedMesh) && node.frustumCulled === false
      && !mesh.boundingSphere) {
      return true
    }
    if (mesh.boundingSphere) {
      sphere = this.tmpSphere.copy(mesh.boundingSphere).applyMatrix4(node.matrixWorld)
    } else {
      const geo = (node as THREE.Mesh).geometry as THREE.BufferGeometry | undefined
      if (!geo) return false
      if (!geo.boundingSphere) geo.computeBoundingSphere()
      if (!geo.boundingSphere) return false
      sphere = this.tmpSphere.copy(geo.boundingSphere).applyMatrix4(node.matrixWorld)
    }
    const centerDistance = Math.hypot(
      sphere.center.x - center.x,
      sphere.center.z - center.z,
    )
    this.candidateDistance = Math.max(0, centerDistance - sphere.radius)
    return wetReflectDistanceIncluded(kind, centerDistance, sphere.radius, this.plan)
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
    if (this.disposed) return
    const strength = wetReflectionStrength(wet, night)
    this.material.uniforms.uStrength.value = strength
    this.material.uniforms.uTime.value = time
    this.noteWet(wet, night, time)
    this.root.visible = strength > 0.01 && this.hasCapture
    if (this.root.visible) {
      this.mesh.position.set(center.x, center.y + 0.03, center.z)
      this.mesh.updateMatrixWorld()
      this.textureMatrix.copy(this.baseMatrix).multiply(this.mesh.matrixWorld)
      ;(this.material.uniforms.uCenter.value as THREE.Vector3).copy(center)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.root.parent?.remove(this.root)
    this.target.dispose()
    this.material.dispose()
    this.mesh.geometry.dispose()
  }
}
