/**
 * 料金所の専用の見た目（キャノピー屋根・ブース・ETCバー・レーン表示・名前看板）。
 * 車が通る車線部分は空洞にする。
 *
 * 見た目は実物の写真に寄せ、灰色の大きなキャノピーの前面帯にレーン表示を
 * 埋め込み、その下に緑の信号灯を付ける。レーン表示の割り当ては、1車線は
 * 「ETC/一般」（左紫・右緑）、2車線以上は一番左が「一般」（緑地に白字）、
 * 他は「ETC専用」（紫地に白字）。ETCレーンの路面は青く塗り、ブース島は
 * 白地に緑の帯＋黄黒縞のポール、バーは赤白縞にする。
 *
 * 背景: 高速道路入口では PLATEAU が料金所キャノピーを建物として拾っており、
 * 車線の真上に建物が被って見えていた。場所と向きは OSM の
 * barrier=toll_booth を道路ネットワークと照合して決めた表
 * （tollBoothsData.ts、tools/osm/extract_toll.py が生成）を使い、
 * 被っている建物は buildingGeometry.ts が料金所ゾーン判定で描かない。
 *
 * 描画は部品ごとの InstancedMesh（全77箇所で描画命令は約10）。
 * 名前看板だけは箇所ごとに文字が違うため、1枚のテクスチャアトラスへ描いて
 * 板を1メッシュにまとめる（BusStops.ts と同じ方式）。
 * 合計でも数千三角形しかないため距離カリングはせず常時表示する
 * （低画質でも負荷は無視できる）。
 *
 * ETCバーは普段は閉じていて、車が近づくと開き、通過後に閉じる。
 * 開く判定は到着までの時間で決める（下の tollGateTriggerDistance）。
 * 時速200kmでも到着の約1.15秒前・約64m手前で開き始め、開き切るまで
 * 約0.65秒なので間に合う。ジャンプやスポーンでバーの直前に現れた場合だけ、
 * 到着に間に合うよう開く速さを自動で上げる（バーに当たり判定はないため、
 * 間に合わなくても車は止まらず、見た目が一瞬重なるだけ）。
 * 判定する車は自車・他プレイヤー・近くのMOB（Game が渡す）で、
 * 視点から遠い料金所のバーは閉じたままにして計算しない。
 *
 * 高さ y はデータに入っていない（地形の足し方で変わるため）。
 * 生成時に道路ネットワークの motorway エッジ最近傍から取る。
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { TOLL_BOOTHS, type TollBoothSpot } from './tollBoothsData.ts'

/** キャノピーの奥行き（m） */
const DEPTH = 15
/** 屋根の下面の高さ（路面から、m）。大型車が通れる高さ */
const ROOF_Y = 5.35
/** 看板アトラスの1コマ */
const CELL_W = 512
const CELL_H = 64
const ATLAS_COLS = 8
/** バーの位置（ローカルZ。進入側が正）・長さ・支点の高さ */
const BAR_Z = 3.4
const BAR_LEN = 3.42
const BAR_PIVOT_Y = 1.11
/** バーが開き切った角度（rad。水平から。ほぼ直立で屋根下面5.35mに当たらない） */
export const TOLL_GATE_OPEN_ANGLE = 1.4
/** 通常の開き時間・閉じ時間（秒） */
const GATE_OPEN_SEC = 0.65
const GATE_CLOSE_SEC = 1.4
/** 車が離れてから閉じ始めるまでの保持（秒。車列の間隔でパタパタしないため） */
const GATE_HOLD_SEC = 0.5
/** この距離より視点から遠い料金所は開閉を計算しない（m） */
const GATE_ACTIVE_RADIUS = 260

/** バーの開閉判定に使う車（位置と速度。Game が自車・他プレイヤー・MOBを渡す） */
export interface TollVehicle {
  x: number
  y: number
  z: number
  vx: number
  vz: number
  /** 車体の半分の長さ（m）。車の先端までの距離で判定するため */
  halfLen: number
}

