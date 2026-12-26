/**
 * プレイヤーの車。汎用の物理エンジンは使わず、車の運動だけを計算する専用のモデルで動かす。
 *
 * - 動きの本体は vehicleDynamics.ts（荷重移動・スリップ角・摩擦円・ABS/TCS/横滑り防止、二輪はバンク）、
 *   駆動力は powertrain.ts（トルク曲線・ギア・変速・ターボ）、車体の姿勢は suspension.ts。
 *   車種ごとの諸元は dynamicsSpec.ts。最高速・加速・グリップの基準は CarFactory.ts の PLAYER_CARS のまま
 * - このファイルは、操作の解釈（前進・後退の切り替え）、道路・壁・ほかの車との接触、見た目への反映を受け持つ
 * - ハンドルは速度が上がるほど切れ角を小さく（input/steering.ts。自動運転のときだけ autopilot.ts と同じ式）
 * - 物理は 1/120 秒固定で進み、描画はその途中の位置を補う（interpolate。docs/driving-simulation.md）
 * - 路面の高さは RoadIndex から取る。高架・トンネルで道路の外に出ようとすると壁に当たる
 * - 壁（ガードレール）との当たり判定は、車体の四隅と側面の中央で見る（車体がはみ出さない）。
 *   壁の位置は RoadLayout と同じなので、見えている壁は必ず通れず、壁のない所は通れる。
 *   ただし交差点の床（白線のない舗装の範囲）の中では壁判定を付けない。道路の帯は
 *   交差点の口で切って描くため、床の中に残る壁（橋の欄干の延長など）は見えず、
 *   何もないのにぶつかる「見えない壁」になるため。交差点の外は従来どおり
 */
import * as THREE from 'three'
import { isTwoWheelModel, VEHICLE_TYPES, type CarModel, type CarOptions, type Edge, type Plate } from '@shutoko/shared'
import type { RoadHit, RoadIndex } from '../world/RoadIndex.ts'
import type { RoadLayout } from '../world/RoadLayout.ts'
import type { BuildingCollider } from '../world/BuildingCollider.ts'
import {
  PLAYER_CARS,
  WHEELBASE,
  buildCarModel,
  createBodyMaterial,
  setCaliperColor,
  createGlassMaterial,
  indicatorLit,
  createLightsMaterial,
  createWheelMaterial,
  createSimpleWheelMaterial,
  createWheelMeshes,
  FOG_COLORS,
  HEAD_COLORS,
  setGlassSmoke,
  setGlassTransparent,
  type CarGeometry,
} from './CarFactory.ts'
import { createPlateMesh, plateTexture } from './plateTexture.ts'
import { drlIntensity } from './vehicleDetailPolicy.ts'
import { setCarVisualEnvironment, updateCarVisualsPlayer } from './carVisuals/carVisuals.ts'
import { HEADLIGHT_BASE_INTENSITY, HEADLIGHT_FLASH_INTENSITY, headlightGroundScale, HIGH_BEAM, LOW_BEAM } from '../glare.ts'
import type { InputState } from '../input/Input.ts'
import type { HapticState } from '../input/haptics.ts'
import { autopilotSteerLimit, SteeringFilter, steerLimit } from '../input/steering.ts'
import { DYNAMICS, type DynamicsSpec } from './dynamicsSpec.ts'
import { BikeDynamics, VehicleDynamics, wetGrip, type DrivingAssists, type DynamicsInput } from './vehicleDynamics.ts'
import { ENGINES } from './engine.ts'
import { Powertrain } from './powertrain.ts'
import { Suspension } from './suspension.ts'

export interface Obstacle {
  x: number
  y: number
  z: number
  /** 向き（進行方向の単位ベクトル） */
  dx: number
  dz: number
  len: number
  width: number
  /** MOB の車の番号・車種（VEHICLE_TYPES の番号）・速度（m/s、進む向き） */
  id: number
  type: number
  v: number
}

/** MOB にぶつかったときの記録（Game が MOB を押す命令と、交通事故の記録に使う） */
export interface Impact {
  id: number
  type: number
  /** MOB の進む向きの速度の変化（m/s）と位置の変化（m） */
  dv: number
  ds: number
  /** ぶつかった瞬間の近づく速さ（m/s。押しているだけなら 0） */
  speed: number
  /** rear = 相手の後ろに追突、front = 相手の前（後退・正面）、side = 横 */
  where: 'rear' | 'front' | 'side'
}

/** MOB の重さ（kg）。ぶつかったとき、重い方ほど動かない（自分の車は dynamicsSpec.ts の mass） */
export const MOB_MASS: Record<string, number> = {
  sedan: 1450, 'sport-sedan': 1650, 'classic-sedan': 1450, matsuroku: 1550, 'compact-sport': 1020, 'eco-car': 1380, 'compact-car': 1080, kei: 850, minivan: 1800, 'luxury-minivan': 2100, 'one-box': 1950, truck: 9000, bus: 12000, bike: 240, 'kei-wagon': 950, 'kei-tall': 950, 'kei-truck': 800, 'kei-van': 950, 'kei-offroad': 1040, 'kei-special': 880, 'kei-basic': 820, taxi: 1500, moped: 85, mamachari: 90, 'sport-bicycle': 80,
}
/** はね返りの強さ（0 = くっつく、1 = 完全にはね返る） */
const RESTITUTION = 0.15

const GRAVITY = 9.8
const EMPTY: number[] = []
/** 後退の最高速（m/s。約50km/h）と加速の強さ（m/s²） */
const REVERSE_MAX = 14
const REVERSE_ACCEL = 3.8
/** 壁・車にこすったときの摩擦（ぶつかる向きの勢いに対する割合） */
const SCRAPE = 0.28
/** 壁との判定点（車体の長さの半分・幅の半分に対する割合）。前左・前右・中左・中右・後左・後右 */
const HULL: readonly (readonly [number, number])[] = [[1, -1], [1, 1], [0, -1], [0, 1], [-1, -1], [-1, 1]]
/** 建物・段差の高さの差をならす速さ（1/秒） */
const STEP_EASE = 13

/**
 * 車高の調整を足まわりに反映する。下げるほど重心が低く、ばねが硬く、傾きが小さくなる（±50mm の範囲）。
 * 調整していなければ元の諸元をそのまま使う
 */
export function tunedSpec(spec: DynamicsSpec, rideHeightMm: number): DynamicsSpec {
  if (!rideHeightMm) return spec
  const h = rideHeightMm / 1000
  const soft = 1 + h * 3
  return { ...spec, cgHeight: spec.cgHeight + h, rideHz: spec.rideHz / Math.sqrt(soft), pitchPerG: spec.pitchPerG * soft, rollPerG: spec.rollPerG * soft }
}

