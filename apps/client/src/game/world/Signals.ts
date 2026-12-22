/**
 * 一般道の信号機。MOB と同じ信号のタイミング（signalState）で色が変わる。
 *
 * 信号のある交差点に入るエッジごとに、停止線の手前の左側の歩道に柱を立て、
 * そこから道路の上へ横に腕を伸ばして横型の信号を掛ける（東京の街なかの、灰色の柱と腕の信号機）。
 *
 *   柱       … 灰色の鋼管（高さ 7.2m、上ほど細い）。左側の歩道の上（車道の端から歩道の幅の半分ほど外）
 *   腕       … 柱の高さ 5.4m から、左の車線の上（柱から 3m 以上）まで横に伸びる鋼管
 *   灯器     … 薄型の LED 信号（灰色の箱 1.22m × 0.42m、丸い灯 3つ、灯の上の短いひさし）。
 *              運転席から見て左から 青・黄・赤。点いている灯だけ明るく、ほかは黒く沈む
 *   交差点名 … 名前のある交差点では、柱と灯器の間の腕に白い板（紺色の文字、下に英語表記）
 *   歩行者用 … 柱の 2.5m あたりに、道路を渡る人に向けた縦型の灯器（上が赤・下が青の人の形の灯）と、
 *              その下に白い「歩行者 自転車 専用」の板。車の信号が赤の間が青で、
 *              車が青になる6.5秒前から青点滅5秒（0.5秒で切り替え）→赤1.5秒を経る（歩行者のクリアランス）
 *
 * 柱は交差点の床・車道の上・中央分離帯の中には立てず、立てられる所まで手前にずらす（placePole）。
 * 交差点の内側の信号（Edge.innerSignal）は信号そのものが無いので、信号機も立たない。
 *
 * 数が多い（1万5千か所ほど）ので、カメラの近く（500m）のものだけを、部品ごとのインスタンスでまとめて描く。
 * カメラが 25m 動くたびに、近くのものを選び直す。交差点名の板（文字の画像が1枚ずつ違う）は 250m 以内だけ作る。
 * 歩行者用（小さい）は 220m 以内だけ詰める。各インスタンスは選び直しのたびに
 * 表示範囲の boundingSphere を更新して視錐台・影カメラでカリングできるようにする。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoadNetwork, SignalControl, junctionsOf, roadsideBlock, type Edge } from '@shutoko/shared'
import { sidewalkWidth } from './textures.ts'
import { cachedModelParts } from '../assets/loader.ts'

/** 腕の高さ（路面から） */
const ARM_Y = 5.4
/** 柱の高さ */
const POLE_H = 7.2
/** 歩行者用の灯器の中心の高さ */
const PED_Y = 2.85
/** 灯器の大きさ（前後・高さ・幅）と、3つの灯の間隔・半径 */
const HEAD = { d: 0.16, h: 0.42, w: 1.22, gap: 0.4, r: 0.135 }
/** 柱・腕は灯器の後ろ（進む向き）に少しずらす */
const BACK = 0.2
/** 近くのものだけ描く距離と、一度に描く数の上限 */
const SHOW = 500
const CAPACITY = 2500
/** 交差点名の板を作る距離 */
const NAME_SHOW = 250
/** 歩行者用（灯器・板・灯）を詰める距離。これより遠くでは数ピクセル以下 */
const PED_SHOW = 220
const MOVE = 25
/** 柱を立てられる所を、停止線から手前へ探す距離（m） */
const POLE_SEARCH = 40

const GRAY = new THREE.Color(0.66, 0.68, 0.69)
const DARK = new THREE.Color(0.035, 0.037, 0.04)
const NAVY = '#1f3c88'

interface Site {
  edge: Edge
  /** 柱の根元（路面の高さ） */
  x: number
  y: number
  z: number
  yaw: number
  /** 右向き（道路の幅の向き）の単位ベクトル */
  rx: number
  rz: number
  /** 柱と灯器の、道路の中心から右への距離（左はマイナス） */
  poleLat: number
  headLat: number
  name: string
  en: string
  /** 交差点名の板の幅・高さ（名前がなければ 0） */
  signW: number
  signH: number
}

