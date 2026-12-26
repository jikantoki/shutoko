/**
 * 歩行者（P12、2026-12-26）。クライアント側だけの環境演出で、
 * サーバー同期・プロトコル・MOB 台数には一切関わらない。
 * 当たり判定もゲームプレイへの影響も無い。
 *
 * 配置源: クライアントに常駐している道路網（RoadNetwork.edges）のうち
 * 歩道のある一般道（sidewalkWidth > 0、橋・トンネル・ランプ・高速・
 * 施設内を除く）の歩道上。幹線・名前のある通りほど密度を高くし、
 * 名所コリドーの近似とする。POI 由来の名所点を hotspots で渡すと
 * その近くの密度が上がる（任意。渡さなくても動く）。
 * 配置はエッジID・側・スロットの決定的ハッシュで決まるため、
 * 同じ場所では同じ歩行者が出る。歩道の無い公園・河川敷の園路は
 * 道路網に無いため対象外（限界として docs/notes-water-people.md に記録）。
 *
 * 歩き方: 歩道に沿って往復する（交差点は渡らない。端で折り返す）。
 * 脚・腕の振りは頂点シェーダーの脚振り（shader leg swing）で、
 * 歩幅・位相・振り角は速度から逆算する（pedestrianGait.ts）。
 * IK やバネ／P制御は使わない。
 *
 * 接続（Game 側、統合担当）:
 *   const pedestrians = new Pedestrians(this.net)
 *   scene.add(pedestrians.group)
 *   pedestrians.setQuality(clampWaterTier(this.quality.waterQuality))
 *   毎フレーム pedestrians.update(dt, player.position)
 *   破棄時 pedestrians.dispose()
 */
import * as THREE from 'three'
import { sidewalkWidth, type Edge, type RoadNetwork } from '@shutoko/shared'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  pedestrianHash01,
  pedestrianPhaseAdvance,
  pedestrianQuality,
  pedestrianSlotSpacingM,
  pedestrianSpawnProbability,
  pedestrianSwingAmpRad,
} from './pedestrianGait.ts'

/** 名所スポット（POI 由来の点を渡すと近くの歩行者密度が上がる） */
export interface PedestrianHotspot {
  x: number
  z: number
  radiusM: number
  /** 密度の倍率の上乗せ（1 = 2倍） */
  boost: number
}

interface Walker {
  key: string
  edge: Edge
  /** 歩道の側（+1 = 進行方向の右、-1 = 左） */
  side: 1 | -1
  /** エッジ始点からの距離（m） */
  s: number
  /** 進む向き（+1 = エッジの向き、-1 = 逆） */
  dir: 1 | -1
  speed: number
  phase: number
  /** 歩道中心からの横ずれ（m） */
  latJitter: number
  scale: number
  tint: THREE.Color
}

const MAX_CAP = 224
/** 画質ごとの密度倍率（低は候補自体を間引く） */
const DENSITY_BY_TIER = [0.25, 0.6, 1, 1]
const TINTS = [
  0xd8d8dc, 0x8a94a6, 0x5a6a8a, 0xa65a5a, 0x5a8a6a, 0xc8b088,
  0x707078, 0xb088a8, 0x88a8b8, 0xe0e0e0, 0x484850, 0x987848,
].map((h) => new THREE.Color(h))

/** エッジ上の距離 s の位置と向き（折れ線の線形補間） */
function sampleEdge(e: Edge, s: number, out: { x: number; y: number; z: number; dx: number; dz: number }): void {
  const n = e.xs.length
  const ss = Math.min(Math.max(s, 0), e.length)
  let i = 0
  while (i < n - 2 && e.cum[i + 1] < ss) i++
  const segLen = Math.max(1e-6, e.cum[i + 1] - e.cum[i])
  const t = Math.min(1, Math.max(0, (ss - e.cum[i]) / segLen))
  out.x = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
  out.y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
  out.z = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
  const dx = e.xs[i + 1] - e.xs[i]
  const dz = e.zs[i + 1] - e.zs[i]
  const len = Math.hypot(dx, dz) || 1
  out.dx = dx / len
  out.dz = dz / len
}