export class PlayerCar {
  readonly object = new THREE.Group()
  readonly position = new THREE.Vector3()
  /** 向き。前方 = (cos h, 0, -sin h) */
  heading = 0
  vx = 0
  vz = 0
  vy = 0
  steer = 0
  /** 前向きの速度（m/s） */
  speed = 0
  /** 今いる道路 */
  edge: Edge | null = null
  /** 今いる道路の上での位置（MOB に避けてもらうためにサーバーへ送る） */
  hit: RoadHit | null = null
  braking = false
  /**
   * 前進中にブレーキを踏んで止まった状態。ブレーキを押し続けても後退せず、
   * 一度離してから踏み直すと後退できる（実車のブレーキ→リバースの操作感）
   */
  private reverseLock = false
  /**
   * 後退中にアクセルを踏んで止まった状態。アクセルを押し続けても前進せず、
   * 一度離してから踏み直すと前進できる（reverseLock の逆向き。
   * 自動運転（noReverse）のアクセルはドライブ扱いなので対象外）
   */
  private driveLock = false
  crashed = 0
  /** この物理の刻みで MOB にぶつかった記録（Game が読んで空にする） */
  readonly impacts: Impact[] = []
  /** 建物の当たり判定（読み込み前は null） */
  buildings: BuildingCollider | null = null
  /** 道路の外の地面の高さ（地形の標高）。Game が設定する */
  groundHeight: ((x: number, z: number) => number) | null = null
  private bodyMat: THREE.MeshPhysicalMaterial
  private lightsMat: THREE.MeshBasicMaterial
  /** 車体側（ボディ・ガラス・ライト・ナンバー）のまとまり。車高調整はここを上下させる（タイヤは地面に残す） */
  private bodyGroup = new THREE.Group()
  private body: THREE.Mesh
  private wheels: THREE.Mesh[] = []
  private wheelAngle = 0
  private wheelsEnabled = true
  private glass: THREE.Mesh
  private lights: THREE.Mesh
  /** バックランプ（バック中だけ表示） */
  private reverseLamp: THREE.Mesh
  private plates: THREE.Mesh[] = []
  private plate: Plate
  model: CarModel
  private pitch = 0
  private roll = 0
  /**
   * 路面の濡れ（0〜1）。Game が毎フレーム setRoadWeather で入れる。入れなければ乾いた路面として動く。
   * タイヤに効くのは、これを約1.5秒かけてならした値（トンネルの出入口でグリップが急に変わらないように）
   */
  wetness = 0
  private tireWet = 0
  /** 風の速さ（m/s。世界座標の吹いていく向き。建物・トンネルで弱まった後の値） */
  private windX = 0
  private windZ = 0
  /** 横から押される力の、いつもの分（運転者が無意識に当て舵で打ち消している分） */
  private windTrim = 0
  /** 運転の補助（既定はすべて入）。切るとロック・空転・スピンが起きる */
  get assists(): DrivingAssists {
    return this.dynamics.assists
  }
  /** 駆動系（段・回転数・ターボ）。メーター・エンジン音をこれに合わせると物理と完全にそろう */
  get powertrain(): Powertrain {
    return this.engine
  }
  /** タイヤの滑り具合（0〜。1 を越えると滑っている）。スキール音・タイヤ痕・振動用 */
  slip = 0
  /** ABS・TCS・横滑り防止が働いているか（表示・振動用） */
  get absActive(): boolean {
    return !this.geo.leans && this.dynamics.absActive
  }
  get tcsActive(): boolean {
    return !this.geo.leans && this.dynamics.tcsActive
  }
  get escActive(): boolean {
    return !this.geo.leans && this.dynamics.escActive
  }
  private dynSpec!: DynamicsSpec
  /** 毎刻み作り直さないための入れ物 */
  private readonly dynInput: DynamicsInput = { steer: 0, drive: 0, brake: 0, handbrake: false, resist: 0, wet: 0, side: 0 }
  /** 描画のために位置を補っている間、物理の本当の位置を覚えておく */
  private readonly simPos = new THREE.Vector3()
  private simHeading = 0
  private readonly lastPos = new THREE.Vector3()
  private lastHeading = 0
  private shown = false
  private dynamics!: VehicleDynamics
  private bikeDynamics!: BikeDynamics
  private engine!: Powertrain
  private suspension = new Suspension()
  private steering = new SteeringFilter()
  /** ブレーキの効き（m/s²。踏んだ量に油圧とパッドの分だけ遅れて付いてくる） */
  private brakeForce = 0
  /** 段差を越えたときに見た目だけ遅れてついていく高さ（m） */
  private stepOffset = 0
  /** 後退の加速・壁との接触の後など、タイヤ以外の理由で決まる向きの変わる速さ（rad/s） */
  private spin = 0
  private lastRoadDir: [number, number] = [1, 0]
  private lastLateral = 0
  /** 移動前の中心位置と、そのときいた道路（中央バリアの越え判定用） */
  private prevX = 0
  private prevZ = 0
  private prevEdge: Edge | null = null
  private headlight: THREE.SpotLight
  private glassMat: THREE.MeshStandardMaterial
  /** 後ろのガラス（スモーク用に別のマテリアル） */
  private rearGlass: THREE.Mesh
  private rearGlassMat: THREE.MeshStandardMaterial
  /** ヘッドライト・フォグランプ（色を変えられる） */
  private heads: THREE.Mesh
  private headsMat: THREE.MeshBasicMaterial
  /** DRL（K14。昼も点き、ヘッドライト点灯時は減光する） */
  private drl: THREE.Mesh
  private drlMat: THREE.MeshBasicMaterial
  private fog: THREE.Mesh
  private fogMat: THREE.MeshBasicMaterial
  /** ウィンカー・ハザード（左・右。前後とドアミラー） */
  private indicatorsL: THREE.Mesh
  private indicatorsR: THREE.Mesh
  private opts: CarOptions
  private geo: CarGeometry

  constructor(
    private index: RoadIndex,
    private layout: RoadLayout,
    model: CarModel,
    color: string,
    plate: Plate,
    opts: CarOptions,
  ) {
    this.model = model
    this.opts = opts
    this.plate = plate
    this.geo = buildCarModel(model)
    this.setupDynamics()
    // 自車専用シェーダー（街灯ストリーク・周囲車両ライト・水滴・解析環境反射）
    this.glassMat = createGlassMaterial(false, false, { player: true })
    this.bodyMat = createBodyMaterial(false, { player: true })
    this.bodyMat.color.set(color)
    setCaliperColor(this.bodyMat, opts.caliper, opts.wheelMaterial)
    this.lightsMat = createLightsMaterial()
    this.body = new THREE.Mesh(this.geo.body, this.bodyMat)
    this.wheels = createWheelMeshes(this.geo, createWheelMaterial(opts))
    this.body.castShadow = true
    this.body.receiveShadow = true
    this.glass = new THREE.Mesh(this.geo.glass, this.glassMat)
    this.glass.renderOrder = 2
    this.lights = new THREE.Mesh(this.geo.lights, this.lightsMat)
    this.reverseLamp = new THREE.Mesh(this.geo.reverse, createLightsMaterial())
    this.reverseLamp.visible = false
    this.rearGlassMat = createGlassMaterial(false, false, { player: true })
    this.rearGlass = new THREE.Mesh(this.geo.rearGlass, this.rearGlassMat)
    this.rearGlass.renderOrder = 2
    this.headsMat = createLightsMaterial()
    this.heads = new THREE.Mesh(this.geo.heads, this.headsMat)
    this.drlMat = createLightsMaterial()
    this.drl = new THREE.Mesh(this.geo.drl, this.drlMat)
    this.fogMat = createLightsMaterial()
    this.fog = new THREE.Mesh(this.geo.fog, this.fogMat)
    const indMat = createLightsMaterial()
    this.indicatorsL = new THREE.Mesh(this.geo.indicatorsL, indMat)
    this.indicatorsR = new THREE.Mesh(this.geo.indicatorsR, indMat)
    this.indicatorsL.visible = this.indicatorsR.visible = false
    this.bodyGroup.add(this.body, this.glass, this.rearGlass, this.lights, this.heads, this.drl, this.fog, this.reverseLamp, this.indicatorsL, this.indicatorsR)
    this.object.add(this.bodyGroup, ...this.wheels)
    // 前照灯が路面を照らす（ライト1つだけなので軽い）
    // 主灯は狭く遠くまで届く配光。手前〜中距離の広がりは Game 側の
    // フォグ補助灯（旧ヘッドライト相当）が受け持つ（glare.ts の LOW_BEAM）
    const head = new THREE.SpotLight(
      0xfff2dd,
      HEADLIGHT_BASE_INTENSITY,
      LOW_BEAM.distance,
      LOW_BEAM.angle,
      LOW_BEAM.penumbra,
      LOW_BEAM.decay,
    )
    // 光の出どころは車体の前の面より少し前（車体の中に置くと、グリルの隙間などの部品をすぐ近くから照らして白く光ってしまう）
    head.position.set(this.geo.length / 2 + (this.geo.leans ? -0.1 : 0.14), this.geo.leans ? 1.0 : 0.8, 0)
    head.target.position.set(head.position.x + 24, head.position.y - Math.tan(LOW_BEAM.aimDown) * 24, 0)
    this.bodyGroup.add(head, head.target)
    this.headlight = head
    this.setPlate(plate)
    this.setOptions(opts)
  }

