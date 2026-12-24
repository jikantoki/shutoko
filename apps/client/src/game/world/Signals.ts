/**
 * 一般道の信号機。MOB と同じ信号のタイミング（signalState）で色が変わる。
 *
 * 信号のある交差点に入るエッジごとに、停止線の手前の左側の歩道に柱を立て、
 * そこから道路の上へ横に腕を伸ばして横型の信号を掛ける（東京の街なかの、灰色の柱と腕の信号機）。
 *
 *   柱       … 灰色の鋼管（高さ 7.2m、上ほど細い）。左側の歩道の上（車道の端から歩道の幅の半分ほど外）
 *   腕       … 柱から左の車線の上（柱から 3m 以上）まで横に伸びる鋼管。
 *              表裏2台の灯器がある所では、表向き・裏向きはそれぞれ別の物体で、
 *              高さも左右の位置も変えず完全に揃え、前後方向だけ離して背中合わせに
 *              する（2026-12-24 ユーザー訂正。一度は実写リファレンスに寄せて
 *              上下オフセット形にしたが、高さ・左右は揃えるのが正）。腕は2台の
 *              背面の間（平面で見て背面同士の真ん中）を通り、同じ取付位置で
 *              両方を固定する。以前は前後の間隔が足りず背中合わせに重なって
 *              いたため、腕が反対側灯器の前面を横切り、取付金具が互いの筐体に
 *              食い込んで、反対側のレンズ色が透ける・リングが二重に見える
 *              表示崩れが出ていた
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
 *              信号機下側へ斜め向きの補助棒が入る。補助棒の先端は信号機本体の
 *              丁度中央に来て、ワイヤーの先端も同じ場所に来る（2026-12-24 実写比較で
 *              先端が飛び出していた／ワイヤーが信号機を支えていなかったのを修正。
 *              都内もワイヤー先端は灯器中央に合わせる）。
 *              遠距離（DETAIL_SHOW より遠く）の簡略版は LED 粒とレンズ間の線を
 *              省略する程度に留め、近距離と見た目が大きく変わらないようにする。
 *              LED の粒は1個ずつ作らず、粒の形の穴を空けた黒い板でマスクする
 *              シェーダー（ledDotMask）で描く。画面上で粒が1ピクセル以下に潰れる遠方だけ
 *              fwidth で平均色へ寄せるので、モアレにならず負荷もほぼ変わらない
 *   交差点名 … 名前のある交差点では、灯器の左側で腕の上に白い板（紺色の文字、下に英語表記）。
 *              東京以外は板を約10%小さくし、左上に自治体名を表示する
 *   歩行者用 … 柱の 2.5m あたりに、道路を渡る人に向けた縦型の灯器（上が赤・下が青の人の形の灯）と、
 *              東京以外は電柱から上下二本の横棒が伸びて灯器の上下に90度に曲がって付き、
 *              電球式の中身だけ LED に交換した形（面が発光し人の形が明るく抜ける）。
 *              「自転車歩行者専用」の板は東京都内だけ。東京都内は上棒一本から
 *              吊り下げられ、車両用信号機の電柱から少し距離を置いて配置され、
 *              横に白地・青枠・青文字の「自転車歩行者専用」の縦長板、
 *              歩行者のマーク部分と残り秒数粒だけが光る（面全体は光らない）。
 *              残り秒数粒は反対側の段（赤なら下段・青なら上段）の左右のフチに出て、
 *              最初は全て点灯し待ち時間に合わせて上から順に消える。点滅中は出ない、
 *              棒の上に車用と同じ約30度のワイヤーが付く。車の信号が赤の間が青で、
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
import { signalSignGlow } from './roadMarkings/markingRules.ts'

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
const CAPACITY = 4500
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
const MOVE = 25
/** 東京を除く道府県の灯器は東京式より約10%小さい */
export const SIGNAL_OTHER_SCALE = 0.9
const OTHER_SCALE = SIGNAL_OTHER_SCALE
/** 東京都内歩行者信号の、車両用信号機の電柱からの距離（進む向きへ） */
export const PED_TOKYO_OFFSET = 0.75
/**
 * 表裏ペアの前後間隔（中心同士）。表向き・裏向きで高さも左右の位置も
 * 変えず、離すのは前後方向だけ（2026-12-24 ユーザー訂正）。腕は灯器中心
 * から BACK だけ後ろを通るので、間隔をその2倍にすると腕が2台の背面の
 * ちょうど真ん中を通り、筐体・裏蓋カバー・取付金具は互いに重ならない。
 */
export function signalPairSeparation(): number {
  return BACK * 2
}
/** 腕の高さ。灯器の下端より少し下で、平面で見ると2台の背面の間を通る */
export function signalArmY(tokyo: boolean): number {
  return ARM_Y - (HEAD.h * (tokyo ? 1 : OTHER_SCALE)) / 2 - 0.065
}
/** 灯器中心の高さ。表裏ペアでも片面でも同じ（高さは変えない） */
export function signalHeadCenterY(): number {
  return ARM_Y
}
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
  /** 東京以外の信号機名プレート左上の自治体名（都内・不明は空） */
  city: string
  /** 交差点名の板の幅・高さ（名前がなければ 0） */
  signW: number
  signH: number
  /** 東京都内か（灯器の形が違う。行政界データが無ければ true = 東京式） */
  tokyo: boolean
  /** 配置（左奥が基本。条件で右手前・左手前・右奥が付く） */
  place: SignalPlace
  /** 交差点名の板と歩行者用を付ける代表か（重複させない） */
  primary: boolean
  /**
   * 右手前が対向車用左奥と柱・腕を共有し、その裏側に貼られているか。
   * 共有時は柱・腕・ワイヤー・補助棒をこちらでは描かない（対向側が描く）
   */
  sharedPole: boolean
  /** 灯器中心の前後ずれ（共有時は腕が前面を横切らないよう対向灯器から離す） */
  headDx: number
  /** 歩行者信号機だけの配置か（中央分離帯のある大きな道路の左手前。車両用灯器は出さない） */
  pedOnly: boolean
}

export type SignalPlace = 'farLeft' | 'nearRight' | 'nearLeft' | 'farRight' | 'nearMedian' | 'nearLeftPed'

/**
 * 車両用信号機の配置（全国共通、2026-12-24 実写比較）。
 * 基本は左奥（交差点を超えてすぐ）と右手前。片道2車線以上かつ
 * 時速50km以上では左手前（停止線すぐ）にも付ける。中央分離帯が
 * ある大きな道路（片道2車線以上）は左手前を歩行者信号機だけにし、
 * 車両用は左奥と中央分離帯の手前（分離帯の先端付近）に付ける。
 * 中央分離帯があっても1車線等の狭い道は従来どおり左奥と左手前。
 * 生活道路（1車線・40km/h以下）は左奥だけ。生活道路を除く一方通行は右手前を
 * 表示せず左奥と右奥。表示側だけの切り替えで、MOB の停止判定や
 * 信号の色・位相（同一交差点で共通）には影響しない。
 */
