/**
 * MOB を描く。車種ごとに InstancedMesh を数個（ボディ・ガラス・ライト）だけ使い、
 * 何百台いても描画命令は 15 回程度で済ませる。
 *
 * サーバー（またはオフライン用の Worker）から 10回/秒 届く「エッジ・距離・車線」を数回分ためておき、
 * 少し（DELAY 秒）前の時刻の位置を、前後2回分のデータの間を補間して毎フレーム計算する（滑らかに動くように）。
 * データの届く間隔は通信やフレームの都合で揺れるので、届いた時刻ではなく、データに入っている
 * シミュレーションの回数（tick × 0.1秒）を時計にし、実際の時刻（performance.now）で滑らかに進める。
 * サーバーが重くてシミュレーションが実際の時刻より遅く進むときは、その速さに合わせて描く時計も遅く進める。
 * ゲームの時刻は重いフレームで1回0.1秒までしか進まず実際の時刻より遅れることがあるので、ここでは使わない。
 *
 * 高画質のときだけ: ガラスが透けて見える／近くの車にナンバープレートが付く
 *
 * カリング: 車種ごとに毎フレーム表示範囲の boundingSphere を更新して
 * 視錐台・影カメラで切れるようにし、台数0の部品は visible=false にする。
 * ホイールは遠くでは見分けがつかないので WHEEL_DISTANCE 以内だけ詰める。
 * 110m の簡略モデル切り替えと 70m のナンバー表示にはヒステリシスを付け、
 * 接地影は全台まとめた楕円1描画命令で出す（mob/mobLod.ts。docs/r4-muse42.md）。
 *
 * 位置・向き・舵角・車体の傾きは mob/mobMotion.ts（経路に沿った補間と二輪モデル）、
 * ヘッドライトの路面照射は mob/mobHeadlights.ts が受け持つ（docs/r3-claude-mob-realism.md）。
 */
import * as THREE from 'three'
import { RoadNetwork, VEHICLE_TYPES, createSample, isBicycleType, junctionsOf, mobCarOptions, MOB_CALIPER_GRAY, MOB_CALIPER_BLACK, type Edge, type TrafficSnapshot } from '@shutoko/shared'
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
  indicatorLit,
  paintForType,
  SMOKE_TINT,
  setGlassTransparent,
  setTyreArchDetailEnabled,
  type CarGeometry,
} from './CarFactory.ts'
import { createAtlasPlateMaterial, plateIndexFor } from './plateAtlas.ts'
import { DRL_NEAR_M, drlIntensity } from './vehicleDetailPolicy.ts'
import { mobFlashDone, mobFlashLit, mobHeadsVisible } from './mobFlash.ts'
import { clusterSimplify } from './lodGeometry.ts'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { Obstacle } from './PlayerCar.ts'
import { MAX_LEAD, MobMotion, type MobPose } from './mob/mobMotion.ts'
import { bankingFor } from '../world/roadBanking.ts' // K2 バンク
import { ackermann, mobSpec, type MobSpec } from './mob/mobSpec.ts'
import { BEAM_RANGE, MobHeadlights } from './mob/mobHeadlights.ts'
import { contactShadowAlpha, contactShadowScale, nextFarState, nextPlateState, } from './mob/mobLod.ts'
import { advancePedalPhase, pedalAmplitude } from './pedal.ts'

/**
 * 車種ごとのインスタンス容量の合計の目安。
 * 以前は全23車種に一律2500台分（ホイールは各1万輪分）を確保していて、
 * インスタンス行列・色だけで約66MBを読み込みの仕上げ段階で一気に確保していた。
 * iPhone 11 ではこのピークでタブが落ちたため、出現比率（weight）で配分し、
 * 合計でも数MBに収める。表示半径（最大でも1.5km）内の台数は通常これより
 * ずっと少なく、あふれた分は描画を省くだけでシミュレーションには影響しない。
 */
const TOTAL_CAPACITY = 3200
/** 自転車は見た目台数が多い（既定30,000台。実体は近傍だけ）ので車とは別に確保する */
const BICYCLE_CAPACITY = 400
/** 車種ごとの容量（weight 比で配分し、最低でもこれだけ確保する） */
function capacityFor(type: number): number {
  const t = VEHICLE_TYPES[type]
  if (isBicycleType(type)) return BICYCLE_CAPACITY
  const totalWeight = VEHICLE_TYPES.reduce((a, v) => a + v.weight, 0)
  return Math.max(80, Math.round((TOTAL_CAPACITY * t.weight) / totalWeight))
}
const PLATE_CAPACITY = 600
/** 接地影を描く台数の上限（260m以内だけ描くので通常はこれよりずっと少ない） */
const CONTACT_CAPACITY = 1400
/** ウィンカー（全車種まとめた BatchedMesh）の容量。260m以内で点いている分だけ */
const INDICATOR_CAPACITY = 1600
/** ホイールを詰める距離（m）。これより遠い車はボディ・ガラス・ライトだけ */
const WHEEL_DISTANCE = 400
/**
 * これより遠い MOB は簡略モデル（LOD）でまとめて描く（m）。
 * Assetto Corsa の LOD・The Crew 2 の距離別モデルと同じ考え方で、遠くの車は三角形を約1/8に減らし、
 * 全車種を BatchedMesh 2つ（車体・灯火）に入れて描画命令を2回（影を入れて3回）にする。
 * ナンバーは70m以内、障害物収集は描画とは別に190mまで行うので影響しない
 */
/** 簡略モデルの車にもウィンカーを出す距離（m） */
const INDICATOR_DISTANCE = 260
const FAR_CAPACITY = 3600
/** 簡略モデルを作るときに頂点をまとめる格子（m）。110m 先では約2px */
const FAR_CELL = 0.12
const FAR_WHEEL_COLOR = new THREE.Color(0.06, 0.06, 0.065)

/** 形状を位置・法線・色だけの番号なし形状にする（色が無ければ color で塗る） */
function plainGeometry(src: THREE.BufferGeometry, color?: THREE.Color, withNormal = true): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', g.attributes.position.clone())
  if (withNormal) {
    if (!g.attributes.normal) g.computeVertexNormals()
    out.setAttribute('normal', g.attributes.normal.clone())
  }
  const n = g.attributes.position.count
  if (g.attributes.color && !color) out.setAttribute('color', g.attributes.color.clone())
  else {
    const c = color ?? new THREE.Color(1, 1, 1)
    const arr = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b }
    out.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  }
  return out
}

const TRUCK_PAINT = [new THREE.Color('#ecece8'), new THREE.Color('#d9dadc'), new THREE.Color('#b8bcc2'), new THREE.Color('#3a5a8c')]

/**
 * インスタンス属性（行列・色など）の「変わった所だけ GPU へ送る」ための記録。
 * 以前は詰めた分を毎フレーム全部送っていた（密集して止まっている車列でも同じ量）。
 * 書き込む前に今の値と比べ、変わったインスタンスだけ印を付け、finish で
 * 連続した印の区間だけを updateRanges にする。止まっている車は行列も色も
 * 変わらないので転送はほぼ0になり、動いている車は従来どおり送られる。
 * 描かれなかったフレーム（視錐台の外・昼間のヘッドライト等）の分は
 * updateRanges に残り続け、次に描かれるときにまとめて送られる
 * （区間が増えすぎたら全量1区間に畳む）。
 */
interface UploadAttr {
  attr: THREE.BufferAttribute
  /** インスタンスごとの変更印 */
  flags: Uint8Array
  /** 印の付いた範囲（min > max なら変更なし） */
  min: number
  max: number
}

function makeUpload(attr: THREE.BufferAttribute): UploadAttr {
  attr.setUsage(THREE.DynamicDrawUsage)
  return { attr, flags: new Uint8Array(attr.count), min: Infinity, max: -Infinity }
}

function markDirty(u: UploadAttr, idx: number): void {
  u.flags[idx] = 1
  if (idx < u.min) u.min = idx
  if (idx > u.max) u.max = idx
}

/** 印の区間を updateRanges へ移す（既にある未送信の区間は消さない） */
function flushUpload(u: UploadAttr): void {
  if (u.max < u.min) return
  const itemSize = u.attr.itemSize
  // 数台分の隙間は区間を分けるより一緒に送る方が安い（転送呼び出し1回分と釣り合う）
  const GAP = 4
  let runStart = -1
  let lastDirty = -1
  for (let i = u.min; i <= u.max; i++) {
    if (u.flags[i] !== 1) continue
    u.flags[i] = 0
    if (runStart < 0) runStart = i
    else if (i - lastDirty > GAP + 1) {
      u.attr.addUpdateRange(runStart * itemSize, (lastDirty + 1 - runStart) * itemSize)
      runStart = i
    }
    lastDirty = i
  }
  if (runStart >= 0) u.attr.addUpdateRange(runStart * itemSize, (lastDirty + 1 - runStart) * itemSize)
  u.min = Infinity
  u.max = -Infinity
  // 長く描かれないと区間が溜まるので、全量1区間に畳んで上限を切る
  if (u.attr.updateRanges.length > 256) {
    u.attr.clearUpdateRanges()
    u.attr.addUpdateRange(0, u.attr.array.length)
  }
  u.attr.needsUpdate = true
}

/** 部品1つ分（InstancedMesh と、その行列・色の転送記録） */
interface Part {
  mesh: THREE.InstancedMesh
  matrix: UploadAttr
  color: UploadAttr | null
}

function makePart(mesh: THREE.InstancedMesh): Part {
  return {
    mesh,
    matrix: makeUpload(mesh.instanceMatrix),
    color: mesh.instanceColor ? makeUpload(mesh.instanceColor) : null,
  }
}

