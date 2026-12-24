/**
 * エスコートライト（ペースメーカーライト）の描画。
 *
 * 実在区間（escortLightRoutes.ts の2区間）だけに、区間ごとに
 * InstancedMesh 2つ（筐体＝静的な標準マテリアル、レンズ＝発光）で置く。
 * 灯具ごとの PointLight は使わず、毎フレームの CPU 色更新もしない。
 * 各インスタンスは区間累積距離 aS（エッジ境界でリセットしないチェーン通算）
 * を持ち、共有 uniform の共通時刻 uTime から GPU 側で位相
 * phase = aS - v*uTime を計算して発光強度を決める（escortPhase.ts と同じ式）。
 * 光の移動速度は誘導速度で一定で、プレイヤーの車速には追従しない。
 *
 * 区間は地理的に固定なので常駐させる（MedianWarnings のような近傍選定は
 * しない）。灯数は2区間合わせて数百程度。カメラが遠いときは root ごと
 * 隠し、レンズは距離フェードで自然に消える。
 *
 * 雨天の路面反射は未実装（uWet で発光をわずかに強めるだけ）。路面への
 * 映り込みは既存の濡れ路面反射（WetRoadReflection）の対象外で、反射
 * レンダリングからも root を除外する想定（Game.ts 接続時に hide へ足す）。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { createSample, type Edge, type RoadNetwork } from '@shutoko/shared'
import type { RoadLayout } from '../RoadLayout.ts'
import { escortLampPositionsM, kmhToMs, type EscortFixtureShape } from './escortPhase.ts'
import {
  ESCORT_ROUTES,
  escortChainTotalM,
  escortEffectiveRangeM,
  escortRouteBbox,
  selectEscortChain,
  type EscortRouteDef,
} from './escortLightRoutes.ts'

/** update に渡す環境（すべて0〜1） */
export interface EscortEnv {
  /** 夜の度合い（sky.night） */
  night: number
  /** トンネル内の度合い（tunnelBlend） */
  tunnel: number
  /** 路面の濡れ具合（wetBlend） */
  wet: number
}

/** カメラがこの距離より遠ければ区間ごと隠す（m） */
const SHOW_DIST_M = 1400
/** レンズの距離フェード（m）: ここから消え始め、ここで消える */
const FADE_NEAR_M = 380
const FADE_FAR_M = 800

interface SectionMeshes {
  route: EscortRouteDef
  group: THREE.Group
  housing: THREE.InstancedMesh
  lens: THREE.InstancedMesh
  housingDetailed: THREE.BufferGeometry
  housingSimple: THREE.BufferGeometry
  center: THREE.Vector3
  chainLengthM: number
  lampCount: number
}

export class EscortLights {
  readonly root = new THREE.Group()
  /** 実際に置けた区間数（0〜2。タイル未読込だと0のことがある） */
  get sectionCount(): number {
    return this.sections.length
  }
  /** 置いた灯具の総数 */
  get lampCount(): number {
    return this.sections.reduce((a, s) => a + s.lampCount, 0)
  }
  /** 区間ごとのチェーン長（m）。検証・報告用 */
  get chainLengthsM(): { sectionId: string; chainLengthM: number; lampCount: number }[] {
    return this.sections.map((s) => ({
      sectionId: s.route.sectionId,
      chainLengthM: s.chainLengthM,
      lampCount: s.lampCount,
    }))
  }

  private sections: SectionMeshes[] = []
  private lite = false
  private intensityScale = 1
  // 全区間で共有する uniform（同じオブジェクトを参照させるので update は数個の代入だけ）
  private uTime = { value: 0 }
  private uNight = { value: 0 }
  private uTunnel = { value: 0 }
  private uWet = { value: 0 }
  private uIntensity = { value: 1 }

  private net: RoadNetwork
  private layout: RoadLayout
  private routes: readonly EscortRouteDef[]

  constructor(net: RoadNetwork, layout: RoadLayout, routes: readonly EscortRouteDef[] = ESCORT_ROUTES) {
    this.net = net
    this.layout = layout
    this.routes = routes
    this.root.name = 'escortLights'
    for (const route of this.routes) this.buildSection(route)
  }