export function signalPlacements(e: { simLanes: number; limit: number; oneway: boolean; median: boolean }): SignalPlace[] {
  const living = e.simLanes <= 1 && e.limit <= 40
  if (living) return ['farLeft']
  const nearLeft = e.simLanes >= 2 && e.limit >= 50
  if (e.median) return e.simLanes >= 2 ? ['farLeft', 'nearMedian', 'nearLeftPed'] : ['farLeft', 'nearLeft']
  if (e.oneway) return nearLeft ? ['farLeft', 'farRight', 'nearLeft'] : ['farLeft', 'farRight']
  return nearLeft ? ['farLeft', 'nearRight', 'nearLeft'] : ['farLeft', 'nearRight']
}

/**
 * 右側配置（右手前・右奥）の灯器の横位置。左奥の腕の長さ
 * （柱から灯器中心まで）をそのまま鏡写しにする。右手前は対向車用
 * 左奥と柱を共有してその裏側に貼るのが基本で、対向側が生成されず
 * 右手前だけになる場合も、電柱からの長さはこの計算で決める
 * （2026-12-24 実写比較。以前は右端車線の位置を使っていたため、
 * 対面通行では灯器が対向車線側に来て腕が道路幅いっぱいに伸びていた）。
 */
export function signalRightHeadLat(poleLat: number, armLength: number): number {
  return poleLat - armLength
}

export class Signals {
  readonly root = new THREE.Group()
  private sites: Site[] = []
  private planned = new Set<number>()
  private net: RoadNetwork
  private boundaries: BoundaryIndex | null
  private namedGrid = new Map<number, { x: number; z: number; name: string; en: string }[]>()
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
  /** 灯器中央から電柱最上部30cm下への斜めワイヤー（都内・道府県とも先端は灯器中央） */
  private wires: THREE.InstancedMesh
  private headsTokyo: THREE.InstancedMesh[]
  /** 東京都内の遠距離簡略版（レンズ間の線・へこみ省略） */
  private headsTokyoFar: THREE.InstancedMesh[]
  private headsOther: THREE.InstancedMesh[]
  /** 共有ペアの裏向き灯器（反対向き・別物体。高さ・左右は表向きと同一） */
  private headsTokyoRear: THREE.InstancedMesh[]
  private headsTokyoFarRear: THREE.InstancedMesh[]
  private headsOtherRear: THREE.InstancedMesh[]
  private peds: THREE.InstancedMesh[]
  /** 東京都内の歩行者信号（吊り棒・ワイヤー・残り秒数粒・横の標識） */
  private pedsTokyo: THREE.InstancedMesh
  private pedRodsTokyo: THREE.InstancedMesh
  private pedWiresTokyo: THREE.InstancedMesh
  private pedSignsTokyo: THREE.InstancedMesh
  private pedCountdown: THREE.InstancedMesh
  private pedCountdownRemain: THREE.InstancedBufferAttribute
  private pedSigns: THREE.InstancedMesh
  /** 東京以外の歩行者信号の上下二本の横棒（灯器の上下で90度に曲がる） */
  private pedRodsOther: THREE.InstancedMesh
  private pedLampKind: THREE.InstancedBufferAttribute
  private pedLampStyle: THREE.InstancedBufferAttribute
  /** 近距離の点灯灯（LED粒マスクあり）と遠距離の点灯灯（粒なし） */
  private lamps: THREE.InstancedMesh
  private lampsFar: THREE.InstancedMesh
  /** active の各サイトが点灯灯インスタンスの何番目かと、近距離（粒あり）か */
  private lampIndex: number[] = []
  private lampNear: boolean[] = []
  private pedLamps: THREE.InstancedMesh
  private names = new Map<Site, THREE.Group>()
  /** 交差点名の板の裏側・側面（シルバーの金属板。夜間の発光は表だけ） */
  private silverMat = new THREE.MeshStandardMaterial({ color: 0xb9bdc4, roughness: 0.35, metalness: 0.85 })
  private nameTex = new Map<string, { tex: THREE.CanvasTexture; refs: number }>()
  private nameMat = new Map<string, THREE.MeshStandardMaterial>()
  /** 交差点名板・歩行者信号補助標識の夜間発光 */
  private signGlow = signalSignGlow(0)
  private pedSignMat: THREE.MeshStandardMaterial | null = null
  private pedSignTokyoMat: THREE.MeshStandardMaterial | null = null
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
  private pedColors = [new THREE.Color(0.1, 1.35, 0.95), new THREE.Color(1.6, 0.12, 0.08)]