export class Signals {
  readonly root = new THREE.Group()
  private sites: Site[] = []
  private grid = new Map<number, Site[]>()
  private active: Site[] = []
  /** active の各サイトが歩行者用インスタンスの何番目か（-1 = 遠いので詰めていない） */
  private pedIndex: number[] = []
  /** 柱・灯器は外部モデルの部品数だけ InstancedMesh を持つ（手続き生成時は1つ） */
  private poles: THREE.InstancedMesh[]
  private arms: THREE.InstancedMesh
  private heads: THREE.InstancedMesh[]
  private peds: THREE.InstancedMesh[]
  private pedSigns: THREE.InstancedMesh
  private lamps: THREE.InstancedMesh
  private pedLamps: THREE.InstancedMesh
  private names = new Map<Site, THREE.Group>()
  /** 交差点名の板の裏側・側面（シルバーの金属板。夜間の発光は表だけ） */
  private silverMat = new THREE.MeshStandardMaterial({ color: 0xb9bdc4, roughness: 0.35, metalness: 0.85 })
  private nameTex = new Map<string, { tex: THREE.CanvasTexture; refs: number }>()
  private nameMat = new Map<string, THREE.MeshStandardMaterial>()
  /** 実効信号（優先制御の写し。ゲーム側が渡さなければ通常周期） */
  private defaultControl = new SignalControl()
  private lastX = Infinity
  private lastZ = Infinity
  private last = -1
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private one = new THREE.Vector3(1, 1, 1)
  private sc = new THREE.Vector3()
  private colors = [new THREE.Color(0.1, 2.3, 1.7), new THREE.Color(3.4, 2.0, 0.05), new THREE.Color(3.0, 0.15, 0.1)]
  private pedColors = [new THREE.Color(0.15, 2.3, 1.6), new THREE.Color(3.0, 0.2, 0.12)]