  /**
   * 走行中に常駐したエッジを受け取る。区間のエッジがまだ無くて置けなかった
   * 区間だけ、bbox に触れるエッジが来たら作り直す（位相は s と共通時刻で
   * 決まるので、作り直しても発光はリセットされない）。
   */
  addEdges(edges: Edge[]): void {
    if (!edges.length) return
    for (const route of this.routes) {
      if (this.sections.some((s) => s.route.sectionId === route.sectionId)) continue
      const bb = escortRouteBbox(route)
      const touches = edges.some(
        (e) => e.cx >= bb.minX - e.radius && e.cx <= bb.maxX + e.radius && e.cz >= bb.minZ - e.radius && e.cz <= bb.maxZ + e.radius,
      )
      if (touches) this.buildSection(route)
    }
  }

  /**
   * 遠方タイルの破棄通知。区間は地理固定で灯数も少ないため常駐のままにし、
   * 表示は update の距離判定で止める（破棄・再生成で位相を乱さないため）。
   */
  evictFar(_x: number, _z: number, _keepRadius: number): void {
    // 常駐（上のコメント参照）
  }

  /** 画質切替。lite でも光の流れは維持し、筐体の造形だけ簡略化する */
  setQuality(lite: boolean): void {
    this.lite = lite
    for (const s of this.sections) s.housing.geometry = lite ? s.housingSimple : s.housingDetailed
  }

  /** 発光強度の倍率。0で停止（非表示）。発光アニメーションを弱める設定用 */
  setIntensity(v: number): void {
    this.intensityScale = Math.min(2, Math.max(0, v))
    this.uIntensity.value = this.intensityScale
    if (this.intensityScale === 0) this.root.visible = false
  }

  /**
   * 共通時刻と環境を uniform へ渡すだけ（灯具ごとの CPU 更新はしない）。
   * time はシミュレーション時刻（秒）。フレームレートに依存しない。
   */
  update(time: number, cameraPos: THREE.Vector3, env: EscortEnv): void {
    this.uTime.value = time
    this.uNight.value = Math.min(1, Math.max(0, env.night))
    this.uTunnel.value = Math.min(1, Math.max(0, env.tunnel))
    this.uWet.value = Math.min(1, Math.max(0, env.wet))
    if (this.intensityScale === 0 || !this.sections.length) {
      this.root.visible = false
      return
    }
    this.root.visible = this.sections.some((s) => s.center.distanceTo(cameraPos) < SHOW_DIST_M)
  }

  dispose(): void {
    for (const s of this.sections) {
      s.housingDetailed.dispose()
      s.housingSimple.dispose()
      s.lens.geometry.dispose()
      ;(s.housing.material as THREE.Material).dispose()
      ;(s.lens.material as THREE.Material).dispose()
      s.housing.dispose()
      s.lens.dispose()
    }
    this.sections = []
    this.root.clear()
  }

  // ---------------------------------------------------------------
  // 区間の組み立て
  // ---------------------------------------------------------------