  /** 車種に合わせて運動の計算を作り直す */
  private setupDynamics(): void {
    const spec = PLAYER_CARS[this.model]
    this.dynSpec = tunedSpec(DYNAMICS[this.model], this.opts.rideHeightMm)
    const assists = this.dynamics?.assists
    // グリップの良い車ほどブレーキも少し強い（従来は全車共通の 11m/s²。スーパーバイクなどの指定はそのまま）
    const brake = spec.brake ?? 11 * Math.sqrt(spec.grip / 10)
    this.dynamics = new VehicleDynamics(this.dynSpec, WHEELBASE[this.model], spec.grip, brake)
    if (assists) Object.assign(this.dynamics.assists, assists)
    this.bikeDynamics = new BikeDynamics(WHEELBASE[this.model], spec.grip)
    this.engine = new Powertrain(ENGINES[this.model], this.dynSpec)
    this.suspension.reset()
  }

  /** 止まった状態に戻す（ワープ・復帰） */
  private resetMotion(): void {
    this.vx = this.vz = this.vy = 0
    this.speed = 0
    this.steer = 0
    this.spin = 0
    this.slip = 0
    this.windTrim = 0
    this.brakeForce = 0
    this.shown = false
    this.lastPos.copy(this.position)
    this.lastHeading = this.heading
    this.stepOffset = 0
    this.reverseLock = false
    this.driveLock = false
    this.dynamics.reset()
    this.bikeDynamics.reset()
    this.engine.reset()
    this.suspension.reset()
    this.steering.reset()
  }

  /** 車種を変える（形・性能・ナンバーの位置） */
  setModel(model: CarModel): void {
    if (model === this.model) return
    this.model = model
    this.geo = buildCarModel(model)
    this.setupDynamics()
    this.body.geometry = this.geo.body
    for (const w of this.wheels) this.object.remove(w)
    this.wheels = createWheelMeshes(
      this.geo,
      this.wheelsEnabled ? createWheelMaterial(this.opts) : createSimpleWheelMaterial(),
    )
    this.object.add(...this.wheels)
    this.glass.geometry = this.geo.glass
    this.lights.geometry = this.geo.lights
    this.reverseLamp.geometry = this.geo.reverse
    this.rearGlass.geometry = this.geo.rearGlass
    this.heads.geometry = this.geo.heads
    this.drl.geometry = this.geo.drl
    this.fog.geometry = this.geo.fog
    this.indicatorsL.geometry = this.geo.indicatorsL
    this.indicatorsR.geometry = this.geo.indicatorsR
    this.headlight.position.x = this.geo.length / 2 + (this.geo.leans ? -0.1 : 0.14)
    this.headlight.position.y = this.geo.leans ? 1.0 : 0.8
    this.roll = 0
    this.setPlate(this.plate)
  }

  /**
   * ヘッドライトとフォグランプは昼間は消灯、夕方〜夜は点灯（自動）。
   * L キーで手動切り替えすると、その状態を優先する。
   */
  private night = 0
  private lightsOverride: boolean | null = null
  /** パッシング中（押している間、昼でもヘッドライトを強く点灯） */
  private flashing = false

  setFlash(on: boolean): void {
    if (on === this.flashing) return
    this.flashing = on
    this.applyLights()
  }

  get flashOn(): boolean {
    return this.flashing
  }

  /**
   * ウィンカー・ハザードの表示（state: -1 = 左、1 = 右、2 = ハザード、0 = なし）。
   * 点滅の位相は時刻で決めるので、毎フレーム呼ぶ
   */
  setIndicator(state: number, time: number): void {
    const lit = state !== 0 && indicatorLit(time)
    this.indicatorsL.visible = lit && (state === -1 || state === 2)
    this.indicatorsR.visible = lit && (state === 1 || state === 2)
  }

  /** 今ライトが点いているか（ほかのプレイヤーへ同期するため公開） */
  get lightsOn(): boolean {
    return this.lightsOverride ?? this.night > 0.3
  }

  /** ライトのオン/オフを切り替える（ヘッドライトとフォグランプ連動） */
  toggleLights(): void {
    this.lightsOverride = !this.lightsOn
    this.applyLights()
  }

  /** ライトの手動状態を復元する（地域再読み込みをまたぐ継続用。null = 自動） */
  setLightsOverride(on: boolean | null): void {
    this.lightsOverride = on
    this.applyLights()
  }

  setNight(night: number): void {
    this.night = night
    // 車両質感へ夜度を渡す（トンネル混合済みの値。解析環境反射と街灯に使う）
    setCarVisualEnvironment({ night })
    this.lightLevel = 0.45 + 0.55 * night
    this.applyLights()
  }

  private applyLights(): void {
    const on = this.lightsOn
    this.heads.visible = on || this.flashing
    this.fog.visible = on && this.opts.fog !== 'off'
    // 路面を照らす光（昼間に手動で付けたときも少し照らす。パッシング中は強く）
    // 白色ヘッドライトだけ地面照射を二倍にする（ハロゲン・黄色はその半分。
    // glare.ts の headlightGroundScale。配光は下のライトカット参照）
    const groundScale = headlightGroundScale(this.opts.head)
    this.headlight.intensity = this.flashing
      ? HEADLIGHT_FLASH_INTENSITY * Math.max(this.night, 0.35) * groundScale
      : on
        ? HEADLIGHT_BASE_INTENSITY * Math.max(this.night, 0.25) * groundScale
        : 0
    // ライトカット: パッシング中だけハイビーム配光（上も照らす）、
    // それ以外はロービーム配光でライト位置より上を照らさない
    const beam = this.flashing ? HIGH_BEAM : LOW_BEAM
    this.headlight.angle = beam.angle
    this.headlight.penumbra = beam.penumbra
    this.headlight.target.position.set(
      this.headlight.position.x + 24,
      this.headlight.position.y - Math.tan(beam.aimDown) * 24,
      0,
    )
    this.updateLampColors()
  }

  private lightLevel = 1

  /** 高画質ではガラスを透明度20%に */
  setGlassTransparent(on: boolean): void {
    setGlassTransparent(this.glassMat, on)
    setGlassTransparent(this.rearGlassMat, on)
  }