  constructor(net: RoadNetwork) {
    // 名前のある信号の点（交差点名の板を掛ける）
    const named: { x: number; z: number; name: string; en: string }[] = []
    for (const p of net.points) {
      if (p.kind === 'traffic_signals' && p.name) named.push({ x: p.x, z: p.z, name: p.name, en: p.en ?? '' })
    }
    const NCELL = 40
    const ngrid = new Map<number, typeof named>()
    const nkey = (x: number, z: number) => (Math.floor(x / NCELL) + 32768) * 65536 + (Math.floor(z / NCELL) + 32768)
    for (const n of named) (ngrid.get(nkey(n.x, n.z)) ?? ngrid.set(nkey(n.x, n.z), []).get(nkey(n.x, n.z))!).push(n)
    const nameNear = (x: number, z: number) => {
      let best: (typeof named)[number] | null = null
      let bd = 18
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const n of ngrid.get(nkey(x + dx * NCELL, z + dz * NCELL)) ?? []) {
            const d = Math.hypot(n.x - x, n.z - z)
            if (d < bd) {
              bd = d
              best = n
            }
          }
        }
      }
      return best
    }

    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    for (const e of net.groundEdges) {
      if (e.signal < 0 || e.length <= 8) continue
      // 停止線のあたり（横断歩道の手前の停止線。交差点の床の外の歩道に柱が立つように）の道路の中心
      const at = placePole(net, e, Math.max(0, e.length - Math.max(3, junctionsOf(net).stopEnd[e.id] - 0.6)))
      if (!at) continue
      const road = at.edge
      net.sample(road, at.s, 0, smp)
      const n = e.pointCount - 1
      const nm = nameNear(e.xs[n], e.zs[n])
      const name = nm?.name ?? ''
      const en = nm?.en ?? ''
      const signW = name ? Math.min(3.0, 0.75 + name.length * 0.3) : 0
      const signH = name ? (en ? 0.56 : 0.44) : 0
      // 柱は左側の歩道（歩道がなければ道路の端のすぐ外）
      const poleLat = poleLateral(road)
      // 灯器は左の車線の上。柱から 3m 以上、交差点名の板と重ならない所まで離す
      let headLat = Math.max(RoadNetwork.laneOffset(road, 0), poleLat + 3.0)
      if (name) headLat = Math.max(headLat, poleLat + 0.35 + signW + 0.15 + HEAD.w / 2)
      const site: Site = {
        edge: e,
        x: smp.x,
        y: smp.y,
        z: smp.z,
        yaw: Math.atan2(-smp.dz, smp.dx),
        rx: -smp.dz,
        rz: smp.dx,
        poleLat,
        headLat,
        name,
        en,
        signW,
        signH,
      }
      this.sites.push(site)
      const k = this.cell(site.x, site.z)
      ;(this.grid.get(k) ?? this.grid.set(k, []).get(k)!).push(site)
    }

    // ---- 部品の形（ローカル座標: x = 進む向き、y = 上、z = 右。灯器の表は -x = 来る車の方） ----
    const metal = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0.35 })
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide })
    const pole = new THREE.CylinderGeometry(0.1, 0.135, POLE_H, 12)
    pole.translate(0, POLE_H / 2, 0)
    const cap = new THREE.SphereGeometry(0.105, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2)
    cap.translate(0, POLE_H, 0)
    const poleGeo = merge([paint(pole, GRAY), paint(cap, GRAY)])
    const arm = new THREE.CylinderGeometry(0.065, 0.075, 1, 10)
    arm.rotateX(Math.PI / 2) // z の向きに長さ 1
    const armGeo = paint(arm, GRAY)
    // 外部アセットが登録・読み込み済みなら柱・灯器の形を差し替える
    // （モデルの全部品を部品ごとに InstancedMesh 化する。灯火の点灯は従来どおり
    // 別メッシュなので、灯器モデルには点灯面を含めないこと。未登録時は手続き生成）
    const partMeshes = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh[] => {
      const parts = cachedModelParts(key)
      if (!parts?.length) return [new THREE.InstancedMesh(geo, mat, CAPACITY)]
      return parts.map((part) => new THREE.InstancedMesh(part.geometry, part.material, CAPACITY))
    }
    this.poles = partMeshes('signal/pole', poleGeo, metal)
    this.arms = new THREE.InstancedMesh(armGeo, metal, CAPACITY)
    this.heads = partMeshes('signal/head', headGeometry(), headMat)
    this.peds = partMeshes('signal/ped-head', pedGeometry(), headMat)
    const signTex = pedSignTexture()
    const pedSign = new THREE.PlaneGeometry(0.27, 0.52)
    this.pedSigns = new THREE.InstancedMesh(
      pedSign,
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0.12 }),
      CAPACITY,
    )
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
    const lamp = new THREE.CircleGeometry(HEAD.r, 20)
    lamp.rotateY(-Math.PI / 2) // 表が -x
    this.lamps = new THREE.InstancedMesh(lamp, lampMat, CAPACITY)
    const pedLamp = new THREE.PlaneGeometry(0.22, 0.22) // 表が +z
    this.pedLamps = new THREE.InstancedMesh(pedLamp, lampMat, CAPACITY)
    for (const im of [...this.poles, this.arms, ...this.heads, ...this.peds, this.pedSigns, this.lamps, this.pedLamps]) {
      im.count = 0
      // 中身は選び直しのたびに入れ替わるので、refresh で boundingSphere を
      // 表示範囲に合わせて更新する（視錐台・影カメラの両方で切れる）
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
      this.root.add(im)
    }
    for (const im of this.poles) im.castShadow = true
    // 腕は細い管で影は1テクセル以下になるので落とさない（柱と灯器の影は残す）
    for (const im of this.heads) im.castShadow = true
    // 色の配列を最初に作っておく
    this.lamps.setColorAt(0, this.colors[0])
    this.pedLamps.setColorAt(0, this.pedColors[0])
  }

  private cell(x: number, z: number): number {
    return (Math.floor(x / 250) + 32768) * 65536 + (Math.floor(z / 250) + 32768)
  }

  /** 部品をサイトのローカル座標（前 dx・上 dy・右 dz）に置く */
  private put(im: THREE.InstancedMesh, i: number, s: Site, dx: number, dy: number, dz: number, scale = this.one): void {
    this.e.set(0, s.yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e)
    const fx = s.rz, fz = -s.rx // 進む向き
    this.p.set(s.x + fx * dx + s.rx * dz, s.y + dy, s.z + fz * dx + s.rz * dz)
    this.m.compose(this.p, this.q, scale)
    im.setMatrixAt(i, this.m)
  }

  /** 確保した2500個分ではなく、実際に詰めた分だけGPUへ送る（全量だと毎回約1MBになる） */
  private upload(attr: THREE.BufferAttribute, count: number): void {
    if (count <= 0) return
    attr.clearUpdateRanges()
    attr.addUpdateRange(0, count * attr.itemSize)
    attr.needsUpdate = true
  }

  /** カメラの近くの信号を選び直して、柱・腕・灯器を置き直す */
  private refresh(x: number, z: number): void {
    this.active.length = 0
    const r = Math.ceil(SHOW / 250)
    const cx = Math.floor(x / 250), cz = Math.floor(z / 250)
    for (let i = -r; i <= r; i++) {
      for (let j = -r; j <= r; j++) {
        for (const s of this.grid.get((cx + i + 32768) * 65536 + (cz + j + 32768)) ?? []) {
          if ((s.x - x) ** 2 + (s.z - z) ** 2 < SHOW * SHOW) this.active.push(s)
        }
      }
    }
    if (this.active.length > CAPACITY) {
      this.active.sort((a, b) => (a.x - x) ** 2 + (a.z - z) ** 2 - ((b.x - x) ** 2 + (b.z - z) ** 2))
      this.active.length = CAPACITY
    }
    let k = 0
    let pedK = 0
    this.pedIndex.length = 0
    // 表示範囲の boundingSphere（サイトの重心と、そこからの最大距離＋部品の張り出し分）
    let gx = 0, gy = 0, gz = 0
    for (const s of this.active) { gx += s.x; gy += s.y; gz += s.z }
    if (this.active.length) { gx /= this.active.length; gy /= this.active.length; gz /= this.active.length }
    let range = 0
    for (const s of this.active) {
      for (const im of this.poles) this.put(im, k, s, BACK, -0.15, s.poleLat)
      const armEnd = s.headLat + HEAD.w / 2 - 0.1
      const len = armEnd - s.poleLat
      this.sc.set(1, 1, len)
      this.put(this.arms, k, s, BACK, ARM_Y, s.poleLat + len / 2, this.sc)
      for (const im of this.heads) this.put(im, k, s, 0, ARM_Y, s.headLat)
      // 歩行者用（道路を渡る人の方 = 右を向く）。柱の右側に付ける。近いものだけ詰める
      if ((s.x - x) ** 2 + (s.z - z) ** 2 < PED_SHOW * PED_SHOW) {
        for (const im of this.peds) this.put(im, pedK, s, BACK, PED_Y, s.poleLat + 0.24)
        this.put(this.pedSigns, pedK, s, BACK, PED_Y - 0.72, s.poleLat + 0.15)
        this.pedIndex.push(pedK)
        pedK++
      } else {
        this.pedIndex.push(-1)
      }
      range = Math.max(range, Math.hypot(s.x - gx, s.y - gy, s.z - gz))
      k++
    }
    for (const im of [...this.poles, this.arms, ...this.heads]) {
      im.count = k
      this.upload(im.instanceMatrix, k)
    }
    for (const im of [...this.peds, this.pedSigns]) {
      im.count = pedK
      this.upload(im.instanceMatrix, pedK)
    }
    this.lamps.count = k
    this.pedLamps.count = pedK
    for (const im of [...this.poles, this.arms, ...this.heads, ...this.peds, this.pedSigns, this.lamps, this.pedLamps]) {
      im.boundingSphere?.center.set(gx, gy + POLE_H / 2, gz)
      if (im.boundingSphere) im.boundingSphere.radius = range + 20
    }
    this.last = -1 // 灯も置き直す

    // 交差点名の板（近いものだけ作り、遠くなったら捨てる）
    for (const [s, mesh] of this.names) {
      if ((s.x - x) ** 2 + (s.z - z) ** 2 > (NAME_SHOW * 1.3) ** 2) {
        this.root.remove(mesh)
        mesh.traverse((o) => {
          if (o instanceof THREE.Mesh) o.geometry.dispose()
        })
        this.releaseName(s.name, s.en)
        this.names.delete(s)
      }
    }
    for (const s of this.active) {
      if (!s.name || this.names.has(s) || (s.x - x) ** 2 + (s.z - z) ** 2 > NAME_SHOW * NAME_SHOW) continue
      // 表は交差点名の絵（-x = 来る車の方）、裏側と側面はシルバーの金属板
      const mesh = new THREE.Group()
      const frontGeo = new THREE.PlaneGeometry(s.signW, s.signH)
      frontGeo.rotateY(-Math.PI / 2)
      frontGeo.translate(-0.026, 0, 0)
      mesh.add(new THREE.Mesh(frontGeo, this.nameMaterial(s.name, s.en, s.signW, s.signH)))
      mesh.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, s.signH, s.signW), this.silverMat))
      // 腕の前に掛ける（板の下の端が腕より少し下）
      const lat = s.poleLat + 0.35 + s.signW / 2
      const fx = s.rz, fz = -s.rx
      mesh.position.set(s.x + fx * (BACK - 0.1) + s.rx * lat, s.y + ARM_Y - 0.12 + s.signH / 2, s.z + fz * (BACK - 0.1) + s.rz * lat)
      mesh.rotation.set(0, s.yaw, 0)
      this.root.add(mesh)
      this.names.set(s, mesh)
    }
  }

  private nameMaterial(name: string, en: string, signW: number, signH: number): THREE.MeshStandardMaterial {
    const key = `${name}|${en}`
    const hit = this.nameTex.get(key)
    if (hit) {
      hit.refs++
      return this.nameMat.get(key)!
    }
    const tex = nameTexture(name, en, signW, signH)
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 })
    this.nameTex.set(key, { tex, refs: 1 })
    this.nameMat.set(key, mat)
    return mat
  }

  private releaseName(name: string, en: string): void {
    const key = `${name}|${en}`
    const t = this.nameTex.get(key)
    if (!t || --t.refs > 0) return
    t.tex.dispose()
    this.nameMat.get(key)?.dispose()
    this.nameTex.delete(key)
    this.nameMat.delete(key)
  }

  /**
   * 信号の色を、シミュレーションの時刻に合わせる。歩行者青の点滅（0.5秒で切り替え）と
   * 黄への切り替わりが遅れないよう、0.1秒ごとに更新する。camera の近くのものだけ描く
   */
  update(simTime: number, camera?: THREE.Vector3, control?: SignalControl): void {
    const ctl = control ?? this.defaultControl
    if (camera && Math.hypot(camera.x - this.lastX, camera.z - this.lastZ) > MOVE) {
      this.lastX = camera.x
      this.lastZ = camera.z
      this.refresh(camera.x, camera.z)
    }
    if (Math.abs(simTime - this.last) < 0.1) return
    this.last = simTime
    const sc = this.sc.set(1, 1, 1)
    for (let i = 0; i < this.active.length; i++) {
      const s = this.active[i]
      const st = ctl.state(s.edge, simTime)
      // 運転席から見て左から 青・黄・赤
      this.put(this.lamps, i, s, -HEAD.d / 2 - 0.004, ARM_Y, s.headLat + (st - 1) * HEAD.gap, sc)
      this.lamps.setColorAt(i, this.colors[st])
      // 歩行者用: 車が赤の間が青（下の灯）で、車が青になる前に青点滅→赤（上の灯）。
      // 点滅の消えている瞬間は下の灯を暗くする。近いものだけ詰めてある
      const pi = this.pedIndex[i]
      if (pi >= 0) {
        const ped = ctl.pedState(s.edge, simTime)
        const lower = ped !== 'stop'
        this.put(this.pedLamps, pi, s, BACK, PED_Y + (lower ? -0.17 : 0.17), s.poleLat + 0.24 + 0.095, sc)
        this.pedLamps.setColorAt(pi, ped === 'off' ? DARK : this.pedColors[lower ? 0 : 1])
      }
    }
    this.upload(this.lamps.instanceMatrix, this.lamps.count)
    this.upload(this.pedLamps.instanceMatrix, this.pedLamps.count)
    if (this.lamps.instanceColor) this.upload(this.lamps.instanceColor, this.lamps.count)
    if (this.pedLamps.instanceColor) this.upload(this.pedLamps.instanceColor, this.pedLamps.count)
  }
}