  private buildSection(route: EscortRouteDef): void {
    const chain = selectEscortChain(this.net.edges, route)
    if (!chain.length) return
    const chainLengthM = escortChainTotalM(chain)
    const { startM, endM } = escortEffectiveRangeM(route, chainLengthM)
    const positions = escortLampPositionsM(startM, endM, route.spacingM)
    const sides = route.side === 'both' ? [-1, 1] : route.side === 'left' ? [-1] : [1]
    if (!positions.length) return

    const count = positions.length * sides.length
    const housingDetailed = housingGeometry(route.shape, true)
    const housingSimple = housingGeometry(route.shape, false)
    const housing = new THREE.InstancedMesh(
      this.lite ? housingSimple : housingDetailed,
      new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0.25 }),
      count,
    )
    const lens = new THREE.InstancedMesh(lensGeometry(route.shape), this.lensMaterial(route), count)
    const aS = new Float32Array(count)

    const smp = createSample()
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const pos = new THREE.Vector3()
    const one = new THREE.Vector3(1, 1, 1)
    const center = new THREE.Vector3()
    let ci = 0
    let idx = 0
    for (const s of positions) {
      while (ci < chain.length - 1 && s > chain[ci].offsetM + chain[ci].edge.length) ci++
      const { edge, offsetM } = chain[ci]
      const localS = Math.min(edge.length, Math.max(0, s - offsetM))
      for (const side of sides) {
        const lateral = this.wallLateral(edge, localS, side)
        // 壁が無い所（分岐・合流のゴア開口部、中央分離帯側）には置かない。
        // 路面端に浮いた灯具がゴアの輪郭を誤って示すため（Muse37）
        if (lateral === null) continue
        this.net.sample(edge, localS, lateral, smp)
        // 灯具の表（レンズ）は来る車の方（-進行方向）を向く。対向方向には置かない
        const yaw = Math.atan2(-smp.dz, smp.dx)
        eul.set(0, yaw, 0, 'YXZ')
        q.setFromEuler(eul)
        pos.set(smp.x, smp.y + route.mountHeightM, smp.z)
        m.compose(pos, q, one)
        housing.setMatrixAt(idx, m)
        lens.setMatrixAt(idx, m)
        aS[idx] = s
        center.add(pos)
        idx++
      }
    }
    center.divideScalar(Math.max(1, idx))
    lens.geometry.setAttribute('aS', new THREE.InstancedBufferAttribute(aS, 1))
    for (const im of [housing, lens]) {
      im.count = idx
      im.instanceMatrix.needsUpdate = true
      im.frustumCulled = false // 区間全体が1メッシュ。表示は update の距離判定で止める
    }
    const group = new THREE.Group()
    group.name = `escort:${route.sectionId}`
    group.add(housing, lens)
    this.root.add(group)
    this.sections.push({ route, group, housing, lens, housingDetailed, housingSimple, center, chainLengthM, lampCount: idx })
  }

  /**
   * 灯具を付ける横位置（中心から、右がプラス）。
   * RoadLayout の壁位置（wallL/wallR）の壁面から車道側へ少しだけ出す。
   * 区間の両端に壁が無い所（分岐・合流のゴア開口部）、中央分離帯の側
   * （低い縁石＋ガードレールで壁面が無い）、ゼブラ（導流帯）の中は
   * null を返して置かない。layout が無い道路だけ路面端の少し外に置く。
   */
  private wallLateral(edge: Edge, localS: number, side: number): number | null {
    const fallback = side * (edge.width / 2 + 0.15)
    const lay = this.layout.get(edge)
    if (!lay) return fallback
    const i = edge.segmentAt(localS)
    const segLen = Math.max(edge.cum[i + 1] - edge.cum[i], 1e-4)
    const t = Math.min(1, Math.max(0, (localS - edge.cum[i]) / segLen))
    const arr = side < 0 ? lay.wallL : lay.wallR
    const a = arr[i]
    const b = arr[Math.min(i + 1, arr.length - 1)]
    if (Number.isNaN(a) || Number.isNaN(b)) return null
    const wall = a + (b - a) * t
    if (Math.sign(wall) !== side) return null
    const med = side < 0 ? lay.medianL[i] : lay.medianR[i]
    if (!Number.isNaN(med)) return null
    const lat = wall - side * 0.07
    const z0 = lay.zebra0[i], z1 = lay.zebra1[i]
    if (!Number.isNaN(z0) && !Number.isNaN(z1) && lat >= Math.min(z0, z1) && lat <= Math.max(z0, z1)) return null
    return lat
  }

  /**
   * レンズのマテリアル。位相と発光強度は頂点シェーダーでインスタンスごとに
   * 計算する（escortPhase.ts の escortPulse と同じ式）。
   */
  private lensMaterial(route: EscortRouteDef): THREE.MeshBasicMaterial {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
    const uniforms = {
      uTime: this.uTime,
      uNight: this.uNight,
      uTunnel: this.uTunnel,
      uWet: this.uWet,
      uIntensity: this.uIntensity,
      uSpeedMs: { value: kmhToMs(route.guideSpeedKmh) },
      uSpacingM: { value: route.spacingM },
      uSimultaneous: { value: Math.max(1, route.simultaneous) },
      uGroupGapM: { value: Math.max(0, route.groupGapM) },
      uColor: { value: new THREE.Color(route.color[0], route.color[1], route.color[2]) },
      uRouteIntensity: { value: route.intensity },
      uNightOnly: { value: route.condition === 'night-or-tunnel' ? 1 : 0 },
    }
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader =
        `
        attribute float aS;
        uniform float uTime;
        uniform float uSpeedMs;
        uniform float uSpacingM;
        uniform float uSimultaneous;
        uniform float uGroupGapM;
        varying float vEscort;
        varying float vEscortDist;
        float escortPulse(float phaseM) {
          float width = (uSimultaneous + 1.0) * uSpacingM;
          float period = width + uGroupGapM;
          float q = mod(phaseM, period);
          if (q >= width) return 0.0;
          float rise = smoothstep(0.0, uSpacingM, q);
          float fall = smoothstep(0.0, uSpacingM, width - q);
          return min(rise, fall);
        }
        ` +
        shader.vertexShader
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            vEscort = escortPulse(aS - uSpeedMs * uTime);`,
          )
          .replace(
            '#include <project_vertex>',
            `#include <project_vertex>
            vEscortDist = -mvPosition.z;`,
          )
      shader.fragmentShader =
        `
        uniform vec3 uColor;
        uniform float uNight;
        uniform float uTunnel;
        uniform float uWet;
        uniform float uIntensity;
        uniform float uRouteIntensity;
        uniform float uNightOnly;
        varying float vEscort;
        varying float vEscortDist;
        ` +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            float dark = clamp(max(uNight, uTunnel), 0.0, 1.0);
            // 昼は控えめ、夜・トンネル内は強く。雨天はわずかに強めるだけ
            // （路面反射は未実装。ファイル冒頭コメント参照）
            float gain = mix(0.45, 2.1, dark) * (1.0 + 0.25 * uWet);
            gain *= mix(1.0, dark, uNightOnly);
            float fade = 1.0 - smoothstep(${FADE_NEAR_M}.0, ${FADE_FAR_M}.0, vEscortDist);
            float lit = vEscort * gain * uIntensity * uRouteIntensity * fade;
            // 消えているときもレンズ本体がうっすら見える
            diffuseColor.rgb = uColor * (0.05 + lit) + vec3(0.015);
          }`,
        )
    }
    // 区間ごとに uniform が違うのでプログラムは共有してよい（値は uniform 側）
    mat.customProgramCacheKey = () => 'escort-lens'
    return mat
  }
}