  constructor(net: RoadNetwork, boundaries?: BoundaryIndex | null) {
    this.net = net
    this.boundaries = boundaries ?? null
    // 名前のある信号の点（交差点名の板を掛ける）
    const named: { x: number; z: number; name: string; en: string }[] = []
    for (const p of net.points) {
      if (p.kind === 'traffic_signals' && p.name) named.push({ x: p.x, z: p.z, name: p.name, en: p.en ?? '' })
    }
    const NCELL = 40
    const ngrid = this.namedGrid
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

    for (const e of net.groundEdges) this.addSite(e)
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
    this.headsTokyoRear = partMeshes('signal/head', signalHeadGeometry(true, true), headMat)
    this.headsTokyoFarRear = [new THREE.InstancedMesh(signalHeadGeometry(true, false), headMat, CAPACITY)]
    this.headsOtherRear = [new THREE.InstancedMesh(signalHeadGeometry(false, true), headMat, CAPACITY)]
    this.peds = partMeshes('signal/ped-head', pedGeometry(), headMat)
    const signTex = pedSignTexture()
    const pedSign = new THREE.PlaneGeometry(0.27, 0.52)
    this.pedSignMat = new THREE.MeshStandardMaterial({
      map: signTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: this.signGlow,
    })
    this.pedSigns = new THREE.InstancedMesh(pedSign, this.pedSignMat, CAPACITY)
    this.pedsTokyo = new THREE.InstancedMesh(pedGeometryTokyo(), headMat, CAPACITY)
    this.pedRodsTokyo = new THREE.InstancedMesh(pedRodTokyoGeometry(), metal, CAPACITY)
    const pedWireGeo = paint(new THREE.CylinderGeometry(0.007, 0.007, 1, 5), SEAM)
    this.pedWiresTokyo = new THREE.InstancedMesh(pedWireGeo, metal, CAPACITY)
    const tokyoSignTex = pedSignTextureTokyo()
    this.pedSignTokyoMat = new THREE.MeshStandardMaterial({
      map: tokyoSignTex, roughness: 0.6, emissive: 0xffffff, emissiveMap: tokyoSignTex, emissiveIntensity: this.signGlow,
    })
    this.pedSignsTokyo = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.28, 0.72),
      this.pedSignTokyoMat,
      CAPACITY,
    )
    const countdownGeo = new THREE.PlaneGeometry(0.26, 0.26)
    this.pedCountdownRemain = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY), 1)
    countdownGeo.setAttribute('aRemain', this.pedCountdownRemain)
    const countdownMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true, depthWrite: false })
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
    this.pedRodsOther = new THREE.InstancedMesh(pedRodsOtherGeometry(), metal, CAPACITY)
    const pedLamp = new THREE.PlaneGeometry(0.22, 0.22) // 表が +z
    this.pedLampKind = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY), 1)
    this.pedLampStyle = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY), 1)
    pedLamp.setAttribute('aPedKind', this.pedLampKind)
    pedLamp.setAttribute('aPedStyle', this.pedLampStyle)
    const pedLampMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
    applyPedLampPatch(pedLampMat)
    this.pedLamps = new THREE.InstancedMesh(pedLamp, pedLampMat, CAPACITY)
    for (const im of [...this.poles, this.arms, this.armsOther, this.bracesOther, this.wires, ...this.headsTokyo, ...this.headsTokyoFar, ...this.headsOther, ...this.headsTokyoRear, ...this.headsTokyoFarRear, ...this.headsOtherRear, ...this.peds, this.pedsTokyo, this.pedRodsTokyo, this.pedWiresTokyo, this.pedSignsTokyo, this.pedCountdown, this.pedSigns, this.pedRodsOther, this.lamps, this.lampsFar, this.pedLamps]) {
      im.count = 0
      // 中身は選び直しのたびに入れ替わるので、refresh で boundingSphere を
      // 表示範囲に合わせて更新する（視錐台・影カメラの両方で切れる）
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
      this.root.add(im)
    }
    for (const im of this.poles) im.castShadow = true
    // 腕は細い管で影は1テクセル以下になるので落とさない（柱と灯器の影は残す）
    for (const im of [...this.headsTokyo, ...this.headsTokyoFar, ...this.headsOther, ...this.headsTokyoRear, ...this.headsTokyoFarRear, ...this.headsOtherRear]) im.castShadow = true
    // 色の配列を最初に作っておく
    this.lamps.setColorAt(0, this.colors[0])
    this.lampsFar.setColorAt(0, this.colors[0])
    this.pedLamps.setColorAt(0, this.pedColors[0])
    this.pedCountdown.setColorAt(0, this.pedColors[0])
  }

  private nameNear(x: number, z: number) {
    const NCELL = 40
    const nkey = (a: number, b: number) => (Math.floor(a / NCELL) + 32768) * 65536 + (Math.floor(b / NCELL) + 32768)
    let best: { x: number; z: number; name: string; en: string } | null = null
    let bd = 18
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const n of this.namedGrid.get(nkey(x + dx * NCELL, z + dz * NCELL)) ?? []) {
          const d = Math.hypot(n.x - x, n.z - z)
          if (d < bd) { bd = d; best = n }
        }
      }
    }
    return best
  }

  private addSite(e: Edge): void {
    if (this.planned.has(e.id)) return
    this.planned.add(e.id)
    const net = this.net
    if (e.signal < 0 || e.length <= 8) return
    const J = junctionsOf(net)
    const at = placePole(net, e, Math.max(0, e.length - Math.max(3, J.stopEnd[e.id] - 0.6)))
    if (!at) return
    const road = at.edge
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    net.sample(road, at.s, 0, smp)
    const n = e.pointCount - 1
    const nm = this.nameNear(e.xs[n], e.zs[n])
    const name = nm?.name ?? ''
    const en = nm?.en ?? ''
    const area = this.boundaries?.areaAt(smp.x, smp.z) ?? null
    const tokyo = area ? area.prefecture === '東京都' : true
    const signScale = tokyo ? 1 : 0.9
    const signW = name ? Math.min(3.0, 0.75 + name.length * 0.3) * signScale : 0
    const signH = name ? (en ? 0.56 : 0.44) * signScale : 0
    const city = !tokyo && name ? (area?.municipality ?? '') : ''
    const poleLatL = poleLateral(road)
    let headLatL = Math.max(RoadNetwork.laneOffset(road, 0), poleLatL + 3.0)
    if (name) headLatL = Math.max(headLatL, poleLatL + 0.35 + signW + 0.15 + HEAD.w / 2)
    // 右側配置の腕の長さは左奥と同じ（鏡写し）。右手前だけ生成される場合も
    // 電柱からの長さはこの計算で決め、伸びすぎないようにする
    const armLength = headLatL - poleLatL
    const poleLatR = road.width / 2 + Math.max(0.45, sidewalkWidth(road) * 0.55)
    const headLatR = signalRightHeadLat(poleLatR, armLength)
    // 中央分離帯の手前: 分離帯のある側（ふつうは右）の車道端のすぐ外に柱を立て、
    // 腕を分離帯側の車線の上へ伸ばす（2026-12-24 木更津市国道16号の実画面）
    const medianBits = J.median[e.id] ?? 0
    const medianSide = (medianBits & 2) !== 0 ? 1 : -1
    const poleLatMedian = medianSide * (road.width / 2 + 0.6)
    const headLatMedian = medianSide > 0
      ? RoadNetwork.laneOffset(road, Math.max(0, road.simLanes - 1))
      : RoadNetwork.laneOffset(road, 0)
    const places = signalPlacements({
      simLanes: e.simLanes, limit: e.limit, oneway: e.oneway, median: medianBits !== 0,
    })
    // 左奥の基準点: 交差点を超えてすぐ。直進先の道路があればその入口付近、
    // なければ終点から交差点の幅ぶん先へ進めた点
    const straightNext = (edge: Edge): Edge | null => {
      const m = edge.pointCount - 1
      const dx = edge.xs[m] - edge.xs[m - 1], dz = edge.zs[m] - edge.zs[m - 1]
      const l = Math.hypot(dx, dz) || 1
      let best: Edge | null = null
      let bestCos = 0.55
      for (const id of edge.next) {
        const o = net.allEdgeById(id)
        if (!o || o.pointCount < 2) continue
        const ox = o.xs[1] - o.xs[0], oz = o.zs[1] - o.zs[0]
        const cos = (ox * dx + oz * dz) / (l * (Math.hypot(ox, oz) || 1))
        if (cos > bestCos) { bestCos = cos; best = o }
      }
      return best
    }
    const farAnchorOf = (edge: Edge): { x: number; y: number; z: number } => {
      const t = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      const best = straightNext(edge)
      if (best) {
        const s2 = Math.min(best.length - 1, (J.trimStart[best.id] ?? 0) + 5)
        net.sample(best, Math.max(1, s2), 0, t)
        return { x: t.x, y: t.y, z: t.z }
      }
      const m = edge.pointCount - 1
      const dx = edge.xs[m] - edge.xs[m - 1], dz = edge.zs[m] - edge.zs[m - 1]
      const l = Math.hypot(dx, dz) || 1
      net.sample(edge, edge.length, 0, t)
      const ahead = (J.stopEnd[edge.id] ?? 6) + 9
      return { x: t.x + (dx / l) * ahead, y: t.y, z: t.z + (dz / l) * ahead }
    }
    const far = farAnchorOf(e)
    net.sample(road, at.s, 0, smp)
    // 右手前は対向車用左奥と柱を共有し、その裏側に貼る。対向側の左奥が
    // 生成される場合だけ共有し、生成されない場合は上の鏡写しの長さで
    // 自前の柱を立てる（2026-12-24 埼玉県戸田市川岸三丁目の実画面で、
    // 右手前の腕がこちらへ伸びすぎていたため）
    const sharedNearRight = (): { x: number; y: number; z: number; poleLat: number; headLat: number } | null => {
      const exit = straightNext(e)
      if (!exit) return null
      const revId = exit.reverseId >= 0 ? exit.reverseId : exit.reverseOf
      const opp = revId >= 0 ? net.allEdgeById(revId) : null
      if (!opp || opp.signal < 0 || opp.length <= 8 || opp.oneway) return null
      const oat = placePole(net, opp, Math.max(0, opp.length - Math.max(3, J.stopEnd[opp.id] - 0.6)))
      if (!oat) return null
      const oroad = oat.edge
      const t = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      net.sample(oroad, oat.s, 0, t)
      const om = opp.pointCount - 1
      const onm = this.nameNear(opp.xs[om], opp.zs[om])
      const oarea = this.boundaries?.areaAt(t.x, t.z) ?? null
      const otokyo = oarea ? oarea.prefecture === '東京都' : true
      const osignW = onm?.name ? Math.min(3.0, 0.75 + onm.name.length * 0.3) * (otokyo ? 1 : 0.9) : 0
      const opoleLatL = poleLateral(oroad)
      let oheadLatL = Math.max(RoadNetwork.laneOffset(oroad, 0), opoleLatL + 3.0)
      if (onm?.name) oheadLatL = Math.max(oheadLatL, opoleLatL + 0.35 + osignW + 0.15 + HEAD.w / 2)
      let ofar = farAnchorOf(opp)
      let opoleLat = opoleLatL
      // 対向側の左奥は柱位置をずらしてでも生成される（下の配置ループと同じ
      // 探し方）ので、共有先も同じずらし方で求める。どこにも立てられ
      // なければ対向左奥は生成されないので共有しない
      if (!oroad.bridge && !oroad.tunnel) {
        const orx = -t.dz, orz = t.dx
        const blocked = (ax: number, az: number, lat: number) => {
          const px = ax + orx * lat, pz = az + orz * lat
          return J.contains(px, pz, 0.3) || roadsideBlock(net, px, pz) !== null
        }
        if (blocked(ofar.x, ofar.z, opoleLat)) {
          let found = false
          for (const off of [0, 2, 4, 6, 9, 12, 16, 20, -2, -4]) {
            for (const out of [0, 0.6, 1.2, 2.0]) {
              const lat = opoleLatL - out
              const ax = ofar.x + t.dx * off, az = ofar.z + t.dz * off
              if (!blocked(ax, az, lat)) {
                ofar = { x: ax, y: ofar.y, z: az }
                opoleLat = lat
                found = true
                break
              }
            }
            if (found) break
          }
          if (!found) return null
        }
      }
      // 対向側の左（こちらから見て右）を、こちらの横位置へ鏡写しにする
      return { x: ofar.x, y: ofar.y, z: ofar.z, poleLat: -opoleLat, headLat: -oheadLatL }
    }
    const shared = places.includes('nearRight') ? sharedNearRight() : null
    const primaryPlace: SignalPlace = places.includes('nearLeftPed') ? 'nearLeftPed' : places.includes('nearLeft') ? 'nearLeft' : 'farLeft'
    const created: Site[] = []
    for (const place of places) {
      const isFar = place === 'farLeft' || place === 'farRight'
      const isRight = place === 'nearRight' || place === 'farRight'
      const useShared = place === 'nearRight' && shared !== null
      let anchor = useShared ? shared : isFar ? far : { x: smp.x, y: smp.y, z: smp.z }
      let poleLat = useShared ? shared.poleLat : place === 'nearMedian' ? poleLatMedian : isRight ? poleLatR : poleLatL
      const headLat = useShared ? shared.headLat : place === 'nearMedian' ? headLatMedian : isRight ? headLatR : headLatL
      const rx = -smp.dz, rz = smp.dx
      // 柱が車道の上・交差点の床・中央分離帯の中なら、まず前後・外側へ
      // ずらして立てられる所を探す。探さずに落とすと、広い交差点では
      // 左奥だけが消えて右手前だけになる（2026-12-24 オリンピック通り
      // 制限50km/h の実画面）。共有時は対向側で判定済み
      if (!useShared && !road.bridge && !road.tunnel) {
        const blocked = (ax: number, az: number, lat: number) => {
          const px = ax + rx * lat, pz = az + rz * lat
          // 中央分離帯の手前の柱は分離帯の中に立てるのが目的なので、
          // 分離帯判定では落とさず、交差点の床と車道の上だけ避ける
          if (place === 'nearMedian') return J.contains(px, pz, 0.3) || roadsideBlock(net, px, pz) === 'road'
          return J.contains(px, pz, 0.3) || roadsideBlock(net, px, pz) !== null
        }
        if (blocked(anchor.x, anchor.z, poleLat)) {
          const fx = rz, fz = -rx // 進む向き
          const offsets = isFar ? [2, 4, 6, 9, 12, 16, 20, -2, -4] : [-2, -4, -6, -9, -12, 2, 4]
          let found = false
          for (const off of [0, ...offsets]) {
            for (const out of [0, 0.6, 1.2, 2.0]) {
              const lat = poleLat + Math.sign(poleLat || (isRight ? 1 : -1)) * out
              const ax = anchor.x + fx * off, az = anchor.z + fz * off
              if (!blocked(ax, az, lat)) {
                anchor = { x: ax, y: anchor.y, z: az }
                poleLat = lat
                found = true
                break
              }
            }
            if (found) break
          }
          if (!found) continue
        }
      }
      const site: Site = {
        edge: e, x: anchor.x, y: anchor.y, z: anchor.z,
        yaw: Math.atan2(-smp.dz, smp.dx), rx, rz,
        poleLat, headLat,
        // 信号機名は左奥に付けるのが基本（2026-12-24 ユーザー指示）
        name: place === 'farLeft' ? name : '',
        en: place === 'farLeft' ? en : '',
        city: place === 'farLeft' ? city : '',
        signW: place === 'farLeft' ? signW : 0,
        signH: place === 'farLeft' ? signH : 0,
        tokyo, place, primary: place === primaryPlace,
        sharedPole: useShared,
        // 共有時は高さ・左右を変えず、前後だけ対向灯器から離す。
        // 腕（BACK の位置）が2台の背面の真ん中を通り、どちらの前面も横切らない
        headDx: useShared ? -signalPairSeparation() : 0,
        pedOnly: place === 'nearLeftPed',
      }
      created.push(site)
      this.sites.push(site)
      const k = this.cell(site.x, site.z)
      ;(this.grid.get(k) ?? this.grid.set(k, []).get(k)!).push(site)
    }
    // 左奥が立てられなかった名前付き交差点は、生成できた配置へ名前を移す
    if (name && created.length && !created.some((site) => site.name)) {
      const site = created[0]
      site.name = name
      site.en = en
      site.city = city
      site.signW = signW
      site.signH = signH
    }
    this.lastX = Infinity
  }

  /** 走行中に常駐した一般道の信号柱を足す */
  addEdges(edges: Edge[]): void { for (const e of edges) this.addSite(e) }

  /** 遠ざかった詳細エッジの信号柱を捨てる（戻れば addEdges で作り直す） */
  evictEdges(ids: ReadonlySet<number>, x: number, z: number, keepRadius: number): void {
    for (const id of ids) this.planned.delete(id)
    const before = this.sites.length
    for (const site of this.sites) {
      if (Math.hypot(site.x - x, site.z - z) > keepRadius + 1000) this.planned.delete(site.edge.id)
    }
    this.sites = this.sites.filter((site) => !ids.has(site.edge.id) && Math.hypot(site.x - x, site.z - z) <= keepRadius + 1000)
    if (this.sites.length === before) return
    this.grid.clear()
    for (const site of this.sites) {
      const k = this.cell(site.x, site.z)
      ;(this.grid.get(k) ?? this.grid.set(k, []).get(k)!).push(site)
    }
    for (const site of [...this.names.keys()]) {
      if (!this.sites.includes(site)) {
        const g = this.names.get(site)!
        this.root.remove(g)
        this.names.delete(site)
        if (site.name) this.releaseName(site.name, site.en, site.city)
      }
    }
    this.lastX = Infinity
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
   * ワイヤー: 信号機本体の中央（腕の高さ）から電柱の最上部30cm下へ斜めに張る細い線。
   * ローカル座標では y-z 平面内の斜線。
   */
  private putWire(i: number, s: Site, armEnd: number): void {
    const y0 = ARM_Y
    // 電柱側は最上部から約42cm下。角度は従来より5〜10%寝かせてある
    // （2026-12-24 実写比較）
    const y1 = POLE_H - 0.42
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
    // 上棒の先端付近（灯器の真上）から電柱へ、約27度で寝かせて張る
    // （約30度目安を5〜10%寝かせた角度。2026-12-24 実写比較）
    const poleY = rodY + PED_TOKYO_OFFSET * Math.tan((27 * Math.PI) / 180)
    const x0 = BACK + PED_TOKYO_OFFSET
    const z0 = s.poleLat + 0.24
    const ddx = BACK - x0
    const dy = poleY - rodY
    const dz = s.poleLat - z0
    const len = Math.hypot(ddx, dy, dz)
    const tilt = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(ddx / len, dy / len, dz / len),
    )
    this.e.set(0, s.yaw, 0, 'YXZ')
    this.q.setFromEuler(this.e).multiply(tilt)
    const fx = s.rz, fz = -s.rx
    const midX = (x0 + BACK) / 2
    const midZ = (z0 + s.poleLat) / 2
    this.p.set(s.x + fx * midX + s.rx * midZ, s.y + (rodY + poleY) / 2, s.z + fz * midX + s.rz * midZ)
    this.sc.set(1, len, 1)
    this.m.compose(this.p, this.q, this.sc)
    this.pedWiresTokyo.setMatrixAt(i, this.m)
  }

  /** 道府県式の補助棒: 電柱下部（腕の約1.3m下）から信号機本体の丁度中央へ斜めに伸ばす */
  private putBrace(i: number, s: Site): void {
    const y0 = ARM_Y - 1.3
    const y1 = ARM_Y
    const z1 = s.headLat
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
    let poleK = 0
    let braceK = 0
    let tokyoK = 0
    let tokyoFarK = 0
    let wireK = 0
    let armTokyoK = 0
    let armOtherK = 0
    let otherK = 0
    let tokyoRearK = 0
    let tokyoFarRearK = 0
    let otherRearK = 0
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
      // 右手前が対向車用左奥と柱を共有する場合は、柱・腕は対向側が描く
      if (!s.sharedPole) {
        for (const im of this.poles) this.put(im, poleK, s, BACK, -0.15, s.poleLat)
        poleK++
        if (!s.pedOnly) {
          // 腕は柱から灯器の反対側の端まで（右側の柱では左向きに伸びる）
          const armTip = s.poleLat < s.headLat ? s.headLat + HEAD.w / 2 - 0.1 : s.headLat - HEAD.w / 2 + 0.1
          const len = Math.abs(armTip - s.poleLat)
          this.sc.set(1, 1, len)
          // 腕は灯器の下を通り、平面で見ると表裏2台の背面の間を通る。
          // 片面だけでも同じ高さで、灯器は腕の上に乗る形になる
          if (s.tokyo) this.put(this.arms, armTokyoK++, s, BACK, signalArmY(true), (s.poleLat + armTip) / 2, this.sc)
          else this.put(this.armsOther, armOtherK++, s, BACK, signalArmY(false), (s.poleLat + armTip) / 2, this.sc)
        }
      }
      const near = (s.x - x) ** 2 + (s.z - z) ** 2 < DETAIL_SHOW * DETAIL_SHOW
      if (s.pedOnly) {
        // 左手前は歩行者信号機のみ（車両用灯器・点灯灯は出さない）
        this.lampIndex.push(-1)
        this.lampNear.push(false)
      } else if (near) {
        this.lampIndex.push(lampK++)
        this.lampNear.push(true)
      } else {
        this.lampIndex.push(lampFarK++)
        this.lampNear.push(false)
      }
      if (s.pedOnly) {
        // 車両用灯器なし
      } else if (s.tokyo) {
        // 共有ペアの裏向きも高さ・左右は表向きと同一（別物体、前後だけ離す）
        const headY = signalHeadCenterY()
        if (near) {
          if (s.sharedPole) {
            for (const im of this.headsTokyoRear) this.put(im, tokyoRearK, s, s.headDx, headY, s.headLat)
            tokyoRearK++
          } else {
            for (const im of this.headsTokyo) this.put(im, tokyoK, s, s.headDx, headY, s.headLat)
            this.putWire(wireK++, s, s.headLat)
            tokyoK++
          }
        } else {
          // 遠距離簡略版はレンズ間の線・へこみを省略（フードとワイヤーは残す）
          if (s.sharedPole) {
            for (const im of this.headsTokyoFarRear) this.put(im, tokyoFarRearK, s, s.headDx, headY, s.headLat)
            tokyoFarRearK++
          } else {
            for (const im of this.headsTokyoFar) this.put(im, tokyoFarK, s, s.headDx, headY, s.headLat)
            this.putWire(wireK++, s, s.headLat)
            tokyoFarK++
          }
        }
      } else {
        // 道府県式は東京式より約10%小さく、下向きに10度傾く（東京は0度）
        this.sc.set(OTHER_SCALE, OTHER_SCALE, OTHER_SCALE)
        const headY = signalHeadCenterY()
        if (s.sharedPole) {
          for (const im of this.headsOtherRear) this.put(im, otherRearK, s, s.headDx, headY, s.headLat, this.sc, OTHER_TILT)
          otherRearK++
        } else {
          for (const im of this.headsOther) this.put(im, otherK, s, s.headDx, headY, s.headLat, this.sc, OTHER_TILT)
          this.putBrace(braceK++, s)
          // ワイヤーの先端も補助棒と同じく信号機本体の丁度中央に来る
          this.putWire(wireK++, s, s.headLat)
          otherK++
        }
      }
      // 歩行者用（道路を渡る人の方 = 右を向く）。柱の右側に付ける。近いものだけ詰める
      if (s.primary && (s.x - x) ** 2 + (s.z - z) ** 2 < PED_SHOW * PED_SHOW) {
        if (s.tokyo) {
          // 上棒一本から吊り下げ、車両用信号機の電柱から少し距離を置く。
          // 横に「自転車歩行者専用」の板、棒の上にワイヤー
          this.put(this.pedsTokyo, pedTokyoK, s, BACK + PED_TOKYO_OFFSET, PED_Y, s.poleLat + 0.24)
          this.put(this.pedRodsTokyo, pedTokyoK, s, BACK + PED_TOKYO_OFFSET, PED_Y + 0.62, s.poleLat + 0.24)
          this.putPedWire(pedTokyoK, s)
          this.put(this.pedSignsTokyo, pedTokyoK, s, BACK + PED_TOKYO_OFFSET + 0.58, PED_Y, s.poleLat + 0.3)
          this.pedTokyoIndex.push(pedTokyoK)
          pedTokyoK++
        } else {
          // 上下二本の横棒が灯器の上下に90度に曲がって付く。「自転車歩行者専用」板は都内だけ
          for (const im of this.peds) this.put(im, pedK, s, BACK, PED_Y, s.poleLat + 0.24)
          this.put(this.pedRodsOther, pedK, s, BACK, PED_Y, s.poleLat + 0.24)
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
    }
    for (const im of this.poles) {
      im.count = poleK
      this.upload(im.instanceMatrix, poleK)
    }
    this.arms.count = armTokyoK
    this.upload(this.arms.instanceMatrix, armTokyoK)
    this.armsOther.count = armOtherK
    this.upload(this.armsOther.instanceMatrix, armOtherK)
    this.bracesOther.count = braceK
    this.upload(this.bracesOther.instanceMatrix, braceK)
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
    for (const im of this.headsTokyoRear) {
      im.count = tokyoRearK
      this.upload(im.instanceMatrix, tokyoRearK)
    }
    for (const im of this.headsTokyoFarRear) {
      im.count = tokyoFarRearK
      this.upload(im.instanceMatrix, tokyoFarRearK)
    }
    for (const im of this.headsOtherRear) {
      im.count = otherRearK
      this.upload(im.instanceMatrix, otherRearK)
    }
    for (const im of [...this.peds, this.pedRodsOther]) {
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
    this.pedLamps.count = pedK + pedTokyoK
    for (const im of [...this.poles, this.arms, this.armsOther, this.bracesOther, this.wires, ...this.headsTokyo, ...this.headsTokyoFar, ...this.headsOther, ...this.headsTokyoRear, ...this.headsTokyoFarRear, ...this.headsOtherRear, ...this.peds, this.pedsTokyo, this.pedRodsTokyo, this.pedWiresTokyo, this.pedSignsTokyo, this.pedCountdown, this.pedSigns, this.pedRodsOther, this.lamps, this.lampsFar, this.pedLamps]) {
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
        this.releaseName(s.name, s.en, s.city)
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
      mesh.add(new THREE.Mesh(frontGeo, this.nameMaterial(s.name, s.en, s.city, s.signW, s.signH)))
      mesh.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, s.signH, s.signW), this.silverMat))
      // 灯器の左側で腕の上に付ける（板の下の端が腕の少し下。実写リファレンス）
      const lat = s.poleLat + Math.sign(s.headLat - s.poleLat || 1) * (0.35 + s.signW / 2)
      const fx = s.rz, fz = -s.rx
      mesh.position.set(s.x + fx * (BACK - 0.1) + s.rx * lat, s.y + signalArmY(s.tokyo) - 0.02 + s.signH / 2, s.z + fz * (BACK - 0.1) + s.rz * lat)
      mesh.rotation.set(0, s.yaw, 0)
      this.root.add(mesh)
      this.names.set(s, mesh)
    }
  }

  private nameMaterial(name: string, en: string, city: string, signW: number, signH: number): THREE.MeshStandardMaterial {
    const key = `${name}|${en}|${city}`
    const hit = this.nameTex.get(key)
    if (hit) {
      hit.refs++
      return this.nameMat.get(key)!
    }
    const tex = nameTexture(name, en, city, signW, signH)
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: this.signGlow })
    this.nameTex.set(key, { tex, refs: 1 })
    this.nameMat.set(key, mat)
    return mat
  }

  private releaseName(name: string, en: string, city: string): void {
    const key = `${name}|${en}|${city}`
    const t = this.nameTex.get(key)
    if (!t || --t.refs > 0) return
    t.tex.dispose()
    this.nameMat.get(key)?.dispose()
    this.nameTex.delete(key)
    this.nameMat.delete(key)
  }

  /** 夜は交差点名板と歩行者信号の補助標識を反射材のように少し光らせる（裏側は光らせない） */
  setNight(night: number): void {
    this.signGlow = signalSignGlow(night)
    for (const mat of this.nameMat.values()) mat.emissiveIntensity = this.signGlow
    if (this.pedSignMat) this.pedSignMat.emissiveIntensity = this.signGlow
    if (this.pedSignTokyoMat) this.pedSignTokyoMat.emissiveIntensity = this.signGlow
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
      if (li >= 0) {
        // 道府県式は下向き10度。灯の位置も灯器中心まわりに回す
        const pitch = s.tokyo ? 0 : OTHER_TILT
        const ldx = (-HEAD.d / 2 - 0.004) * hs
        this.put(
          lampMesh, li, s,
          s.headDx + ldx * Math.cos(pitch),
          signalHeadCenterY() + ldx * Math.sin(pitch),
          s.headLat + (st - 1) * HEAD.gap * hs,
          sc, pitch,
        )
        lampMesh.setColorAt(li, this.colors[st])
      }
      // 歩行者用: 車が赤の間が青（下の灯）で、車が青になる前に青点滅→赤（上の灯）。
      // 点滅の消えている瞬間は下の灯を暗くする。近いものだけ詰めてある
      const pi = this.pedLampIndex[i]
      if (pi >= 0) {
        const ped = ctl.pedState(s.edge, simTime)
        const lower = ped !== 'stop'
        const lampDx = s.tokyo ? BACK + PED_TOKYO_OFFSET : BACK
        const lampDy = s.tokyo ? 0.19 : 0.17
        this.put(this.pedLamps, pi, s, lampDx, PED_Y + (lower ? -lampDy : lampDy), s.poleLat + 0.24 + 0.095, this.one)
        this.pedLamps.setColorAt(pi, ped === 'off' ? DARK : this.pedColors[lower ? 0 : 1])
        // 人の形（0=歩く青・1=立つ赤）と様式（0=都内LED粒・1=道府県の電球式）
        this.pedLampKind.setX(pi, lower ? 0 : 1)
        this.pedLampStyle.setX(pi, s.tokyo ? 0 : 1)
        const ti = this.pedTokyoIndex[i]
        if (ti >= 0) {
          // 残り秒数粒は反対側の段の左右のフチに出る（歩行者赤なら下段・青なら上段）。
          // 最初は全て点灯し、待ち時間に合わせて上から順に消える。点滅中は出ない
          const ph = ctl.phase(s.edge, simTime)
          let remain = 0
          if (ped === 'walk') {
            // 青の残り（点滅開始まで）を、青の長さで割る
            const total = Math.max(1, 64 - s.edge.signalGreen - 6.5)
            remain = Math.min(1, Math.max(0, (ph.remain - 6.5) / total))
          } else if (ped === 'stop') {
            // 赤の残り。車が赤のクリアランス中は赤が始まったばかりで満量
            const total = Math.max(1, s.edge.signalGreen + 6)
            remain = ph.state === 2 ? 1 : Math.min(1, Math.max(0, ph.remain / total))
          }
          this.put(this.pedCountdown, ti, s, lampDx, PED_Y + (lower ? lampDy : -lampDy), s.poleLat + 0.24 + 0.096, this.one)
          this.pedCountdownRemain.setX(ti, remain)
          // 粒の色は反対側の段の色（青の間は上段の赤粒、赤の間は下段の青粒）
          this.pedCountdown.setColorAt(ti, this.pedColors[lower ? 1 : 0])
        }
      }
    }
    this.upload(this.lamps.instanceMatrix, this.lamps.count)
    this.upload(this.lampsFar.instanceMatrix, this.lampsFar.count)
    this.upload(this.pedLamps.instanceMatrix, this.pedLamps.count)
    this.upload(this.pedLampKind, this.pedLamps.count)
    this.upload(this.pedLampStyle, this.pedLamps.count)
    if (this.lamps.instanceColor) this.upload(this.lamps.instanceColor, this.lamps.count)
    if (this.lampsFar.instanceColor) this.upload(this.lampsFar.instanceColor, this.lampsFar.count)
    if (this.pedLamps.instanceColor) this.upload(this.pedLamps.instanceColor, this.pedLamps.count)
    this.upload(this.pedCountdown.instanceMatrix, this.pedCountdown.count)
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
 * 約22粒）。画面上で粒が1ピクセル以下に潰れる遠方だけ fwidth で
 * 平均の被覆率へ寄せるので、モアレにならず近距離では粒が見える。
 * 以前は fwidth の和（x+y）で判定していたため、レンズが画面上で
 * 約100ピクセル（粒の間隔約3ピクセル）でも平均色に潰れてしまい、
 * 近距離でも粒が見えなかった（2026-12-24 実画面で均一な円だった）。
 * uv はレンズの円を 0..1 に写したもの（CircleGeometry の uv）。
 */