/**
 * 人型の形状（身長約1.7m、x=前・y=上・z=右）。
 * aLimb = [部位, 重み]。部位1=左脚 2=右脚 3=左腕 4=右腕 0=その他。
 * 重みは関節（股・肩）で0、手足の先で1。
 */
function buildPedestrianGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const add = (
    g: THREE.BufferGeometry, color: THREE.Color, limb: number,
    ax: number, ay: number, bx: number, by: number,
  ) => {
    g.deleteAttribute('uv')
    const pos = g.attributes.position
    const n = pos.count
    const colors = new Float32Array(n * 3)
    const limbs = new Float32Array(n * 2)
    const dx = bx - ax, dy = by - ay
    const len2 = dx * dx + dy * dy || 1
    for (let i = 0; i < n; i++) {
      colors.set([color.r, color.g, color.b], i * 3)
      const t = limb === 0 ? 0 : Math.min(1, Math.max(0,
        ((pos.getX(i) - ax) * dx + (pos.getY(i) - ay) * dy) / len2))
      limbs.set([limb, t], i * 2)
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    g.setAttribute('aLimb', new THREE.BufferAttribute(limbs, 2))
    parts.push(g)
  }
  const limbGeo = (
    ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number,
  ): THREE.BufferGeometry => {
    const a = new THREE.Vector3(ax, ay, az)
    const b = new THREE.Vector3(bx, by, bz)
    const dir = new THREE.Vector3().subVectors(b, a)
    const g = new THREE.CapsuleGeometry(r, Math.max(dir.length() - r, 0.02), 4, 8)
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()))
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
    return g
  }
  const SKIN = new THREE.Color(0.72, 0.55, 0.44)
  const COAT = new THREE.Color(0.92, 0.92, 0.94)
  const TROUSERS = new THREE.Color(0.32, 0.33, 0.38)
  const HAIR = new THREE.Color(0.16, 0.13, 0.11)
  const SHOE = new THREE.Color(0.12, 0.12, 0.13)
  // 脚（左=z負、右=z正）と靴
  for (const [side, limb] of [[-1, 1], [1, 2]] as const) {
    add(limbGeo(0, 0.86, side * 0.09, 0, 0.1, side * 0.09, 0.065), TROUSERS, limb, 0, 0.86, 0, 0.1)
    const shoe = new THREE.BoxGeometry(0.24, 0.07, 0.09)
    shoe.translate(0.04, 0.035, side * 0.09)
    add(shoe, SHOE, limb, 0, 0.86, 0, 0.05)
  }
  // 胴・腰・肩
  add(limbGeo(0, 0.9, 0, 0, 1.36, 0, 0.155), COAT, 0, 0, 0, 0, 1)
  const shoulders = new THREE.SphereGeometry(1, 12, 8)
  shoulders.scale(0.13, 0.1, 0.21)
  shoulders.translate(0, 1.38, 0)
  add(shoulders, COAT, 0, 0, 0, 0, 1)
  // 腕（脚と逆位相で振る）
  for (const [side, limb] of [[-1, 3], [1, 4]] as const) {
    add(limbGeo(0, 1.36, side * 0.21, 0, 0.88, side * 0.24, 0.045), COAT, limb, 0, 1.36, 0, 0.88)
  }
  // 頭と髪
  const head = new THREE.SphereGeometry(0.11, 14, 10)
  head.translate(0, 1.57, 0)
  add(head, SKIN, 0, 0, 0, 0, 1)
  const hair = new THREE.SphereGeometry(0.115, 14, 8)
  hair.scale(1, 0.72, 1)
  hair.translate(-0.015, 1.63, 0)
  add(hair, HAIR, 0, 0, 0, 0, 1)
  return mergeGeometries(parts)!
}

export class Pedestrians {
  readonly group = new THREE.Group()
  private mesh: THREE.InstancedMesh
  private gait: THREE.InstancedBufferAttribute
  private material: THREE.MeshStandardMaterial
  private walkers = new Map<string, Walker>()
  private tier = 1
  private lastScan: { x: number; z: number } | null = null
  private hotspots: PedestrianHotspot[]
  private sample = { x: 0, y: 0, z: 0, dx: 1, dz: 0 }
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private sc = new THREE.Vector3()
  private disposed = false

  private net: RoadNetwork