/** 柱の横位置（左側の歩道の中ほど。歩道がなければ車道の端のすぐ外） */
function poleLateral(e: Edge): number {
  return -(e.width / 2 + Math.max(0.45, sidewalkWidth(e) * 0.55))
}

/**
 * 柱を立てる道路と位置。停止線のあたり（s）から手前へ、交差点の床・横断歩道・車道の上・
 * 中央分離帯の中でない所を探す。道路が短くて見つからなければ、まっすぐ手前の道路へさかのぼる。
 * 手前の道路に同じ交差点の信号機があるときは、それが兼ねるので立てない（null）
 */
function placePole(net: RoadNetwork, e: Edge, s: number): { edge: Edge; s: number } | null {
  const J = junctionsOf(net)
  const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
  let cur = e
  let walked = 0
  for (;;) {
    // 橋・トンネルは上下に重なる道路を平面では区別できないので、従来どおりの位置に立てる
    if (cur.bridge || cur.tunnel) return { edge: cur, s }
    const lat = poleLateral(cur)
    for (; s >= 0 && walked <= POLE_SEARCH; s -= 1, walked += 1) {
      net.sample(cur, s, lat, smp)
      if (!J.contains(smp.x, smp.z, 0.3) && !roadsideBlock(net, smp.x, smp.z)) return { edge: cur, s }
    }
    if (walked > POLE_SEARCH) return null
    const dx = cur.xs[1] - cur.xs[0], dz = cur.zs[1] - cur.zs[0]
    const l = Math.hypot(dx, dz) || 1
    let best: Edge | null = null
    let bestCos = 0.7
    for (const id of cur.prev) {
      const p = net.allEdgeById(id)
      if (!p) continue
      const n = p.pointCount - 1
      const px = p.xs[n] - p.xs[n - 1], pz = p.zs[n] - p.zs[n - 1]
      const cos = (px * dx + pz * dz) / (l * (Math.hypot(px, pz) || 1))
      if (cos > bestCos) {
        bestCos = cos
        best = p
      }
    }
    if (!best || best.signalGroup === e.signalGroup) return null
    cur = best
    s = cur.length
  }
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

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(list, false)
  if (!g) throw new Error('Signals: geometry merge failed')
  return g
}