const LED_GLSL = /* glsl */ `
float ledDotMask(vec2 uv) {
  vec2 p = (uv - 0.5) * 22.0;
  p.x += mod(floor(p.y + 0.5), 2.0) * 0.5;
  vec2 g = p - floor(p + 0.5);
  float d = length(g);
  // 1ピクセルあたりの粒座標の変化量。粒の間隔が約1.8ピクセル
  // （aa 約0.55）までは粒を出し、約1ピクセル（aa 約0.95）で平均化する
  float aa = max(fwidth(p.x), fwidth(p.y));
  // 粒は中心が明るく、粒の間は黒く沈む（実物の LED 粒感）
  float dotM = 1.0 - smoothstep(0.30 - aa * 0.5, 0.38 + aa * 0.5, d);
  float core = 1.0 - smoothstep(0.0, 0.18 + aa * 0.5, d);
  float fade = 1.0 - smoothstep(0.55, 0.95, aa);
  return mix(0.35, dotM + core * 0.55, fade);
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
        // 粒の中心でも上限を付け、ブルームで粒同士が滲んで潰れないようにする
        '#include <color_fragment>\ndiffuseColor.rgb *= mix(0.02, 1.9, clamp(ledDotMask(vLedUv), 0.0, 1.0));',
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
          diffuseColor.rgb = vec3(0.006, 0.007, 0.009) + vec3(0.06, 0.065, 0.075) * m + sheen;
        }`,
      )
  }
  mat.customProgramCacheKey = () => 'signal-lens'
}

