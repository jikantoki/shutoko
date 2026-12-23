/**
 * 一般道の信号機。MOB と同じ信号のタイミング（signalState）で色が変わる。
 *
 * 信号のある交差点に入るエッジごとに、停止線の手前の左側の歩道に柱を立て、
 * そこから道路の上へ横に腕を伸ばして横型の信号を掛ける（東京の街なかの、灰色の柱と腕の信号機）。
 *
 *   柱       … 灰色の鋼管（高さ 7.2m、上ほど細い）。左側の歩道の上（車道の端から歩道の幅の半分ほど外）
 *   腕       … 柱の高さ 5.4m から、左の車線の上（柱から 3m 以上）まで横に伸びる鋼管
 *   灯器     … 薄型の LED 信号（灰色の箱 1.22m × 0.42m、丸い灯 3つ）。
 *              運転席から見て左から 青・黄・赤。点いている灯だけ明るく、ほかは黒く沈む。
 *              東京都内はレンズごとのモジュールで、レンズ同士の間に線と、その上下に
 *              小さいへこみがあり、薄いフードが約10cm前に出る。東京を除く道府県は
 *              全体を一枚の板で作り角が少し丸く、レンズの間に何もなくフードも完全に
 *              無い。サイズは東京式より約10%小さい。地域判定は行政界データ
 *              （boundaries.ts の inTokyo）で、データが無ければ東京式に倒す。
 *              東京都内は灯器の裏側から真横に電柱までの支持棒（腕）に加えて、
 *              棒の先端（信号機側）から電柱の最上部から約30cm下へ斜めの
 *              ワイヤーが張ってある（水平支持棒に対して約30度が目安。灯器下端は
 *              最低地上高5.1m）。東京以外はワイヤーなしで、灯器は下向きに
 *              10度傾く（東京は0度）。横支持棒は細く、下にも電柱下部から
 *              信号機下側へ斜め向きの補助棒が入る。ワイヤーは東京と同様に
 *              付くが角度はやや立った約45度（40〜50度目安）で、その分
 *              信号機側の取付点は支持棒の途中になる。
 *              遠距離（DETAIL_SHOW より遠く）の簡略版は LED 粒とレンズ間の線を
 *              省略する程度に留め、近距離と見た目が大きく変わらないようにする。
 *              LED の粒は1個ずつ作らず、粒の形の穴を空けた黒い板でマスクする
 *              シェーダー（ledDotMask）で描く。画面上で粒が潰れる遠方では
 *              fwidth で平均色へ寄せるので、モアレにならず負荷もほぼ変わらない
 *   交差点名 … 名前のある交差点では、柱と灯器の間の腕に白い板（紺色の文字、下に英語表記）
 *   歩行者用 … 柱の 2.5m あたりに、道路を渡る人に向けた縦型の灯器（上が赤・下が青の人の形の灯）と、
 *              その下に白い「歩行者 自転車 専用」の板。東京都内は上側の棒から
 *              吊るされ、横に白地・青枠・青文字の「自転車歩行者専用」の縦長板、
 *              信号が変わるまでの残り時間を粒で表示する（サイクルに合わせて減る）、
 *              棒の上に車用と同じ約30度のワイヤーが付く。東京以外は LED 型に
 *              更新せず電球式の中身だけ LED に交換した形で、面全体が発光し
 *              人の形が明るく抜ける。支えは上下の二か所で90度に曲がり、
 *              ワイヤーはなく、残り時間粒と標識もない。車の信号が赤の間が青で、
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
import type { BoundaryIndex } from './boundaries.ts'
import { cachedModelParts } from '../assets/loader.ts'

/** 腕・灯器中心の高さ（路面から）。灯器下端が最低地上高5.1mになる高さ */
const ARM_Y = 5.32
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
/** 灯器の詳細（LED粒・レンズ間の線）を出す距離。これより遠くは粒と線を省略する簡略版 */
export const SIGNAL_DETAIL_SHOW = 90
const DETAIL_SHOW = SIGNAL_DETAIL_SHOW
/** 東京を除く道府県の灯器の下向き傾き（東京は0度） */
export const SIGNAL_OTHER_TILT = (10 * Math.PI) / 180
const OTHER_TILT = SIGNAL_OTHER_TILT
/** 道府県式ワイヤーの角度目安（水平支持棒に対して約45度） */
export const SIGNAL_OTHER_WIRE_DEG = 45
const MOVE = 25
/** 東京を除く道府県の灯器は東京式より約10%小さい */
export const SIGNAL_OTHER_SCALE = 0.9
const OTHER_SCALE = SIGNAL_OTHER_SCALE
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
  /** 東京都内か（灯器の形が違う。行政界データが無ければ true = 東京式） */
  tokyo: boolean
}

