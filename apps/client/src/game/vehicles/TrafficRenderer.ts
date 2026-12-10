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
import { RoadNetwork, VEHICLE_TYPES, createSample, mobCarOptions, type Edge, type TrafficSnapshot } from '@shutoko/shared'
import {
  buildCar,
  createBodyMaterial,
  createGlassMaterial,
  createLightsMaterial,
  createSimpleWheelMaterial,
  createWheelMaterial,
  wheelCenterY,
  FOG_COLORS,
  HEAD_COLORS,
  leanAngle,
  paintFor,
  SMOKE_TINT,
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
  wheels: THREE.InstancedMesh
  glass: THREE.InstancedMesh
  /** 後ろのガラス（スモークの車は暗く） */
  rearGlass: THREE.InstancedMesh
  lights: THREE.InstancedMesh
  /** ヘッドライト（車ごとの色） */
  heads: THREE.InstancedMesh
  /** フォグランプ（付いている車だけ） */
  fog: THREE.InstancedMesh
  count: number
  fogCount: number
  /** ナンバーの位置（車の座標から見た位置） */
  rearPlate: THREE.Matrix4
  frontPlate: THREE.Matrix4 | null
}

/** 押した MOB の見た目のずれ（TrafficRenderer.pushes） */
interface PushOffset {
  ds: number
  edge: number
  s0: number
  t0: number
  snap: TrafficSnapshot
  until: number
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
  private rearGlassMat: THREE.MeshStandardMaterial
  private plates: THREE.InstancedMesh
  private plateIndex: THREE.InstancedBufferAttribute
  private highDetail = false
  private snap: TrafficSnapshot | null = null
  private snapTime = 0
  private sample = createSample()
  /** バイクの傾きを求めるための、少し先の位置 */
  private sample2 = createSample()
  private m = new THREE.Matrix4()
  private wm = new THREE.Matrix4()
  private tm2 = new THREE.Matrix4()
  private rm = new THREE.Matrix4()
  private pm = new THREE.Matrix4()
  /** MOB ごとのタイヤの回転角（車の番号 → 角度） */
  private wheelAngles = new Map<number, number>()
  private wheelsEnabled = true
  private wheelMat: THREE.Material
  private lastUpdate = 0
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private one = new THREE.Vector3(1, 1, 1)
  private brakeOn = new THREE.Color(1.7, 1.7, 1.7)
  private brakeOff = new THREE.Color(1, 1, 1)
  private tailOff = new THREE.Color(0.1, 0.1, 0.1)
  private lightsOn = true
  private white = new THREE.Color(1, 1, 1)
  private wheelSteel = new THREE.Color(0.42, 0.42, 0.42)
  private wheelBlack = new THREE.Color(0.32, 0.32, 0.32)
  private obstaclePool: Obstacle[] = []
  /**
   * プレイヤーが押した MOB の、サーバーに届いて反映されるまでの見た目のずれ（車の番号 → 進む向きに ds m）。
   * 押した後に届いた交通データで、その車が予想より ds の半分以上前に出ていたら（＝サーバーが押した）消す
   */
  private pushes = new Map<number, PushOffset>()