const BEZEL = new THREE.Color(0.5, 0.52, 0.53)
const SEAM = new THREE.Color(0.12, 0.12, 0.13)
const DENT = new THREE.Color(0.18, 0.19, 0.2)
const HOOD_INNER = new THREE.Color(0.09, 0.095, 0.1)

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
    // レンズごとのモジュール（間に8mmの継ぎ目が線として見える）。
    // 切れ目の上下に約1cmの斜めの切りかけがあり、モジュールは
    // 八角形になっている（2026-12-24 実写比較）
    for (const z of [-HEAD.gap, 0, HEAD.gap]) {
      const w = (HEAD.gap - 0.008) / 2
      const h = HEAD.h / 2
      const c = 0.035 // 斜めの切りかけ（角の面取り）
      const shape = new THREE.Shape()
      shape.moveTo(-w + c, -h)
      shape.lineTo(w - c, -h)
      shape.lineTo(w, -h + c)
      shape.lineTo(w, h - c)
      shape.lineTo(w - c, h)
      shape.lineTo(-w + c, h)
      shape.lineTo(-w, h - c)
      shape.lineTo(-w, -h + c)
      shape.closePath()
      const mod = new THREE.ExtrudeGeometry(shape, { depth: HEAD.d, bevelEnabled: false, steps: 1 })
      mod.rotateY(Math.PI / 2)
      mod.translate(-HEAD.d / 2, 0, z)
      parts.push(paint(mod, GRAY))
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
      // フード: 灯の上半分を覆う薄い筒。前に約13cm出て、口は少し広がる。
      // 内側は暗く沈み、口の縁に薄いリムが付く（影の付き方を実物に寄せる）
      const visor = new THREE.CylinderGeometry(HEAD.r + 0.034, HEAD.r + 0.026, 0.13, 14, 1, true, -0.25, Math.PI + 0.5)
      visor.rotateZ(Math.PI / 2)
      visor.translate(-HEAD.d / 2 - 0.065, 0, z)
      parts.push(paint(visor, GRAY))
      const inner = new THREE.CylinderGeometry(HEAD.r + 0.03, HEAD.r + 0.022, 0.128, 14, 1, true, -0.25, Math.PI + 0.5)
      inner.rotateZ(Math.PI / 2)
      inner.translate(-HEAD.d / 2 - 0.064, 0, z)
      parts.push(paint(inner, HOOD_INNER))
      const rim = new THREE.TorusGeometry(HEAD.r + 0.034, 0.005, 5, 14, Math.PI + 0.5)
      rim.rotateY(Math.PI / 2)
      rim.rotateX(-0.25)
      rim.translate(-HEAD.d / 2 - 0.13, 0, z)
      parts.push(paint(rim, GRAY))
    }
  }
  // 裏蓋は灯室ごとに丸みのあるカバー（実写リファレンスの灯器の裏側）。
  // 平らな背面だと表裏ペアで同一平面に重なって見えたため、灯室ごとに膨らませる
  for (const z of [-HEAD.gap, 0, HEAD.gap]) {
    const cover = new THREE.SphereGeometry(0.155, 8, 5)
    cover.scale(0.42, 1, 1)
    cover.translate(HEAD.d / 2 - 0.01, 0, z)
    parts.push(paint(cover, GRAY))
  }
  // 腕への取り付け金具（灯器の後ろから下の腕へ届く）。
  // 前後の長さは、表裏ペアで互いの金具が重ならず、背面の間を通る腕に
  // 両方から届く長さに留める（中心から後ろ0.19mまで。腕は0.2m後ろ）
  const bracket = new THREE.BoxGeometry(0.14, 0.42, 0.12)
  bracket.translate(0.12, -0.14, 0)
  parts.push(paint(bracket, GRAY))
  return merge(parts)
}

