/**
 * MOB を描く。車種ごとに InstancedMesh を1つ（＋ライト用に1つ）だけ使い、
 * 何百台いても描画命令は 10 回程度で済ませる。
 *
 * サーバー（またはオフライン用の Worker）から 10回/秒 届く「エッジ・距離・車線」から、
 * 毎フレーム少し先まで予測して位置を計算する（カクつかないように）。
 */
import * as THREE from 'three'
import { RoadNetwork, VEHICLE_TYPES, createSample, type TrafficSnapshot } from '@shutoko/shared'
import { buildCar, createBodyMaterial, createLightsMaterial, paintFor } from './CarFactory.ts'
import type { Obstacle } from './PlayerCar.ts'

const CAPACITY = 2500
const TRUCK_PAINT = [new THREE.Color('#ecece8'), new THREE.Color('#d9dadc'), new THREE.Color('#b8bcc2'), new THREE.Color('#3a5a8c')]

interface TypeMeshes {
  body: THREE.InstancedMesh
  lights: THREE.InstancedMesh
  count: number
}

export class TrafficRenderer {
  readonly root = new THREE.Group()
  /** プレイヤーとの当たり判定用（近くの車だけ） */
  readonly obstacles: Obstacle[] = []
  visibleCount = 0
  /** ミニマップ用の位置（x, z の並び。visibleCount 台分） */
  readonly positions = new Float32Array(CAPACITY * 2 * 5)
  private meshes: TypeMeshes[] = []
  private lightsMat: THREE.MeshBasicMaterial
  private snap: TrafficSnapshot | null = null
  private snapTime = 0
  private sample = createSample()
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private one = new THREE.Vector3(1, 1, 1)
  private brakeOn = new THREE.Color(1.7, 1.7, 1.7)
  private brakeOff = new THREE.Color(1, 1, 1)
  private obstaclePool: Obstacle[] = []

  constructor(private net: RoadNetwork) {
    const bodyMat = createBodyMaterial()
    const lightsMat = createLightsMaterial()
    this.lightsMat = lightsMat
    VEHICLE_TYPES.forEach((_, i) => {
      const g = buildCar(i)
      const body = new THREE.InstancedMesh(g.body, bodyMat, CAPACITY)
      const lights = new THREE.InstancedMesh(g.lights, lightsMat, CAPACITY)
      body.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      lights.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      body.setColorAt(0, new THREE.Color())
      lights.setColorAt(0, new THREE.Color())
      body.count = lights.count = 0
      // 車は画面全体に散らばるので、まとめての視錐台カリングはしない
      body.frustumCulled = lights.frustumCulled = false
      body.castShadow = true
      this.root.add(body, lights)
      this.meshes.push({ body, lights, count: 0 })
    })
  }

  /** 夜はライトを明るく、昼は控えめに */
  setNight(night: number): void {
    this.lightsMat.color.setScalar(0.45 + 0.55 * night)
  }

  setSnapshot(snap: TrafficSnapshot, now: number): void {
    this.snap = snap
    this.snapTime = now
  }

  update(now: number, px: number, py: number, pz: number, radius: number): void {
    for (const m of this.meshes) m.count = 0
    this.obstacles.length = 0
    const snap = this.snap
    if (!snap) {
      this.finish()
      return
    }
    const ahead = Math.min(now - this.snapTime, 0.35)
    const edges = this.net.edges
    const r2 = radius * radius
    let used = 0
    for (let i = 0; i < snap.count; i++) {
      let edge = edges[snap.edge[i]]
      if (!edge) continue
      let s = snap.s[i] + snap.v[i] * ahead
      if (s > edge.length) {
        const nx = snap.next[i]
        if (nx >= 0 && edges[nx]) {
          s -= edge.length
          edge = edges[nx]
          if (s > edge.length) s = edge.length
        } else {
          s = edge.length
        }
      }
      const lanePos = Math.min(snap.lanePos[i], edge.lanes - 1)
      const smp = this.net.sample(edge, s, RoadNetwork.laneOffset(edge, lanePos), this.sample)
      const dx = smp.x - px, dz = smp.z - pz
      if (dx * dx + dz * dz > r2) continue

      const type = snap.type[i]
      const tm = this.meshes[type]
      if (!tm || tm.count >= CAPACITY) continue
      const yaw = Math.atan2(-smp.dz, smp.dx)
      this.e.set(0, yaw, Math.atan(smp.grade), 'YXZ')
      this.q.setFromEuler(this.e)
      this.p.set(smp.x, smp.y + 0.03, smp.z)
      this.m.compose(this.p, this.q, this.one)
      const k = tm.count++
      tm.body.setMatrixAt(k, this.m)
      tm.lights.setMatrixAt(k, this.m)
      const vt = VEHICLE_TYPES[type]
      const paint = vt.name === 'truck' ? TRUCK_PAINT[snap.id[i] % TRUCK_PAINT.length] : paintFor(snap.id[i])
      tm.body.setColorAt(k, paint)
      tm.lights.setColorAt(k, snap.braking[i] ? this.brakeOn : this.brakeOff)
      if (used < this.positions.length / 2) {
        this.positions[used * 2] = smp.x
        this.positions[used * 2 + 1] = smp.z
      }
      used++

      if (dx * dx + dz * dz < 40 * 40 && Math.abs(smp.y - py) < 4) {
        let o = this.obstaclePool[this.obstacles.length]
        if (!o) this.obstaclePool.push((o = { x: 0, y: 0, z: 0, dx: 1, dz: 0, len: 4, width: 1.8 }))
        o.x = smp.x; o.y = smp.y; o.z = smp.z
        o.dx = smp.dx; o.dz = smp.dz
        o.len = vt.length; o.width = vt.width
        this.obstacles.push(o)
      }
    }
    this.visibleCount = used
    this.finish()
  }

  private finish(): void {
    for (const m of this.meshes) {
      m.body.count = m.lights.count = m.count
      m.body.instanceMatrix.needsUpdate = true
      m.lights.instanceMatrix.needsUpdate = true
      if (m.body.instanceColor) m.body.instanceColor.needsUpdate = true
      if (m.lights.instanceColor) m.lights.instanceColor.needsUpdate = true
    }
  }
}