export class Signals {
  readonly root = new THREE.Group()
  private sites: Site[] = []
  private grid = new Map<number, Site[]>()
  private active: Site[] = []
  /** active の各サイトが歩行者用インスタンスの何番目か（-1 = 遠いので詰めていない） */
  private pedIndex: number[] = []
  /** active の各サイトが東京都内歩行者信号の何番目か（-1 = 都内以外／遠い） */
  private pedTokyoIndex: number[] = []
  /** active の各サイトが歩行者灯インスタンスの何番目か（都内・道府県共通の通し番号） */
  private pedLampIndex: number[] = []
  /** 柱・灯器は外部モデルの部品数だけ InstancedMesh を持つ（手続き生成時は1つ） */
  private poles: THREE.InstancedMesh[]
  private arms: THREE.InstancedMesh
  /** 道府県式の細い横支持棒と、下の斜め補助棒 */
  private armsOther: THREE.InstancedMesh
  private bracesOther: THREE.InstancedMesh
  /** 支持棒から電柱最上部30cm下への斜めワイヤー（都内は棒先端、道府県は約45度位置） */
  private wires: THREE.InstancedMesh
  private headsTokyo: THREE.InstancedMesh[]
  /** 東京都内の遠距離簡略版（レンズ間の線・へこみ省略） */
  private headsTokyoFar: THREE.InstancedMesh[]
  private headsOther: THREE.InstancedMesh[]
  private peds: THREE.InstancedMesh[]
  /** 東京都内の歩行者信号（吊り棒・ワイヤー・残り時間粒・横の標識） */
  private pedsTokyo: THREE.InstancedMesh
  private pedRodsTokyo: THREE.InstancedMesh
  private pedWiresTokyo: THREE.InstancedMesh
  private pedSignsTokyo: THREE.InstancedMesh
  private pedCountdown: THREE.InstancedMesh
  private pedCountdownRemain: THREE.InstancedBufferAttribute
  private pedSigns: THREE.InstancedMesh
  /** 近距離の点灯灯（LED粒マスクあり）と遠距離の点灯灯（粒なし） */
  private lamps: THREE.InstancedMesh
  private lampsFar: THREE.InstancedMesh
  /** active の各サイトが点灯灯インスタンスの何番目かと、近距離（粒あり）か */
  private lampIndex: number[] = []
  private lampNear: boolean[] = []
  private pedLamps: THREE.InstancedMesh
  /** 東京以外の歩行者灯（電球式: 面全体が発光し人の形が明るく抜ける） */
  private pedLampsOther: THREE.InstancedMesh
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
  private q2 = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private one = new THREE.Vector3(1, 1, 1)
  private sc = new THREE.Vector3()
  private colors = [new THREE.Color(0.1, 2.3, 1.7), new THREE.Color(3.4, 2.0, 0.05), new THREE.Color(3.0, 0.15, 0.1)]
  private pedColors = [new THREE.Color(0.15, 2.3, 1.6), new THREE.Color(3.0, 0.2, 0.12)]