// ---------------------------------------------------------------
// 灯具の形（ローカル座標: x = 進行方向、y = 上、z = 右。レンズ面は -x）
// ---------------------------------------------------------------

const FIXTURE_SIZE: Record<EscortFixtureShape, { d: number; h: number; w: number }> = {
  vertical: { d: 0.12, h: 0.55, w: 0.18 },
  horizontal: { d: 0.12, h: 0.18, w: 0.55 },
  round: { d: 0.12, h: 0.3, w: 0.3 },
}

function paint(g: THREE.BufferGeometry, c: THREE.Color): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g
  geo.deleteAttribute('uv')
  const n = geo.attributes.position.count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3)
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return geo
}

const HOUSING_COLOR = new THREE.Color(0.16, 0.17, 0.18)
const BRACKET_COLOR = new THREE.Color(0.42, 0.44, 0.45)

/** 筐体＋台座（壁への取り付け金具）。detailed=false は lite 用の簡略形 */
function housingGeometry(shape: EscortFixtureShape, detailed: boolean): THREE.BufferGeometry {
  const { d, h, w } = FIXTURE_SIZE[shape]
  const body = new THREE.BoxGeometry(d, h, w)
  const parts = [paint(body, HOUSING_COLOR)]
  if (detailed) {
    // 台座: 筐体の背面（+x 側は進行方向。壁は横なので、背面でなく下に脚を付ける）
    const foot = new THREE.BoxGeometry(d * 0.8, 0.1, w * 0.7)
    foot.translate(0, -h / 2 - 0.05, 0)
    parts.push(paint(foot, BRACKET_COLOR))
    // ひさし: レンズ上部を少し覆う
    const visor = new THREE.BoxGeometry(0.1, 0.03, w + 0.04)
    visor.translate(-d / 2 - 0.03, h / 2 + 0.015, 0)
    parts.push(paint(visor, HOUSING_COLOR))
    // 背面の取り付け板
    const plate = new THREE.BoxGeometry(0.03, h * 0.8, w * 0.8)
    plate.translate(d / 2 + 0.015, 0, 0)
    parts.push(paint(plate, BRACKET_COLOR))
  }
  const merged = mergeGeometries(parts, false)
  if (!merged) throw new Error('EscortLights: geometry merge failed')
  return merged
}

/** レンズ面（筐体の -x 面、来る車の方を向く） */
function lensGeometry(shape: EscortFixtureShape): THREE.BufferGeometry {
  const { d, h, w } = FIXTURE_SIZE[shape]
  if (shape === 'round') {
    const circle = new THREE.CircleGeometry(Math.min(h, w) / 2 - 0.02, 20)
    circle.rotateY(-Math.PI / 2)
    circle.translate(-d / 2 - 0.004, 0, 0)
    return circle
  }
  const plane = new THREE.PlaneGeometry(w - 0.04, h - 0.04)
  plane.rotateY(-Math.PI / 2) // 表が -x
  plane.translate(-d / 2 - 0.004, 0, 0)
  return plane
}