  /** 装備（リアガラススモーク・フォグランプ・ヘッドライトの色）を変える */
  setOptions(opts: CarOptions): void {
    this.opts = opts
    // 車高（タイヤは地面に残し、車体側だけ上下させる。タイヤが埋まる・浮くことはない）
    this.bodyGroup.position.y = opts.rideHeightMm / 1000
    this.dynSpec = tunedSpec(DYNAMICS[this.model], opts.rideHeightMm)
    this.dynamics.spec = this.dynSpec
    for (const w of this.wheels) w.material = this.wheelsEnabled ? createWheelMaterial(opts) : createSimpleWheelMaterial()
    setGlassSmoke(this.rearGlassMat, opts.smoke)
    setCaliperColor(this.bodyMat, opts.caliper, opts.wheelMaterial)
    // 路面を照らす光もヘッドライトの色に（明るさの分は割って色味だけ）
    const c = HEAD_COLORS[opts.head]
    const m = Math.max(c.r, c.g, c.b)
    this.headlight.color.setRGB(c.r / m, c.g / m, c.b / m)
    this.applyLights()
  }

  private updateLampColors(): void {
    // パッシング中は昼でも分かるよう、通常点灯よりずっと明るくする
    this.headsMat.color
      .copy(HEAD_COLORS[this.opts.head])
      .multiplyScalar(this.flashing ? 2.4 : this.lightLevel)
    // DRL は昼も点き、ヘッドライト点灯時は減光（K14）
    this.drlMat.color
      .copy(HEAD_COLORS[this.opts.head])
      .multiplyScalar(drlIntensity(this.night, this.lightsOn || this.flashing))
    if (this.opts.fog !== 'off') this.fogMat.color.copy(FOG_COLORS[this.opts.fog]).multiplyScalar(this.lightLevel)
  }

  /** 低画質ではホイールの描画とタイヤの回転を省略する */
  setWheelsEnabled(on: boolean): void {
    this.wheelsEnabled = on
    for (const w of this.wheels) {
      w.material = on ? createWheelMaterial(this.opts) : createSimpleWheelMaterial()
      if (!on) w.rotation.z = 0
    }
  }

  setColor(color: string): void {
    this.bodyMat.color.set(color)
  }

  setPlate(plate: Plate): void {
    this.plate = plate
    for (const p of this.plates) {
      this.bodyGroup.remove(p)
      ;(p.material as THREE.MeshBasicMaterial).map?.dispose()
    }
    const tex = plateTexture(plate, isTwoWheelModel(this.model))
    this.plates = []
    const rear = createPlateMesh(tex, plate.kind === 'private' && plate.illuminated === true)
    rear.position.set(this.geo.plateRear.x, this.geo.plateRear.y, this.geo.plateRear.z ?? 0)
    rear.rotation.y = -Math.PI / 2
    rear.scale.setScalar(this.geo.plateScale)
    this.plates.push(rear)
    if (this.geo.plateFront) {
      const front = createPlateMesh(tex, plate.kind === 'private' && plate.illuminated === true)
      front.position.set(this.geo.plateFront.x, this.geo.plateFront.y, this.geo.plateFront.z ?? 0)
      front.rotation.y = Math.PI / 2
      this.plates.push(front)
    }
    this.bodyGroup.add(...this.plates)
  }

  /** 道路のエッジ上に置く */
  placeOn(edge: Edge, s: number, lateral: number): void {
    const i = edge.segmentAt(s)
    const dx = edge.xs[i + 1] - edge.xs[i]
    const dz = edge.zs[i + 1] - edge.zs[i]
    const len = Math.hypot(dx, dz) || 1
    const t = (s - edge.cum[i]) / len
    const ux = dx / len, uz = dz / len
    this.position.set(
      edge.xs[i] + dx * t - uz * lateral,
      // K2: バンクした路面の高さ（RoadIndex.query と同じ cant）
      edge.ys[i] + (edge.ys[i + 1] - edge.ys[i]) * t + this.index.cantAt(edge, s) * lateral,
      edge.zs[i] + dz * t + ux * lateral,
    )
    this.heading = Math.atan2(-uz, ux)
    this.resetMotion()
    this.edge = edge
    this.syncObject()
  }

  /** 保存していた位置と向きに置く（再読み込み時の復帰用。止まった状態） */
  placeAt(x: number, y: number, z: number, heading: number): void {
    this.position.set(x, y, z)
    this.heading = heading
    this.resetMotion()
    this.syncObject()
  }

  /** 一番近い道路に戻す（R キー） */
  reset(): void {
    this.restore()
    const hit = this.index.query(this.position.x, this.position.z, this.position.y, 50, 30)
    if (hit) this.placeOn(hit.edge, hit.s, 0)
  }

  get forwardX(): number {
    return Math.cos(this.heading)
  }

  get forwardZ(): number {
    return -Math.sin(this.heading)
  }

  /**
   * 路面と風の様子を入れる（Game が毎フレーム呼ぶ）。wet = 外の路面の濡れ（0〜1）、
   * windX・windZ = 風の速さ（m/s。吹いていく向き）、shelter = トンネルの中にいる度合い（0〜1）
   */
  setRoadWeather(wet: number, windX: number, windZ: number, shelter: number): void {
    // トンネルの中も、出入りする車が水を持ち込むので完全には乾かない
    this.wetness = wet * (1 - 0.8 * shelter)
    this.windX = windX * (1 - shelter)
    this.windZ = windZ * (1 - shelter)
  }

  /**
   * 描画用に、最後の1刻みの間の位置へ動かす（alpha = 0〜1。たまっている時間 ÷ 刻み）。
   * 刻みの回数は画面の更新と揃わないので、そのまま描くと1刻み分（時速100kmで23cm）の
   * がたつきが出る。次の update・置き直しの前に本当の位置へ戻る
   */
  interpolate(alpha: number): void {
    this.restore()
    const t = Math.max(0, Math.min(1, alpha))
    const { position: p, lastPos: q } = this
    this.simPos.copy(p)
    this.simHeading = this.heading
    // ワープ・壁の押し戻しなど、走った距離で説明できない動きは補わない
    if (p.distanceToSquared(q) < 4) {
      p.lerpVectors(q, this.simPos, t)
      this.heading = this.lastHeading + (this.simHeading - this.lastHeading) * t
    }
    this.shown = true
    this.object.position.copy(p)
    this.object.position.y += this.stepOffset
    this.object.rotation.y = this.heading
  }

  /** 手に伝える感触（ゲームパッドの振動用。使い回す入れ物なので持ち続けないこと） */
  get feel(): HapticState {
    const f = this.feelState
    f.speed = Math.abs(this.speed)
    f.slip = this.slip
    f.assist = this.absActive || this.tcsActive
    f.crashed = this.crashed
    return f
  }
  private readonly feelState: HapticState = { speed: 0, slip: 0, assist: false, crashed: 0 }

  /** interpolate で動かした位置を物理の位置へ戻す */
  private restore(): void {
    if (!this.shown) return
    this.shown = false
    this.position.copy(this.simPos)
    this.heading = this.simHeading
  }