  constructor(net: RoadNetwork, boundaries?: BoundaryIndex | null) {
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
        tokyo: boundaries ? boundaries.inTokyo(smp.x, smp.z) : true,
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
    applyLensPatch(headMat)
    this.poles = partMeshes('signal/pole', poleGeo, metal)
    this.arms = new THREE.InstancedMesh(armGeo, metal, CAPACITY)
    const wireGeo = paint(new THREE.CylinderGeometry(0.008, 0.008, 1, 5), SEAM)
    this.wires = new THREE.InstancedMesh(wireGeo, metal, CAPACITY)
    const armOther = new THREE.CylinderGeometry(0.038, 0.045, 1, 8)
    armOther.rotateX(Math.PI / 2)
    this.armsOther = new THREE.InstancedMesh(paint(armOther, GRAY), metal, CAPACITY)
    const braceGeo = paint(new THREE.CylinderGeometry(0.028, 0.028, 1, 8), GRAY)
    this.bracesOther = new THREE.InstancedMesh(braceGeo, metal, CAPACITY)
    this.headsTokyo = partMeshes('signal/head', signalHeadGeometry(true, true), headMat)
    this.headsTokyoFar = [new THREE.InstancedMesh(signalHeadGeometry(true, false), headMat, CAPACITY)]
    // 道府県式は外部モデルがあっても一枚板の手続き生成（地域で形を分けるため）
    this.headsOther = [new THREE.InstancedMesh(signalHeadGeometry(false), headMat, CAPACITY)]
    this.peds = partMeshes('signal/ped-head', pedGeometry(), headMat)
    const signTex = pedSignTexture()
    const pedSign = new THREE.PlaneGeometry(0.27, 0.52)
    this.pedSigns = new THREE.InstancedMesh(
      pedSign,
      new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0.12 }),
      CAPACITY,
    )
    this.pedsTokyo = new THREE.InstancedMesh(pedGeometryTokyo(), headMat, CAPACITY)
    const rodGeo = new THREE.CylinderGeometry(0.035, 0.035, 1.1, 8)
    rodGeo.rotateZ(Math.PI / 2) // x の向き
    this.pedRodsTokyo = new THREE.InstancedMesh(paint(rodGeo, GRAY), metal, CAPACITY)
    const pedWireGeo = paint(new THREE.CylinderGeometry(0.007, 0.007, 1, 5), SEAM)
    this.pedWiresTokyo = new THREE.InstancedMesh(pedWireGeo, metal, CAPACITY)
    const tokyoSignTex = pedSignTextureTokyo()
    this.pedSignsTokyo = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.28, 0.72),
      new THREE.MeshStandardMaterial({ map: tokyoSignTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: tokyoSignTex, emissiveIntensity: 0.12 }),
      CAPACITY,
    )
    const countdownGeo = new THREE.PlaneGeometry(0.1, 0.8)
    this.pedCountdownRemain = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY), 1)
    countdownGeo.setAttribute('aRemain', this.pedCountdownRemain)
    const countdownMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
    applyCountdownPatch(countdownMat)
    this.pedCountdown = new THREE.InstancedMesh(countdownGeo, countdownMat, CAPACITY)
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
    applyLedPatch(lampMat)
    const lamp = new THREE.CircleGeometry(HEAD.r, 24)
    lamp.rotateY(-Math.PI / 2) // 表が -x
    this.lamps = new THREE.InstancedMesh(lamp, lampMat, CAPACITY)
    this.lampsFar = new THREE.InstancedMesh(
      lamp,
      new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      CAPACITY,
    )
    const pedLamp = new THREE.PlaneGeometry(0.22, 0.22) // 表が +z
    this.pedLamps = new THREE.InstancedMesh(
      pedLamp,
      new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      CAPACITY,
    )
    this.pedLampsOther = new THREE.InstancedMesh(
      pedLamp,
      new THREE.MeshBasicMaterial({ map: pedPictogramTexture(), toneMapped: false }),
      CAPACITY,
    )
    for (const im of [...this.poles, this.arms, this.armsOther, this.bracesOther, this.wires, ...this.headsTokyo, ...this.headsTokyoFar, ...this.headsOther, ...this.peds, this.pedsTokyo, this.pedRodsTokyo, this.pedWiresTokyo, this.pedSignsTokyo, this.pedCountdown, this.pedSigns, this.lamps, this.lampsFar, this.pedLamps, this.pedLampsOther]) {
      im.count = 0
      // 中身は選び直しのたびに入れ替わるので、refresh で boundingSphere を
      // 表示範囲に合わせて更新する（視錐台・影カメラの両方で切れる）
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
      this.root.add(im)
    }
    for (const im of this.poles) im.castShadow = true
    // 腕は細い管で影は1テクセル以下になるので落とさない（柱と灯器の影は残す）
    for (const im of [...this.headsTokyo, ...this.headsTokyoFar, ...this.headsOther]) im.castShadow = true
    // 色の配列を最初に作っておく
    this.lamps.setColorAt(0, this.colors[0])
    this.lampsFar.setColorAt(0, this.colors[0])
    this.pedLamps.setColorAt(0, this.pedColors[0])
    this.pedCountdown.setColorAt(0, this.pedColors[0])
    this.pedLampsOther.setColorAt(0, this.pedColors[0])
  }

  private cell(x: number, z: number): number {
    return (Math.floor(x / 250) + 32768) * 65536 + (Math.floor(z / 250) + 32768)
  }

  /** 部品をサイトのローカル座標（前 dx・上 dy・右 dz）に置く */
  private put(im: THREE.InstancedMesh, i: number, s: Site, dx: number, dy: number, dz: number, scale = this.one, pitch = 0): void {
    this.e.set(0, s.yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e)
    // ローカル z 軸まわりの傾き（正で灯器の表が下を向く）
    if (pitch) this.q.multiply(this.q2.setFromAxisAngle(new THREE.Vector3(0, 0, 1), pitch))
    const fx = s.rz, fz = -s.rx // 進む向き
    this.p.set(s.x + fx * dx + s.rx * dz, s.y + dy, s.z + fz * dx + s.rz * dz)
    this.m.compose(this.p, this.q, scale)
    im.setMatrixAt(i, this.m)
  }

  /**
   * ワイヤー: 支持棒（腕の高さ）から電柱の最上部30cm下へ斜めに張る細い線。
   * 東京都内は棒の先端から約30度目安、道府県は約45度になる位置から。
   * ローカル座標では y-z 平面内の斜線。
   */
  private putWire(i: number, s: Site, armEnd: number): void {
    const y0 = ARM_Y
    // 電柱側は最上部から約30cm下。水平支持棒に対して約30度が目安
    const y1 = POLE_H - 0.3
    const dz = s.poleLat - armEnd
    const dy = y1 - y0
    const len = Math.hypot(dy, dz)
    // 円柱の軸（+y）をローカル方向 (0, dy, dz) へ向け、サイトの yaw を重ねる
    const tilt = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, dy / len, dz / len),
    )
    this.e.set(0, s.yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e).multiply(tilt)
    const fx = s.rz, fz = -s.rx
    const midZ = (armEnd + s.poleLat) / 2
    const midY = (y0 + y1) / 2
    this.p.set(s.x + fx * BACK + s.rx * midZ, s.y + midY, s.z + fz * BACK + s.rz * midZ)
    this.sc.set(1, len, 1)
    this.m.compose(this.p, this.q, this.sc)
    this.wires.setMatrixAt(i, this.m)
  }

  /**
   * 東京都内歩行者信号のワイヤー: 上側の棒の先端から電柱の最上部30cm下へ、
   * 車用と同じ約30度の角度で張る（棒の高さから逆算した取付位置）。
   */
  private putPedWire(i: number, s: Site): void {
    const rodY = PED_Y + 0.62
    const poleY = POLE_H - 0.3
    // 約30度: 水平距離 = 高さ差 / tan(30°)。棒の先端側に付ける
    const dx = (poleY - rodY) / Math.tan(Math.PI / 6)
    const x0 = BACK + dx
    const dz = s.poleLat - (s.poleLat + 0.24)
    const ddx = BACK - x0
    const dy = poleY - rodY
    const len = Math.hypot(ddx, dy, dz)
    const tilt = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(ddx / len, dy / len, dz / len),
    )
    this.e.set(0, s.yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e).multiply(tilt)
    const fx = s.rz, fz = -s.rx
    const midX = (x0 + BACK) / 2
    const midZ = s.poleLat + 0.12
    this.p.set(s.x + fx * midX + s.rx * midZ, s.y + (rodY + poleY) / 2, s.z + fz * midX + s.rz * midZ)
    this.sc.set(1, len, 1)
    this.m.compose(this.p, this.q, this.sc)
    this.pedWiresTokyo.setMatrixAt(i, this.m)
  }

  /** 道府県式の補助棒: 電柱下部（腕の約1.3m下）から信号機下側へ斜めに伸ばす */
  private putBrace(i: number, s: Site): void {
    const y0 = ARM_Y - 1.3
    const y1 = ARM_Y - 0.28
    const z1 = s.headLat - 0.2
    const dz = z1 - s.poleLat
    const dy = y1 - y0
    const len = Math.hypot(dy, dz)
    const tilt = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, dy / len, dz / len),
    )
    this.e.set(0, s.yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e).multiply(tilt)
    const fx = s.rz, fz = -s.rx
    const midZ = (s.poleLat + z1) / 2
    const midY = (y0 + y1) / 2
    this.p.set(s.x + fx * BACK + s.rx * midZ, s.y + midY, s.z + fz * BACK + s.rz * midZ)
    this.sc.set(1, len, 1)
    this.m.compose(this.p, this.q, this.sc)
    this.bracesOther.setMatrixAt(i, this.m)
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
    let tokyoK = 0
    let tokyoFarK = 0
    let wireK = 0
    let armTokyoK = 0
    let armOtherK = 0
    let otherK = 0
    let lampK = 0
    let lampFarK = 0
    let pedK = 0
    let pedTokyoK = 0
    this.pedIndex.length = 0
    this.pedTokyoIndex.length = 0
    this.pedLampIndex.length = 0
    this.lampIndex.length = 0
    this.lampNear.length = 0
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
      if (s.tokyo) this.put(this.arms, armTokyoK++, s, BACK, ARM_Y, s.poleLat + len / 2, this.sc)
      else this.put(this.armsOther, armOtherK++, s, BACK, ARM_Y, s.poleLat + len / 2, this.sc)
      const near = (s.x - x) ** 2 + (s.z - z) ** 2 < DETAIL_SHOW * DETAIL_SHOW
      if (near) {
        this.lampIndex.push(lampK++)
        this.lampNear.push(true)
      } else {
        this.lampIndex.push(lampFarK++)
        this.lampNear.push(false)
      }
      if (s.tokyo) {
        if (near) {
          for (const im of this.headsTokyo) this.put(im, tokyoK, s, 0, ARM_Y, s.headLat)
          this.putWire(wireK++, s, armEnd)
          tokyoK++
        } else {
          // 遠距離簡略版はレンズ間の線・へこみを省略（フードとワイヤーは残す）
          for (const im of this.headsTokyoFar) this.put(im, tokyoFarK, s, 0, ARM_Y, s.headLat)
          this.putWire(wireK++, s, armEnd)
          tokyoFarK++
        }
      } else {
        // 道府県式は東京式より約10%小さく、下向きに10度傾く（東京は0度）
        this.sc.set(OTHER_SCALE, OTHER_SCALE, OTHER_SCALE)
        for (const im of this.headsOther) this.put(im, otherK, s, 0, ARM_Y, s.headLat, this.sc, OTHER_TILT)
        this.putBrace(otherK, s)
        // ワイヤーは約45度になる位置（電柱から高さ差ぶん）で支持棒に付ける
        const wireAttach = Math.min(armEnd, s.poleLat + (POLE_H - 0.3 - ARM_Y) / Math.tan((SIGNAL_OTHER_WIRE_DEG * Math.PI) / 180))
        this.putWire(wireK++, s, wireAttach)
        otherK++
      }
      // 歩行者用（道路を渡る人の方 = 右を向く）。柱の右側に付ける。近いものだけ詰める
      if ((s.x - x) ** 2 + (s.z - z) ** 2 < PED_SHOW * PED_SHOW) {
        if (s.tokyo) {
          // 上側の棒から吊るし、横に「自転車歩行者専用」の板、棒の上に約30度のワイヤー
          this.put(this.pedsTokyo, pedTokyoK, s, BACK, PED_Y, s.poleLat + 0.24)
          this.put(this.pedRodsTokyo, pedTokyoK, s, BACK + 0.1, PED_Y + 0.62, s.poleLat + 0.24)
          this.putPedWire(pedTokyoK, s)
          this.put(this.pedSignsTokyo, pedTokyoK, s, BACK + 0.58, PED_Y, s.poleLat + 0.3)
          this.put(this.pedCountdown, pedTokyoK, s, BACK + 0.16, PED_Y, s.poleLat + 0.24 + 0.095)
          this.pedTokyoIndex.push(pedTokyoK)
          pedTokyoK++
        } else {
          for (const im of this.peds) this.put(im, pedK, s, BACK, PED_Y, s.poleLat + 0.24)
          // 東京以外は標識なし（残り時間粒と自転車歩行者専用標識は都内のみ）
          this.pedTokyoIndex.push(-1)
          pedK++
        }
        this.pedIndex.push(s.tokyo ? pedTokyoK - 1 : pedK - 1)
        this.pedLampIndex.push(pedK + pedTokyoK - 1)
      } else {
        this.pedIndex.push(-1)
        this.pedTokyoIndex.push(-1)
        this.pedLampIndex.push(-1)
      }
      range = Math.max(range, Math.hypot(s.x - gx, s.y - gy, s.z - gz))
      k++
    }
    for (const im of this.poles) {
      im.count = k
      this.upload(im.instanceMatrix, k)
    }
    this.arms.count = armTokyoK
    this.upload(this.arms.instanceMatrix, armTokyoK)
    this.armsOther.count = armOtherK
    this.upload(this.armsOther.instanceMatrix, armOtherK)
    this.bracesOther.count = otherK
    this.upload(this.bracesOther.instanceMatrix, otherK)
    for (const im of this.headsTokyo) {
      im.count = tokyoK
      this.upload(im.instanceMatrix, tokyoK)
    }
    for (const im of this.headsTokyoFar) {
      im.count = tokyoFarK
      this.upload(im.instanceMatrix, tokyoFarK)
    }
    this.wires.count = wireK
    this.upload(this.wires.instanceMatrix, wireK)
    for (const im of this.headsOther) {
      im.count = otherK
      this.upload(im.instanceMatrix, otherK)
    }
    for (const im of this.peds) {
      im.count = pedK
      this.upload(im.instanceMatrix, pedK)
    }
    this.pedSigns.count = 0
    for (const im of [this.pedsTokyo, this.pedRodsTokyo, this.pedWiresTokyo, this.pedSignsTokyo, this.pedCountdown]) {
      im.count = pedTokyoK
      this.upload(im.instanceMatrix, pedTokyoK)
    }
    this.lamps.count = lampK
    this.lampsFar.count = lampFarK
    this.pedLamps.count = pedTokyoK
    this.pedLampsOther.count = pedK
    for (const im of [...this.poles, this.arms, this.armsOther, this.bracesOther, this.wires, ...this.headsTokyo, ...this.headsTokyoFar, ...this.headsOther, ...this.peds, this.pedsTokyo, this.pedRodsTokyo, this.pedWiresTokyo, this.pedSignsTokyo, this.pedCountdown, this.pedSigns, this.lamps, this.lampsFar, this.pedLamps, this.pedLampsOther]) {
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
    for (let i = 0; i < this.active.length; i++) {
      const s = this.active[i]
      const st = ctl.state(s.edge, simTime)
      // 運転席から見て左から 青・黄・赤。道府県式は約10%小さい分、灯の間隔と大きさも縮める
      const hs = s.tokyo ? 1 : OTHER_SCALE
      const sc = this.sc.set(hs, hs, hs)
      const lampMesh = this.lampNear[i] ? this.lamps : this.lampsFar
      const li = this.lampIndex[i]
      // 道府県式は下向き10度。灯の位置も灯器中心まわりに回す
      const pitch = s.tokyo ? 0 : OTHER_TILT
      const ldx = (-HEAD.d / 2 - 0.004) * hs
      this.put(
        lampMesh, li, s,
        ldx * Math.cos(pitch),
        ARM_Y + ldx * Math.sin(pitch),
        s.headLat + (st - 1) * HEAD.gap * hs,
        sc, pitch,
      )
      lampMesh.setColorAt(li, this.colors[st])
      // 歩行者用: 車が赤の間が青（下の灯）で、車が青になる前に青点滅→赤（上の灯）。
      // 点滅の消えている瞬間は下の灯を暗くする。近いものだけ詰めてある
      const pi = this.pedIndex[i]
      if (pi >= 0) {
        const ped = ctl.pedState(s.edge, simTime)
        const lower = ped !== 'stop'
        // 東京都内は灯が左寄り（右側に残り時間粒の帯）
        const lampDx = s.tokyo ? BACK - 0.08 : BACK
        const pedLampMesh = s.tokyo ? this.pedLamps : this.pedLampsOther
        this.put(pedLampMesh, pi, s, lampDx, PED_Y + (lower ? -0.19 : 0.19), s.poleLat + 0.24 + 0.095, this.one)
        pedLampMesh.setColorAt(pi, ped === 'off' ? DARK : this.pedColors[lower ? 0 : 1])
        const ti = this.pedTokyoIndex[i]
        if (ti >= 0) {
          // 残り時間粒: 車が赤の間は歩行者青の残り、車が青・黄の間は歩行者赤の残り。
          // 40秒を満量として粒が減っていく
          const ph = ctl.phase(s.edge, simTime)
          const remain = Math.min(1, Math.max(0, ph.remain / 40))
          this.pedCountdownRemain.setX(ti, remain)
          this.pedCountdown.setColorAt(ti, ped === 'off' ? DARK : this.pedColors[lower ? 0 : 1])
        }
      }
    }
    this.upload(this.lamps.instanceMatrix, this.lamps.count)
    this.upload(this.lampsFar.instanceMatrix, this.lampsFar.count)
    this.upload(this.pedLamps.instanceMatrix, this.pedLamps.count)
    this.upload(this.pedLampsOther.instanceMatrix, this.pedLampsOther.count)
    if (this.lamps.instanceColor) this.upload(this.lamps.instanceColor, this.lamps.count)
    if (this.lampsFar.instanceColor) this.upload(this.lampsFar.instanceColor, this.lampsFar.count)
    if (this.pedLamps.instanceColor) this.upload(this.pedLamps.instanceColor, this.pedLamps.count)
    if (this.pedLampsOther.instanceColor) this.upload(this.pedLampsOther.instanceColor, this.pedLampsOther.count)
    this.upload(this.pedCountdownRemain, this.pedCountdown.count)
    if (this.pedCountdown.instanceColor) this.upload(this.pedCountdown.instanceColor, this.pedCountdown.count)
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
  // uv は残す（消灯レンズの LED 粒マスクが円の uv を使う）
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
 * LED の粒マスク。粒を1個ずつ作らず、粒の形の穴を空けた黒い板で
 * 発光面を覆うのと同じ見た目をシェーダーで作る（レンズ直径270mmに
 * 約22粒、粒径約8mm）。画面上で粒が潰れる遠方では fwidth で平均の
 * 被覆率（約0.32）へ寄せるので、モアレにならず近距離だけ粒が見える。
 * uv はレンズの円を 0..1 に写したもの（CircleGeometry の uv）。
 */
const LED_GLSL = /* glsl */ `
float ledDotMask(vec2 uv) {
  vec2 p = (uv - 0.5) * 22.0;
  p.x += mod(floor(p.y + 0.5), 2.0) * 0.5;
  vec2 g = p - floor(p + 0.5);
  float d = length(g);
  float aa = fwidth(p.x) + fwidth(p.y);
  float dotM = 1.0 - smoothstep(0.30 - aa, 0.34 + aa, d);
  float fade = 1.0 - smoothstep(0.25, 0.7, aa);
  return mix(0.32, dotM, fade);
}
`

/** 点灯中の灯: 粒だけ明るく、粒の間は黒い板で遮る */
function applyLedPatch(mat: THREE.MeshBasicMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLedUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLedUv = uv;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vLedUv;\n${LED_GLSL}`)
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.rgb *= mix(0.04, 2.0, ledDotMask(vLedUv));',
      )
  }
  mat.customProgramCacheKey = () => 'signal-led'
}

/**
 * 消灯中のレンズ（頂点色がほぼ黒の面）: 粒が僅かに浮き、斜めの映り込みが入る。
 * 筐体・フード・継ぎ目の面は色が明るいので対象外。
 */
function applyLensPatch(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLedUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLedUv = uv;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec2 vLedUv;\n${LED_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        if (max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)) < 0.08) {
          float m = ledDotMask(vLedUv);
          float sheen = smoothstep(0.4, 0.0, abs(vLedUv.x + vLedUv.y - 1.2)) * 0.045;
          diffuseColor.rgb = vec3(0.008, 0.009, 0.01) + vec3(0.045, 0.05, 0.055) * m + sheen;
        }`,
      )
  }
  mat.customProgramCacheKey = () => 'signal-lens'
}