/**
 * バーが開き始める、車の先端からバーまでの距離（m）。
 * 速い車ほど遠くで開き始める。到着まで約1.15秒を確保し、
 * 開き切る約0.65秒より余裕を持たせる。遅い車・停車中は15m手前から。
 * 時速10km→15m、60km→約19m、100km→約32m、200km→約64m。
 */
export function tollGateTriggerDistance(speedMps: number): number {
  return Math.min(80, Math.max(15, Math.abs(speedMps) * 1.15))
}

export interface TollGateState {
  /** 現在の角度（0=閉、TOLL_GATE_OPEN_ANGLE=開） */
  angle: number
  /** 閉じ始めるまでの残り保持時間（秒） */
  hold: number
}

/**
 * バー1本分の開閉を1ステップ進める（描画から切り離した純粋な計算）。
 * demand は一番近い接近車両で、dist は車の先端からバーまでの距離（m。
 * バーの下・通過直後は負）、speed はバーへ近づく速さ（m/s）。
 * 接近車両がいなければ null。角度が変わったら true。
 */
export function stepTollGate(
  state: TollGateState,
  dt: number,
  demand: { dist: number; speed: number } | null,
): boolean {
  const before = state.angle
  const wantsOpen = demand !== null && demand.dist <= tollGateTriggerDistance(demand.speed)
  if (wantsOpen) state.hold = GATE_HOLD_SEC
  else if (state.hold > 0) state.hold = Math.max(0, state.hold - dt)

  if (wantsOpen || state.hold > 0) {
    // 開く。通常は約0.65秒。ジャンプ等でバーの直前に現れて到着が迫っている
    // ときだけ、到着の8割の時間で開き切るよう速さを上げる（上限つき）
    let rate = TOLL_GATE_OPEN_ANGLE / GATE_OPEN_SEC
    if (demand && demand.dist > 0 && demand.speed > 0.5) {
      const timeToBar = demand.dist / demand.speed
      const needed = (TOLL_GATE_OPEN_ANGLE - state.angle) / Math.max(timeToBar * 0.8, 0.04)
      rate = Math.min(14, Math.max(rate, needed))
    }
    state.angle = Math.min(TOLL_GATE_OPEN_ANGLE, state.angle + rate * dt)
  } else if (state.angle > 0) {
    state.angle = Math.max(0, state.angle - (TOLL_GATE_OPEN_ANGLE / GATE_CLOSE_SEC) * dt)
  }
  return state.angle !== before
}

interface Placed extends TollBoothSpot {
  y: number
  /** ローカル座標系（前方 -Z、右 +X）への回転 */
  yaw: number
  /** ブース島の横位置（ローカルX、右が正） */
  islands: number[]
  /** 車線中心の横位置（レーン表示用。左から順） */
  laneCenters: number[]
}

/** バー1本（ブース島ごと）。開閉状態と、赤白セグメントのインスタンス番号を持つ */
interface Gate {
  spot: Placed
  /** 支点のローカルX（ブース島の左寄り） */
  pivotX: number
  state: TollGateState
}

export class TollBooths {
  readonly group = new THREE.Group()
  private gates: Gate[] = []
  private barRedMesh: THREE.InstancedMesh | null = null
  private barWhiteMesh: THREE.InstancedMesh | null = null
  private tmpM = new THREE.Matrix4()
  private tmpLocal = new THREE.Matrix4()
  private tmpQ = new THREE.Quaternion()
  private tmpE = new THREE.Euler()
  private tmpP = new THREE.Vector3()
  private tmpS = new THREE.Vector3()
  private tmpOut = new THREE.Matrix4()
  private tmpP2 = new THREE.Vector3()
  private tmpQ2 = new THREE.Quaternion()
  private tmpE2 = new THREE.Euler()
  private tmpS2 = new THREE.Vector3()