  update(dt: number, input: InputState, obstacles: Obstacle[]): void {
    this.restore()
    this.lastPos.copy(this.position)
    this.lastHeading = this.heading
    const fx = Math.cos(this.heading), fz = -Math.sin(this.heading)
    const rx = -fz, rz = fx
    const vf0 = this.vx * fx + this.vz * fz
    const vl0 = this.vx * rx + this.vz * rz
    const speed0 = Math.abs(vf0)
    const leans = !!this.geo.leans
    const spec = PLAYER_CARS[this.model]
    const wheelbase = WHEELBASE[this.model]
    this.tireWet += (Math.max(0, Math.min(1, this.wetness)) - this.tireWet) * (1 - Math.exp(-dt / 1.5))
    const wet = this.tireWet

    // ---- ハンドル ----
    // 自動運転は autopilot.ts が切れ角から逆算して渡すので、癖を付けずそのまま使う
    let maxSteer = autopilotSteerLimit(vf0)
    if (!input.noReverse && input.device !== 'wheel') {
      const latMax = spec.grip * 0.95 * wetGrip(wet, vf0)
      // 二輪は傾きで曲がるので前輪のスリップ角の分は要らない
      const margin = leans ? 0.002 : this.dynSpec.slipFront * (input.analog ? 0.5 : 0.32)
      maxSteer = steerLimit(vf0, wheelbase, latMax, margin)
    }
    const drift = leans || vf0 < 3 ? 0 : Math.atan2(-vl0, vf0)
    this.steer = this.steering.update(dt, input, speed0, maxSteer, leans ? 0 : this.dynamics.slipRear, drift)

    // ---- 加減速の指示（m/s²） ----
    let drive = 0
    let brake = 0
    this.braking = false
    const grade = GRAVITY * Math.sin(this.pitch)
    // アクセルを離したら前進ロック解除（アナログ入力は小さい値を離したとみなす）。
    // 自動運転（noReverse）のアクセルはドライブ扱いなので、後退中やロック中から
    // 引き継いでも0km/hで止まったままにならないよう、ここで解除する
    if (input.throttle <= 0.05 || input.noReverse) this.driveLock = false
    if (input.throttle > 0) {
      if (!input.noReverse && vf0 < -0.15) this.driveLock = true
      if (this.driveLock || vf0 < 0) {
        // 後退中（または後退から止まった保持中）: 減速して0km/hで止まり、そのままでは前進しない
        if (vf0 < 0) brake += input.throttle * 9
      }
      if (!this.driveLock && vf0 >= -0.15) {
        const r = Math.min(1.2, Math.max(0, vf0) / spec.maxSpeed)
        drive = input.throttle * (spec.accel * (1 - r * r) + 1.2 * (1 - r))
        if (drive > 0) drive *= this.engine.factor(vf0)
      }
      // 後退中にアクセルで止めようとしているときもブレーキランプを点ける
      if (vf0 < -0.1) this.braking = true
    }
    // ブレーキを離したら後退ロック解除（アナログ入力は小さい値を離したとみなす）
    if (input.brake <= 0.05) this.reverseLock = false
    // 手動のペダルで後退を防ぐときも自動運転用の操舵補正には切り替えない。
    const brakeOnly = input.noReverse || input.rev || (input.transmission === 'MT' && !input.reverseDrive)
    let reversing = false
    if (input.brake > 0.05) {
      if (vf0 > 0.15 || this.reverseLock || brakeOnly) {
        // 前進中（または前進から止まった保持中・自動運転）: 減速して0km/hで止まり、そのままでは後退しない
        if (vf0 > 0.15) this.reverseLock = true
        // 踏み始めの遊び（0.05）の分を除いて 0 から始める（離し際に制動が急に消えない）
        if (vf0 > 0) brake += ((input.brake - 0.05) / 0.95) * this.dynamics.brakeMax
        this.braking = true
      } else {
        // バック（止まっている状態から踏めば従来どおり）。速くなるほど弱まり、上限でつり合う
        const u = Math.min(1, speed0 / REVERSE_MAX)
        drive -= input.brake * REVERSE_ACCEL * (1 - u * u)
        reversing = true
      }
    }
    // 踏む・離すとも加速度に段が付かないようにする（離した後に引きずらない長さ）
    this.brakeForce += (brake - this.brakeForce) * (1 - Math.exp(-dt / (brake > this.brakeForce ? 0.025 : 0.045)))
    brake = this.brakeForce < 0.02 ? 0 : this.brakeForce
    this.engine.update(dt, vf0, this.driveLock ? 0 : input.throttle, input.brake, !!input.rev)
    // 空気抵抗（車種の形による差は、最高速が変わらないよう踏んだ分だけ駆動力で補う）
    const airBase = 0.00042 * (spec.dragScale ?? 1) * vf0 * speed0
    const air = airBase * this.dynSpec.drag
    if (drive > 0) drive += (air - airBase) * input.throttle
    // エンジンブレーキは駆動輪から伝わる（後輪駆動は後ろ、前輪駆動は前の横力を少し使う）
    if (speed0 > 0.1) drive -= this.engine.engineBrake(input.throttle) * Math.sign(vf0)
    drive = this.engine.deliver(dt, drive)
    // 転がり抵抗は止まる間際に 0 へ（止まる瞬間に加速度が跳ねない）。坂道の重力
    const resist = -air - 0.15 * Math.max(-1, Math.min(1, vf0 / 0.5)) - grade

    // ---- 横風 ----
    // 吹き続けている分は運転者が自然に打ち消しているとみなし、突風・トンネルの出口など変わった分を感じさせる
    let side = 0
    if (this.windX !== 0 || this.windZ !== 0 || this.windTrim !== 0) {
      const across = -(this.windX * rx + this.windZ * rz)
      const push = Math.max(-1.1, Math.min(1.1, across * speed0 * this.dynSpec.windSide * 0.6))
      this.windTrim += (push * 0.85 - this.windTrim) * (1 - Math.exp(-dt / 0.7))
      side = push - this.windTrim
    }

    // ---- 動かす ----
    let vf: number
    let vl: number
    let yawRate: number
    if (leans) {
      const bike = this.bikeDynamics
      bike.step(dt, vf0, this.steer, wet, input.handbrake, side)
      yawRate = bike.yawRate
      const share = bike.longitudinal()
      const stop = brake * share * dt
      vf = vf0 + (drive * share + resist) * dt
      vf = Math.abs(vf) <= stop ? 0 : vf - Math.sign(vf) * stop
      if (input.handbrake) vf *= Math.exp(-0.6 * dt)
      // 二輪の横滑りはほとんど起きない（起きても足まわりがすぐ収める）
      vl = vl0 * Math.exp(-(input.handbrake ? 2.5 : 9) * dt)
      this.slip = Math.max(Math.abs(vl) / 3, bike.use)
    } else {
      const d = this.dynamics
      const di = this.dynInput
      d.vx = vf0
      d.vy = -vl0
      di.steer = this.steer
      di.drive = drive
      di.brake = brake
      di.handbrake = input.handbrake
      di.resist = resist
      di.wet = wet
      di.side = side
      d.step(dt, di)
      vf = d.vx
      vl = -d.vy
      yawRate = d.yawRate
      this.slip = Math.abs(vf) > 3 || Math.abs(vl) > 3 ? d.skid : 0
    }
    // 上り坂で踏み込みが足りないときは、後ろへ転がさず止まったまま待つ（ヒルスタートの補助。後退は妨げない）
    if (input.throttle > 0 && !reversing && vf < 0 && vf0 >= 0) vf = 0
    // 前進からブレーキで止まった保持中は、坂道でも後ろへ転がらず0km/hで保持する
    if ((this.reverseLock || brakeOnly) && input.brake > 0.05 && vf < 0) vf = 0
    // 後退からアクセルで止まった保持中も、坂道や1刻みで0km/hを越えて前進しない
    if (this.driveLock && input.throttle > 0.05 && vf > 0) vf = 0
    if (input.throttle === 0 && input.brake === 0 && Math.abs(vf) < 0.3) vf = 0
    // ぶつかって回された分（タイヤが踏ん張って消えていく）
    this.spin *= Math.exp(-(leans ? 9 : 5) * dt)
    this.heading += (yawRate + this.spin) * dt

    const nfx = Math.cos(this.heading), nfz = -Math.sin(this.heading)
    const nrx = -nfz, nrz = nfx
    if (leans) {
      // 向きが変わった分、速度は横向きの成分になる（四輪は VehicleDynamics の中で計算済み）
      const wx = fx * vf + rx * vl
      const wz = fz * vf + rz * vl
      vf = wx * nfx + wz * nfz
      vl = wx * nrx + wz * nrz
    }
    this.vx = nfx * vf + nrx * vl
    this.vz = nfz * vf + nrz * vl
    this.speed = vf
    // タイヤを転がす（前進で時計回り = z 軸まわりのマイナス回転）
    if (this.wheelsEnabled) {
      this.wheelAngle -= (vf * dt) / this.geo.wheelRadius
      for (const w of this.wheels) w.rotation.z = this.wheelAngle
    }

    // ---- 移動と路面 ----
    const px = this.position.x, pz = this.position.z
    this.prevX = px
    this.prevZ = pz
    this.prevEdge = this.edge
    const nx = px + this.vx * dt
    const nz = pz + this.vz * dt
    const y = this.position.y
    const hit = this.index.query(nx, nz, y, 2.5)
    this.hit = hit
    if (hit) {
      this.edge = hit.edge
      this.lastRoadDir[0] = hit.dx
      this.lastRoadDir[1] = hit.dz
      this.lastLateral = hit.lateral
      this.position.x = nx
      this.position.z = nz
      this.followGround(hit.y, dt)
    } else if (this.index.inJunctionFloor(nx, nz, y)) {
      // 交差点の床の中は、道路の帯の外でも舗装の上として走れる。
      // 高架・橋の上の交差点でも下の地面へ落ちず、床の高さのまま進む
      // （床の外へ出れば、道路の上か地面の上として通常の扱いに戻る）
      this.edge = null
      this.hit = null
      this.position.x = nx
      this.position.z = nz
      this.followGround(y, dt)
    } else if (y > 1.2 || y < -1.2) {
      // 高架・トンネル・掘割の外 = 壁。壁に向かう速度を消し、こすった分だけ遅くして、道路に沿って滑らせる
      const [dx, dz] = this.lastRoadDir
      const along = this.vx * dx + this.vz * dz
      const side = Math.sign(this.lastLateral || 1)
      const into = Math.max(0, (-this.vx * dz + this.vz * dx) * side)
      const kept = along - Math.sign(along) * Math.min(Math.abs(along) * 0.3, into * SCRAPE + 6 * dt)
      this.vx = dx * kept
      this.vz = dz * kept
      if (into > 1.5) this.crashed = Math.min(0.4, 0.1 + into * 0.03)
      // 壁から少し内側へ押し戻す（カーブの外側で壁に張り付いたままにならないように）
      const inward = -side * 0.12
      this.position.x += -dz * inward
      this.position.z += dx * inward
      // 向きも道路に沿わせる（1/120秒で3割だった従来の速さを、約0.1秒かけて向く速さに）
      const roadHeading = Math.atan2(-dz, dx) + (along < 0 ? Math.PI : 0)
      let d = roadHeading - this.heading
      d = Math.atan2(Math.sin(d), Math.cos(d))
      this.heading += d * (1 - Math.exp(-dt * 10))
    } else {
      // 地上の道路の外（空き地など）は地面を走れる
      this.edge = null
      this.hit = null
      this.position.x = nx
      this.position.z = nz
      this.followGround(this.groundHeight?.(nx, nz) ?? 0, dt)
    }

    this.collideBarrier()
    this.collideWalls()
    // ほかの車に押されて動いたときだけ、壁をもう一度見る
    if (this.collide(obstacles)) this.collideWalls()
    this.crashed = Math.max(0, this.crashed - dt)

    // 見た目用の傾き（前後の路面の高さの差）。
    // 高さも前後輪の平均に合わせ、路面の折れ目（区間ごとの勾配変化）で跳ねないようにする
    const ahead = this.index.query(this.position.x + nfx * 2.0, this.position.z + nfz * 2.0, this.position.y, 1.5)
    const behind = this.index.query(this.position.x - nfx * 2.0, this.position.z - nfz * 2.0, this.position.y, 1.5)
    if (ahead && behind && this.hit) {
      const avgY = (ahead.y + behind.y) / 2
      if (Math.abs(avgY - this.position.y) < 0.45) {
        this.position.y += (avgY - this.position.y) * (1 - Math.exp(-dt * 18))
      }
    }
    const targetPitch = ahead && behind ? Math.atan2(ahead.y - behind.y, 4.0) : 0
    this.pitch += (targetPitch - this.pitch) * (1 - Math.exp(-dt * 10))
    // 車は足まわりが外側へ沈み（bodyGroup）、二輪は車体ごと内側へ傾ける。
    // K2: 四輪は路面のバンクぶん車体ごと傾く（cant を車の右方向へ射影。
    // 逆向きに走れば符号も反転する）。二輪の lean は鉛直基準の絶対角なので足さない
    if (leans) {
      this.roll = -this.bikeDynamics.lean
    } else if (this.hit) {
      const carRightX = Math.sin(this.heading), carRightZ = Math.cos(this.heading)
      const roadRightX = -this.hit.dz, roadRightZ = this.hit.dx
      // rotation.x 正 = 車体の上が右へ傾く。右カーブは cant 負で上が右へ傾くので符号は逆
      const bankRoll = -Math.atan(this.hit.cant * (carRightX * roadRightX + carRightZ * roadRightZ))
      this.roll += (bankRoll - this.roll) * (1 - Math.exp(-dt * 10))
    } else {
      this.roll *= Math.exp(-dt * 8)
    }
    const accel = leans ? Math.max(-14, Math.min(14, (vf - vf0) / dt - resist)) : this.dynamics.ax
    this.suspension.step(dt, this.dynSpec, accel, leans ? 0 : this.dynamics.ay, this.position.y, vf * dt, wheelbase, this.edge?.bridge === true)
    this.stepOffset *= Math.exp(-dt * STEP_EASE)

    this.syncObject()
  }