/**
 * 車の信号の灯器（薄型の LED 信号）。中心が原点、表は -x。
 * 灰色の箱、黒い3つの灯（点いている灯は別に上から重ねる）、灯の上の短いひさし、後ろの取り付け金具
 */
function headGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const box = new THREE.BoxGeometry(HEAD.d, HEAD.h, HEAD.w)
  parts.push(paint(box, GRAY))
  for (const z of [-HEAD.gap, 0, HEAD.gap]) {
    const off = new THREE.CircleGeometry(HEAD.r, 20)
    off.rotateY(-Math.PI / 2)
    off.translate(-HEAD.d / 2 - 0.002, 0, z)
    parts.push(paint(off, DARK))
    // ひさし: 灯の上半分を覆う短い筒（前に 0.11m）
    const visor = new THREE.CylinderGeometry(HEAD.r + 0.02, HEAD.r + 0.02, 0.11, 14, 1, true, 0, Math.PI)
    visor.rotateZ(Math.PI / 2)
    visor.translate(-HEAD.d / 2 - 0.055, 0, z)
    parts.push(paint(visor, GRAY))
  }
  // 腕への取り付け金具（灯器の後ろ、腕の高さ）
  const bracket = new THREE.BoxGeometry(0.16, 0.16, 0.12)
  bracket.translate(HEAD.d / 2 + 0.07, 0, 0)
  parts.push(paint(bracket, GRAY))
  return merge(parts)
}

