/**
 * 一般道の信号機。MOB と同じ信号のタイミング（signalState）で色が変わる。
 *
 * 信号のある交差点に入るエッジごとに、停止線の上（進む向きの左側の車線の上）に横型の信号を1つ置く。
 * 日本の横型の信号は、運転席から見て左から 青・黄・赤。
 */
import * as THREE from 'three'
import { RoadNetwork, signalState, type Edge } from '@shutoko/shared'

const HEIGHT = 5.6

export class Signals {
  readonly root = new THREE.Group()
  private housing: THREE.InstancedMesh
  private lamps: THREE.InstancedMesh
  private edges: Edge[]
  /** 各信号の位置と向き（灯火の位置を計算するため） */
  private base: { x: number; y: number; z: number; rx: number; rz: number; yaw: number }[] = []
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private s = new THREE.Vector3(0.1, 0.36, 0.36)
  private last = -1
  private colors = [new THREE.Color(0.1, 2.4, 1.5), new THREE.Color(2.8, 1.7, 0.1), new THREE.Color(3.0, 0.15, 0.1)]

  constructor(net: RoadNetwork) {
    this.edges = net.groundEdges.filter((e) => e.signal >= 0 && e.length > 8)
    const n = this.edges.length
    const box = new THREE.BoxGeometry(1, 1, 1)
    this.housing = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.7 }), Math.max(1, n * 2))
    this.lamps = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), Math.max(1, n))
    const sample = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    let k = 0
    for (const e of this.edges) {
      // 停止線の少し先、進む向きの一番左の車線の上
      net.sample(e, Math.max(0, e.length - 3), RoadNetwork.laneOffset(e, 0), sample)
      const yaw = Math.atan2(-sample.dz, sample.dx)
      const rx = -sample.dz, rz = sample.dx
      this.base.push({ x: sample.x, y: sample.y, z: sample.z, rx, rz, yaw })
      // 灯器（横長の箱）と、道路の端から伸びる腕
      this.put(this.housing, k++, sample.x, sample.y + HEIGHT, sample.z, yaw, 0.35, 0.45, 1.3)
      const armLen = Math.abs(RoadNetwork.laneOffset(e, 0)) + e.width / 2
      const ax = sample.x - rx * (armLen / 2 - 0.6), az = sample.z - rz * (armLen / 2 - 0.6)
      this.put(this.housing, k++, ax, sample.y + HEIGHT + 0.35, az, yaw, 0.12, 0.12, armLen)
      this.lamps.setColorAt(this.base.length - 1, this.colors[0])
    }
    this.housing.count = k
    this.lamps.count = n
    for (const im of [this.housing, this.lamps]) {
      im.instanceMatrix.needsUpdate = true
      im.computeBoundingSphere()
    }
    this.root.add(this.housing, this.lamps)
  }

  private put(im: THREE.InstancedMesh, i: number, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number) {
    this.e.set(0, yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e)
    this.p.set(x, y, z)
    this.m.compose(this.p, this.q, new THREE.Vector3(sx, sy, sz))
    im.setMatrixAt(i, this.m)
  }

  /** 信号の色を、シミュレーションの時刻に合わせる（0.25秒に1回で十分） */
  update(simTime: number): void {
    if (Math.abs(simTime - this.last) < 0.25) return
    this.last = simTime
    for (let i = 0; i < this.edges.length; i++) {
      const st = signalState(this.edges[i], simTime)
      const b = this.base[i]
      // 運転席から見て左から 青・黄・赤（左 = 右方向の逆）
      const off = (st - 1) * 0.42
      this.e.set(0, b.yaw, 0, 'YXZ')
      this.q.setFromEuler(this.e)
      this.p.set(b.x + b.rx * off, b.y + HEIGHT, b.z + b.rz * off)
      // 灯器の手前（来る車の方）に少し出す
      const fx = b.rz, fz = -b.rx // 進む向き
      this.p.x -= fx * 0.2
      this.p.z -= fz * 0.2
      this.m.compose(this.p, this.q, this.s)
      this.lamps.setMatrixAt(i, this.m)
      this.lamps.setColorAt(i, this.colors[st])
    }
    this.lamps.instanceMatrix.needsUpdate = true
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true
  }
}