const BEZEL = new THREE.Color(0.5, 0.52, 0.53)
const SEAM = new THREE.Color(0.12, 0.12, 0.13)
const DENT = new THREE.Color(0.18, 0.19, 0.2)

/**
 * 車の信号の灯器（薄型の LED 信号）。中心が原点、表は -x。
 *
 * 東京都内（tokyo）: レンズごとのモジュール3個を並べ、レンズ同士の間に
 * 線（継ぎ目）と、その上下に小さいへこみ（ねじの窪み）がある。
 * フードは薄い筒が約10cm前に出る。
 * 東京を除く道府県: 全体を一枚の板で作り角が少し丸く、レンズの間に
 * 何もなくフードも完全に無い。大きさは呼び出し側で約10%縮める。
 *
 * 黒い3つの灯（点いている灯は別に上から重ねる）と、後ろの取り付け金具。
 */
export function signalHeadGeometry(tokyo: boolean, detail = true): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  if (tokyo && detail) {
    // レンズごとのモジュール（間に8mmの継ぎ目が線として見える）
    for (const z of [-HEAD.gap, 0, HEAD.gap]) {
      const box = new THREE.BoxGeometry(HEAD.d, HEAD.h, HEAD.gap - 0.008)
      box.translate(0, 0, z)
      parts.push(paint(box, GRAY))
    }
    for (const z of [-HEAD.gap / 2, HEAD.gap / 2]) {
      // 継ぎ目の奥の暗い線
      const seam = new THREE.BoxGeometry(0.01, HEAD.h, 0.008)
      seam.translate(-HEAD.d / 2 + 0.006, 0, z)
      parts.push(paint(seam, SEAM))
      // 線の上下の小さいへこみ
      for (const y of [-0.155, 0.155]) {
        const dent = new THREE.CircleGeometry(0.013, 10)
        dent.rotateY(-Math.PI / 2)
        dent.translate(-HEAD.d / 2 - 0.001, y, z)
        parts.push(paint(dent, DENT))
      }
    }
  } else if (tokyo) {
    // 遠距離簡略版: レンズ間の線・へこみを省略した一つの箱（フードは残す）
    parts.push(paint(new THREE.BoxGeometry(HEAD.d, HEAD.h, HEAD.w), GRAY))
  } else {
    // 一枚板（角は少し丸い）
    // bevel の張り出し分を引いて、仕上がりが HEAD の大きさになるようにする
    const w = HEAD.w / 2 - 0.012
    const h = HEAD.h / 2 - 0.012
    const r = 0.06
    const shape = new THREE.Shape()
    shape.moveTo(-w + r, -h)
    shape.lineTo(w - r, -h)
    shape.quadraticCurveTo(w, -h, w, -h + r)
    shape.lineTo(w, h - r)
    shape.quadraticCurveTo(w, h, w - r, h)
    shape.lineTo(-w + r, h)
    shape.quadraticCurveTo(-w, h, -w, h - r)
    shape.lineTo(-w, -h + r)
    shape.quadraticCurveTo(-w, -h, -w + r, -h)
    const plate = new THREE.ExtrudeGeometry(shape, {
      depth: HEAD.d - 0.03,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.012,
      bevelSegments: 1,
      steps: 1,
    })
    plate.rotateY(Math.PI / 2) // 板の幅を z、厚みを x へ（表は -x）
    plate.translate(-HEAD.d / 2 + 0.015, 0, 0)
    parts.push(paint(plate, GRAY))
  }
  for (const z of [-HEAD.gap, 0, HEAD.gap]) {
    const off = new THREE.CircleGeometry(HEAD.r, 24)
    off.rotateY(-Math.PI / 2)
    off.translate(-HEAD.d / 2 - 0.002, 0, z)
    parts.push(paint(off, DARK))
    // レンズの縁の輪
    const bezel = new THREE.RingGeometry(HEAD.r, HEAD.r + 0.02, 24)
    bezel.rotateY(-Math.PI / 2)
    bezel.translate(-HEAD.d / 2 - 0.003, 0, z)
    parts.push(paint(bezel, BEZEL))
    if (tokyo) {
      // フード: 灯の上半分を覆う薄い筒（前に約10cm）
      const visor = new THREE.CylinderGeometry(HEAD.r + 0.028, HEAD.r + 0.028, 0.1, 16, 1, true, 0, Math.PI)
      visor.rotateZ(Math.PI / 2)
      visor.translate(-HEAD.d / 2 - 0.05, 0, z)
      parts.push(paint(visor, GRAY))
    }
  }
  // 腕への取り付け金具（灯器の後ろ、腕の高さ）
  const bracket = new THREE.BoxGeometry(0.16, 0.16, 0.12)
  bracket.translate(HEAD.d / 2 + 0.07, 0, 0)
  parts.push(paint(bracket, GRAY))
  return merge(parts)
}