/** 行列を書く（今と同じなら書かず、転送もしない）。移動量（平行移動）から比べると動いている車で早く気づける */
function writeMatrix(part: Part, idx: number, mat: THREE.Matrix4): void {
  const arr = part.mesh.instanceMatrix.array as Float32Array
  const e = mat.elements
  const o = idx * 16
  // 配列は Float32 なので、比べる前に同じ精度へ丸める（丸めないと常時「変わった」になる）
  if (
    arr[o + 12] === Math.fround(e[12]) && arr[o + 13] === Math.fround(e[13]) && arr[o + 14] === Math.fround(e[14]) &&
    arr[o] === Math.fround(e[0]) && arr[o + 1] === Math.fround(e[1]) && arr[o + 2] === Math.fround(e[2]) && arr[o + 3] === Math.fround(e[3]) &&
    arr[o + 4] === Math.fround(e[4]) && arr[o + 5] === Math.fround(e[5]) && arr[o + 6] === Math.fround(e[6]) && arr[o + 7] === Math.fround(e[7]) &&
    arr[o + 8] === Math.fround(e[8]) && arr[o + 9] === Math.fround(e[9]) && arr[o + 10] === Math.fround(e[10]) && arr[o + 11] === Math.fround(e[11]) &&
    arr[o + 15] === Math.fround(e[15])
  ) return
  mat.toArray(arr, o)
  markDirty(part.matrix, idx)
}

function writeColor(part: Part, idx: number, color: THREE.Color): void {
  const up = part.color
  if (!up) return
  const arr = up.attr.array as Float32Array
  const o = idx * 3
  if (arr[o] === Math.fround(color.r) && arr[o + 1] === Math.fround(color.g) && arr[o + 2] === Math.fround(color.b)) return
  arr[o] = color.r; arr[o + 1] = color.g; arr[o + 2] = color.b
  markDirty(up, idx)
}

function writeVec3(u: UploadAttr, idx: number, x: number, y: number, z: number): void {
  const arr = u.attr.array as Float32Array
  const o = idx * 3
  if (arr[o] === Math.fround(x) && arr[o + 1] === Math.fround(y) && arr[o + 2] === Math.fround(z)) return
  arr[o] = x; arr[o + 1] = y; arr[o + 2] = z
  markDirty(u, idx)
}

function writeVec2(u: UploadAttr, idx: number, x: number, y: number): void {
  const arr = u.attr.array as Float32Array
  const o = idx * 2
  if (arr[o] === Math.fround(x) && arr[o + 1] === Math.fround(y)) return
  arr[o] = x; arr[o + 1] = y
  markDirty(u, idx)
}

function writeScalar(u: UploadAttr, idx: number, v: number): void {
  const arr = u.attr.array as Float32Array
  if (arr[idx] === v) return
  arr[idx] = v
  markDirty(u, idx)
}

/**
 * BatchedMesh の内部テクスチャ（行列・色）。three の公開APIには無いので、
 * 無ければ undefined を返して従来どおり全量転送に任せる（three の版が変わっても壊れない）。
 * 行列は1台16個・色は1台4個の float が並んだ DataTexture
 */
function farTexture(mesh: THREE.BatchedMesh, kind: '_matricesTexture' | '_colorsTexture'): THREE.DataTexture | undefined {
  const tex = (mesh as unknown as Record<string, unknown>)[kind]
  return tex instanceof THREE.DataTexture ? tex : undefined
}

/** 遠方モデルの変更印を、行列・色テクスチャの updateRanges（行をまたがない区間）へ移す */
function flushFar(mesh: THREE.BatchedMesh, matrixDirty: UploadAttr, colorDirty: UploadAttr): void {
  for (const [kind, perInstance, dirty] of [
    ['_matricesTexture', 16, matrixDirty],
    ['_colorsTexture', 4, colorDirty],
  ] as const) {
    if (dirty.max < dirty.min) continue
    const tex = farTexture(mesh, kind)
    if (!tex) {
      // 内部テクスチャが読めない版では従来どおり全量転送（setMatrixAt 等が needsUpdate 済み）
      for (let i = dirty.min; i <= dirty.max; i++) dirty.flags[i] = 0
      dirty.min = Infinity
      dirty.max = -Infinity
      continue
    }
    const rowFloats = tex.image.width * 4
    let runStart = -1
    for (let i = dirty.min; i <= dirty.max + 1; i++) {
      const d = i <= dirty.max && dirty.flags[i] === 1
      if (d && runStart < 0) runStart = i
      if (!d && runStart >= 0) {
        // テクスチャの1行に収まる区間に割る（行をまたぐ区間は three が正しく送れない）
        let start = runStart * perInstance
        const end = i * perInstance
        while (start < end) {
          const rowEnd = (Math.floor(start / rowFloats) + 1) * rowFloats
          const chunkEnd = Math.min(end, rowEnd)
          tex.addUpdateRange(start, chunkEnd - start)
          start = chunkEnd
        }
        runStart = -1
      }
    }
    if (tex.updateRanges.length > 256) {
      tex.clearUpdateRanges()
      const total = tex.image.width * tex.image.height * 4
      for (let start = 0; start < total; start += rowFloats) tex.addUpdateRange(start, rowFloats)
    }
    tex.needsUpdate = true
    for (let i = dirty.min; i <= dirty.max; i++) dirty.flags[i] = 0
    dirty.min = Infinity
    dirty.max = -Infinity
  }
}

interface TypeMeshes {
  geo: CarGeometry
  /** 前輪の中心の x（前輪・後輪の振り分け用。毎フレーム求めない） */
  frontWheelX: number
  /** この車種のインスタンス容量 */
  capacity: number
  /** 車種番号（ウィンカーの形状引きに使う） */
  type: number
  body: Part
  wheels: Part
  /** 後輪（リアドラムの車種は奥の面がドラム） */
  rearWheels: Part
  glass: Part
  /** 後ろのガラス（スモークの車は暗く） */
  rearGlass: Part
  lights: Part
  /** ヘッドライト（車ごとの色） */
  heads: Part
  /** DRL（K14。近距離90m以内の MOB だけ。昼も点く） */
  drl: Part
  /** フォグランプ（付いている車だけ） */
  fog: Part
  /** ウィンカー・ハザード（左・右。前後とドアミラー。点滅の消灯時は潰して出さない） */
  indicatorsL: Part
  indicatorsR: Part
  /** 全部品（finish の一括処理用） */
  parts: Part[]
  /** ブレーキキャリパーの色（ボディ形状のインスタンス属性） */
  caliper: UploadAttr
  /** ペダリングの [位相, 振幅]（P11。自転車以外は振幅0） */
  pedal: UploadAttr
  count: number
  fogCount: number
  /** 点いているヘッドライト・ウィンカー（左・右）の数（点いている分だけ詰める） */
  headCount: number
  drlCount: number
  indLCount: number
  indRCount: number
  /** 詰めたホイールの数（近い車の分だけ。count とは別に数える） */
  wheelCount: number
  rearWheelCount: number
  /** 今フレームの車の広がり（boundingSphere 用） */
  minX: number
  maxX: number
  minY: number
  maxY: number
  minZ: number
  maxZ: number
  /** ナンバーの位置（車の座標から見た位置） */
  rearPlate: THREE.Matrix4
  frontPlate: THREE.Matrix4 | null
}

/** 押した MOB の見た目のずれ（TrafficRenderer.pushes） */
interface PushOffset {
  ds: number
  edge: number
  s0: number
  /** 押したときの交通データのシミュレーション時刻（tick × SIM_TICK） */
  t0: number
  snap: TrafficSnapshot
  until: number
}

/** サーバー・Worker が交通シミュレーションを1回進める時間（秒）。交通データの tick をこれで時刻にする */
const SIM_TICK = 0.1
/**
 * どれだけ前の時刻を描くか（秒）の下限。データの届く間隔（サーバーは 0.2 秒ごと＝5Hz、
 * オフラインも同じ）に合わせて 1.5 回分遅らせ、間隔が揺れても前後2回分の間に収まるようにする
 */
const DELAY_MIN = 0.15
const DELAY_MAX = 0.35
/** ためておく交通データの数 */
const SNAP_BUFFER = 5

/** 実際の時刻（秒） */
const wallClock = (): number => performance.now() / 1000

/** ためておく交通データ（並びの番号 → MobMotion のスロット、の表付き） */
interface BufferedSnap {
  snap: TrafficSnapshot
  /** シミュレーション時刻（tick × SIM_TICK。時刻 time は 32bit 小数で長く動かすと粗くなるので使わない） */
  t: number
  /** 届いた実際の時刻（秒） */
  wall: number
  slots: Int32Array
}

/** 他車エンジン音の候補（500m以内の MOB。自転車は除く） */
export interface AudioVehicle {
  id: number
  /** 車種名（VEHICLE_TYPES の name） */
  model: string
  x: number
  y: number
  z: number
  /** 進行方向（正規化済み） */
  dx: number
  dz: number
  /** 速度（m/s） */
  v: number
  braking: boolean
}

/** 他車エンジン音の候補を集める半径（m。audio.ts の OTHER_ENGINE_RANGE_M と同じ） */
const AUDIO_RADIUS_M = 500
/**
 * 障害物（当たり判定＋自動運転の前車検出）を集める半径（m）。
 * 自動運転が前車に追いついて減速する前に追い越しを始められるよう、
 * 以前の90mから190mまで広げた（当たり判定自体は12mで早期除外する）
 */
const OBSTACLE_RADIUS_M = 190