/** 歩行者用の灯器（縦型、上が赤・下が青）。中心が原点、表は +z */
function pedGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const box = new THREE.BoxGeometry(0.34, 0.72, 0.18)
  parts.push(paint(box, GRAY))
  for (const y of [0.17, -0.17]) {
    const off = new THREE.PlaneGeometry(0.26, 0.26)
    off.translate(0, y, 0.092)
    parts.push(paint(off, DARK))
    // ひさし（灯の上の板）
    const visor = new THREE.BoxGeometry(0.3, 0.015, 0.1)
    visor.translate(0, y + 0.15, 0.14)
    parts.push(paint(visor, GRAY))
  }
  // 柱への取り付け金具
  const bracket = new THREE.BoxGeometry(0.1, 0.5, 0.12)
  bracket.translate(0, 0, -0.14)
  parts.push(paint(bracket, GRAY))
  return merge(parts)
}

const FONT = (px: number) => `bold ${px}px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif`
const FONT_EN = (px: number) => `bold ${px}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif`

/**
 * 交差点名の板（白地に紺の文字、下に英語表記）。
 *
 * キャンバスは板の縦横比どおりに作る。以前は名前の長さによらず 512×128 固定で、
 * 板の幅（文字数で 1.05〜3.0m）との比率がずれるため、短い名前ほど横に潰れて
 * 縦長・ギチギチに見えていた（「芝大門」など）。
 * 日本語は実物の板のように均等割り付けにする: 文字数に余裕があれば板いっぱいに
 * 字間を空けて並べ（「芝　大　門」）、入りきらない長い名前は従来どおり横に詰める。
 * 字間は1文字分まで（2文字の名前が離れすぎないように）。
 */