  constructor(private net: RoadNetwork) {
    const bodyMat = createBodyMaterial()
    const wheelMat = createWheelMaterial({ wheelAspect: 55, wheelMaterial: 'aluminum', wheelColor: 'silver' })
    this.wheelMat = wheelMat
    this.lightsMat = createLightsMaterial()
    this.glassMat = createGlassMaterial(false)
    this.rearGlassMat = createGlassMaterial(false)
    const plateRot = (y: number) => new THREE.Matrix4().makeRotationY(y)
    VEHICLE_TYPES.forEach((_, i) => {
      const geo = buildCar(i)
      const body = new THREE.InstancedMesh(geo.body, bodyMat, CAPACITY)
      const wheels = new THREE.InstancedMesh(geo.wheel, wheelMat, CAPACITY * geo.wheelCenters.length)
      const glass = new THREE.InstancedMesh(geo.glass, this.glassMat, CAPACITY)
      const lights = new THREE.InstancedMesh(geo.lights, this.lightsMat, CAPACITY)
      const rearGlass = new THREE.InstancedMesh(geo.rearGlass, this.rearGlassMat, CAPACITY)
      const heads = new THREE.InstancedMesh(geo.heads, this.lightsMat, CAPACITY)
      const fog = new THREE.InstancedMesh(geo.fog, this.lightsMat, CAPACITY)
      for (const m of [body, wheels, glass, lights, rearGlass, heads, fog]) {
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        // 車は画面全体に散らばるので、まとめての視錐台カリングはしない
        m.frustumCulled = false
      }
      body.setColorAt(0, new THREE.Color())
      wheels.setColorAt(0, new THREE.Color())
      lights.setColorAt(0, new THREE.Color())
      rearGlass.setColorAt(0, new THREE.Color())
      heads.setColorAt(0, new THREE.Color())
      fog.setColorAt(0, new THREE.Color())
      body.count = wheels.count = glass.count = lights.count = rearGlass.count = heads.count = fog.count = 0
      body.castShadow = true
      glass.renderOrder = 2
      rearGlass.renderOrder = 2
      this.root.add(body, wheels, glass, rearGlass, lights, heads, fog)
      this.meshes.push({
        geo,
        body,
        wheels,
        glass,
        rearGlass,
        lights,
        heads,
        fog,
        count: 0,
        fogCount: 0,
        rearPlate: new THREE.Matrix4()
          .makeTranslation(geo.plateRear.x, geo.plateRear.y, 0)
          .multiply(plateRot(-Math.PI / 2))
          .multiply(new THREE.Matrix4().makeScale(geo.plateScale, geo.plateScale, 1)),
        frontPlate: geo.plateFront
          ? new THREE.Matrix4().makeTranslation(geo.plateFront.x, geo.plateFront.y, 0).multiply(plateRot(Math.PI / 2))
          : null,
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
    setGlassTransparent(this.rearGlassMat, on)
    this.plates.visible = on
  }

  /** 低画質ではホイールの描画とタイヤの回転を省略する */
  setWheelsEnabled(on: boolean): void {
    this.wheelsEnabled = on
    for (const m of this.meshes) m.wheels.material = on ? this.wheelMat : createSimpleWheelMaterial()
  }

  /** 夜はライトを明るく、昼は控えめに */
  setNight(night: number): void {
    this.lightsMat.color.setScalar(0.45 + 0.55 * night)
    // 昼間はヘッドライトとフォグランプを消して走る（テールランプはそのまま）
    const on = night > 0.3
    this.lightsOn = on
    for (const m of this.meshes) {
      m.heads.visible = on
      m.fog.visible = on
    }
  }

  /** シミュレーションの今の時刻（信号の色を合わせるため） */
  simTime(now: number): number {
    return this.snap ? this.snap.time + Math.min(now - this.snapTime, 1) : now
  }

  /** プレイヤーが MOB を押した（サーバーに届くまで、見た目だけ先に動かす） */
  pushLocal(id: number, ds: number, now: number): void {
    const snap = this.snap
    if (!snap || Math.abs(ds) < 1e-4) return
    const old = this.pushes.get(id)
    if (old && old.snap === snap) {
      old.ds += ds
      old.until = now + 1.2
      return
    }
    for (let i = 0; i < snap.count; i++) {
      if (snap.id[i] !== id) continue
      this.pushes.set(id, { ds: (old?.ds ?? 0) + ds, edge: snap.edge[i], s0: snap.s[i], t0: snap.time, snap, until: now + 1.2 })
      return
    }
  }

  /**
   * 指定のエッジ・車線の、s0〜s1（エッジ始点からの距離。マイナスは手前のエッジ）にいる MOB のうち、s1 にいちばん近い車。
   * 自分の車の後ろで待っている車（クラクション）や、前に車がいるかを調べるのに使う
   */
  findInLane(edge: Edge, lane: number, s0: number, s1: number): { id: number; x: number; y: number; z: number; v: number } | null {
    const snap = this.snap
    if (!snap) return null
    let best = -1
    let bestS = -Infinity
    const prev = s0 < 0 ? edge.prev : []
    for (let i = 0; i < snap.count; i++) {
      if (Math.abs(snap.lanePos[i] - lane) > 0.6) continue
      let s: number
      if (snap.edge[i] === edge.id) s = snap.s[i]
      else if (prev.length && prev.includes(snap.edge[i])) s = snap.s[i] - this.net.allEdges[snap.edge[i]].length
      else continue
      if (s < s0 || s > s1 || s <= bestS) continue
      best = i
      bestS = s
    }
    if (best < 0) return null
    const e = this.net.allEdges[snap.edge[best]]
    const smp = this.net.sample(e, snap.s[best], RoadNetwork.laneOffset(e, Math.min(snap.lanePos[best], e.simLanes - 1)), this.sample)
    return { id: snap.id[best], x: smp.x, y: smp.y, z: smp.z, v: snap.v[best] }
  }

  setSnapshot(snap: TrafficSnapshot, now: number): void {
    this.snap = snap
    this.snapTime = now
  }

  update(now: number, px: number, py: number, pz: number, radius: number): void {
    const dt = Math.min(Math.max(now - this.lastUpdate, 0), 0.1)
    this.lastUpdate = now
    if (this.wheelAngles.size > 20000) this.wheelAngles.clear()
    for (const m of this.meshes) m.count = m.fogCount = 0
    this.obstacles.length = 0
    let plates = 0
    const snap = this.snap
    if (!snap) {
      this.finish(0)
      return
    }
    const ahead = Math.min(now - this.snapTime, 0.35)
    const edges = this.net.allEdges
    const r2 = radius * radius
    const plate2 = PLATE_DISTANCE * PLATE_DISTANCE
    let used = 0
    for (let i = 0; i < snap.count; i++) {
      let edge = edges[snap.edge[i]]
      if (!edge) continue
      let s = snap.s[i] + snap.v[i] * ahead
      const pushed: PushOffset | undefined = this.pushes.size ? this.pushes.get(snap.id[i]) : undefined
      if (pushed) {
        if (snap !== pushed.snap) {
          // 新しい交通データ: サーバーが押した分が入っていれば、見た目のずれは要らない
          const expect = pushed.s0 + snap.v[i] * (snap.time - pushed.t0)
          const moved = (snap.s[i] - expect) * Math.sign(pushed.ds)
          if (snap.edge[i] !== pushed.edge || moved > Math.abs(pushed.ds) * 0.5 || now > pushed.until) {
            this.pushes.delete(snap.id[i])
          } else s += pushed.ds
        } else s += pushed.ds
      }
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
      const lanePos = Math.min(snap.lanePos[i], edge.simLanes - 1)
      const smp = this.net.sample(edge, s, RoadNetwork.laneOffset(edge, lanePos), this.sample)
      const dx = smp.x - px, dz = smp.z - pz
      const d2 = dx * dx + dz * dz
      if (d2 > r2) continue

      const type = snap.type[i]
      const tm = this.meshes[type]
      if (!tm || tm.count >= CAPACITY) continue
      const yaw = Math.atan2(-smp.dz, smp.dx)
      const vt = VEHICLE_TYPES[type]
      let lean = 0
      if (tm.geo.leans && snap.v[i] > 2) lean = this.leanOf(edge, s, lanePos, smp.dx, smp.dz, snap.v[i])
      this.e.set(lean, yaw, Math.atan(smp.grade), 'YXZ')
      this.q.setFromEuler(this.e)
      this.p.set(smp.x, smp.y + 0.03, smp.z)
      this.m.compose(this.p, this.q, this.one)
      const k = tm.count++
      tm.body.setMatrixAt(k, this.m)
      tm.glass.setMatrixAt(k, this.m)
      tm.lights.setMatrixAt(k, this.m)
      const paint = vt.name === 'truck' ? TRUCK_PAINT[snap.id[i] % TRUCK_PAINT.length] : paintFor(snap.id[i])
      tm.body.setColorAt(k, paint)
      tm.lights.setColorAt(k, snap.braking[i] ? this.brakeOn : this.lightsOn ? this.brakeOff : this.tailOff)
      // 装備（車の番号から決まる）
      const opts = mobCarOptions(snap.id[i], vt.name)
      // タイヤを転がす（1輪ずつ、車の行列 × 中心位置 × 回転）
      if (this.wheelsEnabled) {
        const angle = (this.wheelAngles.get(snap.id[i]) ?? 0) - (snap.v[i] * dt) / tm.geo.wheelRadius
        this.wheelAngles.set(snap.id[i], angle)
        this.rm.makeRotationZ(angle)
      } else {
        this.rm.identity()
      }
      // ホイールは素材・色で明るさだけ変える（MOB は共通テクスチャ）
      const wheelTint =
        opts.wheelMaterial === 'steel' ? this.wheelSteel : opts.wheelColor === 'black' ? this.wheelBlack : this.white
      tm.geo.wheelCenters.forEach((c, wi) => {
        const idx = k * tm.geo.wheelCenters.length + wi
        this.tm2.makeTranslation(c.x, wheelCenterY(tm.geo), c.z)
        this.wm.multiplyMatrices(this.m, this.tm2).multiply(this.rm)
        tm.wheels.setMatrixAt(idx, this.wm)
        tm.wheels.setColorAt(idx, wheelTint)
      })
      tm.rearGlass.setMatrixAt(k, this.m)
      tm.rearGlass.setColorAt(k, opts.smoke ? SMOKE_TINT : this.white)
      tm.heads.setMatrixAt(k, this.m)
      tm.heads.setColorAt(k, HEAD_COLORS[opts.head])
      if (opts.fog !== 'off') {
        const f = tm.fogCount++
        tm.fog.setMatrixAt(f, this.m)
        tm.fog.setColorAt(f, FOG_COLORS[opts.fog])
      }
      if (used < this.positions.length / 2) {
        this.positions[used * 2] = smp.x
        this.positions[used * 2 + 1] = smp.z
      }
      used++

      // 近くの車にだけナンバーを付ける（前後2枚）
      if (this.highDetail && d2 < plate2 && plates + 2 <= PLATE_CAPACITY) {
        const idx = plateIndexFor(snap.id[i], vt.name)
        for (const local of tm.frontPlate ? [tm.rearPlate, tm.frontPlate] : [tm.rearPlate]) {
          this.pm.multiplyMatrices(this.m, local)
          this.plates.setMatrixAt(plates, this.pm)
          this.plateIndex.setX(plates, idx)
          plates++
        }
      }

      if (d2 < 40 * 40 && Math.abs(smp.y - py) < 4) {
        let o = this.obstaclePool[this.obstacles.length]
        if (!o) this.obstaclePool.push((o = { x: 0, y: 0, z: 0, dx: 1, dz: 0, len: 4, width: 1.8, id: 0, type: 0, v: 0 }))
        o.x = smp.x; o.y = smp.y; o.z = smp.z
        o.dx = smp.dx; o.dz = smp.dz
        o.len = vt.length; o.width = vt.width
        o.id = snap.id[i]; o.type = type; o.v = snap.v[i]
        this.obstacles.push(o)
      }
    }
    this.visibleCount = used
    this.finish(plates)
  }

  /**
   * バイクの傾き。少し先（4m）の道路の向きとの差から「どれだけ曲がっているか」を求める。
   */
  private leanOf(edge: Edge, s: number, lanePos: number, dx: number, dz: number, v: number): number {
    const step = 4
    const ahead = s + step <= edge.length
    const s2 = ahead ? s + step : Math.max(0, s - step)
    if (Math.abs(s2 - s) < 0.5) return 0
    const b = this.net.sample(edge, s2, RoadNetwork.laneOffset(edge, lanePos), this.sample2)
    // 進行方向の右 = (-dz, dx)。向きの変化を右向きの成分で見る
    const sign = ahead ? 1 : -1
    const turnRight = (((b.dx - dx) * -dz + (b.dz - dz) * dx) * sign) / step // 右に曲がる曲率（1/m）
    return leanAngle(v, turnRight * v)
  }

  private finish(plates: number): void {
    for (const m of this.meshes) {
      m.body.count = m.glass.count = m.lights.count = m.rearGlass.count = m.heads.count = m.count
      m.wheels.count = m.count * m.geo.wheelCenters.length
      m.fog.count = m.fogCount
      for (const im of [m.body, m.wheels, m.glass, m.lights, m.rearGlass, m.heads, m.fog]) {
        im.instanceMatrix.needsUpdate = true
        if (im.instanceColor) im.instanceColor.needsUpdate = true
      }
    }
    this.plates.count = plates
    this.plates.instanceMatrix.needsUpdate = true
    this.plateIndex.needsUpdate = true
  }
}