  constructor(net: RoadNetwork, hotspots: PedestrianHotspot[] = []) {
    this.net = net
    this.hotspots = hotspots
    const geo = buildPedestrianGeometry()
    this.gait = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CAP * 2), 2)
    this.gait.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('instanceGait', this.gait)
    this.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 })
    this.material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec2 aLimb;
          attribute vec2 instanceGait;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          {
            // 脚振り（shader leg swing）: 股・肩を支点に前後へ回す。
            // 位相・振り角は速度から逆算済み（pedestrianGait.ts）で、
            // 足の前後移動量が歩幅と一致するため足が滑って見えにくい
            float limb = aLimb.x;
            if (limb > 0.5) {
              float w = clamp(aLimb.y, 0.0, 1.0);
              float blend = smoothstep(0.0, 0.25, w);
              bool right = limb == 2.0 || limb == 4.0;
              bool arm = limb > 2.5;
              // 腕は同じ側の脚と逆位相
              float ph = instanceGait.x + (right ? 3.141593 : 0.0) + (arm ? 3.141593 : 0.0);
              float amp = instanceGait.y * (arm ? 0.55 : 1.0);
              float ang = amp * sin(ph) * blend;
              float jointY = arm ? 1.36 : 0.86;
              vec2 rel = transformed.xy - vec2(0.0, jointY);
              float ca = cos(ang);
              float sa = sin(ang);
              transformed.xy = vec2(0.0, jointY) + vec2(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
              // 前へ振る間だけ足を持ち上げる
              if (!arm) transformed.y += max(0.0, cos(ph)) * 0.055 * w * w;
            }
          }`)
    }
    this.mesh = new THREE.InstancedMesh(geo, this.material, MAX_CAP)
    this.mesh.count = 0
    this.mesh.frustumCulled = false
    this.mesh.castShadow = true
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.group.add(this.mesh)
  }

  /** 名所スポットを差し替える（次回スキャンから効く） */
  setHotspots(hotspots: PedestrianHotspot[]): void {
    this.hotspots = hotspots
    this.lastScan = null
  }

  /** 画質段階 0=低〜3=最高（上限と半径が変わる） */
  setQuality(tier: number): void {
    const t = Number.isFinite(tier) ? Math.min(3, Math.max(0, Math.round(tier))) : 1
    if (t === this.tier) return
    this.tier = t
    this.lastScan = null
  }

  /** 今描いている人数 */
  get count(): number {
    return this.mesh.count
  }

  private hotspotBoost(x: number, z: number): number {
    let boost = 1
    for (const h of this.hotspots) {
      const d = Math.hypot(x - h.x, z - h.z)
      if (d < h.radiusM) boost = Math.max(boost, 1 + h.boost * (1 - d / h.radiusM))
    }
    return boost
  }

  /**
   * 近傍の歩道から歩行者候補を決め直す。既存の歩行者はキーで引き継ぐので、
   * スキャンのたびに位置が飛ぶことはない。
   */
  private scan(fx: number, fz: number): void {
    const { cap, radiusM } = pedestrianQuality(this.tier)
    const density = DENSITY_BY_TIER[this.tier]
    const reach = radiusM + 80
    const candidates: { walker: Walker; dist: number }[] = []
    for (const e of this.net.edges) {
      const cdx = e.cx - fx
      const cdz = e.cz - fz
      const rr = reach + e.radius
      if (cdx * cdx + cdz * cdz > rr * rr) continue
      if (e.link || e.bridge || e.tunnel) continue
      const walk = sidewalkWidth(e)
      if (walk <= 0 || e.length < 30) continue
      const prob = pedestrianSpawnProbability(
        e.kind, e.name !== '', this.hotspotBoost(e.cx, e.cz)) * density
      if (prob <= 0) continue
      const spacing = pedestrianSlotSpacingM(e.kind)
      const trim = Math.min(7, e.length * 0.12)
      const slots = Math.floor((e.length - trim * 2) / spacing)
      // 一方通行は左側（外側の歩道）だけ。右側は中央分離帯のことが多い
      const sides: (1 | -1)[] = e.oneway ? [-1] : [1, -1]
      for (const side of sides) {
        for (let slot = 0; slot < slots; slot++) {
          if (pedestrianHash01(e.id, side + 2, slot) >= prob) continue
          const key = `${e.id}:${side}:${slot}`
          let walker = this.walkers.get(key)
          if (!walker) {
            const h1 = pedestrianHash01(e.id, slot * 3 + 11, side + 5)
            const h2 = pedestrianHash01(e.id, slot * 5 + 23, side + 7)
            const h3 = pedestrianHash01(e.id, slot * 7 + 37, side + 9)
            walker = {
              key,
              edge: e,
              side,
              s: Math.min(e.length - trim, trim + (slot + h1) * spacing),
              dir: h2 < 0.5 ? 1 : -1,
              speed: 0.9 + h3 * 0.8,
              phase: h1 * Math.PI * 2,
              latJitter: (h2 - 0.5) * Math.min(0.7, walk * 0.4),
              scale: 0.92 + h3 * 0.13,
              tint: TINTS[Math.floor(h1 * TINTS.length) % TINTS.length],
            }
          } else {
            walker.edge = e
          }
          sampleEdge(e, walker.s, this.sample)
          candidates.push({
            walker,
            dist: Math.hypot(this.sample.x - fx, this.sample.z - fz),
          })
        }
      }
    }
    // 近い順に上限の2倍まで保持する（移動で近づいた分をすぐ出せるように）
    candidates.sort((a, b) => a.dist - b.dist)
    this.walkers = new Map(candidates.slice(0, cap * 2).map((c) => [c.walker.key, c.walker]))
    this.lastScan = { x: fx, z: fz }
  }

  update(dt: number, focus: { x: number; z: number }): void {
    if (this.disposed) return
    const step = Math.min(Math.max(dt, 0), 0.1)
    const { cap, radiusM } = pedestrianQuality(this.tier)
    if (!this.lastScan ||
        Math.hypot(focus.x - this.lastScan.x, focus.z - this.lastScan.z) > 100) {
      this.scan(focus.x, focus.z)
    }
    const visible: { walker: Walker; dist: number }[] = []
    for (const w of this.walkers.values()) {
      const e = w.edge
      const trim = Math.min(7, e.length * 0.12)
      w.s += w.dir * w.speed * step
      if (w.s < trim) { w.s = trim; w.dir = 1 }
      if (w.s > e.length - trim) { w.s = e.length - trim; w.dir = -1 }
      w.phase = (w.phase + pedestrianPhaseAdvance(w.speed * step, w.speed)) % (Math.PI * 2)
      sampleEdge(e, w.s, this.sample)
      const dist = Math.hypot(this.sample.x - focus.x, this.sample.z - focus.z)
      if (dist <= radiusM + 20) visible.push({ walker: w, dist })
    }
    visible.sort((a, b) => a.dist - b.dist)
    const n = Math.min(cap, visible.length)
    const gaitArr = this.gait.array as Float32Array
    for (let i = 0; i < n; i++) {
      const w = visible[i].walker
      const e = w.edge
      sampleEdge(e, w.s, this.sample)
      const walk = sidewalkWidth(e)
      const lat = w.side * (e.width / 2 + walk / 2) + w.latJitter
      // 右ベクトルは (-dz, dx)。歩道の中心へ横にずらす
      const x = this.sample.x - this.sample.dz * lat
      const z = this.sample.z + this.sample.dx * lat
      const bob = 0.02 * Math.abs(Math.sin(w.phase))
      const yaw = Math.atan2(-this.sample.dz * w.dir, this.sample.dx * w.dir)
      this.e.set(0, yaw, 0.03, 'YXZ')
      this.q.setFromEuler(this.e)
      this.p.set(x, this.sample.y + 0.06 + bob, z)
      this.sc.set(w.scale, w.scale, w.scale)
      this.m.compose(this.p, this.q, this.sc)
      this.mesh.setMatrixAt(i, this.m)
      this.mesh.setColorAt(i, w.tint)
      gaitArr[i * 2] = w.phase
      gaitArr[i * 2 + 1] = pedestrianSwingAmpRad(w.speed)
    }
    this.mesh.count = n
    this.mesh.visible = n > 0
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    this.gait.needsUpdate = true
  }

  dispose(): void {
    this.disposed = true
    this.mesh.geometry.dispose()
    this.material.dispose()
    this.walkers.clear()
  }
}