function nameTexture(name: string, en: string, signW: number, signH: number): THREE.CanvasTexture {
  const H = en ? 160 : 128
  const W = Math.round((H * signW) / signH)
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#9aa0a6'
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = '#f4f6f6'
  ctx.fillRect(3, 3, W - 6, H - 6)
  ctx.strokeStyle = NAVY
  ctx.lineWidth = Math.max(2, H * 0.016)
  const inset = H * 0.07
  ctx.strokeRect(inset, inset, W - inset * 2, H - inset * 2)
  ctx.fillStyle = NAVY
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const pad = H * 0.17 // 枠から文字までの余白（左右）
  const avail = W - pad * 2
  const jy = en ? H * 0.4 : H * 0.53
  const jpx = en ? H * 0.453 : H * 0.62
  ctx.font = FONT(jpx)
  const chars = [...name]
  const natural = ctx.measureText(name).width
  if (natural > avail) {
    // 長い名前は従来どおり横に詰めて収める
    ctx.save()
    ctx.translate(W / 2, jy)
    ctx.scale(avail / natural, 1)
    ctx.fillText(name, 0, 0)
    ctx.restore()
  } else {
    // 均等割り付け: 1文字ごとの枠を板いっぱいに広げ、枠の中央に置く
    const cell = Math.min(avail / chars.length, jpx * 2)
    const x0 = (W - cell * chars.length) / 2
    chars.forEach((ch, i) => ctx.fillText(ch, x0 + cell * (i + 0.5), jy))
  }
  if (en) {
    const epx = H * 0.203
    ctx.font = FONT_EN(epx)
    const ew = ctx.measureText(en).width
    if (ew > avail) {
      ctx.save()
      ctx.translate(W / 2, H * 0.78)
      ctx.scale(avail / ew, 1)
      ctx.fillText(en, 0, 0)
      ctx.restore()
    } else {
      // 英語も少しだけ字間を空けて、日本語の幅に寄せる（空けすぎない）
      const eChars = [...en]
      const gap = eChars.length > 1 ? Math.min((avail - ew) / (eChars.length - 1), epx * 0.22) : 0
      let x = (W - (ew + gap * (eChars.length - 1))) / 2
      ctx.textAlign = 'left'
      for (const ch of eChars) {
        ctx.fillText(ch, x, H * 0.78)
        x += ctx.measureText(ch).width + gap
      }
      ctx.textAlign = 'center'
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

/** 歩行者用の灯器の下の板「歩行者 自転車 専用」（縦書き2列＋下に横書き） */
function pedSignTexture(): THREE.CanvasTexture {
  const W = 128
  const H = 248
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#f2f3f1'
  ctx.fillRect(0, 0, W, H)
  ctx.strokeStyle = '#2a2a2a'
  ctx.lineWidth = 3
  ctx.strokeRect(5, 5, W - 10, H - 10)
  ctx.fillStyle = '#1b1b1b'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = FONT(40)
  // 縦書きは右の列から読む（歩行者 → 自転車）
  const cols: [string, number][] = [['歩行者', W * 0.7], ['自転車', W * 0.3]]
  for (const [text, x] of cols) {
    for (let i = 0; i < text.length; i++) ctx.fillText(text[i], x, 38 + i * 46)
  }
  ctx.font = FONT(44)
  ctx.fillText('専用', W / 2, H - 34)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}