export class TrafficRenderer {
  readonly root = new THREE.Group()
  /** プレイヤーとの当たり判定・自動運転の前車検出用（190m以内。自転車は交差点内にいる間だけ入る） */
  readonly obstacles: Obstacle[] = []
  /**
   * 他車エンジン音の候補（プレイヤーから500m以内の MOB。自転車は除く）。
   * 描画半径・前方優先表示・車種ごとの描画容量に影響されず集める
   * （後ろの車や描画を省いた車の音も聞こえるように）。入れ物は使い回す
   */
  readonly audioVehicles: AudioVehicle[] = []
  private audioPool: AudioVehicle[] = []
  visibleCount = 0
  /** ミニマップ用の位置（x, z の並び。visibleCount 台分） */
  readonly positions = new Float32Array((TOTAL_CAPACITY + BICYCLE_CAPACITY * 2) * 2)
  private meshes: TypeMeshes[] = []
  private lightsMat: THREE.MeshBasicMaterial
  private glassMat: THREE.MeshStandardMaterial
  private rearGlassMat: THREE.MeshStandardMaterial
  private plates: Part
  private plateIndex: UploadAttr
  /** 接地影（全車種まとめて1つの InstancedMesh。低・中画質は影マップが無く浮いて見えるため） */
  private contact: Part
  private contactAlpha: UploadAttr
  private contactUsed = 0
  /** setNight で受けた夜の度合い（接地影の濃さに使う） */
  private night01 = 0
  private snap: TrafficSnapshot | null = null
  /** 届いた交通データ（古い順。最大 SNAP_BUFFER 個） */
  private snaps: BufferedSnap[] = []
  /** 描いているシミュレーション時刻（後戻りしない。NaN = まだ決まっていない） */
  private renderT = NaN
  /** renderT を最後に進めた実際の時刻 */
  private lastWall = 0
  /** シミュレーションが実際の時刻の何倍の速さで進んでいるか（ふつうは 1。サーバーが重いと小さくなる） */
  private rate = 1
  private sample = createSample()
  private m = new THREE.Matrix4()
  /** 車体側の行列（車高の分だけ車の上向きにずらしたもの。タイヤは m のまま地面に残す） */
  private bm = new THREE.Matrix4()
  private bp = new THREE.Vector3()
  private up = new THREE.Vector3()
  private wm = new THREE.Matrix4()
  private tm2 = new THREE.Matrix4()
  private rm = new THREE.Matrix4()
  private pm = new THREE.Matrix4()
  private cm = new THREE.Matrix4()
  /** 経路に沿った補間・向き・舵角・車体の傾き */
  private motion: MobMotion
  private specs: MobSpec[] = []
  /** ヘッドライトの路面照射（全画質） */
  private beams: MobHeadlights
  /** スロットごとの状態（タイヤの回転角・簡略モデルか・ブレーキランプの残り時間・最後のウィンカー） */
  private spin = new Float32Array(0)
  private farState = new Uint8Array(0)
  private plateState = new Uint8Array(0)
  private brakeHold = new Float32Array(0)
  /** スロットごとのペダリング位相（P11。近くの自転車だけ進める） */
  private pedalPhase = new Float32Array(0)
  private lastIndicator = new Uint8Array(0)
  /** 車の番号 → 装備（mobCarOptions の結果。番号で決まるので使い回す） */
  private optsCache = new Map<number, ReturnType<typeof mobCarOptions>>()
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
  /** 高画質（carDetail）か。K14 の DRL は近距離 MOB でも高画質だけ */
  private heroDetailOn = false
  /** 遠くの車の簡略モデル（車体＋ガラス＋タイヤ）と灯火。全車種を1つずつの BatchedMesh で描く */
  private farBody: THREE.BatchedMesh | null = null
  private farLights: THREE.BatchedMesh | null = null
  /** 車種 → BatchedMesh の形状番号（-1 = 簡略モデルなし） */
  private farBodyGeo: number[] = []
  private farLightGeo: number[] = []
  /** 使い回すインスタンス番号と、今入れている形状番号 */
  private farBodyIds: number[] = []
  private farBodyIdGeo: number[] = []
  private farLightIds: number[] = []
  private farLightIdGeo: number[] = []
  private farUsed = 0
  private farLightUsed = 0
  private farShown = 0
  private farLightShown = 0
  /**
   * 遠方モデルの行列・色テクスチャの変更印（BatchedMesh は内部でテクスチャに
   * 行列と色を持ち、setMatrixAt / setColorAt のたびにテクスチャ全体が
   * 毎フレーム送り直されていた。容量3600台分で2つ合わせて約562KiB/フレーム。
   * 変わったインスタンスの区間だけ updateRanges にして部分転送にする）
   */
  private farBodyMatrixDirty: UploadAttr | null = null
  private farBodyColorDirty: UploadAttr | null = null
  private farLightMatrixDirty: UploadAttr | null = null
  private farLightColorDirty: UploadAttr | null = null
  /** 遠方モデルの広がり（boundingSphere 用。視錐台・影カメラで切れるようにする） */
  /** ウィンカー全車種まとめた BatchedMesh（車種×左右で描くと繁華街で描画命令が18回前後になるため1回に） */
  private indBatch: THREE.BatchedMesh | null = null
  private indMat: THREE.MeshBasicMaterial | null = null
  /** 車種×左右 → 形状番号（[type*2]=左, [type*2+1]=右。-1 = なし） */
  private indGeo: number[] = []
  private indIds: number[] = []
  private indIdGeo: number[] = []
  private indUsed = 0
  private indShown = 0
  private indMatrixDirty: UploadAttr | null = null
  private indMinX = 0
  private indMaxX = 0
  private indMinY = 0
  private indMaxY = 0
  private indMinZ = 0
  private indMaxZ = 0
  private farMinX = 0
  private farMaxX = 0
  private farMinY = 0
  private farMaxY = 0
  private farMinZ = 0
  private farMaxZ = 0
  /** エッジ番号 → エッジ（1フレーム内キャッシュ。入れ物は使い回す） */
  private edgeCache = new Map<number, Edge | undefined>()
  /** 交通データのスロット表の使い回し置き場 */
  private slotPool: Int32Array[] = []
  /** setNight で最後に当てた明るさ（同じなら色を書き直さない） */
  private nightLevel = NaN
  private white = new THREE.Color(1, 1, 1)
  private wheelSteel = new THREE.Color(0.42, 0.42, 0.42)
  private caliperGray = new THREE.Color(MOB_CALIPER_GRAY)
  private caliperBlack = new THREE.Color(MOB_CALIPER_BLACK)
  private wheelBlack = new THREE.Color(0.32, 0.32, 0.32)
  private obstaclePool: Obstacle[] = []
  /**
   * プレイヤーが押した MOB の、サーバーに届いて反映されるまでの見た目のずれ（車の番号 → 進む向きに ds m）。
   * 押した後に届いた交通データで、その車が予想より ds の半分以上前に出ていたら（＝サーバーが押した）消す
   */
  private pushes = new Map<number, PushOffset>()
  /** パッシング中の MOB（車の番号 → 開始時刻と [点灯秒, 消灯秒, ...] のパターン。クラクションと同時） */
  private flashes = new Map<number, { start: number; pattern: number[] }>()
  private flashColor = new THREE.Color()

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
      const capacity = capacityFor(i)
      // 前輪・後輪はそれぞれ全輪の半分だけ使う（容量も半分でよい）
      const wheelCapacity = capacity * Math.max(1, Math.ceil(geo.wheelCenters.length / 2))
      // ボディの形は共有のまま、インスタンスごとのキャリパーの色を足した入れ物を作る（ほかの車と形のデータは同じ）
      const bodyGeo = new THREE.BufferGeometry()
      for (const [k, a] of Object.entries(geo.body.attributes)) bodyGeo.setAttribute(k, a)
      if (geo.body.index) bodyGeo.setIndex(geo.body.index)
      const caliper = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
      caliper.setUsage(THREE.DynamicDrawUsage)
      bodyGeo.setAttribute('instanceCaliper', caliper)
      // ペダリング（P11）: 自転車の形状には aPedal が入っている。
      // 他の車種は0で埋めて、シェーダーの変形を通らないようにする
      if (!bodyGeo.attributes.aPedal) {
        bodyGeo.setAttribute('aPedal',
          new THREE.BufferAttribute(new Float32Array(bodyGeo.attributes.position.count * 4), 4))
      }
      const pedal = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2)
      pedal.setUsage(THREE.DynamicDrawUsage)
      bodyGeo.setAttribute('instancePedal', pedal)
      const body = new THREE.InstancedMesh(bodyGeo, bodyMat, capacity)
      const wheels = new THREE.InstancedMesh(geo.wheel, wheelMat, wheelCapacity)
      const rearWheels = new THREE.InstancedMesh(geo.rearWheel, wheelMat, wheelCapacity)
      const glass = new THREE.InstancedMesh(geo.glass, this.glassMat, capacity)
      const lights = new THREE.InstancedMesh(geo.lights, this.lightsMat, capacity)
      const rearGlass = new THREE.InstancedMesh(geo.rearGlass, this.rearGlassMat, capacity)
      const heads = new THREE.InstancedMesh(geo.heads, this.lightsMat, capacity)
      const drl = new THREE.InstancedMesh(geo.drl, this.lightsMat, capacity)
      const fog = new THREE.InstancedMesh(geo.fog, this.lightsMat, capacity)
      const indicatorsL = new THREE.InstancedMesh(geo.indicatorsL, this.lightsMat, capacity)
      const indicatorsR = new THREE.InstancedMesh(geo.indicatorsR, this.lightsMat, capacity)
      for (const m of [body, wheels, rearWheels, glass, lights, rearGlass, heads, drl, fog, indicatorsL, indicatorsR]) {
        // 中身は毎フレーム入れ替わるので、finish で表示範囲の boundingSphere を
        // 更新する（車種ごとに視錐台・影カメラで切れる）
        m.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
        m.visible = false
      }
      // 色の入れ物を作る（makePart が行列・色とも DynamicDrawUsage にする。
      // 以前は色だけ既定の StaticDrawUsage のまま毎フレーム書き換えていた）
      body.setColorAt(0, new THREE.Color())
      wheels.setColorAt(0, new THREE.Color())
      rearWheels.setColorAt(0, new THREE.Color())
      lights.setColorAt(0, new THREE.Color())
      rearGlass.setColorAt(0, new THREE.Color())
      heads.setColorAt(0, new THREE.Color())
      drl.setColorAt(0, new THREE.Color())
      fog.setColorAt(0, new THREE.Color())
      body.count = wheels.count = rearWheels.count = glass.count = lights.count = rearGlass.count = heads.count = drl.count = fog.count = indicatorsL.count = indicatorsR.count = 0
      body.castShadow = true
      glass.renderOrder = 2
      rearGlass.renderOrder = 2
      this.root.add(body, wheels, rearWheels, glass, rearGlass, lights, heads, drl, fog, indicatorsL, indicatorsR)
      const parts = [body, wheels, rearWheels, glass, rearGlass, lights, heads, drl, fog, indicatorsL, indicatorsR].map(makePart)
      this.meshes.push({
        geo,
        capacity,
        type: i,
        body: parts[0],
        wheels: parts[1],
        rearWheels: parts[2],
        rearGlass: parts[4],
        glass: parts[3],
        lights: parts[5],
        heads: parts[6],
        drl: parts[7],
        fog: parts[8],
        indicatorsL: parts[9],
        indicatorsR: parts[10],
        parts,
        caliper: makeUpload(caliper),
        pedal: makeUpload(pedal),
        count: 0,
        fogCount: 0,
        headCount: 0,
        drlCount: 0,
        indLCount: 0,
        indRCount: 0,
        wheelCount: 0,
        rearWheelCount: 0,
        minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0,
        frontWheelX: Math.max(...geo.wheelCenters.map((c) => c.x)),
        rearPlate: new THREE.Matrix4()
          .makeTranslation(geo.plateRear.x, geo.plateRear.y, geo.plateRear.z ?? 0)
          .multiply(plateRot(-Math.PI / 2))
          .multiply(new THREE.Matrix4().makeScale(geo.plateScale, geo.plateScale, 1)),
        frontPlate: geo.plateFront
          ? new THREE.Matrix4().makeTranslation(geo.plateFront.x, geo.plateFront.y, geo.plateFront.z ?? 0).multiply(plateRot(Math.PI / 2))
          : null,
      })
    })

    // ナンバープレート（全車種まとめて1つ）
    const plateGeo = new THREE.PlaneGeometry(0.4, 0.2)
    const plateIndexAttr = new THREE.InstancedBufferAttribute(new Float32Array(PLATE_CAPACITY), 1)
    plateGeo.setAttribute('aPlate', plateIndexAttr)
    this.plateIndex = makeUpload(plateIndexAttr)
    const platesMesh = new THREE.InstancedMesh(plateGeo, createAtlasPlateMaterial(), PLATE_CAPACITY)
    // ナンバーは自車の周り70m以内にしか付かないので、まとめてのカリングはしない
    // （台数0のときは finish で visible=false にする）
    platesMesh.frustumCulled = false
    platesMesh.count = 0
    platesMesh.visible = false
    // 濡れ路面の反射（G3）には映さない（小さくて読めず、描画命令だけ増える）
    platesMesh.userData.wetReflect = 'exclude'
    this.plates = makePart(platesMesh)
    this.root.add(platesMesh)

    // 接地影（車体の真下の楕円。坂・高架・トンネルでも車と同じ姿勢・高さに置くので浮かない。
    // 影マップは拡大せず、描画命令は全台まとめて1回・1台2三角形）
    const contactGeo = new THREE.PlaneGeometry(1, 1)
    contactGeo.rotateX(-Math.PI / 2)
    const contactAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(CONTACT_CAPACITY), 1)
    contactGeo.setAttribute('aAlpha', contactAlphaAttr)
    this.contactAlpha = makeUpload(contactAlphaAttr)
    const contactMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      vertexShader: `
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          float d = length((vUv - 0.5) * 2.0);
          float a = smoothstep(1.0, 0.3, d);
          gl_FragColor = vec4(0.0, 0.0, 0.0, a * a * vAlpha);
        }`,
    })
    const contactMesh = new THREE.InstancedMesh(contactGeo, contactMat, CONTACT_CAPACITY)
    contactMesh.frustumCulled = false
    contactMesh.count = 0
    contactMesh.visible = false
    contactMesh.renderOrder = 1
    // 接地影は反射面より下の物なので濡れ路面の反射（G3）には映さない
    contactMesh.userData.wetReflect = 'exclude'
    this.contact = makePart(contactMesh)
    this.root.add(contactMesh)
    this.specs = VEHICLE_TYPES.map((vt, i) => mobSpec(vt.name, vt.length, vt.width, this.meshes[i].geo))
    this.motion = new MobMotion(net, this.specs, isBicycleType)
    this.beams = new MobHeadlights()
    // 路面の光だまりは反射面より下の物なので濡れ路面の反射（G3）には映さない
    this.beams.mesh.userData.wetReflect = 'exclude'
    this.root.add(this.beams.mesh)
    try {
      this.buildIndicators()
    } catch (e) {
      console.warn('[MOB] ウィンカーの統合モデルを作れませんでした', e)
      this.indBatch = null
    }
    try {
      this.buildFarLod()
    } catch (e) {
      // 作れなかったら従来どおり全部を詳細モデルで描く
      console.warn('[MOB] 遠くの車の簡略モデルを作れませんでした', e)
      this.farBody = this.farLights = null
    }
  }

  /** ウィンカー（左右×全車種）を1つの BatchedMesh にまとめる。作れたら車種別メッシュは描かない */
  private buildIndicators(): void {
    const geos: (THREE.BufferGeometry | null)[] = []
    let verts = 0, idx = 0
    for (const tm of this.meshes) {
      for (const g of [tm.geo.indicatorsL, tm.geo.indicatorsR]) {
        const plain = g && g.attributes.position.count > 0 ? plainGeometry(g, undefined, false) : null
        geos.push(plain)
        if (plain) { verts += plain.attributes.position.count; idx += plain.index?.count ?? plain.attributes.position.count }
      }
    }
    if (verts === 0) return
    this.indMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })
    this.indBatch = new THREE.BatchedMesh(INDICATOR_CAPACITY, verts, Math.max(3, idx), this.indMat)
    this.indBatch.sortObjects = false
    this.indBatch.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
    this.indGeo = geos.map((g) => (g ? this.indBatch!.addGeometry(g) : -1))
    const dummy = new THREE.BufferAttribute(new Float32Array(1), 1)
    this.indMatrixDirty = { attr: dummy, flags: new Uint8Array(INDICATOR_CAPACITY), min: Infinity, max: -Infinity }
    for (const g of geos) g?.dispose()
    this.indBatch.visible = false
    this.root.add(this.indBatch)
    // 車種別のウィンカーメッシュは統合側で描くので外す（作れなかったときの受け皿として部品自体は残す）
    for (const tm of this.meshes) this.root.remove(tm.indicatorsL.mesh, tm.indicatorsR.mesh)
  }

  /** 車種ごとの簡略モデルを作り、全車種まとめた BatchedMesh を用意する */
  private buildFarLod(): void {
    const bodies: (THREE.BufferGeometry | null)[] = []
    const lights: (THREE.BufferGeometry | null)[] = []
    let bodyVerts = 0, bodyIdx = 0, lightVerts = 0, lightIdx = 0
    this.meshes.forEach((tm, i) => {
      const geo = tm.geo
      const parts: THREE.BufferGeometry[] = []
      for (const g of [geo.body, geo.glass, geo.rearGlass]) {
        if (g && g.attributes.position.count > 0) parts.push(plainGeometry(g))
      }
      // タイヤ（前輪・後輪の形を各輪の位置に焼き込む。遠くでは回転は見えない）
      for (const c of geo.wheelCenters) {
        const rear = c.x < tm.frontWheelX - 0.1
        const w = plainGeometry((rear ? geo.rearWheel : geo.wheel) ?? geo.wheel, FAR_WHEEL_COLOR)
        w.translate(c.x, wheelCenterY(geo), c.z)
        parts.push(w)
      }
      const merged = parts.length ? mergeGeometries(parts, false) : null
      const cell = isBicycleType(i) ? FAR_CELL * 0.4 : FAR_CELL
      const body = merged ? clusterSimplify(merged, cell) : null
      bodies.push(body)
      if (body) { bodyVerts += body.attributes.position.count; bodyIdx += body.index!.count }
      const lparts: THREE.BufferGeometry[] = []
      for (const g of [geo.lights, geo.heads]) {
        if (g && g.attributes.position.count > 0) lparts.push(plainGeometry(g, undefined, false))
      }
      const lm = lparts.length ? mergeGeometries(lparts, false) : null
      const light = lm ? clusterSimplify(lm, 0.05) : null
      lights.push(light && light.index!.count > 0 ? light : null)
      if (light && light.index!.count > 0) { lightVerts += light.attributes.position.count; lightIdx += light.index!.count }
    })
    const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.25, envMapIntensity: 0.8 })
    this.farBody = new THREE.BatchedMesh(FAR_CAPACITY, bodyVerts, bodyIdx, bodyMat)
    this.farBody.castShadow = true
    this.farBody.receiveShadow = true
    this.farBody.sortObjects = false
    // 中身は毎フレーム入れ替わるので、finish で表示範囲の boundingSphere を更新し、
    // 視錐台・影カメラで切れるようにする（以前は frustumCulled=false で常時描いていた）
    this.farBody.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
    this.farBodyGeo = bodies.map((g) => (g ? this.farBody!.addGeometry(g) : -1))
    // 灯火（テール・ブレーキ・ヘッドライト）。色はインスタンスごと（ブレーキ・夜）
    this.farLights = new THREE.BatchedMesh(FAR_CAPACITY, Math.max(1, lightVerts), Math.max(3, lightIdx), new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }))
    this.farLights.sortObjects = false
    this.farLights.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0)
    this.farLightGeo = lights.map((g) => (g ? this.farLights!.addGeometry(g) : -1))
    // 行列・色テクスチャの部分転送用（attr は使わないのでダミー。印と範囲だけ使う）
    const dummy = new THREE.BufferAttribute(new Float32Array(1), 1)
    const mkDirty = (): UploadAttr => ({ attr: dummy, flags: new Uint8Array(FAR_CAPACITY), min: Infinity, max: -Infinity })
    this.farBodyMatrixDirty = mkDirty()
    this.farBodyColorDirty = mkDirty()
    this.farLightMatrixDirty = mkDirty()
    this.farLightColorDirty = mkDirty()
    for (const g of [...bodies, ...lights]) g?.dispose()
    this.farBody.visible = this.farLights.visible = false
    // 濡れ路面の反射（G3）では遠方MOBの本体は映さず、灯火だけ映す
    // （近くの詳細モデルと灯火の伸びで十分で、遠方の台数分の頂点処理を避ける）
    this.farBody.userData.wetReflect = 'exclude'
    this.root.add(this.farBody, this.farLights)
  }

  /**
   * 遠くの車を1台、簡略モデルに入れる。
   * 行列・色は今の値と比べて、変わったときだけ書き換えて変更印を付ける
   * （止まっている車列では転送がほぼ0になる。書き換え自体がテクスチャ全体の
   * 再送を招くため、同じ値の書き直しも避ける）
   */
  private putFar(type: number, matrix: THREE.Matrix4, paint: THREE.Color, braking: boolean): void {
    const e = matrix.elements
    if (e[12] < this.farMinX) this.farMinX = e[12]
    if (e[12] > this.farMaxX) this.farMaxX = e[12]
    if (e[13] < this.farMinY) this.farMinY = e[13]
    if (e[13] > this.farMaxY) this.farMaxY = e[13]
    if (e[14] < this.farMinZ) this.farMinZ = e[14]
    if (e[14] > this.farMaxZ) this.farMaxZ = e[14]
    const fb = this.farBody!
    const gid = this.farBodyGeo[type]
    if (gid >= 0 && this.farUsed < FAR_CAPACITY) {
      const k = this.farUsed++
      let id = this.farBodyIds[k]
      if (id === undefined) {
        id = fb.addInstance(gid)
        this.farBodyIds[k] = id
        this.farBodyIdGeo[k] = gid
      } else if (this.farBodyIdGeo[k] !== gid) {
        fb.setGeometryIdAt(id, gid)
        this.farBodyIdGeo[k] = gid
      }
      if (this.farMatrixChanged(fb, id, matrix)) {
        fb.setMatrixAt(id, matrix)
        if (this.farBodyMatrixDirty) markDirty(this.farBodyMatrixDirty, id)
      }
      if (this.farColorChanged(fb, id, paint)) {
        fb.setColorAt(id, paint)
        if (this.farBodyColorDirty) markDirty(this.farBodyColorDirty, id)
      }
      if (k >= this.farShown) fb.setVisibleAt(id, true)
    }
    const fl = this.farLights!
    const lid = this.farLightGeo[type]
    if (lid >= 0 && this.farLightUsed < FAR_CAPACITY) {
      const k = this.farLightUsed++
      let id = this.farLightIds[k]
      if (id === undefined) {
        id = fl.addInstance(lid)
        this.farLightIds[k] = id
        this.farLightIdGeo[k] = lid
      } else if (this.farLightIdGeo[k] !== lid) {
        fl.setGeometryIdAt(id, lid)
        this.farLightIdGeo[k] = lid
      }
      const lamp = braking ? this.brakeOn : this.lightsOn ? this.brakeOff : this.tailOff
      if (this.farMatrixChanged(fl, id, matrix)) {
        fl.setMatrixAt(id, matrix)
        if (this.farLightMatrixDirty) markDirty(this.farLightMatrixDirty, id)
      }
      if (this.farColorChanged(fl, id, lamp)) {
        fl.setColorAt(id, lamp)
        if (this.farLightColorDirty) markDirty(this.farLightColorDirty, id)
      }
      if (k >= this.farLightShown) fl.setVisibleAt(id, true)
    }
  }

  /** 遠方モデルの行列が今と違うか（内部テクスチャが読めなければ「違う」扱いで従来どおり書く） */
  private farMatrixChanged(mesh: THREE.BatchedMesh, id: number, matrix: THREE.Matrix4): boolean {
    const tex = farTexture(mesh, '_matricesTexture')
    if (!tex) return true
    const arr = tex.image.data as Float32Array
    const e = matrix.elements
    const o = id * 16
    return !(
      arr[o + 12] === Math.fround(e[12]) && arr[o + 13] === Math.fround(e[13]) && arr[o + 14] === Math.fround(e[14]) &&
      arr[o] === Math.fround(e[0]) && arr[o + 1] === Math.fround(e[1]) && arr[o + 2] === Math.fround(e[2]) && arr[o + 3] === Math.fround(e[3]) &&
      arr[o + 4] === Math.fround(e[4]) && arr[o + 5] === Math.fround(e[5]) && arr[o + 6] === Math.fround(e[6]) && arr[o + 7] === Math.fround(e[7]) &&
      arr[o + 8] === Math.fround(e[8]) && arr[o + 9] === Math.fround(e[9]) && arr[o + 10] === Math.fround(e[10]) && arr[o + 11] === Math.fround(e[11]) &&
      arr[o + 15] === Math.fround(e[15])
    )
  }

  private farColorChanged(mesh: THREE.BatchedMesh, id: number, color: THREE.Color): boolean {
    const tex = farTexture(mesh, '_colorsTexture')
    if (!tex) return true
    const arr = tex.image.data as Float32Array
    const o = id * 4
    return arr[o] !== Math.fround(color.r) || arr[o + 1] !== Math.fround(color.g) || arr[o + 2] !== Math.fround(color.b)
  }

  /**
   * 高画質のときだけガラスを透過にする。
   * MOB のナンバーはここに連動させない（アトラスのテクスチャは画質によらず
   * 生成済みで、描画も最大600枚の InstancedMesh 1回だけなので、低・中画質や
   * カスタム設定で車の細部を切っても近くの車には常に出す）
   */
  setHighDetail(on: boolean): void {
    setGlassTransparent(this.glassMat, on)
    setGlassTransparent(this.rearGlassMat, on)
    // G11: タイヤ溝・サイドウォール／アーチ暗さ（高画質・近距離のみ）。
    // uniform は全車共通なので自車・他プレイヤーにも同じゲートが効く。
    // 距離フェードはシェーダー側（45〜90m）で、毎フレーム計算は増えない
    setTyreArchDetailEnabled(on)
    this.heroDetailOn = on
  }

  /** 低画質ではホイールの描画とタイヤの回転を省略する */
  setWheelsEnabled(on: boolean): void {
    this.wheelsEnabled = on
    for (const m of this.meshes) m.wheels.mesh.material = m.rearWheels.mesh.material = on ? this.wheelMat : createSimpleWheelMaterial()
  }

  /** 夜はライトを明るく、昼は控えめに */
  setNight(night: number): void {
    this.night01 = night
    const level = 0.45 + 0.55 * night
    if (level !== this.nightLevel) {
      this.nightLevel = level
      this.lightsMat.color.setScalar(level)
      this.indMat?.color.setScalar(level)
    }
    // 昼間はヘッドライトとフォグランプを消して走る（テールランプはそのまま）
    // （日の出・日の入りで行き来しないよう、消すときは少し低い明るさまで待つ）
    this.lightsOn = night > (this.lightsOn ? 0.27 : 0.3)
    for (const m of this.meshes) {
      // 昼間でもパッシング中・トンネル内の車はヘッドライトを表示する（setNight は
      // traffic.update の後に毎フレーム呼ばれるので、ここで消すと
      // クラクション連動パッシングが昼間だけ見えなくなる）。
      // headCount は update で点いている車の分だけ数えてある
      m.heads.mesh.visible = mobHeadsVisible(this.lightsOn || m.headCount > 0, this.flashes.size, m.headCount)
      m.fog.mesh.visible = m.fogCount > 0
    }
  }

  /** 路面の濡れ具合（0〜1）。濡れた路面ではヘッドライトの光が路面に散らず、照射が弱く見える */
  setWet(wet: number): void {
    this.beams.setWet(wet)
  }

  /** 計測・テスト用: スロット・道筋・照射の数 */
  get motionStats(): MobMotion['counts'] & MobMotion['stats'] & { beams: number } {
    return { ...this.motion.counts, ...this.motion.stats, beams: this.beams.beamCount }
  }

  /** 描く時刻の遅れ（秒）。直近のデータ間隔から決める */
  private delay(): number {
    const n = this.snaps.length
    if (n < 2) return DELAY_MIN
    const interval = this.snaps[n - 1].t - this.snaps[n - 2].t
    return Math.min(DELAY_MAX, Math.max(DELAY_MIN, interval * 1.5))
  }

  /** シミュレーションの今の時刻（信号の色を合わせるため。MOB と同じく少し前の時刻） */
  simTime(now: number): number {
    const last = this.snaps[this.snaps.length - 1]
    if (!last) return now
    return last.snap.time + Math.min(this.renderClock() - last.t, 1)
  }

  /**
   * 描くシミュレーション時刻。実際の時刻の経過 × 進む速さで進め、
   * 「今のシミュレーション時刻の見込み − 遅れ」に少しずつ寄せる。後戻りはしない
   */
  private renderClock(): number {
    const newest = this.snaps[this.snaps.length - 1]
    if (!newest) return 0
    const wall = wallClock()
    if (Number.isNaN(this.renderT)) {
      this.renderT = newest.t - this.delay()
      this.lastWall = wall
      return this.renderT
    }
    const dw = Math.min(Math.max(wall - this.lastWall, 0), 0.25)
    this.lastWall = wall
    if (dw > 0) {
      const target = newest.t + Math.min(wall - newest.wall, 1) * this.rate - this.delay()
      // 最新のデータを追い越したら、先読みの上限へ向けて時計を滑らかに遅くする（急に止まらない）
      const lead = Math.max(0, this.renderT - newest.t) / MAX_LEAD
      let t = this.renderT + (dw * this.rate + (target - this.renderT) * Math.min(1, dw * 2)) * Math.max(0, 1 - lead * lead)
      // ためたデータより前まで遅れてしまった（タブを裏にしていた等）ら一気に追いつく
      if (t < this.snaps[0].t) t = Math.min(target, newest.t)
      // データが遅れているときは、先読みの上限で止めて次のデータを待つ
      t = Math.min(t, newest.t + MAX_LEAD)
      if (t > this.renderT) this.renderT = t
    }
    return this.renderT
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
      this.pushes.set(id, { ds: (old?.ds ?? 0) + ds, edge: snap.edge[i], s0: snap.s[i], t0: snap.tick * SIM_TICK, snap, until: now + 1.2 })
      return
    }
  }

  /**
   * 指定のエッジ・車線の、s0〜s1（エッジ始点からの距離。マイナスは手前のエッジ）にいる MOB のうち、s1 にいちばん近い車。
   * 自分の車の後ろで待っている車（クラクション）や、前に車がいるかを調べるのに使う。
   * 自転車は対象にしない（後ろで待っていても車のクラクションは鳴らさず、
   * 左端の自転車が前にいても駐車違反の免除理由にはしない）
   */
  findInLane(edge: Edge, lane: number, s0: number, s1: number): { id: number; x: number; y: number; z: number; v: number; type: number; s: number } | null {
    const snap = this.snap
    if (!snap) return null
    let best = -1
    let bestS = -Infinity
    const prev = s0 < 0 ? edge.prev : []
    for (let i = 0; i < snap.count; i++) {
      if (isBicycleType(snap.type[i])) continue
      if (Math.abs(snap.lanePos[i] - lane) > 0.6) continue
      let s: number
      if (snap.edge[i] === edge.id) s = snap.s[i]
      else if (prev.length && prev.includes(snap.edge[i])) s = snap.s[i] - (this.net.allEdgeById(snap.edge[i])?.length ?? 0)
      else continue
      if (s < s0 || s > s1 || s <= bestS) continue
      best = i
      bestS = s
    }
    if (best < 0) return null
    const e = this.net.allEdgeById(snap.edge[best])!
    const lat = RoadNetwork.laneOffset(e, Math.min(snap.lanePos[best], e.simLanes - 1))
    const smp = this.net.sample(e, snap.s[best], lat, this.sample)
    // K2: バンクした路面の高さ
    const y = smp.y + bankingFor(this.net).cantAt(e, snap.s[best]) * lat
    return { id: snap.id[best], x: smp.x, y, z: smp.z, v: snap.v[best], type: snap.type[best], s: bestS }
  }

  /** MOB にパッシングさせる（pattern はクラクションと同じ [点灯秒, 消灯秒, ...]。now は Game の時刻） */
  flash(id: number, pattern: number[], now: number): void {
    this.flashes.set(id, { start: now, pattern })
  }

  private isFlashing(id: number, now: number): boolean {
    const f = this.flashes.get(id)
    if (!f) return false
    const elapsed = now - f.start
    if (mobFlashDone(f.pattern, elapsed)) {
      this.flashes.delete(id)
      return false
    }
    return mobFlashLit(f.pattern, elapsed)
  }

  setSnapshot(snap: TrafficSnapshot, _now: number): void {
    const t = snap.tick * SIM_TICK
    const last = this.snaps[this.snaps.length - 1]
    if (last && snap.tick <= last.snap.tick) {
      // 順番が入れ替わって届いた古いデータは捨てる。大きく戻った（サーバーの再起動・オンライン/オフラインの切り替え）なら最初から
      if (last.snap.tick - snap.tick < 30) return
      for (const b of this.snaps) this.slotPool.push(b.slots)
      this.motion.clear()
      this.snaps.length = 0
      this.renderT = NaN
      this.rate = 1
    }
    const wall = wallClock()
    if (this.snaps.length >= SNAP_BUFFER) {
      const dropped = this.snaps.shift()
      if (dropped) this.slotPool.push(dropped.slots)
    }
    // スロット表は使い回す（5Hzで数千台分を作り直すとGCの元になる）
    let slots = this.slotPool.pop()
    if (!slots || slots.length < snap.count) slots = new Int32Array(Math.max(256, Math.ceil(snap.count * 1.25)))
    this.motion.ingest(snap, t, slots, this.snaps[0]?.t ?? t)
    this.snaps.push({ snap, t, wall, slots })
    this.snap = snap
    // シミュレーションの進む速さ（ためたデータの最初から最後まで、シミュレーション時刻 ÷ 実際の時刻）
    const first = this.snaps[0]
    if (this.snaps.length >= 3 && wall - first.wall > 0.15) {
      const r = Math.min(Math.max((t - first.t) / (wall - first.wall), 0.25), 1.5)
      this.rate += (r - this.rate) * 0.2
    }
  }

  update(now: number, px: number, py: number, pz: number, radius: number, front?: { x: number; z: number } | null): void {
    const dt = Math.min(Math.max(now - this.lastUpdate, 0), 0.1)
    this.lastUpdate = now
    if (this.optsCache.size > 20000) this.optsCache.clear()
    for (const m of this.meshes) {
      m.count = m.fogCount = m.wheelCount = m.rearWheelCount = m.headCount = m.drlCount = m.indLCount = m.indRCount = 0
      m.minX = m.minY = m.minZ = Infinity
      m.maxX = m.maxY = m.maxZ = -Infinity
    }
    this.obstacles.length = 0
    this.audioVehicles.length = 0
    this.farUsed = 0
    this.farLightUsed = 0
    this.indUsed = 0
    this.indMinX = this.indMinY = this.indMinZ = Infinity
    this.indMaxX = this.indMaxY = this.indMaxZ = -Infinity
    this.farMinX = this.farMinY = this.farMinZ = Infinity
    this.farMaxX = this.farMaxY = this.farMaxZ = -Infinity
    let plates = 0
    this.contactUsed = 0
    this.motion.beginFrame(dt)
    this.beams.begin()
    // 自分の車も、後ろの車のヘッドライトをさえぎる
    this.beams.block(px, pz, front?.x ?? 1, front?.z ?? 0, front ? 2.2 : 1.4, front ? 0.9 : 1.4)
    const newest = this.snaps[this.snaps.length - 1]
    if (!newest) {
      this.finish(0)
      this.beams.finish(px, py, pz, dt)
      return
    }
    // 描く時刻をはさむ2回分のデータ（a = 前、b = 後）を選ぶ。台数・灯火・車種は後ろ側のデータから取り、位置の補間は MobMotion が車ごとに行う
    const rt = this.renderClock()
    let b = newest
    if (rt < newest.t) {
      b = this.snaps[0]
      for (let k = this.snaps.length - 1; k > 0; k--) {
        if (this.snaps[k - 1].t <= rt) {
          b = this.snaps[k]
          break
        }
      }
    }
    const snap = b.snap
    // スナップショットのエッジ番号は全域ID。部分構築では allEdges の添字と
    // 一致しないため添字で引いてはいけない（無関係なエッジを引く・逆向きIDは
    // 常に undefined になる）。同じエッジの車が多いので1フレーム内キャッシュする
    const edgeCache = this.edgeCache
    edgeCache.clear()
    const edgeOf = (id: number): Edge | undefined => {
      let e = edgeCache.get(id)
      if (e === undefined && !edgeCache.has(id)) {
        e = this.net.allEdgeById(id)
        edgeCache.set(id, e)
      }
      return e
    }
    const r2 = radius * radius
    const wheel2 = WHEEL_DISTANCE * WHEEL_DISTANCE
    let used = 0
    // 早期除外の上限: 描画半径と他車エンジン音の500mの大きい方。
    // 補間で前後のエッジへはみ出す分（先読み0.3秒・押され分）として80m足す
    const cullLimit = Math.max(radius, AUDIO_RADIUS_M) + 80
    for (let i = 0; i < snap.count; i++) {
      const edge = edgeOf(snap.edge[i])
      if (!edge) continue
      // 遠くの車は位置計算（補間の表引き＋折れ線のサンプル）の前に外す。
      // MOBは既定で全域280,000台（見た目台数。実体は近傍だけ）いて、描くのは半径1.5km以内でも数百台だけなので、
      // 全台サンプルすると毎フレーム1ms以上をメインスレッドで使う
      // （GPUが遊んでいるのにカクつく原因の一つ）。エッジの外接円で判定するので、
      // 円が上限の外なら車がエッジ上のどこにいても上限の外にある
      {
        const cdx = edge.cx - px, cdz = edge.cz - pz
        const rr = cullLimit + edge.radius
        if (cdx * cdx + cdz * cdz > rr * rr) continue
      }
      const type = snap.type[i]
      const bicycle = isBicycleType(type)
      const slot = b.slots[i]
      const pushed: PushOffset | undefined = this.pushes.size ? this.pushes.get(snap.id[i]) : undefined
      let push = 0
      if (pushed) {
        push = pushed.ds
        if (snap !== pushed.snap) {
          // 新しい交通データ: サーバーが押した分が入っていれば、見た目のずれは要らない
          const expect = pushed.s0 + snap.v[i] * (b.t - pushed.t0)
          const moved = (snap.s[i] - expect) * Math.sign(pushed.ds)
          if (snap.edge[i] !== pushed.edge || moved > Math.abs(pushed.ds) * 0.5 || now > pushed.until) {
            this.pushes.delete(snap.id[i])
            if (slot >= 0) this.motion.absorb(slot, push)
            push = 0
          }
        }
      }
      if (slot < 0 || !this.specs[type]) continue
      if (!this.motion.update(slot, type, rt, px, pz, push)) continue
      const pose = this.motion.pose
      const v = pose.v
      const dx = pose.x - px, dz = pose.z - pz
      const d2 = dx * dx + dz * dz
      // 他車エンジン音の候補は描画半径とは別に500mまで集める（自転車は除く）。
      // 前方優先表示で後方の車を描かない場合や、描画容量を超えた車でも音は聞こえる
      if (d2 <= AUDIO_RADIUS_M * AUDIO_RADIUS_M && !bicycle) {
        let av = this.audioPool[this.audioVehicles.length]
        if (!av)
          this.audioPool.push(
            (av = { id: 0, model: 'sedan', x: 0, y: 0, z: 0, dx: 1, dz: 0, v: 0, braking: false }),
          )
        av.id = snap.id[i]
        av.model = VEHICLE_TYPES[snap.type[i]]?.name ?? 'sedan'
        av.x = pose.x
        av.y = pose.y
        av.z = pose.z
        av.dx = pose.dx
        av.dz = pose.dz
        av.v = v
        av.braking = snap.braking[i] === 1
        this.audioVehicles.push(av)
      }
      // 障害物は自動運転の前車検出にも使うので190mまで集める。描画の
      // カリング（前方優先・遠方LOD・容量）で落ちる車も入るよう、ここで集める。
      // 自転車は交差点内（交差点の床の範囲）にいる間だけ当たり判定を付け、
      // 交差点の外ではすり抜ける（左端を走る自転車に進路を塞がれないため。
      // 事故の記録と押す処理も障害物への衝突から起きるので、交差点外では起きず、
      // 交差点内では車の MOB と同じ扱いになる）
      if (d2 < OBSTACLE_RADIUS_M * OBSTACLE_RADIUS_M && Math.abs(pose.y - py) < 4) {
        const vt0 = VEHICLE_TYPES[snap.type[i]]
        const inJunction =
          !bicycle ||
          (d2 < 90 * 90 &&
            junctionsOf(this.net).containsJunction(pose.x, pose.z, vt0.length / 2))
        if (inJunction) {
          let o = this.obstaclePool[this.obstacles.length]
          if (!o) this.obstaclePool.push((o = { x: 0, y: 0, z: 0, dx: 1, dz: 0, len: 4, width: 1.8, id: 0, type: 0, v: 0 }))
          o.x = pose.x; o.y = pose.y; o.z = pose.z
          o.dx = pose.dx; o.dz = pose.dz
          o.len = vt0.length; o.width = vt0.width
          o.id = snap.id[i]; o.type = snap.type[i]; o.v = v
          this.obstacles.push(o)
        }
      }
      if (d2 > r2) continue
      // 前方優先（低画質）: 後方・側方の遠い車は描かない。近く（90m）は全方向で、
      // 障害物（自動運転・当たり判定）は上の収集で190mまで入っている
      if (front && d2 > 90 * 90) {
        // 後方判定（内積 / 距離 <= -0.5）を平方根なしで: 内積が負で、内積^2 >= 距離^2 / 4
        const dot = dx * front.x + dz * front.z
        if (dot < 0 && dot * dot >= d2 * 0.25) continue
      }

      const tm = this.meshes[type]
      if (!tm) continue
      const id = snap.id[i]
      const vt = VEHICLE_TYPES[type]
      if (slot >= this.spin.length) this.growSlots(slot + 1)
      const flashing = this.flashes.size > 0 && this.isFlashing(id, now)
      // 夜とトンネルの中ではライトを点ける
      const lit = this.lightsOn || pose.edge?.tunnel === true
      const braking = this.brakeLamp(slot, snap.braking[i] === 1, snap.indicator[i], v, bicycle, dt)
      const ind = this.indicatorOf(slot, snap.indicator[i], pose)
      // この車が後ろの車の光をさえぎる・自分の光で路面を照らす
      if (pose.detail && d2 < BEAM_RANGE * BEAM_RANGE) {
        if (!bicycle) this.beams.block(pose.x, pose.z, pose.dx, pose.dz, vt.length / 2, vt.width / 2)
        const path = this.motion.pathOf(slot)
        if (path) {
          this.beams.add(slot, id, dt, lit || flashing, Math.sqrt(d2), pose, path, this.motion.frontS(slot, type), this.specs[type],
            this.optionsOf(id, vt.name).head, bicycle ? 0.3 : flashing ? 1.6 : 1)
        }
      }
      const yaw = Math.atan2(-pose.dz, pose.dx)
      this.e.set(pose.lean + pose.bank, yaw, Math.atan(pose.grade), 'YXZ') // K2: バンクはタイヤごと
      this.q.setFromEuler(this.e)
      this.p.set(pose.x, pose.y + 0.03, pose.z)
      this.m.compose(this.p, this.q, this.one)
      // 詳細モデルと簡略モデルの切り替え（境目で行き来しないようヒステリシスを付ける）
      const far = nextFarState(this.farState[slot] === 1, d2)
      this.farState[slot] = far ? 1 : 0
      // 接地影（詳細・簡略のどちらでも。車と同じ姿勢行列に楕円の大きさを掛ける）
      if (this.contactUsed < CONTACT_CAPACITY && ((far && this.farBody && !flashing) || tm.count < tm.capacity)) {
        const alpha = contactShadowAlpha(Math.sqrt(d2), this.night01, pose.edge?.tunnel === true, bicycle)
        if (alpha > 0) {
          const sc = contactShadowScale(vt.length, vt.width)
          this.tm2.makeScale(sc.x, 1, sc.z)
          this.tm2.setPosition(0, 0.02, 0)
          this.cm.multiplyMatrices(this.m, this.tm2)
          writeMatrix(this.contact, this.contactUsed, this.cm)
          writeScalar(this.contactAlpha, this.contactUsed, alpha)
          this.contactUsed++
        }
      }
      // 遠くの車は簡略モデルでまとめて描く（パッシング中の車は光を見せるため詳細のまま）
      if (this.farBody && far && !flashing) {
        const farPaint = vt.name === 'truck' ? TRUCK_PAINT[id % TRUCK_PAINT.length] : paintForType(id, vt.name)
        this.putFar(type, this.m, farPaint, braking)
        // 右左折・車線変更の合図は簡略モデルの車でも見えるようにする
        if (ind !== 0 && d2 < INDICATOR_DISTANCE * INDICATOR_DISTANCE) this.putIndicators(tm, ind, id, now, this.m, pose)
        if (used < this.positions.length / 2) {
          this.positions[used * 2] = pose.x
          this.positions[used * 2 + 1] = pose.z
        }
        used++
        continue
      }
      if (tm.count >= tm.capacity) continue
      const opts = this.optionsOf(id, vt.name)
      // 車体側の行列（車高の分だけ車の上向きにずらし、荷重移動の分だけ傾ける。タイヤは地面に残る）
      if (pose.roll !== 0 || pose.pitch !== 0) {
        this.e.set(pose.lean + pose.bank + pose.roll, yaw, Math.atan(pose.grade) + pose.pitch, 'YXZ') // K2
        this.q.setFromEuler(this.e)
      }
      this.up.set(0, 1, 0).applyQuaternion(this.q)
      this.bp.copy(this.p).addScaledVector(this.up, opts.rideHeightMm / 1000)
      this.bm.compose(this.bp, this.q, this.one)
      const k = tm.count++
      this.include(tm, pose)
      writeMatrix(tm.body, k, this.bm)
      writeMatrix(tm.glass, k, this.bm)
      writeMatrix(tm.lights, k, this.bm)
      // タクシーは確実に黒色ボディで出現する
      const paint = vt.name === 'truck' ? TRUCK_PAINT[snap.id[i] % TRUCK_PAINT.length] : paintForType(snap.id[i], vt.name)
      writeColor(tm.body, k, paint)
      writeColor(tm.lights, k, braking ? this.brakeOn : lit ? this.brakeOff : this.tailOff)
      // ブレーキキャリパー（灰色か黒。鉄チンホイールの車は付けない＝赤をマイナスにして描かない）
      const cal = opts.caliper === MOB_CALIPER_BLACK ? this.caliperBlack : this.caliperGray
      if (bicycle || opts.wheelMaterial === 'steel') writeVec3(tm.caliper, k, -1, 0, 0)
      else writeVec3(tm.caliper, k, cal.r, cal.g, cal.b)
      // ペダリング（P11）: 近くの動いている自転車だけ位相を進める。
      // 傾き・舵角は行列側のままで、脚の動きはその上に重なる
      if (bicycle) {
        const amp = pedalAmplitude(v, Math.sqrt(d2))
        if (amp > 0) {
          this.pedalPhase[slot] = advancePedalPhase(
            this.pedalPhase[slot], v, dt, vt.name === 'sport-bicycle')
        }
        writeVec2(tm.pedal, k, this.pedalPhase[slot], amp)
      } else {
        writeVec2(tm.pedal, k, 0, 0)
      }
      // ホイールは近い車だけ詰める（遠くではタイヤは数ピクセル以下で、
      // ホイールアーチの暗さで十分に見える）
      if (d2 < wheel2) {
        // タイヤを転がす（1輪ずつ、車の行列 × 中心位置 × 回転）
        // 回転は進んだ距離から求める（止まれば止まり、押し戻されれば逆に回る）
        if (this.wheelsEnabled) {
          const angle = (this.spin[slot] - pose.moved / tm.geo.wheelRadius) % (Math.PI * 2)
          this.spin[slot] = angle
          this.rm.makeRotationZ(angle)
        } else {
          this.rm.identity()
        }
        const spec = this.specs[type]
        // ホイールは素材・色で明るさだけ変える（MOB は共通テクスチャ）
        const wheelTint =
          opts.wheelMaterial === 'steel' ? this.wheelSteel : opts.wheelColor === 'black' ? this.wheelBlack : this.white
        const frontX = tm.frontWheelX
        for (const c of tm.geo.wheelCenters) {
          // 後輪は rearWheels（リアドラムの車種は奥の面がドラム）
          const rear = c.x < frontX - 0.1
          const part = rear ? tm.rearWheels : tm.wheels
          const idx = rear ? tm.rearWheelCount++ : tm.wheelCount++
          // 前輪は舵角の分だけ向ける（内輪の方が大きく切れる。右 = 上から見て時計回り = マイナス）
          if (!rear && pose.steer !== 0) {
            this.tm2.makeRotationY(-ackermann(pose.steer, spec.wheelbase, spec.track, Math.sign(c.z)))
            this.tm2.setPosition(c.x, wheelCenterY(tm.geo), c.z)
          } else this.tm2.makeTranslation(c.x, wheelCenterY(tm.geo), c.z)
          this.wm.multiplyMatrices(this.m, this.tm2).multiply(this.rm)
          writeMatrix(part, idx, this.wm)
          writeColor(part, idx, wheelTint)
        }
      }
      writeMatrix(tm.rearGlass, k, this.bm)
      writeColor(tm.rearGlass, k, opts.smoke ? SMOKE_TINT : this.white)
      // ヘッドライトは夜・トンネルの中だけ表示。パッシング中は昼でも表示して強く光らせる
      if (lit || flashing) {
        const h = tm.headCount++
        writeMatrix(tm.heads, h, this.bm)
        writeColor(
          tm.heads,
          h,
          flashing ? this.flashColor.copy(HEAD_COLORS[opts.head]).multiplyScalar(2.4) : HEAD_COLORS[opts.head],
        )
      }
      // DRL（K14）: 高画質・90m以内の近距離 MOB だけ。昼も点き、
      // ヘッドライト点灯時（夜・トンネル）は減光する
      if (this.heroDetailOn && d2 < DRL_NEAR_M * DRL_NEAR_M) {
        const di = tm.drlCount++
        writeMatrix(tm.drl, di, this.bm)
        writeColor(tm.drl, di,
          this.flashColor.copy(HEAD_COLORS[opts.head])
            .multiplyScalar(drlIntensity(this.night01, lit || flashing)))
      }
      // ウィンカー・ハザード（点滅。車ごとに位相をずらす）
      if (ind !== 0) this.putIndicators(tm, ind, id, now, this.bm, pose)
      if (lit && opts.fog !== 'off') {
        const f = tm.fogCount++
        writeMatrix(tm.fog, f, this.bm)
        writeColor(tm.fog, f, FOG_COLORS[opts.fog])
      }
      if (used < this.positions.length / 2) {
        this.positions[used * 2] = pose.x
        this.positions[used * 2 + 1] = pose.z
      }
      used++

      // 近くの車にだけナンバーを付ける（前後2枚。自転車には付けない。画質によらず出す）
      const plateOn = !bicycle && nextPlateState(this.plateState[slot] === 1, d2)
      this.plateState[slot] = plateOn ? 1 : 0
      if (plateOn && plates + 2 <= PLATE_CAPACITY) {
        const idx = plateIndexFor(snap.id[i], vt.name)
        this.pm.multiplyMatrices(this.bm, tm.rearPlate)
        writeMatrix(this.plates, plates, this.pm)
        writeScalar(this.plateIndex, plates, idx)
        plates++
        if (tm.frontPlate) {
          this.pm.multiplyMatrices(this.bm, tm.frontPlate)
          writeMatrix(this.plates, plates, this.pm)
          writeScalar(this.plateIndex, plates, idx)
          plates++
        }
      }

    }
    this.visibleCount = used
    this.finish(plates)
    this.beams.finish(px, py, pz, dt)
  }

  /** 装備（車の番号から決まるので覚えておく。毎フレーム車ごとにオブジェクトを作らない） */
  private optionsOf(id: number, name: string): ReturnType<typeof mobCarOptions> {
    let opts = this.optsCache.get(id)
    if (!opts) this.optsCache.set(id, (opts = mobCarOptions(id, name)))
    return opts
  }

  private growSlots(n: number): void {
    const size = Math.max(256, n, this.spin.length * 2)
    const spin = new Float32Array(size), hold = new Float32Array(size)
    const pedal = new Float32Array(size)
    const far = new Uint8Array(size), ind = new Uint8Array(size), plate = new Uint8Array(size)
    spin.set(this.spin); hold.set(this.brakeHold); far.set(this.farState); ind.set(this.lastIndicator); plate.set(this.plateState); pedal.set(this.pedalPhase)
    this.spin = spin; this.brakeHold = hold; this.farState = far; this.lastIndicator = ind; this.plateState = plate; this.pedalPhase = pedal
  }

  /**
   * ブレーキランプ。サーバーの減速の合図に、停車中（ハザードを出して動けない車を除く）を足す。
   * 踏み替えの細かい揺れでちらつかないよう、消すのは 0.25 秒待つ
   */
  private brakeLamp(slot: number, braking: boolean, indicator: number, v: number, bicycle: boolean, dt: number): boolean {
    const on = braking || (!bicycle && v < 0.3 && indicator !== 3)
    this.brakeHold[slot] = on ? 0.25 : Math.max(0, this.brakeHold[slot] - dt)
    return this.brakeHold[slot] > 0
  }

  /**
   * ウィンカー。サーバーの合図をそのまま使い、見た目の動きがまだ続いている間だけ消灯を延ばす
   * （車線変更はサーバーでは約1.25秒で終わるが、描く動きは3〜5秒かける。右左折は前輪が戻るまで）
   */
  private indicatorOf(slot: number, server: number, pose: MobPose): number {
    let ind = server
    if (ind === 0) {
      const last = this.lastIndicator[slot]
      if (pose.laneChange !== 0) ind = pose.laneChange
      else if ((last === 1 && pose.steer < -0.1) || (last === 2 && pose.steer > 0.1)) ind = last
    }
    this.lastIndicator[slot] = ind
    return ind
  }

  private putIndicators(tm: TypeMeshes, ind: number, id: number, now: number, matrix: THREE.Matrix4, pose: MobPose): void {
    if (!indicatorLit(now, (id % 10) * 0.07)) return
    if (this.indBatch) {
      for (const side of [0, 1] as const) {
        if (side === 0 ? ind === 2 : ind === 1) continue
        const gid = this.indGeo[tm.type * 2 + side]
        if (gid < 0 || this.indUsed >= INDICATOR_CAPACITY) continue
        const k = this.indUsed++
        let iid = this.indIds[k]
        if (iid === undefined) {
          iid = this.indBatch.addInstance(gid)
          this.indIds[k] = iid
          this.indIdGeo[k] = gid
        } else if (this.indIdGeo[k] !== gid) {
          this.indBatch.setGeometryIdAt(iid, gid)
          this.indIdGeo[k] = gid
        }
        if (this.farMatrixChanged(this.indBatch, iid, matrix)) {
          this.indBatch.setMatrixAt(iid, matrix)
          if (this.indMatrixDirty) markDirty(this.indMatrixDirty, iid)
        }
        if (k >= this.indShown) this.indBatch.setVisibleAt(iid, true)
        if (side === 0) tm.indLCount++; else tm.indRCount++
      }
      if (pose.x < this.indMinX) this.indMinX = pose.x
      if (pose.x > this.indMaxX) this.indMaxX = pose.x
      if (pose.y < this.indMinY) this.indMinY = pose.y
      if (pose.y > this.indMaxY) this.indMaxY = pose.y
      if (pose.z < this.indMinZ) this.indMinZ = pose.z
      if (pose.z > this.indMaxZ) this.indMaxZ = pose.z
    } else {
      if (ind !== 2 && tm.indLCount < tm.capacity) writeMatrix(tm.indicatorsL, tm.indLCount++, matrix)
      if (ind !== 1 && tm.indRCount < tm.capacity) writeMatrix(tm.indicatorsR, tm.indRCount++, matrix)
    }
    this.include(tm, pose)
  }

  /** 車種ごとの表示範囲（視錐台で切るため）に入れる */
  private include(tm: TypeMeshes, pose: MobPose): void {
    if (pose.x < tm.minX) tm.minX = pose.x
    if (pose.x > tm.maxX) tm.maxX = pose.x
    if (pose.y < tm.minY) tm.minY = pose.y
    if (pose.y > tm.maxY) tm.maxY = pose.y
    if (pose.z < tm.minZ) tm.minZ = pose.z
    if (pose.z > tm.maxZ) tm.maxZ = pose.z
  }

  private finish(plates: number): void {
    if (this.farBody && this.farLights) {
      for (let k = this.farUsed; k < this.farShown; k++) this.farBody.setVisibleAt(this.farBodyIds[k], false)
      for (let k = this.farLightUsed; k < this.farLightShown; k++) this.farLights.setVisibleAt(this.farLightIds[k], false)
      this.farShown = this.farUsed
      this.farLightShown = this.farLightUsed
      this.farBody.visible = this.farUsed > 0
      this.farLights.visible = this.farLightUsed > 0
      // 表示範囲の boundingSphere（車の長さ・高さの分だけ広げる。灯火は車体の部分集合なので同じ範囲でよい）
      if (this.farUsed > 0 || this.farLightUsed > 0) {
        const cx = (this.farMinX + this.farMaxX) / 2
        const cy = (this.farMinY + this.farMaxY) / 2 + 1
        const cz = (this.farMinZ + this.farMaxZ) / 2
        const radius = Math.hypot(this.farMaxX - this.farMinX, this.farMaxY - this.farMinY, this.farMaxZ - this.farMinZ) / 2 + 8
        for (const bm of [this.farBody, this.farLights]) {
          bm.boundingSphere?.center.set(cx, cy, cz)
          if (bm.boundingSphere) bm.boundingSphere.radius = radius
        }
      }
      // 変わったインスタンスの区間だけ行列・色テクスチャを部分転送する
      if (this.farBodyMatrixDirty && this.farBodyColorDirty) flushFar(this.farBody, this.farBodyMatrixDirty, this.farBodyColorDirty)
      if (this.farLightMatrixDirty && this.farLightColorDirty) flushFar(this.farLights, this.farLightMatrixDirty, this.farLightColorDirty)
    }
    for (const m of this.meshes) {
      m.body.mesh.count = m.glass.mesh.count = m.lights.mesh.count = m.rearGlass.mesh.count = m.count
      m.heads.mesh.count = m.headCount
      m.drl.mesh.count = m.drlCount
      m.indicatorsL.mesh.count = m.indLCount
      m.indicatorsR.mesh.count = m.indRCount
      m.wheels.mesh.count = m.wheelCount
      m.rearWheels.mesh.count = m.rearWheelCount
      m.fog.mesh.count = m.fogCount
      // 台数0の部品は描画命令ごと省く。ヘッドライト・フォグは昼も消す
      m.body.mesh.visible = m.glass.mesh.visible = m.lights.mesh.visible = m.rearGlass.mesh.visible = m.count > 0
      m.indicatorsL.mesh.visible = m.indLCount > 0
      m.indicatorsR.mesh.visible = m.indRCount > 0
      m.wheels.mesh.visible = m.wheelCount > 0
      m.rearWheels.mesh.visible = m.rearWheelCount > 0
      m.heads.mesh.visible = mobHeadsVisible(this.lightsOn || m.headCount > 0, this.flashes.size, m.headCount)
      m.fog.mesh.visible = m.fogCount > 0
      m.drl.mesh.visible = m.drlCount > 0
      // 表示範囲の boundingSphere（車の長さ・高さの分だけ広げる）
      if (m.count + m.indLCount + m.indRCount > 0) {
        const cx = (m.minX + m.maxX) / 2
        const cy = (m.minY + m.maxY) / 2 + 1
        const cz = (m.minZ + m.maxZ) / 2
        const radius = Math.hypot(m.maxX - m.minX, m.maxY - m.minY, m.maxZ - m.minZ) / 2 + 8
        for (const part of m.parts) {
          part.mesh.boundingSphere?.center.set(cx, cy, cz)
          if (part.mesh.boundingSphere) part.mesh.boundingSphere.radius = radius
        }
      }
      // バッファは車種ごとの容量分確保してある。変わったインスタンスの区間だけ
      // 部分転送する（止まっている車列ではほぼ0、動いている車は従来どおり）
      flushUpload(m.caliper)
      flushUpload(m.pedal)
      for (const part of m.parts) {
        flushUpload(part.matrix)
        if (part.color) flushUpload(part.color)
      }
    }
    if (this.indBatch) {
      for (let k = this.indUsed; k < this.indShown; k++) this.indBatch.setVisibleAt(this.indIds[k], false)
      this.indShown = this.indUsed
      this.indBatch.visible = this.indUsed > 0
      if (this.indUsed > 0 && this.indBatch.boundingSphere) {
        this.indBatch.boundingSphere.center.set(
          (this.indMinX + this.indMaxX) / 2, (this.indMinY + this.indMaxY) / 2 + 1, (this.indMinZ + this.indMaxZ) / 2)
        this.indBatch.boundingSphere.radius =
          Math.hypot(this.indMaxX - this.indMinX, this.indMaxY - this.indMinY, this.indMaxZ - this.indMinZ) / 2 + 8
      }
      if (this.indMatrixDirty) flushFar(this.indBatch, this.indMatrixDirty, this.indMatrixDirty)
    }
    this.plates.mesh.count = plates
    this.plates.mesh.visible = plates > 0
    flushUpload(this.plates.matrix)
    flushUpload(this.plateIndex)
    this.contact.mesh.count = this.contactUsed
    this.contact.mesh.visible = this.contactUsed > 0
    flushUpload(this.contact.matrix)
    flushUpload(this.contactAlpha)
  }
}