  private followGround(groundY: number, dt: number): void {
    const y = this.position.y
    if (groundY >= y - 0.6) {
      // 路面に張り付く（下り坂でも浮かない。大きな段差だけ重力で落ちる）
      const landing = this.vy
      this.position.y = groundY
      this.vy = 0
      if (landing < -0.8) this.suspension.hit(-landing)
      // 坂の勾配（30%まで）で説明できない高さの変化は段差。位置はすぐ合わせ、見た目だけなめらかに乗り越える
      const slope = Math.abs(this.speed) * dt * 0.3 + 0.004
      const jump = groundY - y
      if (Math.abs(jump) > slope) {
        const step = jump - Math.sign(jump) * slope
        this.stepOffset = Math.max(-0.35, Math.min(0.35, this.stepOffset - step))
        this.suspension.hit(Math.min(1.5, Math.abs(step) * 6))
      }
    } else {
      this.vy -= GRAVITY * dt
      this.position.y = Math.max(groundY, y + this.vy * dt)
      if (this.position.y === groundY) {
        this.suspension.hit(-this.vy)
        this.vy = 0
      }
    }
  }

  /**
   * 壁（ガードレール・高架の側壁・トンネルの壁）との当たり判定。
   * 車体の四隅と側面の中央が壁を越えていたら、越えた分だけ押し戻し、壁に向かう速度を消す。
   * 「車の中心が壁のどちら側にあるか」を基準にするので、外から壁に近づいても止まる。
   *
   * 交差点の床（白線のない舗装の範囲）の中にある角には判定を付けない。道路の帯は
   * 交差点の口で切って描く（RoadBuilder の trimEdge）ため、床の中まで伸びた壁の
   * 当たり判定だけが残ると、見えない壁にぶつかる。建物の判定も同じ理由で付けない
   * （床の縁が建物の足元に少し重なる所で、何もないのに止まるのを防ぐ）。
   * 床の外にある角は従来どおりなので、交差点を出た先の欄干・建物には当たる。
   * 高さも見る判定（inJunctionFloor）なので、地上の交差点の上を通る高架・
   * 首都高の上では壁判定は消えない。
   */
  /**
   * 対向車線への中央バリア（RoadLayout の barrierL/barrierR）との当たり判定。
   * 上下線が平面上で重なる区間では中央の壁が消してあり、壁の判定だけでは
   * 対向車線へそのまま入れてしまう。バリアは上下線の境目に置いた境界で、
   * 車の中心が移動前後で境界を跨いだら、跨ぐ前の側へ押し戻して横向きの速度を消す。
   * 中心で見るので、車体の角が境界を越える分は許す（壁が車線の中にある区間でも
   * 車線を狭めずに走れる）。移動前後の位置で見るため、高速でもすり抜けない。
   * 首都高の上にいるときだけ効かせる（一般道が中央分離帯を横切る所を塞がない。
   * ランプが正当に横切る所は RoadLayout 側でバリアを消してある）
   */
  private collideBarrier(): void {
    const p = this.position
    const dx = p.x - this.prevX, dz = p.z - this.prevZ
    if (dx * dx + dz * dz > 36) return // ジャンプ・ワープの直後は跨いだことにならない
    if (this.prevEdge?.kind !== 'motorway' && this.edge?.kind !== 'motorway') return
    // 移動後の位置の升目と、違う升目なら移動前の位置の升目も見る（同じ壁を2回見ても結果は変わらない）
    const here = this.index.segmentsAt(p.x, p.z)
    if (here && this.crossBarrier(here)) return
    const before = this.index.segmentsAt(this.prevX, this.prevZ)
    if (before && before !== here) this.crossBarrier(before)
  }

