/**
 * MOB を描く。車種ごとに InstancedMesh を数個（ボディ・ガラス・ライト）だけ使い、
 * 何百台いても描画命令は 15 回程度で済ませる。
 *
 * サーバー（またはオフライン用の Worker）から 10回/秒 届く「エッジ・距離・車線」から、
 * 毎フレーム少し先まで予測して位置を計算する（カクつかないように）。
 *
 * 高画質のときだけ: ガラスが透けて見える／近くの車にナンバープレートが付く
 */
import * as THREE from 'three'
import { RoadNetwork, VEHICLE_TYPES, createSample, type TrafficSnapshot } from '@shutoko/shared'
import {
  buildCar,
  createBodyMaterial,
  createGlassMaterial,
  createLightsMaterial,
  paintFor,
  setGlassTransparent,
  type CarGeometry,
} from './CarFactory.ts'
import { createAtlasPlateMaterial, plateIndexFor } from './plateAtlas.ts'
import type { Obstacle } from './PlayerCar.ts'

const CAPACITY = 2500
/** ナンバーを付ける距離（これより遠いと読めないので省く） */
const PLATE_DISTANCE = 70
const PLATE_CAPACITY = 600
const TRUCK_PAINT = [new THREE.Color('#ecece8'), new THREE.Color('#d9dadc'), new THREE.Color('#b8bcc2'), new THREE.Color('#3a5a8c')]

interface TypeMeshes {
  geo: CarGeometry
  body: THREE.InstancedMesh
  glass: THREE.InstancedMesh
  lights: THREE.InstancedMesh
  count: number
  /** ナンバーの位置（車の座標から見た位置） */
  rearPlate: THREE.Matrix4
  frontPlate: THREE.Matrix4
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
  private glassMat: THREE.MeshStandardMaterial
  private plates: THREE.InstancedMesh
  private plateIndex: THREE.InstancedBufferAttribute
  private highDetail = false
  private snap: TrafficSnapshot | null = null
  private snapTime = 0
  private sample = createSample()
  private m = new THREE.Matrix4()
  private pm = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private one = new THREE.Vector3(1, 1, 1)
  private brakeOn = new THREE.Color(1.7, 1.7, 1.7)
  private brakeOff = new THREE.Color(1, 1, 1)
  private obstaclePool: Obstacle[] = []

  constructor(private net: RoadNetwork) {
    const bodyMat = createBodyMaterial()
    this.lightsMat = createLightsMaterial()
    this.glassMat = createGlassMaterial(false)
    const plateRot = (y: number) => new THREE.Matrix4().makeRotationY(y)
    VEHICLE_TYPES.forEach((_, i) => {
      const geo = buildCar(i)
      const body = new THREE.InstancedMesh(geo.body, bodyMat, CAPACITY)
      const glass = new THREE.InstancedMesh(geo.glass, this.glassMat, CAPACITY)
      const lights = new THREE.InstancedMesh(geo.lights, this.lightsMat, CAPACITY)
      for (const m of [body, glass, lights]) {
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        // 車は画面全体に散らばるので、まとめての視錐台カリングはしない
        m.frustumCulled = false
      }
      body.setColorAt(0, new THREE.Color())
      lights.setColorAt(0, new THREE.Color())
      body.count = glass.count = lights.count = 0
      body.castShadow = true
      glass.renderOrder = 2
      this.root.add(body, glass, lights)
      this.meshes.push({
        geo,
        body,
        glass,
        lights,
        count: 0,
        rearPlate: new THREE.Matrix4().makeTranslation(geo.plateRear.x, geo.plateRear.y, 0).multiply(plateRot(-Math.PI / 2)),
        frontPlate: new THREE.Matrix4().makeTranslation(geo.plateFront.x, geo.plateFront.y, 0).multiply(plateRot(Math.PI / 2)),
      })
    })

    // ナンバープレート（全車種まとめて1つ）
    const plateGeo = new THREE.PlaneGeometry(0.4, 0.2)
    this.plateIndex = new THREE.InstancedBufferAttribute(new Float32Array(PLATE_CAPACITY), 1)
    this.plateIndex.setUsage(THREE.DynamicDrawUsage)
    plateGeo.setAttribute('aPlate', this.plateIndex)
    this.plates = new THREE.InstancedMesh(plateGeo, createAtlasPlateMaterial(), PLATE_CAPACITY)
    this.plates.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.plates.frustumCulled = false
    this.plates.count = 0
    this.plates.visible = false
    this.root.add(this.plates)
  }

  /** 高画質（ガラスの透過・ナンバー）にするか */
  setHighDetail(on: boolean): void {
    this.highDetail = on
    setGlassTransparent(this.glassMat, on)
    this.plates.visible = on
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
    let plates = 0
    const snap = this.snap
    if (!snap) {
      this.finish(0)
      return
    }
    const ahead = Math.min(now - this.snapTime, 0.35)
    const edges = this.net.edges
    const r2 = radius * radius
    const plate2 = PLATE_DISTANCE * PLATE_DISTANCE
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
      const d2 = dx * dx + dz * dz
      if (d2 > r2) continue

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
      tm.glass.setMatrixAt(k, this.m)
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

      // 近くの車にだけナンバーを付ける（前後2枚）
      if (this.highDetail && d2 < plate2 && plates + 2 <= PLATE_CAPACITY) {
        const idx = plateIndexFor(snap.id[i], vt.name === 'kei')
        for (const local of [tm.rearPlate, tm.frontPlate]) {
          this.pm.multiplyMatrices(this.m, local)
          this.plates.setMatrixAt(plates, this.pm)
          this.plateIndex.setX(plates, idx)
          plates++
        }
      }

      if (d2 < 40 * 40 && Math.abs(smp.y - py) < 4) {
        let o = this.obstaclePool[this.obstacles.length]
        if (!o) this.obstaclePool.push((o = { x: 0, y: 0, z: 0, dx: 1, dz: 0, len: 4, width: 1.8 }))
        o.x = smp.x; o.y = smp.y; o.z = smp.z
        o.dx = smp.dx; o.dz = smp.dz
        o.len = vt.length; o.width = vt.width
        this.obstacles.push(o)
      }
    }
    this.visibleCount = used
    this.finish(plates)
  }

  private finish(plates: number): void {
    for (const m of this.meshes) {
      m.body.count = m.glass.count = m.lights.count = m.count
      m.body.instanceMatrix.needsUpdate = true
      m.glass.instanceMatrix.needsUpdate = true
      m.lights.instanceMatrix.needsUpdate = true
      if (m.body.instanceColor) m.body.instanceColor.needsUpdate = true
      if (m.lights.instanceColor) m.lights.instanceColor.needsUpdate = true
    }
    this.plates.count = plates
    this.plates.instanceMatrix.needsUpdate = true
    this.plateIndex.needsUpdate = true
  }
}