  constructor(net: RoadNetwork) {
    const placed = TOLL_BOOTHS.map((spot) => this.place(net, spot)).filter(
      (p): p is Placed => p !== null,
    )
    if (!placed.length) return

    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()

    // 部品ごとに「箇所ローカル変換のリスト」を集めて InstancedMesh にする。
    // ローカル座標: 原点は路面中心、前方 -Z、右 +X、上 +Y。
    type Part = { geo: THREE.BufferGeometry; mat: THREE.Material; mats: THREE.Matrix4[] }
    const parts: Part[] = []
    const part = (geo: THREE.BufferGeometry, mat: THREE.Material): Part => {
      const p: Part = { geo, mat, mats: [] }
      parts.push(p)
      return p
    }
    const box = new THREE.BoxGeometry(1, 1, 1)
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xa7aeb3, roughness: 0.7 })
    const bandMat = new THREE.MeshStandardMaterial({ color: 0x929ba1, roughness: 0.65 })
    const greenMat = new THREE.MeshStandardMaterial({ color: 0x007a4d, roughness: 0.6 })
    const ceilMat = new THREE.MeshStandardMaterial({
      color: 0xf2f4ee,
      roughness: 0.8,
      emissive: 0xfff6e0,
      emissiveIntensity: 0.45,
    })
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x9aa4ae, roughness: 0.5, metalness: 0.55 })
    const islandMat = new THREE.MeshStandardMaterial({ color: 0xf0f2ee, roughness: 0.85 })
    const boothMat = new THREE.MeshStandardMaterial({ color: 0xe8ece8, roughness: 0.6 })
    const windowMat = new THREE.MeshStandardMaterial({ color: 0x1c2733, roughness: 0.25, metalness: 0.4 })
    const barRedMat = new THREE.MeshStandardMaterial({ color: 0xd23b2e, roughness: 0.55 })
    const barWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf5f5f2, roughness: 0.55 })
    const poleYellowMat = new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.7 })
    const poleBlackMat = new THREE.MeshStandardMaterial({ color: 0x1a1d20, roughness: 0.7 })
    const blueLaneMat = new THREE.MeshStandardMaterial({
      color: 0x1d6fd1,
      roughness: 0.9,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
    const lampHousingMat = new THREE.MeshStandardMaterial({ color: 0x14181d, roughness: 0.6 })
    const lampMat = new THREE.MeshStandardMaterial({
      color: 0x1fae4e,
      emissive: 0x2ee66b,
      emissiveIntensity: 1.4,
      roughness: 0.4,
    })

    const roof = part(box, roofMat)
    const band = part(box, bandMat)
    const ceil = part(box, ceilMat)
    const pillar = part(new THREE.CylinderGeometry(0.18, 0.18, 1, 10), pillarMat)
    const island = part(box, islandMat)
    const booth = part(box, boothMat)
    const boothWin = part(box, windowMat)
    const boothRoof = part(box, greenMat)
    const islandStripe = part(box, greenMat)
    const gateCabinet = part(box, greenMat)
    const poleYellow = part(new THREE.CylinderGeometry(0.11, 0.11, 1, 10), poleYellowMat)
    const poleBlack = part(new THREE.CylinderGeometry(0.11, 0.11, 1, 10), poleBlackMat)
    const blueLane = part(box, blueLaneMat)
    const lampHousing = part(box, lampHousingMat)
    const lamp = part(new THREE.SphereGeometry(1, 16, 12), lampMat)

    // ローカル変換を箇所の位置・向きへ載せる
    const put = (
      p: Part,
      spot: Placed,
      lx: number,
      ly: number,
      lz: number,
      sx: number,
      sy: number,
      sz: number,
      tiltZ = 0,
    ) => {
      const local = new THREE.Matrix4().compose(
        new THREE.Vector3(lx, ly, lz),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, tiltZ)),
        new THREE.Vector3(sx, sy, sz),
      )
      const world = new THREE.Matrix4().compose(
        pos.set(spot.x, spot.y, spot.z),
        q.setFromEuler(e.set(0, spot.yaw, 0)),
        scl.set(1, 1, 1),
      )
      p.mats.push(world.multiply(local))
    }

    for (const spot of placed) {
      const w = spot.width + 4 // キャノピー幅（路肩の外まで覆う）
      // 屋根・前面帯・天井照明（灰色の大きなキャノピー。前面帯は高さ2mで、
      // 上段に名前看板、下段にレーン表示を埋め込む）
      put(roof, spot, 0, ROOF_Y + 0.7, 0, w, 0.5, DEPTH)
      put(band, spot, 0, ROOF_Y - 0.05, DEPTH / 2 - 0.15, w, 2.0, 0.3)
      put(band, spot, 0, ROOF_Y - 0.05, -DEPTH / 2 + 0.15, w, 2.0, 0.3)
      put(ceil, spot, 0, ROOF_Y - 0.03, 0, w - 0.6, 0.08, DEPTH - 1)
      // 柱（四隅。勾配で浮かないよう路面下まで伸ばす）
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          put(pillar, spot, (sx * (w / 2 - 0.5)), 2.65, sz * (DEPTH / 2 - 1.6), 1, 6.3, 1)
        }
      }
      // ブース島・ブース・バー（車線部分は空洞のまま）
      // ETCレーン（1車線のETC/一般含む）の路面を青く塗る。進入側へ長めに伸ばす
      spot.laneCenters.forEach((cx, i) => {
        const lanes = spot.laneCenters.length
        if (lanes > 1 && i === 0) return // 一般レーンは塗らない
        const laneW = spot.width / lanes
        const bw = lanes === 1 ? Math.min(3.2, spot.width - 1.8) : laneW - 0.9
        put(blueLane, spot, lanes === 1 ? cx - 0.55 : cx, 0.025, 3, bw, 0.05, 24)
        // レーン表示の下の信号灯（緑の丸。表裏とも）
        for (const side of [1, -1]) {
          put(lampHousing, spot, cx, ROOF_Y - 1.33, side * (DEPTH / 2 + 0.06), 0.44, 0.44, 0.12)
          put(lamp, spot, cx, ROOF_Y - 1.33, side * (DEPTH / 2 + 0.13), 0.17, 0.17, 0.06)
        }
      })
      // 一般レーンにも信号灯を付ける
      if (spot.laneCenters.length > 1) {
        const cx = spot.laneCenters[0]
        for (const side of [1, -1]) {
          put(lampHousing, spot, cx, ROOF_Y - 1.33, side * (DEPTH / 2 + 0.06), 0.44, 0.44, 0.12)
          put(lamp, spot, cx, ROOF_Y - 1.33, side * (DEPTH / 2 + 0.13), 0.17, 0.17, 0.06)
        }
      }
      for (const ix of spot.islands) {
        put(island, spot, ix, 0.13, 0, 1.8, 0.26, 12)
        put(islandStripe, spot, ix, 0.17, 0, 1.86, 0.12, 12.02)
        // ブース島の両端の黄黒縞ポール
        for (const pz of [-5.4, 5.4]) {
          for (let k = 0; k < 5; k++) {
            put(k % 2 ? poleBlack : poleYellow, spot, ix, 0.26 + 0.105 + k * 0.21, pz, 1, 0.21, 1)
          }
        }
        put(booth, spot, ix, 0.26 + 1.25, 0.6, 1.5, 2.5, 4.2)
        put(boothWin, spot, ix, 1.95, 0.6, 1.56, 0.9, 3.6)
        put(boothRoof, spot, ix, 2.85, 0.6, 1.85, 0.16, 4.7)
        // ETCバーの支点の筐体（バー自体は開閉するため動的な別メッシュ。下記）
        put(gateCabinet, spot, ix - 0.28, 0.55, BAR_Z, 0.38, 1.1, 0.38)
        this.gates.push({ spot, pivotX: ix - 0.28, state: { angle: 0, hold: 0 } })
        // ブース島の柱（屋根を支える）
        put(pillar, spot, ix, 2.65, -4.6, 1, 6.3, 1)
        put(pillar, spot, ix, 2.65, 4.6, 1, 6.3, 1)
      }
    }

    for (const p of parts) {
      if (!p.mats.length) continue
      const mesh = new THREE.InstancedMesh(p.geo, p.mat, p.mats.length)
      p.mats.forEach((mat, i) => mesh.setMatrixAt(i, mat))
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      this.group.add(mesh)
    }

    // ETCバー（赤白縞6分割。開閉するため動的な InstancedMesh。
    // バーごとに赤3・白3のインスタンスを持ち、角度が変わったバーだけ書き換える）
    if (this.gates.length) {
      this.barRedMesh = new THREE.InstancedMesh(box, barRedMat, this.gates.length * 3)
      this.barWhiteMesh = new THREE.InstancedMesh(box, barWhiteMat, this.gates.length * 3)
      for (const mesh of [this.barRedMesh, this.barWhiteMesh]) {
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        mesh.frustumCulled = false
        this.group.add(mesh)
      }
      this.gates.forEach((gate, i) => this.writeGate(gate, i))
      this.barRedMesh.instanceMatrix.needsUpdate = true
      this.barWhiteMesh.instanceMatrix.needsUpdate = true
    }

    this.group.add(this.buildSigns(placed))
    this.group.add(this.buildLaneSigns(placed))
  }

  /** バー1本分のセグメント行列を現在の角度で書き込む */
  private writeGate(gate: Gate, gateIndex: number): void {
    if (!this.barRedMesh || !this.barWhiteMesh) return
    const { spot } = gate
    const angle = gate.state.angle
    // バーは支点から左へ伸び、開くと先端が上がる
    const dirX = -Math.cos(angle)
    const dirY = Math.sin(angle)
    const world = this.tmpM.compose(
      this.tmpP.set(spot.x, spot.y, spot.z),
      this.tmpQ.setFromEuler(this.tmpE.set(0, spot.yaw, 0)),
      this.tmpS.set(1, 1, 1),
    )
    for (let k = 0; k < 6; k++) {
      const along = (k + 0.5) * (BAR_LEN / 6)
      const local = this.tmpLocal.compose(
        this.tmpP2.set(gate.pivotX + dirX * along, BAR_PIVOT_Y + dirY * along, BAR_Z),
        this.tmpQ2.setFromEuler(this.tmpE2.set(0, 0, -angle)),
        this.tmpS2.set(BAR_LEN / 6, 0.13, 0.13),
      )
      const mesh = k % 2 ? this.barWhiteMesh : this.barRedMesh
      mesh.setMatrixAt(gateIndex * 3 + Math.floor(k / 2), this.tmpOut.multiplyMatrices(world, local))
    }
  }

  /**
   * バーの開閉を進める。focus は視点付近（自車または他プレイヤー視点の相手）で、
   * そこから遠い料金所は計算せず閉じたままにする。vehicles は自車・
   * 他プレイヤー・近くのMOB。バーに当たり判定はない。
   */
  update(dt: number, focusX: number, focusZ: number, vehicles: readonly TollVehicle[]): void {
    if (!this.barRedMesh || !this.barWhiteMesh || dt <= 0) return
    let dirty = false
    this.gates.forEach((gate, gateIndex) => {
      const { spot } = gate
      const far = Math.hypot(spot.x - focusX, spot.z - focusZ) > GATE_ACTIVE_RADIUS
      let demand: { dist: number; speed: number } | null = null
      if (!far) {
        const sin = Math.sin(spot.yaw)
        const cos = Math.cos(spot.yaw)
        for (const v of vehicles) {
          if (Math.abs(v.y - spot.y) > 4) continue // 上下の別道路の車は数えない
          const dx = v.x - spot.x
          const dz = v.z - spot.z
          if (dx * dx + dz * dz > 100 * 100) continue
          // ワールド→箇所ローカル（前方 -Z、右 +X、進入側 +Z）
          const lx = dx * cos - dz * sin
          const lz = dx * sin + dz * cos
          // バーが掛かる車線の横範囲（支点から左へ BAR_LEN）＋少しの余裕
          if (lx < gate.pivotX - BAR_LEN - 0.7 || lx > gate.pivotX + 0.5) continue
          const vlz = v.vx * sin + v.vz * cos
          let dist: number
          let speed: number
          if (Math.abs(lz - BAR_Z) <= 7) {
            // バーの下・通過直後（停車中でも開けたままにする）
            dist = -1
            speed = 0
          } else if (lz > BAR_Z) {
            // 進入側から近づく（通常の向き）。離れていく車は数えない
            if (vlz > 0.5) continue
            dist = lz - BAR_Z - v.halfLen
            speed = Math.max(0, -vlz)
          } else {
            // 退出側から近づく（逆走・後退で戻る場合）も開ける
            if (vlz < -0.5) continue
            dist = BAR_Z - lz - v.halfLen
            speed = Math.max(0, vlz)
          }
          if (!demand || dist < demand.dist) demand = { dist, speed }
        }
      }
      // 遠ざかった料金所は、次に来たとき閉じているよう即座に閉状態へ戻す
      if (far && gate.state.angle !== 0) {
        gate.state.angle = 0
        gate.state.hold = 0
        this.writeGate(gate, gateIndex)
        dirty = true
        return
      }
      if (stepTollGate(gate.state, dt, demand)) {
        this.writeGate(gate, gateIndex)
        dirty = true
      }
    })
    if (dirty) {
      this.barRedMesh.instanceMatrix.needsUpdate = true
      this.barWhiteMesh.instanceMatrix.needsUpdate = true
    }
  }

  /** スポットを路面の高さへ載せ、ブース島と車線中心の横位置を決める */
  private place(net: RoadNetwork, spot: TollBoothSpot): Placed | null {
    const y = motorwayHeightAt(net, spot.x, spot.z)
    if (y === null) return null
    const lanes = Math.max(1, spot.lanes)
    const laneCenters: number[] = []
    for (let i = 0; i < lanes; i++) {
      laneCenters.push(-spot.width / 2 + (spot.width * (i + 0.5)) / lanes)
    }
    const islands: number[] = []
    if (lanes === 1) {
      // 1車線の入口は右端にブース（左をETC/一般レーンとして空ける。実物の入口料金所の形）
      islands.push(spot.width / 2 - 0.95)
    } else {
      for (let i = 1; i < lanes; i++) islands.push(-spot.width / 2 + (spot.width * i) / lanes)
    }
    return {
      ...spot,
      y,
      yaw: Math.atan2(spot.dx, spot.dz) + Math.PI,
      islands,
      laneCenters,
    }
  }

  /** 名前看板（アトラス1枚＋板を1メッシュにまとめる。表裏とも） */
  private buildSigns(placed: Placed[]): THREE.Mesh {
    const rows = Math.ceil(placed.length / ATLAS_COLS)
    const canvas = document.createElement('canvas')
    canvas.width = CELL_W * ATLAS_COLS
    canvas.height = CELL_H * rows
    const ctx = canvas.getContext('2d')!
    placed.forEach((spot, i) => {
      const cx = (i % ATLAS_COLS) * CELL_W
      const cy = Math.floor(i / ATLAS_COLS) * CELL_H
      ctx.fillStyle = '#929ba1'
      ctx.fillRect(cx, cy, CELL_W, CELL_H)
      ctx.fillStyle = '#20303a'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const label = spot.name || '料金所'
      const sub = spot.edgeName && spot.edgeName !== label ? spot.edgeName : ''
      let size = 40
      ctx.font = `bold ${size}px system-ui, sans-serif`
      while (size > 18 && ctx.measureText(label).width > CELL_W - (sub ? 190 : 40)) {
        size -= 2
        ctx.font = `bold ${size}px system-ui, sans-serif`
      }
      const labelW = ctx.measureText(label).width
      ctx.fillText(label, cx + CELL_W / 2, cy + CELL_H / 2)
      if (sub) {
        // 補助表示（路線名・入口名）は切り捨てず、入る大きさまで字を小さくする
        // （「首都高速2号目黒線」が末尾で切れていたため）。置ける幅は
        // 名前の右端から板の右端までで、最小12pxでも入らなければ最後に切り詰める
        const avail = CELL_W - 14 - (CELL_W / 2 + labelW / 2 + 12)
        let subSize = 24
        ctx.font = `${subSize}px system-ui, sans-serif`
        while (subSize > 12 && ctx.measureText(sub).width > avail) {
          subSize -= 1
          ctx.font = `${subSize}px system-ui, sans-serif`
        }
        let text = sub
        while (text.length > 2 && ctx.measureText(text).width > avail) text = text.slice(0, -1)
        ctx.textAlign = 'right'
        ctx.fillText(text, cx + CELL_W - 14, cy + CELL_H / 2)
      }
    })
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4

    const positions: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    placed.forEach((spot, i) => {
      const u0 = (i % ATLAS_COLS) / ATLAS_COLS
      const u1 = u0 + 1 / ATLAS_COLS
      const v1 = 1 - Math.floor(i / ATLAS_COLS) / rows
      const v0 = v1 - 1 / rows
      const w = (spot.width + 4) / 2
      const y0 = ROOF_Y + 0.07
      const y1 = ROOF_Y + 0.87
      const sin = Math.sin(spot.yaw)
      const cos = Math.cos(spot.yaw)
      // ローカル (lx, ly, lz) → ワールド（Y軸 yaw 回転）
      const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
        spot.x + lx * cos + lz * sin,
        spot.y + ly,
        spot.z - lx * sin + lz * cos,
      ]
      // 手前（+Z、進入側）と奥（-Z、退出側）の両面
      for (const side of [1, -1]) {
        const lz = side * (DEPTH / 2 + 0.02)
        const base = positions.length / 3
        const corners: [number, number, number, number][] =
          side > 0
            ? [
                [-w, y0, u0, v0],
                [w, y0, u1, v0],
                [w, y1, u1, v1],
                [-w, y1, u0, v1],
              ]
            : [
                [w, y0, u0, v0],
                [-w, y0, u1, v0],
                [-w, y1, u1, v1],
                [w, y1, u0, v1],
              ]
        for (const [lx, ly, u, v] of corners) {
          positions.push(...toWorld(lx, ly, lz))
          uvs.push(u, v)
        }
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
      }
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: tex,
      emissiveIntensity: 0.35,
      side: THREE.DoubleSide,
    })
    return new THREE.Mesh(geo, mat)
  }

  /**
   * レーン表示板（車線ごとに前面帯の下段へ埋め込む）。
   * 1車線は「ETC/一般」（左紫・右明るい緑）、2車線以上は一番左が「一般」
   * （明るい緑地に白字で字間を空ける）、他は「ETC専用」（紫地に白字）。
   * 信号灯（緑の丸）は板の下に別部品で付ける。
   * 絵は3種類だけなので1枚のテクスチャに並べ、板は1メッシュにまとめる。
   */
  private buildLaneSigns(placed: Placed[]): THREE.Mesh {
    const W = 512
    const H = 160
    const canvas = document.createElement('canvas')
    canvas.width = W * 3
    canvas.height = H
    const ctx = canvas.getContext('2d')!
    const frame = (x: number) => {
      ctx.lineWidth = 8
      ctx.strokeStyle = '#ffffff'
      ctx.strokeRect(x + 6, 6, W - 12, H - 12)
    }
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    // 0: ETC/一般（左が紫のETC、右が明るい緑の一般）
    ctx.fillStyle = '#5b2d8e'
    ctx.fillRect(0, 0, W / 2, H)
    ctx.fillStyle = '#2fd62f'
    ctx.fillRect(W / 2, 0, W / 2, H)
    ctx.font = 'bold 62px system-ui, sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText('ETC', W / 4, H / 2)
    ctx.fillStyle = '#ffffff'
    ctx.fillText('一 般', (W * 3) / 4, H / 2)
    ctx.font = 'bold 56px system-ui, sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText('/', W / 2, H / 2)
    frame(0)
    // 1: 一般
    ctx.fillStyle = '#2fd62f'
    ctx.fillRect(W, 0, W, H)
    ctx.font = 'bold 68px system-ui, sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText('一  般', W + W / 2, H / 2)
    frame(W)
    // 2: ETC
    ctx.fillStyle = '#5b2d8e'
    ctx.fillRect(W * 2, 0, W, H)
    ctx.font = 'bold 64px system-ui, sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText('ETC専用', W * 2 + W / 2, H / 2)
    frame(W * 2)

    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4

    const positions: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    for (const spot of placed) {
      const lanes = spot.laneCenters.length
      const laneW = spot.width / lanes
      const pw = Math.min(3.0, Math.max(1.8, laneW - 0.4)) / 2
      const y1 = ROOF_Y - 0.03 // 前面帯の下段に埋め込む
      const y0 = y1 - 0.94
      const sin = Math.sin(spot.yaw)
      const cos = Math.cos(spot.yaw)
      const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
        spot.x + lx * cos + lz * sin,
        spot.y + ly,
        spot.z - lx * sin + lz * cos,
      ]
      spot.laneCenters.forEach((cx, i) => {
        // laneCenters は左から順。1車線はETC/一般、複数車線は左端だけ一般
        const kind = lanes === 1 ? 0 : i === 0 ? 1 : 2
        const u0 = kind / 3
        const u1 = u0 + 1 / 3
        for (const side of [1, -1]) {
          const lz = side * (DEPTH / 2 + 0.02)
          const base = positions.length / 3
          const corners: [number, number, number, number][] =
            side > 0
              ? [
                  [cx - pw, y0, u0, 0],
                  [cx + pw, y0, u1, 0],
                  [cx + pw, y1, u1, 1],
                  [cx - pw, y1, u0, 1],
                ]
              : [
                  [cx + pw, y0, u0, 0],
                  [cx - pw, y0, u1, 0],
                  [cx - pw, y1, u1, 1],
                  [cx + pw, y1, u0, 1],
                ]
          for (const [lx, ly, u, v] of corners) {
            positions.push(...toWorld(lx, ly, lz))
            uvs.push(u, v)
          }
          indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
        }
      })
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: tex,
      emissiveIntensity: 0.55,
      side: THREE.DoubleSide,
    })
    return new THREE.Mesh(geo, mat)
  }
}

/**
 * 点の真下の motorway 路面の高さ。スポットは抽出時にエッジ上へ投影済みなので、
 * 最近傍セグメントの高さ補間で足りる。77箇所だけなので索引は作らず全走査する
 * （motorway エッジは数千本で、生成時1回だけ）。
 */
function motorwayHeightAt(net: RoadNetwork, x: number, z: number): number | null {
  let bestD = Infinity
  let bestY: number | null = null
  for (const e of net.edges) {
    if (e.kind !== 'motorway') continue
    if (Math.hypot(e.cx - x, e.cz - z) > e.radius + 30) continue
    for (let i = 0; i < e.pointCount - 1; i++) {
      const x0 = e.xs[i]
      const z0 = e.zs[i]
      const dx = e.xs[i + 1] - x0
      const dz = e.zs[i + 1] - z0
      const len2 = dx * dx + dz * dz
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / len2))
      const d = Math.hypot(x - (x0 + dx * t), z - (z0 + dz * t))
      if (d < bestD) {
        bestD = d
        bestY = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
      }
    }
  }
  return bestD < 30 ? bestY : null
}