  /** 中央バリアを跨いでいたら跨ぐ前の側へ戻す。戻したら true */
  private crossBarrier(list: ArrayLike<number>): boolean {
    const p = this.position
    for (let k = 0; k < list.length; k += 2) {
      const edge = this.index.edge(list[k])
      const lay = edge && this.layout.get(edge)
      if (!edge || !lay) continue
      const i = list[k + 1]
      const ax = edge.xs[i], az = edge.zs[i]
      const sx = edge.xs[i + 1] - ax, sz = edge.zs[i + 1] - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const u = ((p.x - ax) * sx + (p.z - az) * sz) / l2
      const uPrev = ((this.prevX - ax) * sx + (this.prevZ - az) * sz) / l2
      if (u < -0.2 || u > 1.2 || uPrev < -0.2 || uPrev > 1.2) continue
      const uc = Math.max(0, Math.min(1, u))
      const ey = edge.ys[i] + (edge.ys[i + 1] - edge.ys[i]) * uc
      if (Math.abs(ey - p.y) > 2) continue
      const l = Math.sqrt(l2)
      const nx = -sz / l, nz = sx / l
      const lat = (p.x - ax) * nx + (p.z - az) * nz
      const latPrev = (this.prevX - ax) * nx + (this.prevZ - az) * nz
      for (let side = 0; side < 2; side++) {
        const arr = side === 0 ? lay.barrierL : lay.barrierR
        const w0 = arr[i] / lay.scale[i], w1 = arr[i + 1] / lay.scale[i + 1]
        if (Number.isNaN(w0) || Number.isNaN(w1)) continue
        const w = w0 + (w1 - w0) * uc
        const before = latPrev - w, after = lat - w
        if (before === 0 || after === 0 || Math.sign(before) === Math.sign(after)) continue
        // 跨ぐ前の側へ押し戻し、境界へ向かう速度を消す
        const back = Math.sign(before)
        const target = w + back * 0.03
        p.x += nx * (target - lat)
        p.z += nz * (target - lat)
        this.hitWall(nx * back, nz * back, 0)
        return true
      }
    }
    return false
  }

  /**
   * 動かない壁に当たったときの速度の変化。(nx, nz) = 壁から離れる向き、
   * arm = 当たった場所（重心から前後に何m。前がプラス）。
   * 壁に向かう勢いを消し、こすった分だけ壁に沿う速さを落とし、当たった場所に応じて車体を回す。
   * 速さは「ぶつかる勢い」に比例してだけ落とすので、壁に沿って走っている間に
   * 刻みの数だけ減速し続けること（従来は触れている間ずっと毎刻み1.5%減速）はない
   */
  private hitWall(nx: number, nz: number, arm: number): void {
    const vn = this.vx * nx + this.vz * nz
    if (vn >= 0) return
    const tx = -nz, tz = nx
    const vt = this.vx * tx + this.vz * tz
    const hit = -vn
    const kept = vt - Math.sign(vt) * Math.min(Math.abs(vt) * 0.4, hit * SCRAPE)
    // 強く当たったときだけ少しはね返る（弱い接触ではね返すと壁際で震える）
    const bounce = hit > 3 ? Math.min(1.2, (hit - 3) * 0.12) : 0
    this.vx = tx * kept + nx * bounce
    this.vz = tz * kept + nz * bounce
    // 車体の向きに対する左右どちらから押されたか（右から押されて前が左へ = 左回り）
    const right = nx * Math.sin(this.heading) + nz * Math.cos(this.heading)
    this.kick((-right * arm * hit) / (this.dynSpec.track * 4 + 6))
    if (hit > 1.5) this.crashed = Math.min(0.4, 0.1 + hit * 0.03)
  }

  /** ぶつかって車体が回る（rad/s。左回りがプラス）。立て直せる範囲に抑える */
  private kick(rate: number): void {
    this.spin = Math.max(-1.6, Math.min(1.6, this.spin + rate))
  }