/**
 * 東京都内の歩行者信号の残り秒数粒。反対側の段の左右のフチにだけ粒が出て、
 * 最初は全て点灯し、残り割合（aRemain）に合わせて上から順に消えていく。
 * 粒以外は透明で、面全体は光らない。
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
          float rows = 16.0;
          float row = floor(vCdUv.y * rows);
          // 左右のフチの列だけ（中心からの横位置で判定）
          float edgeX = abs(vCdUv.x - 0.5) * 2.0;
          vec2 f = vec2(fract(edgeX * 8.0) - 0.5, fract(vCdUv.y * rows) - 0.5);
          float inEdge = step(0.78, edgeX);
          float dotM = 1.0 - smoothstep(0.3, 0.4, length(f));
          // 上から順に消える（残り割合ぶんだけ下側が点灯）
          float lit = step(row + 0.5, vRemain * rows);
          float grain = inEdge * dotM * lit;
          diffuseColor.rgb *= 1.5;
          diffuseColor.a = grain;
        }`,
      )
  }
  mat.customProgramCacheKey = () => 'signal-countdown'
}


/**
 * 東京都内歩行者信号の上棒一本。電柱側から横に伸び、灯器はその先端付近から
 * 吊られる。中心（灯器の真上）が原点、x が進む向き、柱は -x 側に
 * PED_TOKYO_OFFSET だけ離れ、-z 側に 0.24m。
 */