/**
 * 東京都内の歩行者信号の残り時間粒。2列×12段の粒が、残り割合（aRemain）に
 * 合わせて下から減っていく。粒の間は黒い板で遮るマスク方式。
 */
function applyCountdownPatch(mat: THREE.MeshBasicMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRemain;\nvarying vec2 vCdUv;\nvarying float vRemain;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCdUv = uv;\nvRemain = aRemain;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vCdUv;\nvarying float vRemain;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 grid = vec2(2.0, 12.0);
          vec2 cell = floor(vCdUv * grid);
          vec2 f = fract(vCdUv * grid) - 0.5;
          float dotM = 1.0 - smoothstep(0.3, 0.38, length(f));
          float lit = step(cell.y + 0.5, vRemain * grid.y);
          diffuseColor.rgb *= mix(0.03, 1.6, dotM * lit);
        }`,
      )
  }
  mat.customProgramCacheKey = () => 'signal-countdown'
}

/**
 * 東京都内の歩行者用灯器（縦型、上が赤・下が青、右側に残り時間粒の帯）。
 * 中心が原点、表は +z。上側の棒から吊るす金具付き。
 */
function pedGeometryTokyo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const box = new THREE.BoxGeometry(0.44, 0.9, 0.16)
  parts.push(paint(box, GRAY))
  for (const y of [0.19, -0.19]) {
    const off = new THREE.PlaneGeometry(0.26, 0.26)
    off.translate(-0.08, y, 0.082)
    parts.push(paint(off, DARK))
    const visor = new THREE.BoxGeometry(0.3, 0.015, 0.1)
    visor.translate(-0.08, y + 0.15, 0.13)
    parts.push(paint(visor, GRAY))
  }
  // 残り時間粒の帯（右側の暗い縦帯。粒は別メッシュで重ねる）
  const strip = new THREE.PlaneGeometry(0.1, 0.8)
  strip.translate(0.16, 0, 0.082)
  parts.push(paint(strip, DARK))
  // 上側の棒から吊るす金具
  for (const x of [-0.12, 0.12]) {
    const hanger = new THREE.BoxGeometry(0.04, 0.2, 0.04)
    hanger.translate(x, 0.55, 0)
    parts.push(paint(hanger, GRAY))
  }
  const bracket = new THREE.BoxGeometry(0.1, 0.5, 0.12)
  bracket.translate(0, 0, -0.14)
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
  // 支えは上下の二か所で、灯器の上下で90度に曲がって柱へ付く（ワイヤーはない）
  for (const dir of [1, -1]) {
    const arm = new THREE.BoxGeometry(0.05, 0.05, 0.22)
    arm.translate(0, dir * 0.32, -0.17)
    parts.push(paint(arm, GRAY))
    const leg = new THREE.BoxGeometry(0.05, 0.28, 0.05)
    leg.translate(0, dir * 0.2, -0.26)
    parts.push(paint(leg, GRAY))
  }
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

/** 東京都内の歩行者信号の横の板「自転車歩行者専用」（白地・青枠・青文字の縦長板） */
function pedSignTextureTokyo(): THREE.CanvasTexture {
  const W = 128
  const H = 328
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#f4f6f6'
  ctx.fillRect(0, 0, W, H)
  ctx.strokeStyle = NAVY
  ctx.lineWidth = 6
  ctx.strokeRect(6, 6, W - 12, H - 12)
  ctx.fillStyle = NAVY
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = FONT(38)
  const text = '自転車歩行者専用'
  for (let i = 0; i < text.length; i++) ctx.fillText(text[i], W / 2, 34 + i * 40)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

/**
 * 東京以外の歩行者灯（電球式の中身だけ LED 交換）の人の形。
 * 面全体が薄く発光し、人の形が明るく抜ける絵を instanceColor で色付けする。
 */
function pedPictogramTexture(): THREE.CanvasTexture {
  const S = 128
  const c = document.createElement('canvas')
  c.width = S
  c.height = S
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#2a2a2a'
  ctx.fillRect(0, 0, S, S)
  ctx.strokeStyle = '#ffffff'
  ctx.fillStyle = '#ffffff'
  ctx.lineCap = 'round'
  // 頭
  ctx.beginPath()
  ctx.arc(S * 0.52, S * 0.16, S * 0.09, 0, Math.PI * 2)
  ctx.fill()
  // 胴・腕・脚（歩く姿）
  ctx.lineWidth = S * 0.11
  ctx.beginPath()
  ctx.moveTo(S * 0.5, S * 0.27)
  ctx.lineTo(S * 0.46, S * 0.55)
  ctx.stroke()
  ctx.lineWidth = S * 0.09
  ctx.beginPath()
  ctx.moveTo(S * 0.49, S * 0.34)
  ctx.lineTo(S * 0.3, S * 0.52)
  ctx.moveTo(S * 0.49, S * 0.34)
  ctx.lineTo(S * 0.68, S * 0.48)
  ctx.moveTo(S * 0.46, S * 0.55)
  ctx.lineTo(S * 0.32, S * 0.78)
  ctx.lineTo(S * 0.3, S * 0.94)
  ctx.moveTo(S * 0.46, S * 0.55)
  ctx.lineTo(S * 0.62, S * 0.72)
  ctx.lineTo(S * 0.76, S * 0.9)
  ctx.stroke()
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}