  private collideWalls(): void {
    const p = this.position
    const net = this.index
    for (let iter = 0; iter < 2; iter++) {
      const fx = Math.cos(this.heading), fz = -Math.sin(this.heading)
      const rx = -fz, rz = fx
      const hl = (this.geo.length / 2) * 0.96
      const hw = this.geo.width / 2
      let pushed = false
      for (let n = 0; n < HULL.length; n++) {
        const a = HULL[n][0] * hl, b = HULL[n][1] * hw
        const cx = p.x + fx * a + rx * b
        const cz = p.z + fz * a + rz * b
        // 交差点の床の中の角は壁・建物の判定なし（見えない壁にぶつからないように）
        if (net.inJunctionFloor(cx, cz, p.y)) continue
        const list = net.segmentsAt(cx, cz) ?? EMPTY
        let best = 0, bx = 0, bz = 0
        for (let k = 0; k < list.length; k += 2) {
          const edge = net.edge(list[k])
          const lay = edge && this.layout.get(edge)
          if (!edge || !lay) continue
          const i = list[k + 1]
          const ax = edge.xs[i], az = edge.zs[i]
          const sx = edge.xs[i + 1] - ax, sz = edge.zs[i + 1] - az
          const l2 = sx * sx + sz * sz
          if (l2 < 1e-6) continue
          const u = ((cx - ax) * sx + (cz - az) * sz) / l2
          if (u < 0 || u > 1) continue
          const ey = edge.ys[i] + (edge.ys[i + 1] - edge.ys[i]) * u
          if (Math.abs(ey - p.y) > 2) continue
          const l = Math.sqrt(l2)
          const nx = -sz / l, nz = sx / l
          const latC = (cx - ax) * nx + (cz - az) * nz
          const latP = (p.x - ax) * nx + (p.z - az) * nz
          for (let side = 0; side < 2; side++) {
            const arr = side === 0 ? lay.wallL : lay.wallR
            const w0 = arr[i] / lay.scale[i], w1 = arr[i + 1] / lay.scale[i + 1]
            if (Number.isNaN(w0) || Number.isNaN(w1)) continue
            const w = w0 + (w1 - w0) * u
            // 中心と角が壁をはさんでいる = 越えている
            let pen = 0, dir = 0
            if (latP < w && latC > w - 0.05) {
              pen = latC - w + 0.05
              dir = -1
            } else if (latP > w && latC < w + 0.05) {
              pen = w + 0.05 - latC
              dir = 1
            }
            if (pen > best) {
              best = pen
              bx = nx * dir
              bz = nz * dir
            }
          }
        }
        // 建物（道路の上にいる角は見ない。データのずれで建物が道路にはみ出していても走れるように）
        if (this.buildings && !this.index.query(cx, cz, p.y, 2.5, 0)) {
          const hit = this.buildings.test(cx, cz, p.y)
          if (hit && hit.depth + 0.05 > best) {
            best = hit.depth + 0.05
            bx = hit.nx
            bz = hit.nz
          }
        }
        if (best > 0) {
          p.x += bx * best
          p.z += bz * best
          this.hitWall(bx, bz, a)
          pushed = true
        }
      }
      if (!pushed) break
    }
  }

  /**
   * MOB との接触（円で近似）。重さに応じて両方を押し分ける。
   * MOB は道路に沿ってしか動かないので、押し分ける量・ぶつかった勢いのうち MOB の進む向きの分だけを MOB に渡し
   * （impacts に入れて Game がサーバーへ送る）、横向きの分は自分の車が受け持つ。
   * 追突すると、相手は前へ押し出されて速くなり、自分は相手の重さの分だけ遅くなる（軽い車に追突すれば押していく）
   */
  private collide(obs: Obstacle[]): boolean {
    let touched = false
    const fx = Math.cos(this.heading), fz = -Math.sin(this.heading)
    const p = this.position
    const myR = this.geo.leans ? 0.55 : 1.0
    const m1 = this.dynSpec.mass
    for (const o of obs) {
      if (Math.abs(o.y - p.y) > 2) continue
      const cdx = o.x - p.x, cdz = o.z - p.z
      if (cdx * cdx + cdz * cdz > 144) continue
      // 自分（前・中・後）と相手（長さに沿って数個）の円どうしで、いちばん深くめり込んでいる所
      const theirR = o.width / 2
      const steps = Math.max(1, Math.round(o.len / 2))
      let push = 0, nx = 0, nz = 0, arm = 0
      for (let a = -1; a <= 1; a++) {
        const ax = p.x + fx * a * (this.geo.leans ? 0.6 : 1.5), az = p.z + fz * a * (this.geo.leans ? 0.6 : 1.5)
        for (let b = 0; b <= steps; b++) {
          const t = (b / steps - 0.5) * (o.len - theirR * 2)
          const dx = ax - (o.x + o.dx * t), dz = az - (o.z + o.dz * t)
          const d = Math.hypot(dx, dz)
          const pen = myR + theirR - d
          if (pen > push && d > 1e-3) {
            push = pen
            nx = dx / d
            nz = dz / d
            arm = a * (this.geo.leans ? 0.6 : 1.5)
          }
        }
      }
      if (push <= 0) continue
      touched = true
      const vt = VEHICLE_TYPES[o.type]
      const m2 = MOB_MASS[vt?.name ?? 'sedan'] ?? 1450
      // n（相手から自分へ）のうち、相手の進む向きの成分
      const nh = nx * o.dx + nz * o.dz
      // めり込みを、重さの逆の割合で分ける（相手は進む向きにしか動けない）
      const ds = -nh * push * (m1 / (m1 + m2))
      p.x += nx * push + o.dx * ds
      p.z += nz * push + o.dz * ds
      // ぶつかった勢い（近づく速さ）を、運動量を保って分ける
      const vRel = (this.vx - o.dx * o.v) * nx + (this.vz - o.dz * o.v) * nz
      let dv = 0
      let speed = 0
      if (vRel < 0) {
        const j = (-(1 + RESTITUTION) * vRel) / (1 / m1 + (nh * nh) / m2)
        this.vx += (nx * j) / m1
        this.vz += (nz * j) / m1
        // こすれる向きの速さの差は、ぶつかった勢いに応じて少し縮まる（相手の速さに寄る）
        const tx = -nz, tz = nx
        const slide = (this.vx - o.dx * o.v) * tx + (this.vz - o.dz * o.v) * tz
        const rub = Math.sign(slide) * Math.min(Math.abs(slide) * 0.3, (j / m1) * SCRAPE)
        this.vx -= tx * rub
        this.vz -= tz * rub
        // 当たった場所が車の中心から外れているほど回される
        const right = nx * Math.sin(this.heading) + nz * Math.cos(this.heading)
        this.kick((-right * arm * (j / m1)) / 9)
        dv = (-nh * j) / m2
        speed = -vRel
        if (speed > 2) this.crashed = Math.min(0.4, 0.1 + speed * 0.03)
      }
      this.impacts.push({ id: o.id, type: o.type, dv, ds, speed, where: nh < -0.6 ? 'rear' : nh > 0.6 ? 'front' : 'side' })
    }
    return touched
  }

  private syncObject(): void {
    // 街灯ストリークの位相（走行距離）と水滴の流れを質感へ反映する
    updateCarVisualsPlayer(this.position.x, this.position.z, this.speed, performance.now() / 1000)
    this.object.position.copy(this.position)
    this.object.position.y += this.stepOffset
    this.object.rotation.set(this.roll, this.heading, this.pitch, 'YXZ')
    // 車体だけがばねの上で傾き・上下する（タイヤは路面に付いたまま）
    this.bodyGroup.rotation.set(this.suspension.roll, 0, this.suspension.pitch)
    this.bodyGroup.position.y = this.opts.rideHeightMm / 1000 + this.suspension.heave
    // ブレーキランプ・バックランプ
    // テールランプは点灯時だけ。ブレーキは昼間でも明るく光る（消灯時は暗いレンズ色）
    this.lightsMat.color.setScalar(this.braking ? 1.7 : this.lightsOn ? this.lightLevel : 0.1)
    this.reverseLamp.visible = this.speed < -0.2
  }
}