export function pedRodTokyoGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const rod = new THREE.CylinderGeometry(0.035, 0.035, PED_TOKYO_OFFSET + 0.35, 8)
  rod.rotateZ(Math.PI / 2) // x の向き
  rod.translate(-PED_TOKYO_OFFSET / 2 + 0.1, 0, 0)
  parts.push(paint(rod, GRAY))
  // 柱へつなぐ短い腕（-z 方向）
  const link = new THREE.CylinderGeometry(0.032, 0.032, 0.28, 8)
  link.rotateX(Math.PI / 2)
  link.translate(-PED_TOKYO_OFFSET, 0, -0.12)
  parts.push(paint(link, GRAY))
  return merge(parts)
}

/**
 * 東京都内の歩行者用灯器（縦型、上が赤・下が青）。
 * マーク部分と反対側段の左右フチの残り秒数粒だけが光る。
 * 中心が原点、表は +z。上側の棒から吊るす金具付き。
 */
export function pedGeometryTokyo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const box = new THREE.BoxGeometry(0.36, 0.9, 0.16)
  parts.push(paint(box, GRAY))
  for (const y of [0.19, -0.19]) {
    const off = new THREE.PlaneGeometry(0.26, 0.26)
    off.translate(0, y, 0.082)
    parts.push(paint(off, DARK))
    const visor = new THREE.BoxGeometry(0.3, 0.015, 0.1)
    visor.translate(0, y + 0.15, 0.13)
    parts.push(paint(visor, GRAY))
  }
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


/**
 * 東京以外の歩行者信号の支え。電柱から上下二本の横棒が伸び、
 * 灯器の上下で90度に曲がって付くのが既定（2026-12-24 実写比較）。
 * 中心が原点、表は +z。柱は灯器の後ろ（-z）に 0.24m。
 */
export function pedRodsOtherGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  for (const y of [0.44, -0.44]) {
    // 横棒（柱から灯器の真上／真下まで）
    const rod = new THREE.CylinderGeometry(0.03, 0.03, 0.3, 8)
    rod.rotateX(Math.PI / 2) // z の向き
    rod.translate(0, y, -0.12)
    parts.push(paint(rod, GRAY))
    // 90度に曲がって灯器の上／下へ
    const bend = new THREE.CylinderGeometry(0.03, 0.03, 0.12, 8)
    bend.translate(0, y > 0 ? 0.4 : -0.4, 0)
    parts.push(paint(bend, GRAY))
  }
  return merge(parts)
}

/**
 * 歩行者灯の人の形（左=歩く青・右=立つ赤）。白い形を黒地に描いた
 * アトラスで、シェーダーがインスタンスごとの種類で切り替える。
 * 以前は無地の発光面だったため、東京以外で人の形が全く見えなかった。
 */
function pedPictogramTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 128
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, 256, 128)
  ctx.strokeStyle = '#fff'
  ctx.fillStyle = '#fff'
  ctx.lineCap = 'round'
  const limb = (x0: number, y0: number, x1: number, y1: number, w: number) => {
    ctx.lineWidth = w
    ctx.beginPath()
    ctx.moveTo(x0, y0)
    ctx.lineTo(x1, y1)
    ctx.stroke()
  }
  const head = (x: number, y: number) => {
    ctx.beginPath()
    ctx.arc(x, y, 9, 0, Math.PI * 2)
    ctx.fill()
  }
  // 歩く姿（左セル）
  head(70, 20)
  limb(66, 32, 60, 66, 17) // 胴
  limb(64, 40, 40, 62, 11) // 後ろ腕
  limb(64, 40, 88, 58, 11) // 前腕
  limb(60, 66, 38, 112, 13) // 後ろ脚
  limb(60, 66, 86, 104, 13) // 前脚
  // 立つ姿（右セル）
  head(192, 20)
  limb(192, 32, 192, 68, 18)
  limb(192, 40, 176, 70, 11)
  limb(192, 40, 208, 70, 11)
  limb(192, 68, 182, 114, 13)
  limb(192, 68, 202, 114, 13)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.NoColorSpace
  return tex
}

/**
 * 歩行者灯: 人の形をマスクに使う。
 * 都内（aPedStyle=0）は LED 粒の形で黒地に光り、東京以外（1）は
 * 電球式の中身だけ LED 交換した形で、面全体が暗く発光し人の形が
 * 明るく（少し黄色く）抜ける。発光が強すぎて白く飛ばないよう
 * 色の強さも抑えてある（pedColors）。
 */
function applyPedLampPatch(mat: THREE.MeshBasicMaterial): void {
  const tex = pedPictogramTexture()
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPedTex = { value: tex }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPedKind;\nattribute float aPedStyle;\nvarying vec2 vPedUv;\nvarying float vPedKind;\nvarying float vPedStyle;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPedUv = uv;\nvPedKind = aPedKind;\nvPedStyle = aPedStyle;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uPedTex;\nvarying vec2 vPedUv;\nvarying float vPedKind;\nvarying float vPedStyle;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float mask = texture2D(uPedTex, vec2((vPedUv.x + vPedKind) * 0.5, vPedUv.y)).r;
          if (vPedStyle < 0.5) {
            vec2 p = vPedUv * 24.0;
            vec2 g = p - floor(p + 0.5);
            float dotM = 1.0 - smoothstep(0.3, 0.38, length(g));
            diffuseColor.rgb *= mask * mix(0.05, 1.5, dotM);
          } else {
            diffuseColor.rgb = mix(diffuseColor.rgb * 0.3, diffuseColor.rgb * 0.9 + vec3(0.5, 0.34, 0.06), mask);
          }
        }`,
      )
  }
  mat.customProgramCacheKey = () => 'signal-ped-lamp'
}

/** 歩行者用の灯器（縦型、上が赤・下が青）。中心が原点、表は +z */
export function pedGeometry(): THREE.BufferGeometry {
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
function nameTexture(name: string, en: string, city: string, signW: number, signH: number): THREE.CanvasTexture {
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
  // 東京以外は左上に自治体名（実物の「前橋市 大友町一丁目」の形）。その分、主名を少し下げる
  if (city) {
    ctx.font = FONT(H * 0.17)
    ctx.textAlign = 'left'
    ctx.fillText(city, inset + H * 0.05, H * 0.17)
    const cityW = ctx.measureText(city).width
    ctx.strokeStyle = NAVY
    ctx.lineWidth = Math.max(2, H * 0.014)
    ctx.beginPath()
    ctx.moveTo(inset + H * 0.1 + cityW, H * 0.17)
    ctx.lineTo(W - inset, H * 0.17)
    ctx.stroke()
    ctx.textAlign = 'center'
  }
  const jy = city ? (en ? H * 0.52 : H * 0.6) : en ? H * 0.4 : H * 0.53
  const jpx = city ? (en ? H * 0.4 : H * 0.52) : en ? H * 0.453 : H * 0.62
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
