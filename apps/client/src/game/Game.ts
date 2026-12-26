/**
 * ゲーム本体。描画・入力・車・交通・通信をまとめて、毎フレーム動かす。
 * Vue からは start() / dispose() / applySettings() だけを呼ぶ。
 */
import * as THREE from 'three'
import { watch } from 'vue'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js'
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js'
import { BokehShader } from 'three/examples/jsm/shaders/BokehShader.js'
import {
  BuildingCoverage,
  RoadNetwork,
  decodeNetwork,
  extendJunctionsSteps,
  type ExtendJunctionsResult,
  evictJunctions,
  junctionsOf,
  addRoadSegEdges,
  evictRoadSegCells,
  mobHorn,
  rateFromDayMinutes,
  sanitizeCarOptions,
  sanitizeChatText,
  sanitizePlate,
  SIGNAL_PASS_GRACE_M,
  SignalControl,
  VEHICLE_TYPES,
  type AddEdgesResult,
  type CongestionSegment,
  type Edge,
  type NetworkData,
  type PlayerState,
  type WindState,
  type WeatherKind,
  windDirName,
  windVector,
} from '@shutoko/shared'
import {
  DynamicResolution,
  QUALITY,
  preserveDrawingBufferFor,
  resolveQuality,
  useDirectGtaoBlend,
  type QualityLevel,
  type QualityPreset,
} from './quality.ts'
import {
  BENCH_HOUR,
  BENCH_LEVELS,
  BENCH_MEASURE_SEC,
  BENCH_SETTLE_SEC,
  BENCH_START_SPEED,
  BENCH_TRAFFIC,
  BENCH_WARMUP_SEC,
  chooseLevel,
  makeResult,
  pickBenchRoute,
  type BenchResult,
} from './benchmark.ts'
import { benchmark, hud, settings, ui, type JumpTarget } from './state.ts'
import {
  fetchNetworkWithProgress,
  monotonicProgress,
  stageProgress,
  type LoadingStage,
} from './loadingProgress.ts'
import { isStopSignViolation, pushFeedChat, pushFeedNotice, recordAccident, recordViolation } from './violations.ts'
import {
  loadTileNetwork,
  saveRegionPos,
  takeRegionJump,
  takeRegionPos,
  type TileNetworkResult,
} from './networkTilesClient.ts'
import { RegionStream, type StreamArea } from './regionStream.ts'
import { EdgeGrid } from './ui/edgeGrid.ts'
import { DATA } from './dataSource.ts'
import {
  SPAWN_POINTS,
  pickSpawnPoint,
  resolveSpawnPoint,
  spawnAnchorXz,
  type SpawnPoint,
} from './spawnPoints.ts'
import { WrongWayTracker, wrongWaySpeedMps } from './wrongWay.ts'
import {
  FinalLoadingDiagnostics,
  FinalLoadingTracker,
  StreamSweepGate,
  finalIoGapMs,
  finalStreamBudgetMs,
  runDeferredTasks,
  type FinalLoadingReport,
} from './finalLoading.ts'
import { RollingFrameStats } from './frameStats.ts'
import {
  PLAY_SESSION_HEARTBEAT_MS,
  PLAY_SESSION_KEY,
  budgetLevelFor,
  deviceMemoryGb,
  isAbnormalPlaySession,
  isMemoryRelatedAbnormalSession,
  restoredMemoryStage,
  ReclaimRegistry,
  adaptiveBudgetFor,
  limitRenderRatio,
  currentPlatformKind,
  memoryRadiusScale,
  memoryResolutionScale,
  MemoryPressureController,
  memoryStageLabel,
  streamProfileFor,
  type StreamMemoryProfile,
  parsePlaySession,
  type MemorySample,
  type MemoryStage,
  type PlaySession,
  type PressureDecision,
  type AdaptiveBudget,
} from './memoryGuard.ts'
import { GpuTimer } from './gpuTimer.ts'
import { OutputGradePass } from './rendering/outputGradePass.ts'
import { daylightFactorForSunElevation } from './rendering/colorGrade.ts'
import { createGtaoComposite } from './rendering/gtaoComposite.ts'
import { prepareSceneForRender, useManualMatrixUpdate } from './rendering/frameRender.ts'
import { precompilePassMaterials } from './rendering/shaderWarmup.ts'
import { ResourceLedger } from './memory/ledger.ts'
import { OffFrameMeter, UploadBudgetQueue, uploadFrameBudget } from './performance/uploadBudget.ts'
import { GpuUploader, UploadGate } from './performance/gpuUpload.ts'
import { RoadTileSlicer } from './performance/roadTileSlicer.ts'
import { deferTiles } from './performance/deferTiles.ts'
import { LongTaskMonitor } from './performance/longTasks.ts'
import { FrameSpikeRecorder, resolutionBreakdown, type FrameParts } from './performance/frameDiagnostics.ts'
import { shadowMapTypeFor } from './rendering/shadowType.ts'
import { chat, chatCooldownUntilMs, restoreChatCooldown, startChatCooldown, updateChatCooldown } from './chat.ts'
import { clearServerEvent, serverEvent, setServerEvent } from './event.ts'
import { lookupAddress, lookupAddressSync, preloadAddress } from './address.ts'
import { EventBeacon, PlaceBeacon } from './world/EventBeacon.ts'
import {
  adjustCoins,
  baseCoinsFor,
  chargeCoins,
  CHAT_FEE,
  delivery,
  DRIVING_COIN_INTERVAL_SEC,
  DRIVING_COIN_MIN_SPEED_KMH,
  earnCoins,
  emptyHighwayTollSegments,
  highwayTollFor,
  highwayTollForSegments,
  highwayTollKindOf,
  HIGHWAY_TOLL_NOTICE_MIN_COINS,
  HORN_FEE,
  JUMP_FEE,
  recordDelivery,
  setCoins,
  TAXI_FACTOR,
  setHighwayTollEstimate,
  type DeliveryMode,
  type DeliveryOffer,
  type DeliveryPoint,
  type DeliveryResult,
  type HighwayTollKind,
  type HighwayTollSegments,
} from './delivery.ts'
import {
  DELIVERY_CANDIDATE_CELL_M,
  DELIVERY_MAX_STRAIGHT_M,
  deliveryCandidateCellKey,
  deliveryTargetDistance,
  isDeliveryRouteLength,
} from './deliveryOffer.ts'
import {
  acceptJobServer,
  account,
  accountProgress,
  accountToken,
  cancelJobServer,
  chargeServer,
  completeJobServer,
  createJobOfferServer,
  drivingCoinServer,
  pickupJobServer,
  reportJobAutoServer,
  sendProgress,
  type ServerCurrentJob,
} from './account.ts'
import {
  peekRegionResume,
  resumeExtraCenters,
  saveRegionResume,
  takeRegionResume,
  type RegionResume,
  type ResumeJob,
} from './regionResume.ts'
import { EngineSound, Horn, OtherEngineSounds, playCrash, ReverseBeeper, updateListener, type OtherEngineSource } from './audio.ts'
import { WindSound } from './windSound.ts'
import { setPlateNight } from './vehicles/plateTexture.ts'
import { RainSound } from './rainSound.ts'
import { ENGINES, Gearbox } from './vehicles/engine.ts'
import { GaugeModel, setGaugeSaver } from './gauges.ts'
import { Input, type InputState } from './input/Input.ts'
import { GamepadHaptics } from './input/haptics.ts'
import { ForceFeedback } from './input/ffb.ts'
import { Autopilot, type AutoObstacle, type PlannedRoute } from './autopilot.ts'
import { offRouteNeedSeconds } from './offRoute.ts'
import { RouteTracker, maneuverLabel } from './navigation.ts'
import { RouteCourse } from './world/RouteCourse.ts'
import { RoadBuilder } from './world/RoadBuilder.ts'
import { Shops } from './world/Shops.ts'
import { BuildingSigns } from './world/BuildingSigns.ts'
import { RooftopBillboards } from './world/RooftopBillboards.ts'
import { Parking } from './world/Parking.ts'
import { Facilities } from './world/Facilities.ts'
import { PoiProps } from './world/PoiProps.ts'
import { BusStops } from './world/BusStops.ts'
import { LargeFacilities } from './world/LargeFacilities.ts'
import { Landmarks } from './world/Landmarks.ts'
import { TollBooths, type TollVehicle } from './world/TollBooths.ts'
import { Props } from './world/Props.ts'
import { Shrubs } from './world/Shrubs.ts'
import { Barriers, type BarrierQualityLevel } from './world/Barriers.ts'
import { PowerLines } from './world/PowerLines.ts'
import { heroGate } from './assets/heroPbr.ts'
import { heroJctQualityFor } from './world/heroJct.ts' // K3 essential hook
import { setRoadDecalQuality, type DecalQualityLevel } from './world/asphalt/index.ts'
import { ParkSystem } from './world/parks/index.ts'
import { setTextureScale } from './world/textures.ts'
import { Railway } from './world/Railway.ts'
import { Terrain, applyTerrainToNetwork } from './world/Terrain.ts'
import { CarReflection } from './vehicles/CarReflection.ts'
import { BuildingCollider } from './world/BuildingCollider.ts'
import { Signals } from './world/Signals.ts'
import { MedianWarnings } from './world/MedianWarnings.ts'
import { EscortLights } from './world/roadEquipment/escortLights.ts'
import { loadRoadside } from './world/Roadside.ts'
import { GuideSigns, type ExitInfo } from './world/GuideSigns.ts'
import { RegSigns } from './world/RegSigns.ts'
import { CountrySigns } from './world/CountrySigns.ts'
import { BoundaryIndex, type BoundaryData } from './world/boundaries.ts'
import { setBodyEnvMap, setCarTextureScale, setReflectiveLite, WHEELBASE } from './vehicles/CarFactory.ts'
import { RoadIndex } from './world/RoadIndex.ts'
import { Buildings } from './world/Buildings.ts'
import { Environment } from './world/Environment.ts'
import { Weather } from './world/Weather.ts'
import { Pedestrians } from './world/Pedestrians.ts'
import { WetRoadReflection, type WetReflectionSource } from './world/WetRoadReflection.ts'
import { bloomParams, FOG_BEAM, headlightBoost, HEADLIGHT_FILL_RATIO, LOW_BEAM, wetRoadParams } from './glare.ts'
import { WaterReflection } from './world/WaterReflection.ts'
import { clampWaterTier, waterTierParams } from './world/waterShader.ts'
import { PlayerCar, type Impact } from './vehicles/PlayerCar.ts'
import { TrafficRenderer } from './vehicles/TrafficRenderer.ts'
import { plateCategoryFor } from './vehicles/plateAtlas.ts'
import { RemotePlayers } from './vehicles/RemotePlayers.ts'
import { LocalConnection, RemoteConnection, type Connection } from './net/Connection.ts'
import { GameClock, computeSky, createSkyState } from './world/DayNight.ts'
import { applySkyToBuildings, setBuildingBustle, setBuildingShadowRadius } from './world/buildingMaterial.ts'
import { bustleTexture, loadBustle } from './world/Bustle.ts'
import { Minimap } from './ui/Minimap.ts'
import { resetPlaceHud, showPlaceCard, updatePlaceHud } from './ui/placeHudStore.ts'
import {
  captureAnchorXz,
  captureCameraXz,
  captureLookDirection,
  captureSettingsPatch,
  decodeCaptureQuery,
  weatherBlends,
  type CaptureParams,
  type CaptureRoadKind,
} from './capturePoints.ts'
import { cachedSkyboxTexture, preloadRegisteredAssets } from './assets/loader.ts'
import { WorldMap } from './ui/WorldMap.ts'
import { JunctionLabels } from './world/JunctionLabels.ts'
import { jsonCacheEntryCount, loadJsonCached, releaseJsonCache } from './world/dataCache.ts'
import { PointTileSource } from './world/pointTiles.ts'
import { isIPhone } from '../platform.ts'

/**
 * 拡大＋輪郭くっきり（最後のパス）。内部の解像度（動的解像度込み）で描いた絵を、画面の本来の解像度へ
 * 拡大しながら、AMD の CAS（Contrast Adaptive Sharpening）と同じ考え方でぼやけを戻す。
 * 周り4点との明るさの差に応じてかけ具合を変えるので、輪郭にギラつき（白い縁）が出にくい。テクスチャ5回読むだけで軽い
 */
const SharpenShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    /** 内部の解像度の1画素の大きさ（uv） */
    texel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
    /** くっきりさ 0〜1 */
    sharpness: { value: 0.5 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 texel;
    uniform float sharpness;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb;
      vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, texel.y)).rgb;
      vec3 e = texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb;
      vec3 w = texture2D(tDiffuse, vUv - vec2(texel.x, 0.0)).rgb;
      vec3 mn = min(c, min(min(n, s), min(e, w)));
      vec3 mx = max(c, max(max(n, s), max(e, w)));
      vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
      vec3 wt = amp * (-1.0 / mix(8.0, 5.0, sharpness));
      vec3 col = (c + (n + s + e + w) * wt) / (1.0 + 4.0 * wt);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
}
const PHYSICS_STEP = 1 / 120
/** 自分の車の長さの半分（MOB に伝える「車の先頭」の位置） */
const HALF_LEN = 2.35
/** 交通事故の記録に出す MOB の車種の名前 */
const MOB_LABEL: Record<string, string> = {
  sedan: '乗用車', kei: '軽自動車', minivan: 'ミニバン', 'luxury-minivan': '高級ミニバン', 'one-box': 'ワンボックス', truck: 'トラック', bus: 'バス', bike: 'バイク', 'kei-wagon': '軽ワゴン', 'sport-sedan': 'スポーツセダン', 'classic-sedan': 'クラシックセダン', matsuroku: 'マツロク', 'compact-sport': 'コンパクトスポーツ', 'eco-car': '低燃費カー', 'compact-car': 'コンパクトカー', 'kei-truck': '軽トラ', 'kei-van': '軽バン', 'kei-offroad': '軽オフロード', 'kei-special': '軽スペシャルカー', 'kei-basic': '軽ベーシックカー', taxi: 'タクシー', moped: '原付', mamachari: 'ママチャリ', 'sport-bicycle': 'スポーツ自転車',
}
const CAMERA_MODES = ['chase', 'far', 'hood'] as const

/** 他プレイヤーの表示名（お知らせ等の平文では名前の後に表示IDを @xxxxx と添える） */
function playerLabel(name: string, userId?: string): string {
  return userId ? `${name} @${userId}` : name
}

/**
 * サーバーDBに保存された最後の位置が再開に使えるか。
 * ネットワーク読み込み前（タイル中心と新規スポーン地点の決定）と
 * spawn() の両方で同じ判定を使い、中心とスポーン先がずれないようにする
 */
function validSavedPosition(
  saved: { x: number; y: number; z: number; h: number } | null,
): saved is { x: number; y: number; z: number; h: number } {
  return (
    saved !== null &&
    [saved.x, saved.y, saved.z, saved.h].every((v) => Number.isFinite(v)) &&
    Math.abs(saved.x) < 120000 &&
    Math.abs(saved.z) < 120000 &&
    saved.y > -10 &&
    saved.y < 200
  )
}

/** 遅延タスクが使う点データ（preloadPointTiles が一覧と足元のタイルを先読みする） */
const POINT_TILE_FILES = [
  'shops/shops.json', 'extras/opening-hours.json', 'parking/parking.json',
  'facilities/facilities.json', 'buildings/building-names.json', 'facilities/auto.json',
  'facilities/large.json', 'extras/bus.json', 'facilities/poi.json',
  'buildings/signs.json', 'buildings/billboards.json',
]

/** 最終処理の残作業の項目。finalLoadingWorkRemaining が書く順と同じにする */
const FINAL_WORK_NAMES = [
  'deferred', 'roads', 'terrain', 'buildings', 'props', 'env', 'railway', 'shops', 'parking',
  'facilities', 'autoFacilities', 'poiProps', 'busStops', 'buildingSigns', 'rooftopBillboards',
  'largeFacilities', 'guideSigns', 'parks', 'firstQueue', 'sweep',
] as const

export class Game {
  private renderer!: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  // near を少し大きくして、遠くの建物の重なりのチラつき（奥行きの精度不足）を減らす
  private camera = new THREE.PerspectiveCamera(65, 1, 0.5, 10000)
  private composer: EffectComposer | null = null
  private bloom: UnrealBloomPass | null = null
  /** OutputPass＋仕上げグレードの融合パス（rendering/outputGradePass.ts） */
  private grade: OutputGradePass | null = null
  private fxaa: ShaderPass | null = null
  private smaa: SMAAPass | null = null
  /** 拡大＋輪郭くっきり（最後のパス） */
  private sharpen: ShaderPass | null = null
  /** 動的解像度（fps を見て解像度倍率を調整） */
  private dynRes = new DynamicResolution()
  private frameNo = 0
  /** 性能計測（ms の移動平均） */
  private perf = { frame: 16.7, cpu: 0, render: 0 }
  /** 1% Low 用の直近10秒のフレーム時間（性能表示を後からONにしてもすぐ出せるよう常時記録） */
  private frameStats = new RollingFrameStats()
  /** 被写界深度（最高画質のみ。本番描画の深度をそのまま使う。setupPostprocessing 参照） */
  private dof: ShaderPass | null = null
  /** GPU 実時間の計測（余力判定と性能表示用。拡張が無い環境では null のまま） */
  private gpuTimer: GpuTimer | null = null
  /** Long Task（50ms以上のメインスレッド占有）の集計。スタッター切り分け用 */
  private longTasks = new LongTaskMonitor()
  /** 長いフレームの内訳記録（前フレーム分を実間隔と対応付ける。frameDiagnostics.ts） */
  private spikeRecorder = new FrameSpikeRecorder()
  private prevFrameParts: FrameParts = { stream: 0, region: 0, traffic: 0, reflect: 0, render: 0, otherCpu: 0 }
  private hasPrevFrameParts = false
  /**
   * 生成・GPU 転送の共通予算（R4。performance/uploadBudget.ts）。行列はこれ1つで、
   * 路面・店・施設のタイル生成と、路面・建物の形状の転送が同じ1フレームの予算を分け合う
   */
  private uploadQueue = new UploadBudgetQueue()
  private gpuUploader: GpuUploader | null = null
  private uploadGate: UploadGate | null = null
  private roadSlicer: RoadTileSlicer | null = null
  /** ジャンプ先のタイルの保護を、移れなかった場合も含めて終える時刻 */
  private roadGuardUntil = 0
  /** フレームの外で走る建物の反映・標識の計画の時間。次のフレームの予算から引く */
  private offFrame = new OffFrameMeter()
  private leaveFrame = (): void => { this.offFrame.inFrame = false }
  /** 直近フレームで共通予算が使った時間（ms。frameParts.stream の内数） */
  private uploadMs = 0
  /** 送った形状の推定バイト数（表示用。テクスチャ・描画先を含まない下限値） */
  private uploadLedger = new ResourceLedger()
  /** 直近のメモリ判定（診断表示用。なぜこの段階かを答える） */
  private lastMemoryDecision: PressureDecision | null = null
  private lastMemoryBudget: AdaptiveBudget | null = null
  private lastMemoryLevel = ''
  /** 雨粒 */
  private weatherFx = new Weather()
  /** 歩行者（クライアントのみの環境演出。P12） */
  private pedestrians: Pedestrians | null = null
  /** サーバー（オフラインではブラウザ内）が決めた今の天気 */
  private serverWeather: WeatherKind = 'clear'
  /** 天候のなめらかな値（天気が変わっても数秒かけて移る） */
  private cloudBlend = 0
  private rainBlend = 0
  private wetBlend = 0
  /** トンネルの中かどうか 0〜1（明暗順応に使う） */
  private tunnelBlend = 0
  /** 現在の露出（トンネル・天候でなめらかに変える） */
  private exposure = 1
  /** 路面マテリアル（雨で濡らすため。粗さマップを持つもの） */
  private roadMats: THREE.MeshStandardMaterial[] = []
  /** 自車のヘッドライトと、配光を広げる補助灯 */
  private headSpot: THREE.SpotLight | null = null
  private headFill: THREE.SpotLight | null = null
  private sunScreen = new THREE.Vector3()
  private camDir = new THREE.Vector3()
  private quality!: QualityPreset
  private net!: RoadNetwork
  /** タイル遅延読み込みの中心（null = 全域読み込み） */
  private tileCenter: { x: number; z: number } | null = null
  /**
   * 新規開始（保存位置なし）のスポーン地点。ネットワーク読み込み前に決めて
   * タイル常駐の中心にも使うため、spawn() まで保持する（spawnPoints.ts）
   */
  private newSpawnPoint: SpawnPoint | null = null
  private tileNet: TileNetworkResult | null = null
  private regionStream: RegionStream | null = null
  private streamProfile: StreamMemoryProfile | null = null
  private lastRegionStreamAt = -10
  private lastRegionEvictAt = -10
  private plannerCoverageAt: { x: number; z: number } | null = null
  private jumpPrepSeq = 0
  private pendingJump: { target: JumpTarget; free: boolean; seq: number } | null = null
  /**
   * 道路タイル統合後の増分更新（交差点・索引・路面・信号・標識・小物）の
   * 待ち行列。以前は統合完了のたびに全部を同じフレームで実行していて、
   * ジャンプ直後に先読みタイルが続けて完了すると、そのたびに数十ms級の
   * 処理が積み上がって30秒ほど画面が重くなっていた。今は段階に分けて
   * 1フレーム予算で消化し、近いタイルから先に仕上げる
   * （result が null の分は粗グラフだけの場所へ戻ったときの再計画）
   */
  private integrationJobs: {
    result: AddEdgesResult | null
    cx: number
    cz: number
    stage: number
    nearResident?: Edge[]
    nearGround?: Edge[]
    /** 段階内の小分け位置（走査・プランナー投入の続き） */
    cursor?: number
    phase?: number
    junctionGen?: Generator<void, ExtendJunctionsResult, void>
    junctionExt?: ExtendJunctionsResult
  }[] = []
  /** 遠ざかった範囲の片付けの残り（1フレームに分けて進める） */
  private evictionSteps: (() => void)[] = []
  /** 直近ジャンプの時刻。先読み半径を少しずつ広げて読み込みを均す */
  private jumpRampAt = -Infinity
  private index!: RoadIndex
  private roads!: RoadBuilder
  private props: Props | null = null
  /** 低木・植栽帯（G10）。Props の街路樹・植樹帯の記録を入力にする */
  private shrubs: Shrubs | null = null
  /** 生垣・フェンス・門（G8）。extras/barrier-tiles/ が無ければ available=false で何も描かない */
  private barriers: Barriers | null = null
  /** 送電鉄塔・送電線（K9）。extras/power-tiles/ が無ければ available=false で何も描かない */
  private powerLines: PowerLines | null = null
  /** Shrubs へ渡し済みの入力件数（増えた分だけ addInputs する） */
  private shrubFedTrees = 0
  private shrubFedStrips = 0
  /** setInputs 済みか（evict で減ったら false に戻して全件渡し直す） */
  private shrubFed = false
  /** 公園・緑地・運動場（data/parks/ のタイル遅延読み込み） */
  private parks: ParkSystem | null = null
  private shops: Shops | null = null
  private buildingSigns: BuildingSigns | null = null
  /** 繁華街のビルの屋上の広告塔（buildings/billboards.json） */
  private rooftopBillboards: RooftopBillboards | null = null
  private parking: Parking | null = null
  private facilities: Facilities | null = null
  private autoFacilities: Facilities | null = null
  private poiProps: PoiProps | null = null
  private busStops: BusStops | null = null
  private largeFacilities: LargeFacilities | null = null
  private tollBooths: TollBooths | null = null
  /** 料金所に渡す車の一覧（毎フレーム配列とオブジェクトを作らないよう使い回す） */
  private tollVehicles: TollVehicle[] = []
  /** 車体の映り込みに写さない物の一覧（使い回す） */
  private reflectHide: (THREE.Object3D | null)[] = []
  /** reflectHide から null を除いた一覧（使い回す） */
  private reflectHideFiltered: THREE.Object3D[] = []
  private tollVehiclePool: TollVehicle[] = []
  /** 自動運転に渡す障害物の一覧（使い回す） */
  private autoObstacles: AutoObstacle[] = []
  private landmarks: Landmarks | null = null
  private railway!: Railway
  private terrain: Terrain | null = null
  /** 一般道の信号機（MOB と同じタイミングで変わる） */
  private signals: Signals | null = null
  /** 中央分離帯の先端の二灯式警告灯（交互点滅） */
  private medianWarnings: MedianWarnings | null = null
  private escortLights: EscortLights | null = null
  /** 案内標識（青・緑） */
  private guideSigns: GuideSigns | null = null
  /** 規制標識（道路の規制から自動で立てる） */
  private regSigns: RegSigns | null = null
  /** カントリーサイン（区界・市界・県境の標識。行政界データが無ければ null） */
  private countrySigns: CountrySigns | null = null
  /** 信号無視・一時不停止の検知用（今いる一般道のエッジと、停止線の手前の最低速度） */
  private lastGround: { edge: Edge; minV: number; s: number } | null = null
  /**
   * 青信号を通過したあとの猶予が終わるオドメーター（m）。
   * この範囲内にある信号は信号無視に数えない（交差点内で止まらないための扱いと揃える）
   */
  private signalGraceUntilOdoM = -Infinity
  /** 建物の当たり判定 */
  private buildingCollider!: BuildingCollider
  /** 車のボディに映る景色 */
  private reflection: CarReflection | null = null
  /** 雨で濡れた路面に車が映る反射（高・最高画質のみ） */
  private wetReflection: WetRoadReflection | null = null
  /** 濡れ路面反射に映す系統の一覧（毎フレーム使い回す。G3） */
  private wetSources: WetReflectionSource[] = []
  private wetSourcePool: WetReflectionSource[] = []
  /** ジャンプ直後など、間隔によらず濡れ路面反射を撮り直す印 */
  private wetForceCapture = false
  /**
   * 固定点撮影モードの条件（G13。capturePoints.ts）。URL に cap=1 が
   * 無い通常プレイでは null のまま、以下の撮影用分岐は一切通らない
   */
  private capture: CaptureParams | null = null
  /** 撮影用に当てた設定パッチを元へ戻す関数（保存設定へは書き込まない） */
  private captureSettingsRestore: (() => void) | null = null
  /** 撮影中だけ HUD を隠す注入スタイル（dispose で外す） */
  private captureStyle: HTMLStyleElement | null = null
  /** 水面への平面反射（水面画質2以上のみ。水域の近くでだけ撮る） */
  private waterReflection: WaterReflection | null = null
  /** 平面反射の濃さ（水域に近づくと上がり、離れると下がる） */
  private waterPlanarStrength = 0
  private reflectPos = new THREE.Vector3()
  private buildings!: Buildings
  private env!: Environment
  private player!: PlayerCar
  private traffic!: TrafficRenderer
  private remotes = new RemotePlayers()
  private input = new Input()
  /** ゲームパッド振動（Muse33。強さは操作設定プロファイル） */
  /** FFB要求計算（出力先は未対応のため実機命令は送らない。input/ffb.ts） */
  private ffb = new ForceFeedback()
  private highBeamOn = false
  private prevGearLabel = ''
  private lookBackWas = false
  /** 自動運転（地図で目的地を選んで開始。ブレーキで解除） */
  private autopilot: Autopilot | null = null
  /** ナビ案内（目的地・経路の追跡・コース表示。手動案内と自動運転中の両方で使う） */
  private nav: {
    dest: JumpTarget
    tracker: RouteTracker
    /** 自動運転に紐づく案内か（ブレーキ解除で手動案内に切り替わる） */
    autopilot: boolean
    /** 経路から外れている時間と、最後に再検索を試みた時刻 */
    offTime: number
    replannedAt: number
    /** 再検索に失敗した理由（成功・経路復帰で消える。HUD に出す） */
    replanError: string
  } | null = null
  private routeCourse = new RouteCourse()
  private navHudAt = 0
  /** 他プレイヤーへの自動追従（対象と、最後に経路を引いた目的地・時刻） */
  private follow: { id: number; name: string; userId?: string; destX: number; destZ: number; plannedAt: number; lastX: number; lastZ: number } | null = null
  /** 他プレイヤー視点（視点だけ移り、自分の車はその場に残る） */
  private spectate: { id: number; name: string; userId?: string } | null = null
  /** 信号優先制御の実効色（サーバー／Worker からの更新を写す） */
  private signalControl = new SignalControl()
  /** 優先要求中の進入エッジ（-1 = なし）と、最後に要求を送った時刻 */
  private sigReqEdge = -1
  private lastSigReq = 0
  private noticeUntil = 0
  private centerNoticeUntil = 0
  private autopilotEndUntil = 0
  /** 高速道路にいるか（null = 未判定。スポーン・ジャンプ直後は判定し直す） */
  private onHighway: boolean | null = null
  /** 高速道路に入った地点（料金の直線距離の起点。入った所が分からなければ null） */
  private highwayEntry: { x: number; z: number } | null = null
  /** 今回の高速乗車の入場地点（概算表示の直線距離用。乗り継ぎで区間が切れても変わらない） */
  private highwayTripEntry: { x: number; z: number } | null = null
  /** 今の料金区間が首都高速かそれ以外の高速か（ランプ等で未判別なら null） */
  private highwayTollKind: HighwayTollKind | null = null
  /** 乗り継ぎで確定した区間の直線距離（区分ごと。降りたときにまとめて精算する） */
  private highwayTollSettled: HighwayTollSegments = emptyHighwayTollSegments()
  /** 首都高⇔他高速の乗り継ぎ候補（判定が2秒続いてから区間を切る） */
  private highwayKindPending: { kind: HighwayTollKind; since: number; x: number; z: number } | null = null
  /** 今回の高速乗車で「高速道路に入りました」を表示済みか（料金50コイン分に達してから一度だけ出す） */
  private highwayEntryNoticeShown = false
  /** 出入りの遷移候補（判定が2秒続いてから確定する。並走する一般道を一瞬拾っても降りた扱いにしない） */
  private highwayPending: { on: boolean; since: number; x: number; z: number } | null = null
  /** 配達: 次の依頼が発生する時刻と、提示中の依頼の期限、候補エッジ */
  private nextDeliveryOfferAt = 30
  private deliveryOfferExpiresAt = 0
  /** 集荷・配送先候補の2km空間格子（常駐エッジが変わったら作り直す） */
  private deliveryCandidateGrid: Map<number, Edge[]> | null = null
  private deliveryCandidateSource: Edge[] | null = null
  private deliveryCandidateSourceLength = -1
  /** 立体の建物が入っている地域の判定（建物タイル索引から。集荷・配送先の除外用） */
  private buildingCoverage: BuildingCoverage | null = null
  private deliverySeq = 0
  /**
   * 依頼生成・受注時の経路探索を分割実行するジェネレータ。
   * 配達先が遠いと探索だけで0.5〜2秒かかり、そのまま実行すると
   * 依頼ダイアログが出る瞬間に画面が固まるため、1フレームあたり
   * 数msずつ進めて固まらないようにする（updateDelivery で駆動）
   */
  private pendingOfferGen: Generator<void, { offer: DeliveryOffer; route: PlannedRoute } | null, void> | null = null
  private pendingAcceptGen: Generator<void, void, void> | null = null
  /** 地域再読み込み後のナビ・自動運転・集荷→配達経路の復元（分割実行） */
  private pendingRestoreGen: Generator<void, void, void> | null = null
  /** 復元中にユーザーが案内をクリア・変更したら復元を中止する印 */
  private restoreNavCancelled = false
  /** 提示中・受注中の案件の集荷→配達経路（集荷完了時にナビへそのまま使う） */
  private jobRoute: PlannedRoute | null = null
  /** 仕事API（提示登録・受注・集荷・完了）の通信中か */
  private jobBusy = false
  private deliveryUiAt = 0
  /** 受注中の経過・停止・自動運転距離（表示へは4回/秒だけ写す） */
  private deliveryElapsed = 0
  private deliveryStop = 0
  private deliveryAutoM = 0
  /** 自動運転の到着・解除後に、止まるまでブレーキを保持するか */
  private autoBrakeHold = false
  private conn: Connection | null = null
  /**
   * グラフィック自動設定ベンチマークの実行状態（null = 実行していない）。
   * 実行中はオフライン接続・昼・晴れ・セダン固定で、違反・事故の記録と信号優先要求を止める
   */
  private bench: {
    phase: 'settle' | 'warmup' | 'measure'
    levelIndex: number
    phaseT: number
    frames: number[]
    results: BenchResult[]
    /** オフラインWorkerから最初のMOB配信を受けたか */
    trafficReady: boolean
    saved: { x: number; y: number; z: number; h: number; camera: typeof hud.camera }
  } | null = null
  private timer = new THREE.Timer()
  private accum = 0
  private time = 0
  private raf = 0
  private stats = { frames: 0, last: 0 }
  private lastSend = 0
  private lastStream = -10
  /** 前方優先表示の判定に使ったカメラの向き（大きく回ったら表示を更新し直す） */
  private lastFrontYaw = 0
  /**
   * 周りの読み込み（道路・建物・看板・小物等17系統）の待ち行列。
   * 以前は0.5秒ごとに17系統を同じフレームで一斉に更新していて、各系統が
   * 「1回の更新で数チャンクまで」という上限を持っていても、合計すると
   * そのフレームだけ数十msかかる周期的なカクつきになっていた
   * （平均のCPU/GPU使用率は低く見えるのに画面がカックカクになる主因）。
   * 今は待ち行列に入れて、1フレームあたり数msの予算で少しずつ消化する。
   * 中心・向き・時刻は実行時に読むので、消化中に移動しても古い中心では作らない
   */
  private firstStreamDone = false
  private streamTasks: (() => void)[] | null = null
  private streamQueue: (() => void)[] = []
  private streamCx = NaN
  private streamCz = NaN
  private streamFront: { x: number; z: number } | null = null
  private streamFrontObj = { x: 0, z: 1 }
  private streamLitHour = 12
  /** 消化中に視点が大きく回る等で、終わったらもう1周したいとき */
  private streamRequeue = false
  /** 直近フレームの内訳（長いフレームの切り分けログ用。ms） */
  private frameParts = { stream: 0, region: 0, traffic: 0, reflect: 0 }
  private camPos = new THREE.Vector3()
  private camLook = new THREE.Vector3()
  private camWant = new THREE.Vector3()
  private overSince = 0
  private resizeObserver: ResizeObserver | null = null
  private resizeDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private clock = new GameClock()
  /** 空の見た目に使う時刻（clock.displayHour の写し。補間は GameClock 側） */
  private displayHour = 17
  /** サーバーの時刻を一度でも受け取ったか（初回だけ見た目の時刻も即座に合わせ、
   *  再接続・ベンチ終了では滑らかに寄せるため、接続のたびにリセットしない） */
  private timeSynced = false
  private sky = createSkyState()
  private minimap!: Minimap
  /** 抜き打ちイベントのピンクのビーコン（光の柱＋半径100mの円） */
  private eventBeacon = new EventBeacon()
  /** 配達／タクシーの集荷・配送先ビーコン（完了判定の半径25mの円＋光の柱） */
  private pickupBeacon = new PlaceBeacon(25, 150)
  private dropoffBeacon = new PlaceBeacon(25, 150)
  private lastMinimap = 0
  /** 渋滞区間（サーバー／Worker から2秒ごとに届く） */
  private congestion: CongestionSegment[] = []
  private junctions!: JunctionLabels
  // ドラッグで回した視点（離して少しすると戻る）
  private camYaw = 0
  private camPitch = 0
  private dragId = -1
  private dragX = 0
  /** マウスは逆向き（右にドラッグ = 右を向く）。タッチは画面をつかんで動かす向きのまま */
  private dragSign = 1
  private dragY = 0
  private lastDragAt = -10
  private disposed = false
  private graphicsLost = false
  private shaderErrors = 0
  private peakFrameMs = 0
  private stalls = 0

  /** 位置・アカウント情報を含めず、直近の異常と定期計測を別々に残す。 */
  private recordGraphics(event: string, work = 0): void {
    const periodic = event === 'sample'
    try {
      localStorage.setItem(periodic ? 'shutoko.frameSample' : 'shutoko.graphicsEvent', JSON.stringify({
        event, at: Date.now(), stage: this.loadingStage, work, shaderErrors: this.shaderErrors,
        cpuMs: this.perf.cpu, submitMs: this.perf.render, gpuMs: this.gpuTimer?.emaMs ?? null,
        frameMs: this.perf.frame, peakMs: this.peakFrameMs, stalls: this.stalls,
        low1: this.frameStats.low1Fps(performance.now()), ...this.frameParts, ...this.memorySample(),
        ...(periodic ? { frame: this.frameStats.snapshot(performance.now()), longTasks: this.longTasks.snapshot(), spikes: this.spikeRecorder.snapshot(), uploads: this.uploadQueue.stats() } : {}),
        memory: this.lastMemoryDecision ? {
          level: this.lastMemoryLevel, stage: this.lastMemoryDecision.stage,
          targetStage: this.lastMemoryDecision.targetStage, dominant: this.lastMemoryDecision.dominant,
          heapPressure: this.lastMemoryDecision.heapPressure,
          geometryPressure: this.lastMemoryDecision.geometryPressure,
          texturePressure: this.lastMemoryDecision.texturePressure,
          budgetMb: this.lastMemoryBudget ? Math.round(this.lastMemoryBudget.heapBytes / (1024 * 1024)) : null,
          reason: this.lastMemoryDecision.reason,
        } : null,
        scale: this.dynRes.scale, resizes: this.resizeCount, queued: this.streamQueue.length,
      }))
    } catch { /* ストレージが使えない端末でも続ける */ }
    if (periodic) {
      this.peakFrameMs = 0
      this.stalls = 0
      this.longTasks.reset()
      this.uploadQueue.resetPeaks()
    }
  }
  /** プレイヤー名の変更をゲームサーバーへ送り直す監視（ダイアログを「反映する」以外で閉じた場合や、アカウント同期で名前が替わった場合も追随する） */
  private stopNameWatch: (() => void) | null = null
  private nameSendTimer: ReturnType<typeof setTimeout> | null = null
  /** 省メモリ起動（iPhone、または前回読み込み・プレイ中に落ちた場合）。画質を「低」に固定して始める */
  private memorySaver = false
  /** メモリ予算制の現在の劣化段階（持続的な回復時には段階的に戻す） */
  private reclaimRegistry = new ReclaimRegistry()
  private memoryController = new MemoryPressureController({ reclaimRegistry: this.reclaimRegistry })
  private memoryStage: MemoryStage = 0
  /** 次のメモリ予算チェックまでの残り（秒） */
  private memoryCheckIn = 5
  /** プレイ中セッションフラグ（異常終了検出。memoryGuard.ts） */
  private playSession: PlaySession | null = null
  private playSessionTimer: ReturnType<typeof setInterval> | null = null
  /** セッションフラグの所有権を示す Web Lock の解放関数（別タブ判定用） */
  private playLockRelease: (() => void) | null = null
  /** 別タブがプレイ中だった（セッションフラグはそのタブのもの） */
  private playSessionOtherTab = false
  /** 読み込み段階の所要時間計測（真っ黒・固まりの切り分け用にコンソールへ出す） */
  private loadingStage: LoadingStage | null = null
  private loadingStageAt = 0
  /** 実際に描画まで終わったフレーム数（初回描画の確認用） */
  private renderedFrames = 0
  /** 直近に適用したキャンバスの大きさ・出力倍率（同じ値での再適用＝キャンバスのクリアを避ける） */
  private lastCanvasKey = ''
  /** 直近に適用した内部解像度（ポストプロセスの描画先の大きさ） */
  private lastComposerKey = ''
  /** プレイ中の解像度変更回数（黒いチラ付きの切り分け用にコンソールへ出す） */
  private resizeCount = 0
  private lastLongFrameLogAt = 0
  /** 初回表示に必須でない読み込み（店・施設・看板等）。表示開始後に1つずつ実行する */
  /**
   * release は、そのタスクで使い終わる解析済みJSONのURL。範囲拡大で
   * 点データが数倍になると、全タスク分をキャッシュに溜めてから解放する
   * 形ではピークメモリが膨らむため、使い終わった分から逐次解放する
   * （店データのように後段でも使うものは含めない）
   */
  private deferredTasks: { label: string; run: () => Promise<void>; release?: string[] }[] = []
  /** プレイ画面が出たあとの最終処理（遅延読み込み＋周囲タイル生成）の完了判定 */
  private finalLoading: FinalLoadingTracker | null = null
  private deferredTotal = 0
  private deferredDone = 0
  /** 部品を追加したあと、周囲の全系統をひととおり更新し終えたか */
  private sweepGate = new StreamSweepGate()
  /** 最終処理の推移の記録。完了・打ち切り後も finalLoadingReport で読めるよう残す（固定長） */
  private finalLoadingDiag: FinalLoadingDiagnostics | null = null
  private finalLoadingResult: FinalLoadingReport | null = null
  /** 残作業の内訳（FINAL_WORK_NAMES と同じ並び。毎フレーム使い回す） */
  private finalWork = new Float64Array(FINAL_WORK_NAMES.length)
  /** 直前のフレーム間隔（ms）。単発の引っかかりと、続く低fpsの区別に使う */
  private prevFrameMs = 0

  constructor(private container: HTMLElement) {
    // 性能調査用: localStorage の shutoko.debug が '1' のときだけ、開発者ツールから
    // window.__shutoko でゲームの中身（シーン・各部品）を見られるようにする（通常は何もしない）
    try {
      if (localStorage.getItem('shutoko.debug') === '1') {
        const w = window as unknown as { __shutoko?: unknown; __THREE?: unknown }
        w.__shutoko = this
        w.__THREE = THREE
      }
    } catch {
      // localStorage が使えない環境では何もしない
    }
    this.watchPlayerName()
  }

  /** プレイヤー名が変わったら、接続中のゲームサーバーへ少し待って送り直す（入力途中の連投をまとめる） */
  private watchPlayerName(): void {
    this.stopNameWatch = watch(
      () => settings.playerName,
      () => {
        if (this.nameSendTimer) clearTimeout(this.nameSendTimer)
        this.nameSendTimer = setTimeout(() => {
          this.nameSendTimer = null
          if (this.disposed || this.bench || !this.player) return
          this.conn?.sendPlate(settings.playerName, settings.carModel, settings.plate, settings.carColor, settings.carOptions)
        }, 300)
      },
    )
  }

  /** 読み込み進捗を進める（単調増加）。label を渡すと作業名も変える */
  private setLoading(stage: LoadingStage, ratio: number, label?: string): void {
    if (this.graphicsLost || this.disposed) return
    if (this.loadingStage !== stage) {
      const now = performance.now()
      if (this.loadingStage) {
        console.info(`[読み込み] ${this.loadingStage}: ${Math.round(now - this.loadingStageAt)}ms`)
      }
      this.loadingStage = stage
      this.loadingStageAt = now
    }
    if (label) hud.loading = label
    hud.loadingProgress = monotonicProgress(hud.loadingProgress, stageProgress(stage, ratio))
    // どこまで読めたかを残す。タブがメモリ不足で落ちたら次回これを見て
    // 省メモリ（低画質）で起動し直す。正常に走り始めたら消す
    try {
      localStorage.setItem(
        'shutoko.loadingCheckpoint',
        JSON.stringify({ stage, percent: Math.round(hud.loadingProgress * 100), label: hud.loading }),
      )
    } catch {
      // 保存できなくても読み込みは続ける
    }
  }

  /** 同期処理の合間に描画を挟み、プログレスバーが止まって見えないようにする */
  private async yieldToPaint(): Promise<void> {
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (!done) {
          done = true
          resolve()
        }
      }
      requestAnimationFrame(() => requestAnimationFrame(finish))
      setTimeout(finish, 100)
    })
  }

  /**
   * 固定点撮影モード（G13。capturePoints.ts）の開始判定。URL に cap=1 が
   * 無ければ何もしない（通常プレイは従来どおり）。条件が不正なら撮影に
   * 入らずコンソールへ出す（黙って別の条件で撮らない）。
   * 設定パッチは一時条件なので保存設定へ書き込まない: 当てる前の値を
   * 控え、撮影中は settings の保存（state.ts の deep watch が
   * localStorage へ書く）を止め、dispose で値を戻してから保存し直す。
   * 途中でタブを閉じても localStorage には撮影前の設定が残る。
   */
  private beginCaptureMode(): void {
    let search = ''
    try {
      search = location.search
    } catch {
      return
    }
    const { params, issues } = decodeCaptureQuery(search)
    if (!params) return
    if (issues.length > 0) {
      console.error('[撮影] 条件が不正なため撮影モードに入りません:', issues.join(' / '))
      return
    }
    this.capture = params
    const patch = captureSettingsPatch(params)
    const record = settings as unknown as Record<string, unknown>
    const saved: Record<string, unknown> = {}
    for (const key of Object.keys(patch)) saved[key] = record[key]
    let origSetItem: typeof localStorage.setItem | null = null
    try {
      origSetItem = localStorage.setItem.bind(localStorage)
      const orig = origSetItem
      localStorage.setItem = (key: string, value: string) => {
        if (key !== 'shutoko.settings.v1') orig(key, value)
      }
    } catch {
      origSetItem = null
    }
    Object.assign(settings, patch)
    this.captureSettingsRestore = () => {
      Object.assign(settings, saved)
      if (origSetItem) {
        localStorage.setItem = origSetItem
        try {
          origSetItem('shutoko.settings.v1', JSON.stringify(settings))
        } catch {
          // 保存できなくても撮影前の値には戻っている
        }
      }
    }
    // 天候の初期値を即時に合わせる（以後は毎フレーム固定する）
    const blends = weatherBlends(params)
    this.serverWeather = blends.gameWeather
    this.cloudBlend = blends.cloudBlend
    this.rainBlend = blends.rainBlend
    this.wetBlend = blends.wetBlend
    this.clock.setHour(params.hour, 0, true)
    this.displayHour = params.hour
    this.windTarget = { dir: 0, speed: 0, gust: 0 }
    this.windGust = 0
    // HUD・ボタン・クレジット等を隠す（読み込み画面だけ残す）。
    // プレイ画面の部品構成は PlayPage.vue（.play > .view + HUD類）
    const play = this.container.parentElement
    if (play && play !== document.body) {
      play.classList.add('capture-mode')
      const style = document.createElement('style')
      style.textContent =
        '.capture-mode > *:not(.view):not(.loading) { display: none !important; }'
      document.head.appendChild(style)
      this.captureStyle = style
    }
    console.info(
      `[撮影] 固定点撮影モード: ${params.pointId ?? '自由指定'} ` +
        `lat=${params.lat} lon=${params.lon} hdg=${params.headingDeg} pitch=${params.pitchDeg} ` +
        `fov=${params.fovDeg} hour=${params.hour} wx=${params.weather} wet=${params.wet} ` +
        `doy=${params.dayOfYear} q=${params.quality} seed=${params.seed} road=${params.roadKind}`,
    )
  }

  /** 撮影モードの後片付け（dispose から呼ぶ。通常プレイでは何もしない） */
  private endCaptureMode(): void {
    if (!this.capture) return
    this.capture = null
    this.container.parentElement?.classList.remove('capture-mode')
    this.captureStyle?.remove()
    this.captureStyle = null
    this.captureSettingsRestore?.()
    this.captureSettingsRestore = null
  }

  /**
   * 撮影モードで車をアンカー（carLat/carLon、無ければカメラ位置）の
   * 道路へ置く。roadKind='motorway' の点は首都高エッジだけを候補にし、
   * 下道へ寄らないようにする。料金は取らない（free）。
   * 候補が見つからなければその場に留め、コンソールへ出す
   * （カメラ位置・時刻・天候の固定はそのまま効く）。
   */
  private placeCaptureCar(): void {
    const cap = this.capture
    if (!cap) return
    const anchor = captureAnchorXz(cap)
    const target = this.findJump(anchor.x, anchor.z, cap.roadKind, 1000)
    if (target) {
      this.jumpTo(target, true, true)
      console.info(
        `[撮影] 車アンカー: ${target.name}（edge ${target.edgeId}、指定地点から${Math.round(target.distance)}m）`,
      )
    } else {
      console.warn(
        `[撮影] 車アンカー付近（半径1000m、road=${cap.roadKind}）に道路が見つかりません。` +
          '座標の精密化が必要です（カメラ固定は継続します）',
      )
      this.camPos.set(anchor.x, this.player.position.y + cap.cameraHeightM, anchor.z)
    }
    // 自車は実写側に無いものとして写さない（カメラは車から切り離してある）
    this.player.object.visible = false
  }

  async start(): Promise<void> {
    // 固定点撮影（G13）はタイル常駐中心を決める前に読む
    this.beginCaptureMode()
    hud.loadingProgress = 0
    hud.loadingDetail = ''
    hud.finalLoading = false
    hud.finalLoadingProgress = 0
    hud.finalLoadingDetail = ''
    // 前回の読み込みが途中で終わっていたら（メモリ不足でタブが落ちた等）、
    // 今回は省メモリで起動する。iPhone はタブのメモリ上限が厳しいため
    // 最初から省メモリにする（97%「仕上げ中」で落ちる報告への対策）。
    // 読み込み不良・異常終了で省メモリになった場合は、設定の画質
    // プルダウンも「低」に合わせておく（実際の起動画質と表示が
    // 食い違わないように。後から設定で上げ直せる）。
    // プレイ中セッションフラグが残っている場合も同じく省メモリにする
    // （走行中OOMは読み込みチェックポイントが消えた後に起きるため、
    // プレイ中全体を覆うフラグで拾う。Android も対象。memoryGuard.ts）
    let prevCheckpoint = ''
    try {
      const raw = localStorage.getItem('shutoko.loadingCheckpoint')
      if (raw) {
        const cp = JSON.parse(raw) as { percent?: number; label?: string }
        prevCheckpoint = `${cp.percent ?? '?'}%「${cp.label ?? ''}」`
      }
    } catch {
      // 読めなければ通常起動
    }
    // 別タブがプレイ中なら、そのタブのセッションフラグを異常終了と
    // みなさない（Web Lock が取れなければ別タブが生きている）
    this.playSessionOtherTab = !(await this.acquirePlayLock())
    let prevSession: PlaySession | null = null
    if (!this.playSessionOtherTab) {
      try {
        prevSession = parsePlaySession(localStorage.getItem(PLAY_SESSION_KEY))
      } catch {
        // 読めなければ通常起動
      }
      if (!isAbnormalPlaySession(prevSession, Date.now())) prevSession = null
    }
    // R3: 異常終了フラグの残留だけでは省メモリにしない（強制終了・更新
    // タイミングでも残り、高性能PCが低予算に落ちて段階4へ張り付く経路
    // だった）。メモリ起因らしい場合と読み込み中チェックポイント残留
    // のときだけ省メモリにする。設定の画質は書き換えない（永続設定を
    // 勝手に低へ落とすと次回以降も低予算が続くため。今回だけ実行時
    // 省メモリにし、設定で上げ直せる）
    const memoryCrash = isMemoryRelatedAbnormalSession(prevSession)
    this.memorySaver = !this.capture && (isIPhone() || prevCheckpoint !== '' || memoryCrash)
    this.setLoading('prepare', 0, '準備中…')
    this.quality = this.memorySaver ? { ...QUALITY.low } : resolveQuality(settings.quality, settings.customQuality)
    if (this.memorySaver) {
      hud.loadingDetail = prevCheckpoint
        ? `前回は読み込み${prevCheckpoint}で終了したため、省メモリ（低画質）で起動しています`
        : prevSession
          ? `前回はメモリ逼迫のまま終了したため、省メモリ（低画質）で起動しています（前回画質: ${prevSession.quality || '不明'}${prevSession.heapMb >= 0 ? `、JSヒープ約${Math.round(prevSession.heapMb)}MB` : ''}）。画質は設定で上げられます`
          : 'iPhone 向けに省メモリ（低画質）で起動しています。画質は設定で上げられます'
    }
    this.renderer = new THREE.WebGLRenderer({
      // 最終出力はポストプロセス最後のフルスクリーンクアッド1枚なので、
      // 既定フレームバッファの MSAA は見た目に寄与せず、出力解像度分の
      // マルチサンプル解決とメモリを毎フレーム払うだけになる（最高画質で
      // 有効だった）。AA は描画先側の MSAA＋SMAA が担うため常に切る
      antialias: false,
      powerPreference: 'high-performance',
      stencil: true,
      // 画面は常に不透明（空・地面で全面が埋まる）。three.js の既定も
      // false だが、意図が分かるよう明示する
      alpha: false,
      // 高・最高では合成後も描画バッファを保持する。描画先の再確保や
      // コンテナサイズ変化でバッファが作り直された直後、GPU が忙しいと
      // クリア済み・半分だけのバッファが提示されて黒くチラ付くことが
      // あるため、直前の絵を残す（quality.ts の
      // preserveDrawingBufferFor 参照。低・中はコピーコストを避けて
      // 保持しない）
      preserveDrawingBuffer: preserveDrawingBufferFor(this.quality),
    })
    // クリア色は真っ黒ではなく夜空寄りの色にする。解像度変更等で
    // クリア済みのキャンバスが一瞬見えても、真っ黒なチラ付きにならない
    this.renderer.setClearColor(0x0a1020, 1)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.info.autoReset = false
    this.gpuTimer = new GpuTimer(this.renderer)
    // シーングラフの行列更新は1フレーム1回だけにする（反射描画のたびに
    // 全走査が繰り返されるのを避ける。rendering/frameRender.ts）
    useManualMatrixUpdate(this.scene)
    this.longTasks.start()
    // 影の仕組みは常に有効にしておき、影を落とすかどうかは光の側で切り替える
    this.renderer.shadowMap.enabled = true
    // 影マップは毎フレームではなく間隔を空けて更新する（軽量化）
    this.renderer.shadowMap.autoUpdate = false
    this.renderer.shadowMap.needsUpdate = true
    // three.js 0.187 では PCFSoft が削除され PCF へ書き換わるため、
    // 希望値を実態に合わせる（画質変更ごとの全マテリアル再コンパイル回避。
    // rendering/shadowType.ts）
    this.renderer.shadowMap.type = shadowMapTypeFor(this.quality)
    setCarTextureScale(this.quality.textureScale)
    setTextureScale(this.quality.textureScale)
    // シェーダーが GPU で動かなかったとき：理由をコンソールに出し、ビルなら単色に切り替える
    this.renderer.debug.onShaderError = (gl, program, vs, fs) => {
      const log = `${gl.getShaderInfoLog(vs) ?? ''}\n${gl.getShaderInfoLog(fs) ?? ''}`.trim()
      this.shaderErrors++
      if (this.shaderErrors <= 3) {
        console.error('[シェーダー] コンパイルに失敗しました:', log, gl.getProgramInfoLog(program))
        this.recordGraphics('shader')
      }
      if (gl.getShaderSource(fs)?.includes('pickStyle')) this.buildings?.useFallbackMaterial(log)
    }
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      if (this.disposed || this.graphicsLost) return
      // gpuOnly で転送後の CPU 配列を解放済み。壊れたシーンを再描画しない。
      this.graphicsLost = true
      cancelAnimationFrame(this.raf)
      this.recordGraphics('context-lost')
      hud.loading = 'GPU の描画が停止しました'
      hud.loadingDetail = '省メモリ設定で再読み込みすると、街と車両を再構築できます。'
      hud.loadingProgress = -1
      hud.finalLoading = false
    })
    this.container.appendChild(this.renderer.domElement)
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.touchAction = 'none'
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.onPointerUp)

    this.setLoading('prepare', 1)
    this.setLoading('networkFetch', 0, '道路データを読み込み中…')
    // タイル分割データがあれば近傍タイル＋粗い全体グラフだけを常駐させる
    // （一都三県拡大で全域構築ヒープが収まらなくなる対策）。中心は
    // 地域再読み込みで残した位置、保存位置、なければ新規スポーン地点。
    // 新規スポーン地点は全11件（行幸通り＋10件）からランダムに選ぶが、
    // 赤羽・葛西臨海公園のように原点から遠い地点は、読み込み前に決めて
    // その地点を中心にタイルを読まないとスポーン先の道路が常駐しない
    // 撮影モードでは車アンカーを最優先にし、保存位置・新規スポーン・
    // 地域再読み込み位置は使わない（地域位置は消費せず次回へ残す）
    const captureAnchor = this.capture ? captureAnchorXz(this.capture) : null
    const regionPos = this.capture ? null : takeRegionPos()
    const savedPos = accountProgress.position
    this.newSpawnPoint =
      !this.capture && !regionPos && !validSavedPosition(savedPos) ? pickSpawnPoint() : null
    const tileCenter =
      captureAnchor ??
      regionPos ??
      (validSavedPosition(savedPos)
        ? { x: savedPos.x, z: savedPos.z }
        : this.newSpawnPoint
          ? spawnAnchorXz(this.newSpawnPoint)
          : { x: 0, z: 0 })
    // 地域再読み込みで残した継続状態があれば、ナビ・配達の目的地まわりも
    // 常駐させる（目的地エッジが常駐外だと経路探索が失敗するため）。
    // ここでは消さず、復元時に takeRegionResume で取り出す
    const resumePeek = this.capture
      ? null
      : peekRegionResume(Date.now(), account.user?.userId ?? '')
    // ネットワーク取得と並行に、後段で要る取得を先に走らせる。
    // 従来はネットワーク→アセット→地形→setback→境界→出口が全部直列で、
    // 取得待ちだけで数秒積み上がっていた（普通のパソコンでも起動が重い一因）
    const assetsPromise = preloadRegisteredAssets()
    const terrainPromise = Terrain.load(`${DATA}/terrain`, tileCenter)
    const boundariesPromise = loadJsonCached<BoundaryData>(`${DATA}/extras/boundaries.json`)
    const exitsPromise = loadJsonCached<{ exits: ExitInfo[] }>(`${DATA}/extras/exits.json`)
    const roadsidePromise = fetch(`${DATA}/road/setback.bin`)
      .then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : null))
      .catch(() => null)
    const tileNet = await loadTileNetwork(
      DATA,
      tileCenter,
      (ratio) => this.setLoading('networkFetch', ratio),
      resumeExtraCenters(resumePeek),
    )
    let data: NetworkData
    let netOpts:
      | { partial: boolean; totalEdges?: number; totalAllEdges?: number; focus?: { x: number; z: number; radius: number } }
      | undefined
    if (tileNet) {
      data = tileNet.data
      this.tileNet = tileNet
      this.tileCenter = tileNet.center
      netOpts = {
        partial: true,
        totalEdges: tileNet.manifest.totalEdges,
        totalAllEdges: tileNet.manifest.totalAllEdges,
        // 交差点形状・道路索引は中心7kmだけ計算する。走行中は詳細タイルの
        // 先読みに合わせて extendJunctions で範囲を広げ、遠方分は破棄する。
        // 粗グラフ全域（一都三県で約13.4万本）ぶんの交差点計算を
        // 起動時に払わない
        focus: { x: tileNet.center.x, z: tileNet.center.z, radius: 7000 },
      }
      if (regionPos) saveRegionPos(regionPos)
    } else {
      const res = await fetchNetworkWithProgress(
        `${DATA}/road/network`,
        decodeNetwork,
        (ratio) => this.setLoading('networkFetch', ratio),
        () => this.setLoading('networkParse', 0, '道路データを解析中…'),
      )
      if (!res.ok || !res.data) {
        hud.loading = '道路データがありません（npm run data で作成してください）'
        hud.loadingProgress = -1
        return
      }
      data = res.data
    }
    if (this.disposed) return
    this.setLoading('networkParse', 1)
    // 外部アセット（GLB・PBR・スカイボックス）の先読み。地形・道路・小物が
    // 組み立て時に登録済みアセットを引くため、それより前に済ませる。
    // 登録簿が空なら何もしない。失敗した要素は手続き生成にフォールバックする
    await assetsPromise
    this.setLoading('terrain', 0, '地形を読み込み中…')
    this.terrain = await terrainPromise
    this.setLoading('terrain', 1)
    this.setLoading('networkBuild', 0, '道路を組み立て中…')
    await this.yieldToPaint()
    this.net = new RoadNetwork(data, netOpts)
    // 道路の高さに地形の標高を足す（路面・物理・MOB の描画がすべて合う）。
    // データ作成時に標高込みで高さを決めてある（data.terrain がある）ときは足さない
    if (this.terrain && !data.terrain) applyTerrainToNetwork(this.net, this.terrain)
    this.index = new RoadIndex(this.net)
    // 道路と建物のすき間（広い歩道・植樹帯を決める。なければ標準の歩道のまま）
    await loadRoadside(this.net, `${DATA}/road/setback.bin`, roadsidePromise)
    this.setLoading('networkBuild', 1)

    this.setLoading('environment', 0, '街並みを組み立て中…')
    await this.yieldToPaint()
    const waterUrl = `${DATA}/water`
    this.env = new Environment(
      this.scene,
      this.renderer,
      waterUrl,
      this.terrain,
      // landuse.json（約35MB）は初回表示後の遅延読み込み（deferredTasks）
      '',
      this.quality.envSize,
    )
    this.env.setShadows(this.quality.shadows, this.quality.shadowMapSize, this.quality.shadowRadius)
    // スカイボックスが登録されていれば空を差し替える（昼夜・天気の空変化は止まる）
    const skybox = cachedSkyboxTexture()
    if (skybox) {
      this.scene.background = skybox
      this.env.sky.visible = false
    }
    this.scene.add(this.weatherFx.root)
    this.weatherFx.setCount(this.effectiveWeather() === 'rain' ? this.quality.rainParticles : 0)
    this.minimap = new Minimap(this.net, waterUrl, `${DATA}/rail/rail.json`, `${DATA}/rail/stations.json`, `${DATA}/landuse/landuse.json`, `${DATA}/extras/subway.json`, true, `${DATA}/bldg/index.json`)
    this.junctions = new JunctionLabels(this.net, this.index)
    this.scene.add(this.junctions.root)
    this.scene.add(this.eventBeacon.group)
    this.scene.add(this.routeCourse.group)
    this.scene.add(this.pickupBeacon.group)
    this.scene.add(this.dropoffBeacon.group)
    // 全体地図は10回/秒描き直すため、静的レイヤーはキャッシュして貼り付け＋
    // 動的要素（MOB・渋滞・プレイヤー）だけを毎回描く（/view と同じ cacheStatic。
    // 有効化しないと一都三県級では道路・土地利用・水面の全再描画が定常負荷になる）
    ui.worldMap = new WorldMap(this.net, waterUrl, `${DATA}/rail/rail.json`, `${DATA}/rail/stations.json`, `${DATA}/landuse/landuse.json`, `${DATA}/extras/subway.json`, { cacheStatic: true, deferLayers: true, buildingIndexUrl: `${DATA}/bldg/index.json` })
    // 店・施設・看板・駐車場は初回表示に必須ではないので、プレイ画面が出た後に
    // 1つずつ読み込む。以前はアイドル時に全部同時に読み始めていて、仕上げ・
    // 初回描画（シェーダーコンパイルとテクスチャ転送）と重なり、iPhone 11 の
    // 読み込み97%付近のメモリピークの一因になっていた
    // 行政界は道路組み立て時に作るが、信号機の形（都内／道府県）の判定でも使う
    let boundaries: BoundaryIndex | null = null
    this.deferredTasks = [
      { label: '信号機を組み立て中…', run: async () => {
        // 信号柱・中央分離帯警告灯の配置計画は全常駐エッジ分（粗グラフ含む）
        // なめるため初回表示後に回す（2026-12-24 起動軽量化。信号の色・
        // MOB停止はサーバー計算が正で、柱が出るまでは見た目だけ欠ける）
        if (!this.disposed) {
          this.signals = new Signals(this.net, boundaries)
          this.scene.add(this.signals.root)
          this.medianWarnings = new MedianWarnings(this.net, this.roads.layout)
          this.scene.add(this.medianWarnings.root)
          // エスコートライト（実在2区間のみ。位相は共通時刻でGPU計算）
          this.escortLights = new EscortLights(this.net, this.roads.layout)
          this.escortLights.setQuality(this.quality.lite)
          this.scene.add(this.escortLights.root)
        }
      } },
      { label: '土地利用と鉄道を読み込み中…', run: async () => {
        // landuse.json（約35MB）・rail.json（約10MB）は取得・JSON解析・
        // ジオメトリ構築が重いため初回表示後に回す（出るまでは色分け・
        // 線路なしで走れる。地図の土地利用・鉄道レイヤーもここで開始）
        this.env.loadLandUse(`${DATA}/landuse/landuse.json`)
        this.minimap.startDeferredLayers()
        ui.worldMap?.startDeferredLayers()
        this.railway.start()
      } },
      { label: '公園と運動場を読み込み中…', run: async () => {
        // 公園内部構造（野球場・園路・樹林・防球ネット）は data/parks/ の
        // 1kmタイルを近傍だけ遅延読み込みする。データが無い場所では
        // 土地利用面のまま（フォールバック）。docs/r3-muse-parks.md
        if (!this.disposed && !this.parks) {
          this.parks = new ParkSystem({
            baseUrl: `${DATA}/parks`,
            terrain: this.terrain,
            net: this.net,
            quality: this.parkQuality(),
          })
          this.parks.setMemoryStage(this.memoryStage)
          this.scene.add(this.parks.group)
          this.parks.start()
        }
      } },
      { label: '標識を組み立て中…', run: async () => {
        if (!this.disposed) {
          const exitsData = await exitsPromise
          if (this.disposed) return
          this.guideSigns = new GuideSigns(this.net, this.roads.layout, exitsData?.exits ?? [], boundaries, {
            focus: { x: this.streamCx, z: this.streamCz, front: this.streamFront },
            // K3 essential hook: 計画開始時点の画質段階を渡す
            heroJctQuality: heroJctQualityFor(this.quality.detailRadius, this.quality.lite),
          })
          this.scene.add(this.guideSigns.root)
          // 案内標識の計画は独自の rAF で進む。時間を共通予算へ申告する
          const signJobs = this.guideSigns['queue']
          const pumpSigns = signJobs.pump.bind(signJobs)
          signJobs.pump = (budgetMs) => this.offFrame.run('案内標識', () => pumpSigns(budgetMs))
          this.regSigns = new RegSigns(this.net)
          this.scene.add(this.regSigns.root)
          if (!boundaries) {
            const boundaryData = await boundariesPromise
            boundaries = boundaryData?.areas?.length ? new BoundaryIndex(boundaryData) : null
          }
          if (boundaries) {
            this.countrySigns = new CountrySigns(this.net, boundaries)
            this.scene.add(this.countrySigns.root)
          }
        }
      } },
      { label: '小物を組み立て中…', run: async () => {
        if (!this.disposed) {
          this.props = new Props({
            net: this.net,
            terrain: this.terrain,
            shopsUrl: `${DATA}/shops/shops.json`,
            propDensity: this.quality.propDensity,
            treeDensity: this.quality.treeDensity,
          })
          this.scene.add(this.props.group)
          // 低木・植栽帯（G10）は街路樹の足元を埋める追加レイヤー。
          // 入力は Props の配置記録（受理された街路樹と植樹帯区間）
          this.shrubs = new Shrubs({ treeDensity: this.quality.treeDensity, lite: this.quality.lite })
          this.scene.add(this.shrubs.group)
          this.syncShrubInputs()
        }
      } },
      { label: '住所データを読み込み中…', run: async () => {
        // 住所引き（抜き打ちイベント・配達／タクシー依頼の場所表示用。約92KB）
        await preloadAddress(`${DATA}/extras/address.json`)
      } },
      { label: '店の看板を読み込み中…', run: async () => {
        const shops = await Shops.load(`${DATA}/shops/shops.json`, this.net, this.terrain)
        if (shops && !this.disposed) {
          this.deferShopTiles(shops)
          this.shops = shops
          this.scene.add(shops.group)
        }
        // 街のにぎやかさ（店の密度と種類から。繁華街のビルほど看板・広告・派手な外装が増える）
        const bustle = await loadBustle(`${DATA}/shops/shops.json`)
        if (bustle && this.buildings && !this.disposed) {
          setBuildingBustle(
            this.buildings.material,
            bustleTexture(bustle),
            bustle.originX,
            bustle.originZ,
            bustle.w * bustle.cell,
            bustle.h * bustle.cell,
          )
        }
      } },
      { label: '駐車場を読み込み中…', run: async () => {
        // コインパーキング（地面・白線・会社看板。データがなければ何も出ない）
        const parking = await Parking.load(`${DATA}/parking/parking.json`, this.net, this.terrain)
        if (parking && !this.disposed) {
          this.parking = parking
          this.scene.add(parking.group)
        }
      } },
      { label: '施設の看板を読み込み中…', run: async () => {
        // 学校・郵便局・警察・病院などの施設名看板（データがなければ何も出ない）
        const facilities = await Facilities.load(`${DATA}/facilities/facilities.json`, this.net, this.terrain)
        if (facilities && !this.disposed) {
          this.deferFacilityTiles(facilities)
          this.facilities = facilities
          this.scene.add(facilities.group)
        }
      } },
      { label: 'ガソリンスタンド等を読み込み中…', run: async () => {
        // ガソリンスタンド・ディーラー・整備工場（データがなければ何も出ない）
        const auto = await Facilities.load(`${DATA}/facilities/auto.json`, this.net, this.terrain, false)
        if (auto && !this.disposed) {
          this.deferFacilityTiles(auto)
          this.autoFacilities = auto
          this.scene.add(auto.group)
        }
      } },
      { label: 'バス停・小物を読み込み中…', run: async () => {
        // バス停のポール＋名前入り看板。小物 POI のバス停（名前なしの緑の箱）と
        // 二重にならないよう、こちらが読めたら PoiProps 側のバス停 k=19 は出さない。
        // 点データは1kmタイルの遅延読み込み（L2）。バス停は生成側で
        // bus_stop だけに絞った extras/bus-tiles/ を近傍分だけ読む
        // （manifest が無い旧データでは bus-*.json 一括へフォールバック）
        const bus = await BusStops.load(`${DATA}/extras/bus.json`, this.net, this.terrain)
        if (bus && !this.disposed) {
          this.busStops = bus
          this.scene.add(bus.group)
        }
        const poi = await PoiProps.load(`${DATA}/facilities/poi.json`, this.net, this.terrain, bus ? [19] : [])
        if (poi && !this.disposed) {
          this.poiProps = poi
          this.scene.add(poi.group)
        }
      } },
      { label: '生垣・フェンスを読み込み中…', run: async () => {
        // 生垣・フェンス・門（G8）は extras/barrier-tiles/ の近傍タイルだけ
        // 遅延読み込みする。manifest が無い旧データでは available=false の
        // まま何も描かず、全域 barrier.json の一括読み込みへは落とさない。
        // 固定点撮影でも世界の詳細として表示する（隠さない）
        const barriers = await Barriers.load(
          `${DATA}/extras/barrier.json`, this.terrain, this.net, this.barrierQualityLevel(),
        )
        if (this.disposed) { barriers.dispose(); return }
        this.barriers = barriers
        this.scene.add(barriers.group)
        // 読み込み中に画質が変わっていた場合に備え、現在の画質で合わせ直す
        barriers.setQuality(this.barrierQualityLevel(), this.quality.lite)
        if (Number.isFinite(this.streamCx)) {
          barriers.update(this.streamCx, this.streamCz, this.quality.detailRadius, this.streamFront)
        }
      } },
      { label: '送電鉄塔を読み込み中…', run: async () => {
        // 送電鉄塔・送電線（K9）は extras/power-tiles/ の近傍タイルだけ
        // 遅延読み込みする。manifest が無い旧データでは available=false の
        // まま何も描かず、全域 power.json の一括読み込みへは落とさない。
        // 固定点撮影でも世界の詳細として表示する（隠さない）
        const power = await PowerLines.load(
          `${DATA}/extras/power.json`, this.terrain, this.barrierQualityLevel(),
        )
        if (this.disposed) { power.dispose(); return }
        this.powerLines = power
        this.scene.add(power.group)
        power.setQuality(this.barrierQualityLevel(), this.quality.lite)
        if (Number.isFinite(this.streamCx)) {
          power.update(this.streamCx, this.streamCz, this.quality.detailRadius, this.streamFront)
        }
      } },
      { label: '大型施設の外装を読み込み中…', run: async () => {
        // 大型施設の建物全体外装（ドンキ・イオン・ヨーカドー等。データがなければ何も出ない）
        const large = await LargeFacilities.load(`${DATA}/facilities/large.json`, this.terrain)
        if (large && !this.disposed) {
          this.largeFacilities = large
          this.scene.add(large.group)
        }
      } },
      { label: '建物名の看板を読み込み中…', run: async () => {
        // 名前付き建物の看板
        const signs = await BuildingSigns.load(`${DATA}/buildings/signs.json`, this.terrain)
        if (signs && !this.disposed) {
          this.buildingSigns = signs
          this.scene.add(signs.group)
        }
      } },
      { label: '屋上の広告塔を読み込み中…', run: async () => {
        // 繁華街のビルの屋上の広告塔（データがなければ何も出ない）
        const boards = await RooftopBillboards.load(`${DATA}/buildings/billboards.json`, this.terrain)
        if (boards && !this.disposed) {
          this.rooftopBillboards = boards
          this.scene.add(boards.group)
        }
      } },
    ]
    this.setLoading('environment', 1)
    this.setLoading('roads', 0, '道路を組み立て中…')
    await this.yieldToPaint()
    // 行政界（カントリーサインと東京都道の緑ガードレール判定用。約180KB。
    // 無ければ標識なし・ガードレールは白いまま）
    const boundaryData = await boundariesPromise
    boundaries = boundaryData?.areas?.length ? new BoundaryIndex(boundaryData) : null
    this.roads = new RoadBuilder(this.net, {
      lightPools: this.quality.lightPools,
      terrain: this.terrain,
      boundaries,
    })
    this.scene.add(this.roads.root)
    this.pedestrians = new Pedestrians(this.net)
    this.scene.add(this.pedestrians.group)
    this.gpuUploader = new GpuUploader(this.renderer)
    this.uploadGate = new UploadGate(this.gpuUploader, this.uploadQueue, this.uploadLedger)
    this.roadSlicer = new RoadTileSlicer({
      roads: this.roads, queue: this.uploadQueue, uploader: this.gpuUploader, ledger: this.uploadLedger,
      onTile: () => this.refreshRoadTiles(),
    })
    this.setLoading('roads', 1)
    this.setLoading('propsRailway', 0, '小物と鉄道を組み立て中…')
    await this.yieldToPaint()
    // 小物・街路樹・駐車車両の自動配置は初回表示後の遅延読み込み
    // （deferredTasks。全常駐エッジ分の配置計画が起動直後だと重い）
    this.collectRoadMaterials()
    await this.yieldToPaint()
    this.railway = new Railway(`${DATA}/rail/rail.json`, this.terrain, this.roads.layout.occupancy, true)
    this.scene.add(this.railway.root)

    this.setLoading('propsRailway', 1)
    this.setLoading('buildings', 0, '建物を読み込み中…')
    await this.yieldToPaint()
    this.buildings = new Buildings(`${DATA}/bldg`, this.terrain)
    // 建物の反映は Worker の返答ごとにフレームの外で走る。反映そのものは止めず、
    // かかった時間を次のフレームの予算から引き、形状の転送だけを共通予算で分ける
    const applyBuildings = this.buildings['drainApply'].bind(this.buildings)
    this.buildings['drainApply'] = (fromTimer) => this.offFrame.run('建物の反映', () => applyBuildings(fromTimer))
    this.uploadGate?.watch(this.buildings.root, '建物の転送', () => this.streamFocus())
    await this.buildings.init()
    // 配達・タクシーの集荷地点／配送先を、立体の建物が入っていない地域に
    // 選ばないための判定（地図のグレーアウト・サーバーイベントと同じ判定。
    // 索引が読めなければ null のまま従来どおり選ぶ）
    this.buildingCoverage = this.buildings.index.length
      ? new BuildingCoverage({ tileSize: this.buildings.tileSizeM, tiles: this.buildings.index })
      : null
    this.scene.add(this.buildings.root)
    // ランドマーク（登録簿＋型別生成器。PLATEAU の建物と二重にならないよう hide 楕円内は描かない）
    this.landmarks = new Landmarks(this.terrain)
    this.scene.add(this.landmarks.group)
    // 料金所（キャノピー・ブース・バー。車線は空洞。被っていた PLATEAU 建物は
    // buildingGeometry が料金所ゾーン判定で描かない）
    this.tollBooths = new TollBooths(this.net)
    this.scene.add(this.tollBooths.group)
    await this.yieldToPaint()
    this.buildingCollider = new BuildingCollider(`${DATA}/bldg`, () => this.buildings.index, this.buildings.tileSizeM)
    this.setLoading('buildings', 1)
    this.setLoading('finishing', 0, '仕上げ中…')
    await this.yieldToPaint()

    this.traffic = new TrafficRenderer(this.net)
    this.scene.add(this.traffic.root, this.remotes.root)
    if (this.capture) {
      // 撮影条件の再現性のため MOB・他プレイヤーは写さない（台数も0固定）
      this.traffic.root.visible = false
      this.remotes.root.visible = false
    }
    // 信号機・中央分離帯警告灯は初回表示後の遅延読み込み（deferredTasks）
    // 案内標識・規制標識・カントリーサインの配置計画は初回表示後の遅延読み込み
    // （deferredTasks。常駐分＝粗グラフ全域＋近傍タイルの全エッジをなめるため、
    // 起動直後にやると普通のパソコンでも数秒〜十数秒かかる）

    settings.plate = sanitizePlate(settings.plate, settings.carModel)
    this.player = new PlayerCar(
      this.index,
      this.roads.layout,
      settings.carModel,
      settings.carColor,
      settings.plate,
      sanitizeCarOptions(settings.carOptions, settings.carModel),
    )
    if (this.terrain) {
      const terrain = this.terrain
      this.player.groundHeight = (x, z) => terrain.sample(x, z)
    }
    this.scene.add(this.player.object)
    this.setupHeadlight()
    this.player.buildings = this.buildingCollider
    this.spawn()
    if (this.capture) {
      // 固定点撮影: 車アンカーの道路へ寄せる（料金なし。カメラは別に固定する）
      this.placeCaptureCar()
    } else if (!this.bench) {
      // 現在地の場所カード（G12。読み込み画面が消えてから出る）
      showPlaceCard('spawn', this.player.position.x, this.player.position.z, this.clock.label, this.serverWeather)
    }
    // オドメーター・燃料の定期保存は現在位置と一緒にサーバーへ送る
    setGaugeSaver(() => this.savePosition())

    ui.mapLive = () => ({
      x: this.player.position.x,
      z: this.player.position.z,
      fx: this.player.forwardX,
      fz: this.player.forwardZ,
      mob: this.traffic.positions,
      mobCount: this.traffic.visibleCount,
      others: this.remotes.positions,
      congestion: this.congestion,
      delivery: delivery.active
        ? { pickup: delivery.active.pickup, dropoff: delivery.active.dropoff, phase: delivery.active.phase, kind: delivery.active.kind }
        : delivery.offer
          ? { pickup: delivery.offer.pickup, dropoff: delivery.offer.dropoff, phase: 'pickup' as const, kind: delivery.offer.kind }
          : null,
      event: serverEvent.current
        ? { x: serverEvent.current.x, z: serverEvent.current.z, radius: serverEvent.current.radius }
        : null,
      route: this.nav
        ? { pts: this.nav.tracker.remainingXz(), dest: { x: this.nav.dest.x, z: this.nav.dest.z } }
        : null,
    })
    ui.findJump = (x, z) => this.findJump(x, z)
    ui.prepareJumpTarget = (x, z) => this.prepareJumpTarget(x, z)
    ui.jumpTo = (t) => this.jumpTo(t)
    this.autopilot = new Autopilot(this.net, junctionsOf(this.net).stopEnd)
    this.autopilot.signalControl = this.signalControl
    ui.startAutopilot = (t) => this.startAutopilot(t)
    this.setupRegionStream()
    const pendingJump = this.capture ? null : takeRegionJump()
    if (pendingJump && this.net.edgeById(pendingJump.edgeId)) {
      // 手動リロード前に残ったジャンプ先。料金は未徴収なので通常どおり
      setTimeout(() => this.jumpTo(pendingJump), 0)
    }
    // 地域再読み込み・手動リロードをまたいだ配達・ナビ等の復元。
    // 常駐外ジャンプが残っている場合はジャンプ先で案内を引き直すため、
    // ジャンプ実行より前に目的地をセットしておく（jumpTo は案内を消さない）
    if (!this.capture) this.restoreRegionResume()
    ui.startNavigation = (t) => this.startNavigation(t)
    ui.navigationDest = () =>
      this.nav
        ? {
            name: this.nav.dest.name,
            remaining: Math.max(0, this.nav.tracker.route.totalLength - this.nav.tracker.progress),
            autopilot: this.nav.autopilot,
          }
        : null
    ui.clearNavigation = () => this.clearNavigation('目的地をクリアしました（案内を終了します）')
    ui.otherPlayers = () =>
      this.remotes.listAll().map((r) => ({
        id: r.id,
        name: r.name,
        userId: r.userId,
        dist: Math.hypot(r.x - this.player.position.x, r.z - this.player.position.z),
        x: r.x,
        z: r.z,
      }))
    ui.followPlayer = (id) => this.startFollow(id)
    ui.spectatePlayer = (id) => this.startSpectate(id)
    ui.stopSpectate = () => this.stopSpectate('通常視点に戻りました')
    ui.acceptDelivery = (mode) => this.acceptDelivery(mode)
    ui.declineDelivery = () => this.declineDelivery()
    ui.cancelDelivery = () => this.cancelDelivery()
    ui.sendChat = (text) => this.sendChat(text)
    ui.startBenchmark = () => this.startBenchmark()
    ui.cancelBenchmark = () => this.cancelBenchmark()
    this.applyQualityEffects()

    this.input.onReset = () => {
      if (this.bench) return
      // ジャンプ先の準備中は「道路に戻る」を受け付けない。移動先の
      // 索引・描画が揃う前に近くの道路を探すと、意図しない場所へ
      // 飛ばされることがあるため（準備が終わってから移動する）
      if (this.pendingJump) {
        this.showNotice('ジャンプ先の道路を読み込んでいます…')
        return
      }
      this.cancelAutopilot('道路に戻したため、手動運転に戻ります')
      this.player.reset()
    }
    this.input.onMap = () => (hud.mapOpen = !hud.mapOpen)
    this.input.onLights = () => this.player.toggleLights()
    this.input.onShortcuts = () => (settings.showShortcuts = !settings.showShortcuts)
    // メーターの表示/非表示はボタン（HudPanel）と同じ settings.gaugeVisible を切り替える
    this.input.onGauge = () => (settings.gaugeVisible = !settings.gaugeVisible)
    this.input.onIndicator = (dir) => {
      this.manualIndicator = this.manualIndicator === dir ? 0 : dir
    }
    this.input.onHazard = () => (this.hazardOn = !this.hazardOn)
    // 配達依頼への回答（Y = 法定遵守で受注、U = タイムアタックで受注、N = 拒否）
    this.input.onDelivery = (action) => {
      if (!delivery.offer || delivery.active) return
      if (action === 'decline') this.declineDelivery()
      else if (delivery.offer.kind === 'taxi' && action === 'time') {
        this.showNotice('タクシー仕事は安全運転（法定遵守 Y キー）でしか受注できません')
      } else this.acceptDelivery(action)
    }
    // 全プレイヤー向けチャット（/ キーで入力欄を開く。入力中は運転入力を通さない）
    this.input.onChat = () => {
      if (this.bench || hud.mapOpen) return
      this.input.clearKeys()
      chat.open = true
    }
    this.input.onCamera = () => {
      const i = CAMERA_MODES.indexOf(hud.camera)
      hud.camera = CAMERA_MODES[(i + 1) % CAMERA_MODES.length]
    }
    // Muse33: 新規アクション・デバイス通知（接続部分のみ。物理は変更しない）
    this.input.onAction = (action) => {
      if (action === 'highBeam') this.highBeamOn = !this.highBeamOn
      else if (action === 'lookFront') { this.camYaw = 0; this.camPitch = 0 }
      else if (action === 'menu' || action === 'settings') {
        window.dispatchEvent(new CustomEvent('shutoko:input-panel', { detail: action }))
      } else if (action === 'autopilotCancel' && this.autopilot?.active) {
        this.cancelAutopilot('手動操作のため、自動運転を解除しました')
      } else if (action === 'navClear') {
        this.clearNavigation()
      } else if (action === 'transmissionToggle' || action.startsWith('shift') || action.startsWith('gear')) {
        const label = this.input.transmission === 'AT' ? 'AT' : `MT ${this.input.gear}`
        this.showNotice(`トランスミッション: ${label}`)
      }
    }
    this.input.onDeviceChange = (info, connected) => {
      this.showNotice(connected ? `入力機器を接続: ${info.label}` : `入力機器を切断: ${info.label}`)
      if (!connected) { this.haptics.stop(); this.ffb.emergencyStop() }
      else this.ffb.resume()
    }
    this.input.onProfileAutoLoaded = (name) => this.showNotice(`操作プロファイル「${name}」を読み込みました`)

    // タブを閉じる・切り替える直前にも現在地を保存する
    window.addEventListener('pagehide', this.savePosition)
    // 手動リロード・タブ復帰でも配達・ナビ等を継続できるよう残す
    window.addEventListener('pagehide', this.snapshotRegionResume)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.setLoading('finishing', 0.6)
    await this.yieldToPaint()
    // R3: ドラッグ中の連続発火で毎フレーム描画先を再確保しないよう trailing デバウンス
    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeDebounceTimer !== null) clearTimeout(this.resizeDebounceTimer)
      this.resizeDebounceTimer = setTimeout(() => { this.resizeDebounceTimer = null; this.resize() }, 120)
    })
    this.resizeObserver.observe(this.container)
    this.resize()
    this.connect()
    // 初回描画（シェーダーコンパイル・テクスチャ転送）が終わるまで読み込み表示を残す。
    // 以前は描画前に表示を消していたため、初回起動（キャッシュが冷えている）で
    // 真っ黒な画面だけが見えることがあった（Electron 初回で報告。2回目は
    // シェーダーキャッシュが効いて出るため、省メモリ起動にはなっていなかった）
    this.setLoading('finishing', 0.85, '初回描画の準備中…')
    await this.yieldToPaint()
    this.updateCamera(1)
    await this.primeRoadTiles(10000)
    if (this.disposed || this.graphicsLost) return
    await this.compileShaders(30000)
    if (this.disposed || this.graphicsLost) return
    // 開発用：ブラウザのコンソールから window.__game で中身を見られるようにする
    ;(globalThis as { __game?: Game }).__game = this
    this.loop()
    const shown = await this.waitForFirstFrames(3, 20000)
    if (this.disposed) return
    if (this.graphicsLost) return
    if (!shown) {
      // 真っ黒のまま無表示で止めない。理由と省メモリ再読み込み手段を出す
      // （チェックポイントも残るので、次回は省メモリで起動し理由も表示される）
      throw new Error('初回描画が20秒たっても始まりませんでした（GPU のシェーダーコンパイル等で止まっている可能性があります）')
    }
    // 100% を見せてから消す
    hud.loadingProgress = 1
    await this.yieldToPaint()
    if (this.graphicsLost || this.disposed) return
    hud.loading = ''
    hud.loadingDetail = ''
    // プレイ画面は出たが、遅延読み込みと周囲タイルの生成がまだ続いて重い。
    // 完璧に終わる（残作業0＋重いフレームが1.5秒出ない）まで最終処理ダイアログを出す
    this.deferredTotal = this.deferredTasks.length
    this.deferredDone = 0
    const finalStartedAt = performance.now()
    this.finalLoading = new FinalLoadingTracker(finalStartedAt)
    this.finalLoadingDiag = new FinalLoadingDiagnostics(finalStartedAt, FINAL_WORK_NAMES)
    this.finalLoadingResult = null
    this.sweepGate.require()
    hud.finalLoading = true
    hud.finalLoadingProgress = 0
    hud.finalLoadingDetail = '周りの街並みを仕上げています…'
    if (this.loadingStage) {
      console.info(`[読み込み] ${this.loadingStage}: ${Math.round(performance.now() - this.loadingStageAt)}ms`)
      this.loadingStage = null
    }
    // 初回描画が始まったら読み込みチェックポイントは消し、代わりに
    // プレイ中セッションフラグを書く。遅延読み込み・走行中に落ちても
    // フラグが残り、次回は省メモリで起動する（正常終了で消える）
    try {
      localStorage.removeItem('shutoko.loadingCheckpoint')
    } catch {
      // 消せなくても次回省メモリになるだけ
    }
    this.beginPlaySession()
    void this.runDeferredTasks()
  }

  /**
   * プレイ中セッションの所有権（Web Lock）を取る。取れれば true、
   * 別タブが保持していれば false。Web Locks が無い環境では true
   * （フラグの鮮度判定だけで切り分ける）。
   * ロックは dispose・ページ離脱まで保持し続ける。
   */
  private async acquirePlayLock(): Promise<boolean> {
    const locks = (navigator as { locks?: LockManager }).locks
    if (!locks) return true
    let acquired: (ok: boolean) => void = () => {}
    const acquiredPromise = new Promise<boolean>((resolve) => (acquired = resolve))
    const held = new Promise<void>((resolve) => (this.playLockRelease = resolve))
    void locks
      .request('shutoko.playSession', { ifAvailable: true }, async (lock) => {
        acquired(lock !== null)
        if (lock) await held
      })
      .catch(() => acquired(true))
    // ロック取得の応答が来ない環境で読み込みを止めない
    return Promise.race([
      acquiredPromise,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 500)),
    ])
  }

  /** プレイ中セッションフラグを書き始め、定期更新する（別タブ保持中は書かない） */
  private beginPlaySession(): void {
    if (this.playSessionOtherTab || this.playSession) return
    const now = Date.now()
    this.playSession = {
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      startedAt: now,
      updatedAt: now,
      quality: this.memorySaver ? '低（省メモリ）' : this.quality.label,
      heapMb: -1,
      stage: 0,
    }
    this.writePlaySession()
    this.playSessionTimer = setInterval(() => this.writePlaySession(), PLAY_SESSION_HEARTBEAT_MS)
    window.addEventListener('pagehide', this.onPageHidePlaySession)
    // pageshow は bfcache 復帰で書き直すため dispose まで外さない
    window.addEventListener('pageshow', this.onPageShowPlaySession)
  }

  /** セッションフラグを更新する（鮮度と、落ちたときの切り分け情報） */
  private writePlaySession(): void {
    if (!this.playSession) return
    if (!this.graphicsLost) this.recordGraphics('sample')
    this.playSession.updatedAt = Date.now()
    const heap = this.memorySample().heapUsedBytes
    this.playSession.heapMb = heap === null ? -1 : heap / (1024 * 1024)
    this.playSession.stage = this.memoryStage
    try {
      localStorage.setItem(PLAY_SESSION_KEY, JSON.stringify(this.playSession))
    } catch {
      // 保存できなくてもプレイは続ける（次回が通常起動になるだけ）
    }
  }

  /** 正常終了: セッションフラグを消す（自分のフラグのときだけ） */
  private endPlaySession(): void {
    if (this.playSessionTimer) clearInterval(this.playSessionTimer)
    this.playSessionTimer = null
    window.removeEventListener('pagehide', this.onPageHidePlaySession)
    if (this.playSession) {
      try {
        const current = parsePlaySession(localStorage.getItem(PLAY_SESSION_KEY))
        if (current?.id === this.playSession.id) localStorage.removeItem(PLAY_SESSION_KEY)
      } catch {
        // 消せなくても次回省メモリになるだけ
      }
      this.playSession = null
    }
    this.playLockRelease?.()
    this.playLockRelease = null
  }

  private onPageHidePlaySession = (): void => {
    // ページ離脱は正常終了としてフラグを消す。OOM・強制終了では
    // pagehide が来ないためフラグが残り、次回省メモリになる
    this.endPlaySession()
  }

  private onPageShowPlaySession = (e: PageTransitionEvent): void => {
    // bfcache から復帰した場合は pagehide で消したフラグを書き直す
    if (!e.persisted || this.disposed || this.playSession || !this.player) return
    void this.acquirePlayLock().then((owned) => {
      this.playSessionOtherTab = !owned
      if (!this.disposed) this.beginPlaySession()
    })
  }

  /** 現在のメモリ計測値（performance.memory が無い環境ではヒープは null） */
  private memorySample(): MemorySample {
    const mem = (
      performance as {
        memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number }
      }
    ).memory
    return {
      heapUsedBytes: typeof mem?.usedJSHeapSize === 'number' ? mem.usedJSHeapSize : null,
      heapLimitBytes: typeof mem?.jsHeapSizeLimit === 'number' ? mem.jsHeapSizeLimit : null,
      geometries: this.renderer?.info.memory.geometries ?? 0,
      textures: this.renderer?.info.memory.textures ?? 0,
    }
  }

  /**
   * テクスチャ配列（textureLayers.ts）のチャンク数を数える。
   * チャンクごとのマテリアルは customProgramCacheKey が 'layers-' で
   * 始まるため、シーン内のマテリアルから一意に数えられる。
   * シーンから外れているタイル分は数に入らない（docs/graphics.md 参照）。
   */
  private countTextureArrayChunks(): number {
    const seen = new Set<THREE.Material>()
    let count = 0
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
      for (const m of mats) {
        if (seen.has(m)) continue
        seen.add(m)
        if (m.customProgramCacheKey().startsWith('layers-')) count++
      }
    })
    return count
  }

  /** 系統別の保持タイル数・名前アトラス枚数を性能表示へ写す */
  private updateMemoryStats(sample: MemorySample): void {
    hud.heapMb = sample.heapUsedBytes === null ? -1 : sample.heapUsedBytes / (1024 * 1024)
    hud.heapLimitMb = sample.heapLimitBytes === null ? -1 : sample.heapLimitBytes / (1024 * 1024)
    hud.deviceMemoryGb = deviceMemoryGb() ?? -1
    hud.geometries = sample.geometries
    hud.textures = sample.textures
    // シーン走査と系統別集計は性能表示がONのときだけ（表示しないのに数えない）
    if (!settings.showStats) return
    hud.textureArrayChunks = this.countTextureArrayChunks()
    hud.nameAtlases = (this.parking?.nameAtlasCount ?? 0) + (this.busStops?.nameAtlasCount ?? 0)
    const parts: [string, number][] = [
      ['建物', this.buildings?.loadedCount ?? 0],
      ['小物', this.props?.retainedTileCount ?? 0],
      ['地形', this.terrain?.retainedTileCount ?? 0],
      ['鉄道', this.railway?.retainedTileCount ?? 0],
      ['駐車場', this.parking?.retainedTileCount ?? 0],
      ['POI', this.poiProps?.retainedTileCount ?? 0],
      ['バス停', this.busStops?.retainedTileCount ?? 0],
      ['屋上広告', this.rooftopBillboards?.retainedTileCount ?? 0],
      ['案内標識', this.guideSigns?.retainedCount ?? 0],
      ['規制標識', this.regSigns?.retainedTileCount ?? 0],
      ['大型施設', this.largeFacilities?.retainedCount ?? 0],
    ]
    hud.retainedTiles = parts.map(([label, n]) => `${label}${n}`).join(' ')
    hud.memoryStage = this.memoryStage
  }

  /**
   * メモリ予算チェック（数秒ごと）。予算を超えたら段階的に劣化させる:
   * 1 = 解像度低下、2 = 表示半径縮小、3 = キャッシュ解放＋さらに縮小、
   * 4 = 省メモリ再読み込みの提案（ボタン表示）。
   * 余裕が続いた場合は段階的に戻す。ベンチマーク中は測る条件を変えない
   * ため発動させない。
   */
  private reclaimersRegistered = false
  private checkMemoryBudget(): void {
    if (!this.reclaimersRegistered) {
      this.reclaimersRegistered = true
      // 画質を落とす前に解放する対象（R3で実接続。旧方式は registry 未登録で
      // 解放要求が絶対に発火しなかった）。解放量は推定せず0を返す
      this.reclaimRegistry.register({
        id: 'json-cache',
        category: 'regenerable',
        reclaim: () => {
          if (jsonCacheEntryCount() > 0) releaseJsonCache()
          return 0
        },
      })
    }
    const sample = this.memorySample()
    this.updateMemoryStats(sample)
    if (this.bench || !this.player) return
    const level = budgetLevelFor(settings.quality, this.quality, this.memorySaver)
    const budget = adaptiveBudgetFor({
      level, deviceMemoryGb: deviceMemoryGb(), heapLimitBytes: sample.heapLimitBytes,
      platform: currentPlatformKind(),
    })
    const decision = this.memoryController.update({
      ...sample, atMs: performance.now(), gpuEstimatedBytes: null,
    }, budget)
    this.lastMemoryDecision = decision
    this.lastMemoryBudget = budget
    this.lastMemoryLevel = level
    this.buildings?.setMemoryPressure(Math.max(decision.cpuPressure, decision.gpuPressure))
    const stage = decision.stage
    const previous = this.memoryStage
    this.memoryStage = stage
    this.parks?.setMemoryStage(stage)
    this.refreshStreamProfile()
    if (decision.action === 'reclaim') releaseJsonCache()
    if (stage === previous) return
    if (stage < previous) {
      hud.memoryStage = stage
      hud.memoryReloadSuggested = false
      this.lastStream = -1
      this.conn?.setMobRadius(this.quality.mobRadius * memoryRadiusScale(stage))
      this.resize()
      this.showNotice('メモリに余裕ができたため画質を1段階戻しました')
      this.writePlaySession()
      return
    }
    const pressure = Math.max(decision.cpuPressure, decision.gpuPressure)
    this.recordGraphics('memory-pressure', stage)
    hud.memoryStage = stage
    hud.memoryReloadSuggested = stage >= 4
    console.warn(
      `[メモリ] 予算超過のため劣化段階${stage}へ（逼迫度${pressure.toFixed(2)}・主因${decision.dominant}・目標段階${decision.targetStage}、予算レベル${level} 実効${Math.round(budget.heapBytes / (1024 * 1024))}MB、JSヒープ${sample.heapUsedBytes === null ? '不明' : `${Math.round(sample.heapUsedBytes / (1024 * 1024))}MB`}［逼迫${decision.heapPressure.toFixed(2)}］、ジオメトリ${sample.geometries}［${decision.geometryPressure.toFixed(2)}］、テクスチャ${sample.textures}［${decision.texturePressure.toFixed(2)}］、理由: ${decision.reason}）`,
    )
    if (stage >= 3) {
      // 解析済みJSONの共有キャッシュを解放する（必要になれば取得し直す）
      releaseJsonCache()
    }
    if (stage >= 2) {
      // 表示半径の縮小を次のストリーミングで反映し、MOB の配信半径も絞る
      this.lastStream = -1
      this.conn?.setMobRadius(this.quality.mobRadius * memoryRadiusScale(stage))
    }
    if (stage >= 1) this.resize()
    this.showNotice(memoryStageLabel(stage))
    this.writePlaySession()
  }

  /** 劣化段階を戻す（画質の手動変更・ベンチマーク開始/終了時） */
  private resetMemoryStage(): void {
    this.memoryController.reset()
    if (this.memoryStage === 0) return
    this.memoryStage = 0
    this.parks?.setMemoryStage(0)
    hud.memoryStage = 0
    hud.memoryReloadSuggested = false
    this.lastStream = -1
    this.conn?.setMobRadius(this.quality.mobRadius)
    this.refreshStreamProfile()
    this.resize()
  }

  /**
   * シェーダーの事前コンパイル。初回起動（GPU のシェーダーキャッシュが冷えている、
   * 特に Electron の初回）では初回描画でまとめてコンパイルが走り、読み込み表示を
   * 先に消すと真っ黒なキャンバスだけが見える。読み込み表示を出したまま先に済ませる。
   * 終わらなくても描画側で進むので、タイムアウトで打ち切る
   */
  private async compileShaders(timeoutMs: number): Promise<void> {
    const started = performance.now()
    try {
      prepareSceneForRender(this.scene)
      const done = this.renderer.compileAsync(this.scene, this.camera)
      const timedOut = await Promise.race([
        done.then(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), timeoutMs)),
      ])
      console.info(
        `[読み込み] シェーダー事前コンパイル: ${Math.round(performance.now() - started)}ms${timedOut ? '（タイムアウト、描画しながら続けます）' : ''}`,
      )
    } catch (e) {
      console.warn('[読み込み] シェーダー事前コンパイルに失敗しました（描画しながら続けます）', e)
    }
  }

  /** 実際に描画が終わったフレームが count 枚たまるまで待つ（タイムアウト付き） */
  private async waitForFirstFrames(count: number, timeoutMs: number): Promise<boolean> {
    const target = this.renderedFrames + count
    const deadline = performance.now() + timeoutMs
    while (this.renderedFrames < target && !this.disposed && !this.graphicsLost) {
      if (performance.now() > deadline) return false
      await new Promise((r) => setTimeout(r, 50))
    }
    return !this.disposed
  }

  /**
   * 遅延タスクが順に読む点データの、一覧（manifest。合計約0.4MB）と足元のタイルを先に取り寄せる。
   *
   * 各タスクは「一覧を取得 → 次の巡回 → 近くのタイルを取得 → 次の巡回で形を作る」と
   * 順に待ち、低fpsでは待ち1回ごとに1フレームかかる。標識などの重い組み立ての間に
   * 取得を済ませておく。取得源は共有で同時取得数にも上限があるため、二重には読まない。
   * 旧形式（一覧が無い全域JSON）はここでは読まない。省メモリ起動では一覧だけにする
   */
  private preloadPointTiles(): void {
    const { x, z } = this.player.position
    const radius = Math.min(this.quality.roadRadius, this.quality.detailRadius)
    for (const path of POINT_TILE_FILES) {
      const source = PointTileSource.for(`${DATA}/${path}`)
      void source.init()
        .then((manifest) => {
          if (manifest && !this.memorySaver && !this.disposed) return source.ensure(x, z, radius)
        })
        .catch(() => {
          // 先読みの失敗は無視する（本来の読み込みで取り直す）
        })
    }
  }

  /**
   * 必須でない読み込みを、表示開始後に1つずつ（間隔を空けて）実行する。
   * 応答が返らないものがあっても残りは進める（finalLoading.ts の runDeferredTasks）
   */
  private async runDeferredTasks(): Promise<void> {
    // 初回描画（シェーダーコンパイル・テクスチャ転送）のピークと重ねない
    await new Promise((r) => setTimeout(r, 1500))
    if (this.disposed || this.graphicsLost) return
    this.preloadPointTiles()
    await runDeferredTasks(this.deferredTasks, {
      aborted: () => this.disposed || this.graphicsLost,
      now: () => performance.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      // 次の取得・解析の前に描画とGCの機会を挟む（同時に待ち、低fpsで何フレームも空けない）
      gap: async () => {
        await Promise.all([this.yieldToPaint(), new Promise((r) => setTimeout(r, 150))])
      },
      onStart: (i, task) => {
        this.finalLoadingDiag?.taskStarted(i, task.label, performance.now())
        if (this.finalLoading) hud.finalLoadingDetail = task.label
      },
      onSettled: (i, task, error) => {
        if (error !== undefined) {
          console.warn('[読み込み] 遅延読み込みに失敗しました（表示なしで続けます）', error)
        }
        this.finalLoadingDiag?.taskSettled(i, performance.now(), error !== undefined)
        if (task.release?.length) releaseJsonCache(task.release)
        this.deferredDone++
        // 追加した部品が一度も更新されないうちに「残り0」と数えない
        this.sweepGate.require()
      },
    })
    if (this.disposed || this.graphicsLost) return
    this.deferredTasks = []
    if (this.finalLoading) hud.finalLoadingDetail = '周りの街並みを仕上げています…'
    // ジオメトリ化が済んだ解析済みJSONは持ち続けない
    releaseJsonCache()
  }

  /**
   * 最終処理の残作業件数。遅延読み込みの未完了分と、周囲タイルの
   * 未生成・未取得分（道路・地形・建物・小物・店・施設・看板等）の合計。
   * 移動に伴う通常のストリーミングは、開始地点まわりが落ち着いた時点で
   * ダイアログを消すため、ここでは初期分の完了判定にだけ使う。
   * 内訳は finalWork に残す（並びは FINAL_WORK_NAMES）
   */
  private finalLoadingWorkRemaining(): number {
    const w = this.finalWork
    let i = 0
    w[i++] = Math.max(0, this.deferredTotal - this.deferredDone)
    w[i++] = this.roads.pendingWork
    w[i++] = this.terrain?.pendingWork ?? 0
    w[i++] = this.buildings.pendingWork
    w[i++] = this.props?.pendingWork ?? 0
    w[i++] = this.env.pendingWork
    w[i++] = this.railway.pendingWork
    w[i++] = this.shops?.pendingWork ?? 0
    w[i++] = this.parking?.pendingWork ?? 0
    w[i++] = this.facilities?.pendingWork ?? 0
    w[i++] = this.autoFacilities?.pendingWork ?? 0
    w[i++] = this.poiProps?.pendingWork ?? 0
    w[i++] = this.busStops?.pendingWork ?? 0
    w[i++] = this.buildingSigns?.pendingWork ?? 0
    w[i++] = this.rooftopBillboards?.pendingWork ?? 0
    w[i++] = this.largeFacilities?.pendingWork ?? 0
    w[i++] = this.guideSigns?.pendingWork ?? 0
    w[i++] = this.parks?.pendingWork ?? 0
    // 周囲読み込みの待ち行列（分散消化中）の分も残作業に数える
    w[i++] = this.firstStreamDone ? 0 : this.streamQueue.length
    w[i++] = this.sweepGate.pendingWork
    let work = 0
    for (let k = 0; k < w.length; k++) work += w[k]
    return work
  }

  /**
   * 最終処理の診断（docs/r2-claude-loading.md）。進行中はその時点まで、
   * 終わったあとは終わった瞬間のもの。まだ始まっていなければ null
   */
  get finalLoadingReport(): FinalLoadingReport | null {
    if (this.finalLoadingResult) return this.finalLoadingResult
    return this.finalLoading && this.finalLoadingDiag ? this.finalLoadingDiag.report(this.finalLoading) : null
  }

  /** 最終処理ダイアログの進捗と完了を毎フレーム判定する */
  private updateFinalLoading(nowMs: number, frameMs: number): void {
    const tracker = this.finalLoading
    if (!tracker) return
    const work = this.finalLoadingWorkRemaining()
    const done = tracker.update(nowMs, frameMs, work)
    this.finalLoadingDiag?.observe(nowMs, frameMs, this.finalWork, this.streamQueue.length, tracker)
    const deferredRatio = this.deferredTotal > 0 ? this.deferredDone / this.deferredTotal : 1
    // 遅延読み込みが主（85%）、残作業0で95%、安定確認1.5秒で100%
    const progress = deferredRatio * 0.85 + (work === 0 ? 0.1 + tracker.stableRatio(nowMs) * 0.05 : 0)
    hud.finalLoadingProgress = Math.max(hud.finalLoadingProgress, Math.min(1, progress))
    if (!done) return
    this.finalLoadingResult = this.finalLoadingDiag?.report(tracker) ?? null
    this.finalLoadingDiag = null
    if (tracker.timedOut) {
      this.recordGraphics('loading-timeout', work)
      const report = this.finalLoadingResult
      if (report) {
        try {
          localStorage.setItem('shutoko.finalLoading', JSON.stringify({ at: Date.now(), ...report }))
        } catch { /* ストレージが使えない端末でも続ける */ }
        const left = report.systems.filter((s) => s.last > 0).map((s) => `${s.name}:${s.last}`).join(' ')
        console.info(
          `[読み込み] 最終処理の内訳: ${report.stall}、${report.frames}フレーム、巡回${report.sweeps}回、` +
            `安定のやり直し（再投入${report.resets.work}・重いフレーム${report.resets.heavy}）、残り ${left || 'なし'}`,
        )
      }
    }
    this.finalLoading = null
    hud.finalLoading = false
    hud.finalLoadingProgress = 1
    hud.finalLoadingDetail = ''
    console.info(
      tracker.timedOut
        ? `[読み込み] 最終処理は60秒で打ち切りました（残作業${work}件。読み込み自体は裏で続けます）`
        : '[読み込み] 最終処理が完了しました',
    )
    if (this.capture) {
      // HUD を隠しているため、撮ってよい合図はコンソールに出す
      console.info(
        `[撮影] 周囲の生成が${tracker.timedOut ? '打ち切り（残作業あり）' : '落ち着きました'}。` +
          `メモリ段階=${this.memoryStage} 画質=${this.capture.quality} ` +
          `表示半径=${this.quality.viewDistance}m。2枚撮って動く部分を切り分けてください`,
      )
    }
  }

  /**
   * 信号無視・一時不停止・一方通行逆走の検知。
   * 一般道のエッジの終点（交差点）を前向きに通り抜けたときに、その瞬間の信号が赤なら信号無視、
   * 一時停止の交差点で、停止線の手前 11m（から交差点まで）の間の最低速度が時速10kmを超えていたら一時不停止。
   * 時速10km以下まで落として通過した場合は、判定の難しさから違反歴に含めない。
   * 一方通行の逆走は、首都高の入口判定と同じ考え方で、逆走した距離が
   * 50m 以上になったときだけ「通行禁止違反」として数える（wrongWay.ts）。
   * 切り返しや道を間違えてすぐ戻る短い逆向き走行は数えない。
   */
  private checkSignals(simTime: number, dt: number): void {
    const hit = this.player.hit
    let edge: Edge | null = null
    let s = 0
    let wrongWaySpeed: number | null = null
    if (hit && hit.edge.sim && hit.edge.kind !== 'motorway') {
      const along = this.player.forwardX * hit.dx + this.player.forwardZ * hit.dz
      edge = hit.edge
      s = hit.s
      if (edge.oneway) wrongWaySpeed = wrongWaySpeedMps(along, this.player.speed)
      if (!edge.oneway && along < 0 && edge.reverseId >= 0) {
        edge = this.net.allEdgeById(edge.reverseId) ?? edge
        s = edge.length - s
      } else if (along < 0) {
        // 一方通行の道路を逆向きに走っている（信号・一時停止の判定対象にはしない）
        edge = null
      }
    }
    if (this.wrongWay.update(wrongWaySpeed, dt)) {
      this.addViolation('通行禁止違反（一方通行の逆走）')
    }
    const prev = this.lastGround
    if (prev && edge !== prev.edge) {
      // 前のエッジの終点を通り抜けた（終点の近くから、つながっている先へ）
      const passedEnd = prev.edge.length - prev.s < 12 && (!edge || prev.edge.next.includes(edge.id))
      if (passedEnd && Math.abs(this.player.speed) > 1) {
        const odoM = this.gauges.odometerKm * 1000
        if (prev.edge.signal >= 0 && this.signalControl.state(prev.edge, simTime) !== 2) {
          // 青信号（止まれずに入った黄も）を通過した。そこから SIGNAL_PASS_GRACE_M 以内の信号は無視してよい。
          // 今の位置は前のエッジ終点から s だけ先なので、その分を引いて数える
          this.signalGraceUntilOdoM = odoM - s + SIGNAL_PASS_GRACE_M
        } else if (
          prev.edge.signal >= 0 &&
          this.signalControl.state(prev.edge, simTime) === 2 &&
          // 停止線（終点の stopEnd 手前）が猶予の範囲内なら信号無視に数えない
          odoM - (junctionsOf(this.net).stopEnd[prev.edge.id] ?? 4) > this.signalGraceUntilOdoM + 0.01
        ) this.addViolation('信号無視')
        else if (prev.edge.stopSign && isStopSignViolation(prev.minV)) this.addViolation('一時不停止')
        else if (edge && prev.edge.banned(edge.id, this.clock.hour)) this.addViolation('指定方向外進行禁止')
      }
    }
    if (edge) {
      const same = prev && prev.edge === edge
      const remain = edge.length - s
      const minV = same ? prev.minV : Infinity
      // 停止線（交差点の手前。横断歩道の手前）から 11m 手前までの間の最低速度
      const line = junctionsOf(this.net).stopEnd[edge.id] ?? 4
      this.lastGround = { edge, s, minV: remain < line + 11 ? Math.min(minV, Math.abs(this.player.speed)) : minV }
    } else {
      this.lastGround = null
    }
  }

  /**
   * 自分の車が MOB の走る道路のどこにいるか（エッジ・車の先頭の位置・車線の番号（小数））。
   * MOB に避けてもらう（ゴースト）のと、後ろの車を止めているかを調べるのに使う。道路の外なら null
   */
  private laneState(): { edge: Edge; s: number; l: number } | null {
    const hit = this.player.hit
    if (!hit || !hit.edge.sim) return null
    // 先頭の位置（車の長さの半分だけ前）と、車線の番号（小数）
    const along = this.player.forwardX * hit.dx + this.player.forwardZ * hit.dz
    let edge = hit.edge
    let s = hit.s
    let lateral = hit.lateral
    // 対面通行の道路を逆向きに走っているときは、逆向きのエッジの上にいることにする
    if (!edge.oneway && along < 0 && edge.reverseId >= 0) {
      edge = this.net.allEdgeById(edge.reverseId) ?? edge
      s = edge.length - s
      lateral = -lateral
    }
    const forward = edge === hit.edge ? Math.sign(along || 1) : 1
    return { edge, s: s + HALF_LEN * forward, l: RoadNetwork.lanePosOf(edge, lateral) }
  }

  // ---- MOB との衝突 ----
  private pushAcc = new Map<number, { dv: number; ds: number }>()
  private lastPush = 0
  private accidentAt = new Map<number, number>()
  /** 最後に衝突音を鳴らした時刻と、そのときの近づく速さ（連打防止用） */
  private lastCrashAt = -1e9
  private lastCrashSpeed = 0

  private handleImpacts(): void {
    const list = this.player.impacts
    // 衝突音は、この刻みでいちばん強くぶつかった分だけ鳴らす（多重衝突で重ねない）。
    // 押し続けている間も記録は来続けるので、0.3秒以内の再鳴動は前回より十分強いときだけ。
    // 時速約3km未満の接触（駐車の押し合いなど）は鳴らさず、ベンチマーク中も鳴らさない
    let hardest: Impact | null = null
    for (const im of list) if (!hardest || im.speed > hardest.speed) hardest = im
    if (
      hardest && !this.bench && hardest.speed >= 0.8 &&
      (this.time - this.lastCrashAt > 0.3 || hardest.speed > this.lastCrashSpeed * 1.6)
    ) {
      this.lastCrashAt = this.time
      this.lastCrashSpeed = hardest.speed
      const name = VEHICLE_TYPES[hardest.type]?.name ?? ''
      playCrash(hardest.speed, name === 'mamachari' || name === 'sport-bicycle' || name === 'bike' || name === 'moped')
    }
    for (const im of list) {
      const a = this.pushAcc.get(im.id) ?? { dv: 0, ds: 0 }
      a.dv += im.dv
      a.ds += im.ds
      this.pushAcc.set(im.id, a)
      this.traffic.pushLocal(im.id, im.ds, this.time)
      // ぶつかった（時速 3.6km 以上で近づいた）ら交通事故。同じ車とは5秒に1回だけ数える（押し続けている間は数えない）
      if (im.speed >= 1 && this.time - (this.accidentAt.get(im.id) ?? -1e9) > 5) {
        if (this.accidentAt.size > 200) this.accidentAt.clear()
        this.accidentAt.set(im.id, this.time)
        this.addAccident(im)
      }
    }
    list.length = 0
    // 押した分はまとめて送る（1秒に20回まで）
    if (this.pushAcc.size && this.time - this.lastPush > 0.05) {
      this.lastPush = this.time
      for (const [id, a] of this.pushAcc) this.conn?.sendPush(id, a.dv, a.ds)
      this.pushAcc.clear()
    }
  }

  private addAccident(im: Impact): void {
    if (this.bench) return // ベンチマーク中は事故として記録しない
    const how =
      im.where === 'rear' ? '追突' : im.where === 'front' ? (this.player.speed < -0.3 ? '後退中の衝突' : '正面衝突') : '側面衝突'
    const kind = `交通事故（${how}）`
    const other = MOB_LABEL[VEHICLE_TYPES[im.type]?.name ?? ''] ?? '車'
    hud.accidents++
    if (delivery.active) delivery.active.accidents++
    recordAccident(kind, `${hud.roadName}（相手: ${other}・時速${Math.round(im.speed * 3.6)}km）`)
    hud.violationText = kind
    this.violationUntil = this.time + 3
  }

  // ---- 後ろの車を止めているとき、後ろの車がクラクションを鳴らす ----
  private myHorn = new Horn(false)
  /**
   * 前フレームにクラクションを押していたか。1回押すごとに1コイン引くための立ち上がり判定。
   * 音が鳴っているか（myHorn.playing）で判定すると、音声がまだ有効でないときに
   * 毎フレーム「押し始め」になってしまうため、入力そのもので見る
   * （押しっぱなしでは1回分だけ。離して押し直すごとに1コイン）。
   */
  private hornWasPressed = false
  /** 運転でコインが溜まるまでの走行時間の蓄積（秒。時速20km超の間だけ増える） */
  private drivingCoinSec = 0
  /** バック中の警告音（ピー、ピー）。実際に後退している間だけ鳴らす */
  private myReverseBeeper = new ReverseBeeper(false)
  private reverseBeeping = false
  /** 自分の車のエンジン（疑似AT）とエンジン音 */
  /** 音・メーターの段と回転数。運転中は物理（PlayerCar）の変速機そのものを指す */
  private gearbox = new Gearbox(ENGINES.sedan)
  /** ゲームパッドの振動（タイヤの滑り出し・ABS・衝突を手に伝える） */
  private haptics = new GamepadHaptics()
  /** 二眼メーターの演出（架空の燃料とオドメーター） */
  private gauges = new GaugeModel()
  private gaugeInput = { load: 0, speedKmh: 0 }
  private engineModel = ''
  private engineSound = new EngineSound()
  /** ほかの車（MOB・他プレイヤー）のエンジン音（500mまで、近い順に最大12台） */
  private otherEngineSounds = new OtherEngineSounds()
  /** 他車エンジン音の候補の入れ物（毎フレーム作り直さず使い回す） */
  private otherEngineSources: OtherEngineSource[] = []
  private otherEngineSourcePool: OtherEngineSource[] = []
  /** エンジン音の大きさの倍率（アイドリング 0.7・走行中 2.0） */
  private engineMix = 0.7
  /** 風（サーバーから1秒ごとに届く。なめらかにして使う）と風の音 */
  private windTarget: WindState = { dir: 0, speed: 0, gust: 0 }
  private windDir = 0
  private windGust = 0
  private windSound = new WindSound()
  private rainSound = new RainSound()
  private mobHorn = new Horn(true, 0.42)
  /** 手動ウィンカー（Q/E でトグル。自動運転中は自動運転のウィンカーを優先） */
  private manualIndicator: -1 | 0 | 1 = 0
  /** ハザード（X でトグル） */
  private hazardOn = false
  private blockTime = 0
  private lastBlockCheck = 0
  private nextHonk = 0
  /**
   * 駐車違反の計測。後ろの車（MOB／他プレイヤー）がクラクション＋パッシングしたら猶予10秒を数え始め、
   * その間に発進しなければ駐車違反を記録する。同じ駐車では1回だけ（発進するまで数え直さず、
   * 記録から60秒は次の計測も始めない）
   */
  private parkingWarnedAt = -1
  private parkingWarnX = 0
  private parkingWarnZ = 0
  private parkingRecorded = false
  private lastParkingViolation = -1e9

  /**
   * 自分の車のせいで後ろの MOB が進めない（自分は止まっていて、前は赤信号でも一時停止でもなく、前に車もいないのに、
   * すぐ後ろの同じ車線で MOB が止まっている）状態が 10秒続いたら、その車がクラクションを鳴らす。続く間は数秒おきに鳴らす
   */
  private checkBlocking(simTime: number): void {
    const step = this.time - this.lastBlockCheck
    if (step < 0.25) return
    this.lastBlockCheck = this.time
    this.checkParkingViolation(simTime)
    const f = this.blockedFollower(simTime)
    this.blockTime = f ? this.blockTime + Math.min(step, 0.5) : 0
    if (!f || this.blockTime < 10 || this.time < this.nextHonk) return
    const patterns = [[0.16, 0.1, 0.16], [0.75], [0.14, 0.1, 0.14, 0.12, 0.6], [0.3]]
    // MOB の音は車ごとに決まる。セダン系・クーペ・バス・トラックはナンバー区分によらず
    // 確実に渦巻き（400〜700Hzの1〜2音）、軽・ミニバン・バイクとそれ以外の5ナンバーは平型シングル（1音）
    const typeName = VEHICLE_TYPES[f.type]?.name ?? 'sedan'
    const horn = mobHorn(f.id, typeName, plateCategoryFor(f.id, typeName) === 'small')
    this.mobHorn.setSound(horn.freqs, horn.type)
    const pattern = patterns[Math.floor(Math.random() * patterns.length)]
    this.mobHorn.beep(pattern, f.x, f.y, f.z)
    // クラクションと同時にパッシングもする（同じパターンでヘッドライトを点滅）
    this.traffic.flash(f.id, pattern, this.time)
    this.nextHonk = this.time + 3.5 + Math.random() * 3
    // 後ろの MOB からクラクション＋パッシングを受けた → 駐車違反の猶予（10秒）を数え始める
    this.noteParkingWarning()
  }

  /**
   * 駐車違反の計測。
   * 後ろの車がクラクション＋パッシングしたら猶予10秒を数え始め、その間に発進しなければ
   * 「駐車違反」を記録する。対象は後ろの MOB と他プレイヤーの両方。
   * - 発進とみなす動き: 速度2m/s（時速7.2km）以上になるか、警告を受けた場所から6m以上離れる
   * - 駐車扱いの条件はクラクション判定と同じ（信号待ち・一時停止・前に車がいる渋滞は対象外。
   *   2車線以上の一番左で右車線が空いていて避けて通れる場合も対象外）
   * - 自動運転中・追従中は車がシステムの管理下にあるので対象外（警告の計測も取り消す）。
   *   他プレイヤー視点で自車を置いたままの場合は、実際に道をふさいでいるので対象にする
   * - 同じ駐車では1回だけ記録し、発進するまで数え直さない。記録から60秒は次の計測も始めない
   */
  private noteParkingWarning(): void {
    if (this.bench || this.autopilot?.active) return
    if (this.parkingWarnedAt >= 0 || this.parkingRecorded) return
    if (this.time - this.lastParkingViolation < 60) return
    this.parkingWarnedAt = this.time
    this.parkingWarnX = this.player.position.x
    this.parkingWarnZ = this.player.position.z
  }

  /** 発進したか（速度2m/s以上、または警告を受けた場所から6m以上離れた） */
  private parkingDeparted(): boolean {
    if (Math.abs(this.player.speed) >= 2) return true
    if (this.parkingWarnedAt < 0 && !this.parkingRecorded) return false
    return Math.hypot(this.player.position.x - this.parkingWarnX, this.player.position.z - this.parkingWarnZ) >= 6
  }

  private checkParkingViolation(simTime: number): void {
    // 発進したら駐車の状態を解く（次に止めて警告を受けたら、また計測できる）
    if (this.parkingDeparted()) {
      this.parkingWarnedAt = -1
      this.parkingRecorded = false
      return
    }
    // 自動運転・追従を始めたら計測を取り消す（止まっているのはシステムの判断）
    if (this.autopilot?.active) {
      this.parkingWarnedAt = -1
      return
    }
    // 他プレイヤーが後ろでクラクション＋パッシングしている場合も警告として数える
    if (this.parkingWarnedAt < 0 && !this.parkingRecorded && this.remoteHonkingBehind() && this.isBlockingTraffic(simTime)) {
      this.noteParkingWarning()
    }
    if (this.parkingWarnedAt < 0 || this.time - this.parkingWarnedAt < 10) return
    // 猶予が過ぎた。まだ道をふさいでいる場合だけ記録する
    // （信号が赤に変わった・前に車が来た等で止まっている理由ができた場合は数えない）
    this.parkingWarnedAt = -1
    if (!this.isBlockingTraffic(simTime)) return
    this.parkingRecorded = true
    this.lastParkingViolation = this.time
    this.addViolation('駐車違反')
  }

  /** 後ろの同じ車線あたりで、クラクションとパッシングを同時に出している他プレイヤーがいるか */
  private remoteHonkingBehind(): boolean {
    const fx = this.player.forwardX
    const fz = this.player.forwardZ
    const p = this.player.position
    for (const r of this.remotes.list()) {
      if (!r.horn || !r.flash) continue
      const dx = r.x - p.x
      const dz = r.z - p.z
      if (Math.abs(r.y - p.y) > 3) continue
      const behind = -(dx * fx + dz * fz) // 後ろ方向の距離
      const lateral = Math.abs(dx * -fz + dz * fx)
      if (behind < 2 || behind > 25 || lateral > 2.2) continue
      // 向きがだいたい同じ（同じ向きの車線で後ろにいる）
      if (Math.cos(r.heading) * fx + -Math.sin(r.heading) * fz < 0.7) continue
      return true
    }
    return false
  }

  /**
   * 自分の車が道をふさいで止まっているか（駐車違反の判定用。後ろの車の有無は見ない）。
   * 信号待ち・一時停止・前に車がいる場合は対象外。2車線以上の一番左で右車線が空いている場合も、
   * 後ろの車は避けて通れるので対象外（MOB のクラクション判定と同じ考え方）
   */
  private isBlockingTraffic(simTime: number): boolean {
    if (Math.abs(this.player.speed) > 1) return false
    const lane = this.laneState()
    if (!lane) return false
    const { edge, s } = lane
    const ln = Math.round(Math.max(0, Math.min(edge.simLanes - 1, lane.l)))
    const remain = edge.length - s
    if (edge.signal >= 0 && remain < 30 && this.signalControl.state(edge, simTime) !== 0) return false
    if (edge.stopSign && remain < 8) return false
    if (this.traffic.findInLane(edge, ln, s, s + 16)) return false
    if (remain < 16) {
      for (const id of edge.next) {
        const ne = this.net.allEdgeById(id)
        if (ne && this.traffic.findInLane(ne, Math.min(ln, ne.simLanes - 1), 0, 16 - remain)) return false
      }
    }
    // 前に他プレイヤーがいる渋滞も対象外
    const fx = this.player.forwardX
    const fz = this.player.forwardZ
    const p = this.player.position
    for (const r of this.remotes.list()) {
      const dx = r.x - p.x
      const dz = r.z - p.z
      const ahead = dx * fx + dz * fz
      const lateral = Math.abs(dx * -fz + dz * fx)
      if (ahead > 2 && ahead < 18 && lateral < 2.2 && Math.abs(r.y - p.y) < 3) return false
    }
    if (edge.simLanes >= 2 && ln === 0 && !this.traffic.findInLane(edge, 1, s - 24, s + 10)) return false
    return true
  }

  private blockedFollower(simTime: number): { id: number; x: number; y: number; z: number; type: number } | null {
    if (Math.abs(this.player.speed) > 1) return null
    const lane = this.laneState()
    if (!lane) return null
    const { edge, s } = lane
    const ln = Math.round(Math.max(0, Math.min(edge.simLanes - 1, lane.l)))
    const remain = edge.length - s
    // 前が赤・黄信号、一時停止の手前、前に車がいる → 止まっているのは自分のせいではない
    if (edge.signal >= 0 && remain < 30 && this.signalControl.state(edge, simTime) !== 0) return null
    if (edge.stopSign && remain < 8) return null
    if (this.traffic.findInLane(edge, ln, s, s + 16)) return null
    if (remain < 16) {
      for (const id of edge.next) {
        const ne = this.net.allEdgeById(id)
        if (ne && this.traffic.findInLane(ne, Math.min(ln, ne.simLanes - 1), 0, 16 - remain)) return null
      }
    }
    const f = this.traffic.findInLane(edge, ln, s - HALF_LEN * 2 - 15, s - HALF_LEN * 2 + 1.5)
    if (!f || f.v >= 0.5) return null
    // 2車線以上の一番左に駐車していて右車線が空いているなら、MOB は右から避けて通るはずなので
    // クラクションは鳴らさない。右車線が詰まっていて避けられない場合と、1車線・左端以外の
    // 車線で止まっている場合は従来どおり鳴らす
    if (edge.simLanes >= 2 && ln === 0 && !this.traffic.findInLane(edge, 1, f.s - 16, f.s + 14)) return null
    return f
  }

  private addViolation(kind: string): void {
    if (this.bench) return // ベンチマーク中は違反歴に記録しない
    hud.violations++
    if (delivery.active) delivery.active.violations++
    recordViolation(kind, hud.roadName)
    hud.violationText = kind
    this.violationUntil = this.time + 3
  }

  private violationUntil = 0
  /** 一方通行逆走の距離積算（50m 以上で違反として数える。wrongWay.ts） */
  private wrongWay = new WrongWayTracker()

  // ---- 配達 ----
  // 約1分（45〜75秒）ごとに、集荷地点→配達地点の依頼が発生する。
  // 集荷・配達地点は停車できる下道に置くが、移動経路は高速道路を使ってもよい。
  // 集荷は現在地から直線400m〜3km（近くの依頼を受ける形）、配送先は集荷から
  // 経路20kmまで（2026-12-24。一都三県化後に30km超の案件と重い経路探索が
  // 出ていたため。経路1km未満の近すぎる依頼も出さない）。
  // 基本報酬は経路距離1kmあたり1000コイン。受注時に法定遵守／タイムアタックを選び、
  // ボーナスは法定遵守が最大+300%（違反1回ごとに-5%）、タイムアタックが最大+200%。基本報酬は必ず出す。
  // 自動運転を50m以上使うと合計70%。
  // 完了判定は目的地25m以内で2秒停止。キャンセルにペナルティはなく、受注中はジャンプ不可。
  // 設定で配送の受注をオフにすると依頼は発生しない（提示中は取り下げ、受注中はそのまま続けられる）。

  private deliveryInterval(): number {
    return 45 + Math.random() * 30
  }

  /**
   * 集荷・配達地点の候補か（停車できる下道のみ。首都高・ランプ・トンネル・
   * 施設内の道は除く。移動経路は高速可）。
   * 立体の建物が入っていない地域（地図でグレーアウトされる地域）も除く。
   * エッジ中心で粗く除き、実際に拾った地点でも randomDeliveryPoint で
   * 再判定する（長いエッジが境界をまたぐ場合のため）
   */
  private isDeliveryCandidate(e: Edge): boolean {
    if (!e.sim || e.kind === 'motorway' || e.kind === 'service' || e.link || e.tunnel || e.length < 60) return false
    return !this.buildingCoverage || this.buildingCoverage.hasBuildings(e.cx, e.cz)
  }

  /**
   * 候補の空間格子を分割して作る。常駐エッジ（粗グラフ＋近傍詳細）が
   * タイルの追加・破棄で変わったら作り直す。以前は候補一覧から一様に
   * 拾っていたため、一都三県化後は集荷（現在地から400m〜3km）の
   * 当たり率が極端に下がり、失敗試行の繰り返しがフレーム落ちになっていた。
   * 走査は1万本ごとに yield して、1フレームの予算を細かく守る。
   */
  private *ensureDeliveryCandidatesSteps(): Generator<void, void, void> {
    const edges = this.net.edges
    if (
      this.deliveryCandidateGrid &&
      this.deliveryCandidateSource === edges &&
      this.deliveryCandidateSourceLength === edges.length
    ) return
    const grid = new Map<number, Edge[]>()
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]
      if (this.isDeliveryCandidate(e)) {
        const key = deliveryCandidateCellKey(e.cx, e.cz)
        const list = grid.get(key)
        if (list) list.push(e)
        else grid.set(key, [e])
      }
      if (i % 10000 === 9999) yield
    }
    this.deliveryCandidateGrid = grid
    this.deliveryCandidateSource = edges
    this.deliveryCandidateSourceLength = edges.length
  }

  /**
   * near から直線 minDist〜maxDist の候補地点を1つ拾う。
   * 全候補から一様に拾うとエリア拡大後に集荷の当たり率が極端に下がるため、
   * 狙った距離・方位のセル（と隣接セル）からだけ拾う。試行回数は抑え、
   * 1回の呼び出しがフレームを長く占有しないようにする。
   */
  private randomDeliveryPoint(nearX: number, nearZ: number, minDist: number, maxDist: number): DeliveryPoint | null {
    const grid = this.deliveryCandidateGrid
    if (!grid) return null
    for (let i = 0; i < 40; i++) {
      const dist = deliveryTargetDistance(minDist, maxDist, Math.random())
      const angle = Math.random() * Math.PI * 2
      const tx = nearX + Math.cos(angle) * dist
      const tz = nearZ + Math.sin(angle) * dist
      // 目標セルに候補がなければ隣接セルも見る（セル境界・郊外対策）
      let list: Edge[] | undefined
      for (let ring = 0; ring <= 1 && !list; ring++) {
        for (let a = -ring; a <= ring && !list; a++) {
          for (let b = -ring; b <= ring; b++) {
            if (Math.max(Math.abs(a), Math.abs(b)) !== ring) continue
            const cand = grid.get(deliveryCandidateCellKey(tx + a * DELIVERY_CANDIDATE_CELL_M, tz + b * DELIVERY_CANDIDATE_CELL_M))
            if (cand?.length) { list = cand; break }
          }
        }
      }
      if (!list) continue
      const e = list[Math.floor(Math.random() * list.length)]
      const s = 25 + Math.random() * Math.max(1, e.length - 50)
      const smp = this.net.sample(e, s, 0, { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 })
      const d = Math.hypot(smp.x - nearX, smp.z - nearZ)
      if (d < minDist || d > maxDist) continue
      // 立体の建物が入っていない地域は集荷地点にも配送先にもしない
      if (this.buildingCoverage && !this.buildingCoverage.hasBuildings(smp.x, smp.z)) continue
      return {
        x: smp.x,
        y: smp.y,
        z: smp.z,
        edgeId: e.id,
        s,
        name: e.name || e.ref || '一般道',
      }
    }
    return null
  }

  /** 経路の法定遵守ペースの見込み時間（秒）。制限速度の8割＋信号・一時停止の待ち */
  private routeEstSec(legs: { edge: Edge; sFrom: number; sTo: number }[]): number {
    let sec = 0
    for (const leg of legs) {
      const v = Math.max(3, (leg.edge.limit / 3.6) * 0.8)
      sec += Math.max(0, leg.sTo - leg.sFrom) / v
      if (leg.edge.signal >= 0) sec += 6
      else if (leg.edge.stopSign) sec += 3
    }
    return sec
  }

  /**
   * 依頼の集荷・配達地点（タクシーは乗客・目的地）の住所を埋める。
   * 住所データはアイドル時に先読み済みのことが多いのでまず同期で引き、
   * まだ読み込めていなければ完了を待って後から埋める（依頼カード・受注中カードが
   * そのまま再描画される。引けなければ道路名だけの従来表示）。
   */
  private fillDeliveryAddresses(offer: DeliveryOffer): void {
    for (const point of [offer.pickup, offer.dropoff]) {
      point.address = lookupAddressSync(point.x, point.z)?.text ?? ''
      if (!point.address) {
        void lookupAddress(point.x, point.z).then((addr) => {
          if (addr) point.address = addr.text
        })
      }
    }
  }

  /**
   * 依頼を1件作る（分割実行。経路探索は planSteps を yield* で進める）。
   * 集荷→配達の経路も一緒に返し、集荷完了時のナビ自動セットに使う
   * （探索し直すとまた固まるため）。
   */
  private *makeDeliveryOfferSteps(): Generator<
    void,
    { offer: DeliveryOffer; route: PlannedRoute } | null,
    void
  > {
    if (!this.autopilot) return null
    yield* this.ensureDeliveryCandidatesSteps()
    const p = this.player.position
    for (let i = 0; i < 24; i++) {
      // 試行の合間に必ず呼び出し側へ戻し、失敗が続いても1フレームを占有しない
      if (i > 0) yield
      const pickup = this.randomDeliveryPoint(p.x, p.z, 400, 3000)
      if (!pickup) continue
      const dropoff = this.randomDeliveryPoint(pickup.x, pickup.z, 700, DELIVERY_MAX_STRAIGHT_M)
      if (!dropoff) continue
      const pickupEdge = this.net.edgeById(pickup.edgeId)
      if (!pickupEdge) continue
      const plan = yield* this.autopilot.planSteps(
        { edge: pickupEdge, s: pickup.s },
        { edgeId: dropoff.edgeId, s: dropoff.s, name: dropoff.name },
        this.clock.hour,
      )
      if (!plan.ok) continue
      const routeM = plan.route.totalLength
      // 配送先は集荷から経路20kmまで（直線で絞ったうえで経路でも確定させる）
      if (!isDeliveryRouteLength(routeM)) continue
      // タクシー車種のときは半分がタクシー仕事（法定遵守のみ・基本報酬3倍）になる。
      // タクシー以外ではタクシー仕事は出ない（受注できないため）
      const kind = settings.carModel === 'taxi' && Math.random() < 0.5 ? 'taxi' : 'delivery'
      const offer: DeliveryOffer = {
        id: ++this.deliverySeq,
        kind,
        pickup,
        dropoff,
        routeM,
        baseCoins: baseCoinsFor(routeM) * (kind === 'taxi' ? TAXI_FACTOR : 1),
        estSec: this.routeEstSec(plan.route.legs),
      }
      this.fillDeliveryAddresses(offer)
      return { offer, route: plan.route }
    }
    return null
  }

  /** 案件の地点をナビの目的地の形にする */
  private jobDest(point: DeliveryPoint, label: string): JumpTarget {
    return {
      edgeId: point.edgeId,
      s: point.s,
      x: point.x,
      z: point.z,
      name: `${label}（${point.name}）`,
      distance: 0,
    }
  }

  /**
   * 案件の地点へナビ案内を自動でセットする（受注時＝集荷地点、
   * 集荷完了時＝配達地点）。経路は探索済みのものを渡すので固まらない。
   * 自動運転中なら自動運転の行き先も案件の地点へ切り替え、
   * 他プレイヤー追従中は追従をやめて手動案内にする。
   * 手動で目的地を変えた場合は上書きしない（次の自動セットは
   * 集荷完了のタイミングだけ）。
   */
  private setJobNavigation(dest: JumpTarget, route: PlannedRoute, lanePos?: number): void {
    if (this.autopilot?.active) {
      const hit = this.player.hit
      const pos = lanePos ?? (hit ? RoadNetwork.lanePosOf(route.legs[0].edge, hit.lateral) : 0)
      this.autopilot.start(route, pos)
      this.setNavigation(dest, route, true, true)
      return
    }
    if (this.follow) {
      this.follow = null
      this.releaseSignalPriority()
      this.showAutopilotEnd('追従を解除しました', '案件の目的地へ案内します')
    }
    this.setNavigation(dest, route, false, true)
  }

  /** ナビの目的地が案件の地点なら案内を終了する（キャンセル・完了時） */
  private clearJobNavigation(): void {
    const job = delivery.active ?? delivery.offer
    if (!this.nav || !job) return
    const dest = this.nav.dest
    const isJobPoint = [job.pickup, job.dropoff].some(
      (pt) => pt.edgeId === dest.edgeId && Math.abs(pt.s - dest.s) < 1,
    )
    if (isJobPoint) this.clearNavigation()
  }

  private acceptDelivery(mode: DeliveryMode): void {
    const offer = delivery.offer
    if (!offer || delivery.active || this.bench || this.pendingAcceptGen || this.jobBusy) return
    if (offer.kind === 'taxi' && (mode !== 'legal' || settings.carModel !== 'taxi')) {
      this.showNotice('タクシー仕事はタクシー車種で安全運転（法定遵守）でしか受注できません')
      return
    }
    // 現在地→集荷の経路探索は分割実行する（受注クリックで固まらないため）。
    // 探索した経路は見込み時間と、受注後のナビ自動セットの両方に使う
    this.jobBusy = true
    this.pendingAcceptGen = this.acceptDeliverySteps(mode, offer)
    this.showNotice('受注処理中…')
  }

  private *acceptDeliverySteps(mode: DeliveryMode, offer: DeliveryOffer): Generator<void, void, void> {
    const dest = this.jobDest(offer.pickup, offer.kind === 'taxi' ? '乗客地点' : '集荷地点')
    // 現在地→集荷の見込み時間（タイムアタックの基準に含める。経路が引けなければ直線距離で見積もる）
    let toPickupSec =
      (Math.hypot(offer.pickup.x - this.player.position.x, offer.pickup.z - this.player.position.z) * 1.35) / 7
    let navRoute: PlannedRoute | null = null
    let navLanePos = 0
    let navError = ''
    if (this.autopilot) {
      const plan = yield* this.planRouteSteps(dest, true)
      if (plan.ok) {
        toPickupSec = this.routeEstSec(plan.route.legs)
        navRoute = plan.route
        navLanePos = plan.lanePos
      } else {
        navError = plan.reason
      }
    }
    const targetSec = toPickupSec + offer.estSec
    const playerX = this.player.position.x
    const playerZ = this.player.position.z
    void acceptJobServer(offer.id, mode, Math.round(targetSec), playerX, playerZ)
      .then(() => {
        delivery.offer = null
        delivery.result = null
        this.deliveryElapsed = 0
        this.deliveryStop = 0
        this.deliveryAutoM = 0
        delivery.active = {
          ...offer,
          mode,
          phase: 'pickup',
          elapsedSec: 0,
          targetSec,
          violations: 0,
          accidents: 0,
          autoM: 0,
          autoUsed: false,
          distM: Math.hypot(offer.pickup.x - this.player.position.x, offer.pickup.z - this.player.position.z),
          stopSec: 0,
        }
        // 集荷地点へのナビを自動でセットする
        if (navRoute) this.setJobNavigation(dest, navRoute, navLanePos)
        const label = offer.kind === 'taxi' ? 'タクシー仕事' : '配達'
        const toward = offer.kind === 'taxi' ? '乗客の所' : '集荷地点'
        this.showNotice(
          navRoute
            ? `${label}を受注しました（${mode === 'legal' ? '法定遵守' : 'タイムアタック'}・${toward}へ案内します）`
            : `${label}を受注しました（${toward}へ向かってください。ナビはセットできませんでした: ${navError}）`,
        )
      })
      .catch((e: unknown) => {
        this.showNotice(e instanceof Error ? e.message : '受注に失敗しました')
      })
      .finally(() => {
        this.jobBusy = false
      })
  }

  private declineDelivery(): void {
    if (!delivery.offer || this.pendingAcceptGen || this.jobBusy) return
    cancelJobServer(delivery.offer.id)
    delivery.offer = null
    this.jobRoute = null
    this.nextDeliveryOfferAt = this.time + this.deliveryInterval()
  }

  private cancelDelivery(): void {
    if (!delivery.active) return
    const kind = delivery.active.kind
    cancelJobServer(delivery.active.id)
    this.clearJobNavigation()
    delivery.active = null
    this.jobRoute = null
    this.nextDeliveryOfferAt = this.time + this.deliveryInterval()
    this.showNotice(kind === 'taxi' ? 'タクシー仕事をキャンセルしました（フリーモードに戻ります）' : '配達をキャンセルしました（フリーモードに戻ります）')
  }

  /**
   * 分割実行中の経路探索を、1フレームあたりの時間予算内で進める。
   * 終わったら結果を返し、途中なら null（次フレームに続ける）。
   * 予算は描画を圧迫しない範囲に抑える（依頼生成は裏側の処理なので
   * 最大2ms、受注はクリックへの応答なので少し多めの4ms）。
   * 以前は6msで、生成中（数十〜百フレーム）の間ずっとフレーム時間が
   * 伸びて依頼画面が出る頃にフレーム落ちとして見えていた。
   * 2026-12-24に再発した分は、全候補から一様に拾う集荷の当たり率低下
   * （失敗試行の繰り返し）と20km超の経路探索が主因だったため、候補の
   * 空間格子化・常駐変化での作り直し・経路20km上限と合わせて直した。
   */
  private advanceGen<T>(
    gen: Generator<void, T, void>,
    budgetMs = 2.5,
  ): { done: true; value: T } | { done: false } {
    const started = performance.now()
    for (;;) {
      const r = gen.next()
      if (r.done) return { done: true, value: r.value }
      if (performance.now() - started >= budgetMs) return { done: false }
    }
  }

  private updateDelivery(dt: number): void {
    // 設定でオフにしたら提示中の依頼を取り下げる（受注中はそのまま続けられる）
    if (!settings.deliveryEnabled && delivery.offer && !this.pendingAcceptGen) {
      cancelJobServer(delivery.offer.id)
      delivery.offer = null
      this.jobRoute = null
      this.nextDeliveryOfferAt = this.time + this.deliveryInterval()
    }
    // 受注時の経路探索（分割実行）を進める
    if (this.pendingAcceptGen) {
      const r = this.advanceGen(this.pendingAcceptGen, 4)
      if (r.done) this.pendingAcceptGen = null
    }
    // 依頼生成（経路探索）の分割実行を進める。生成中に出せない状態になったら中止する
    if (this.pendingOfferGen) {
      if (!settings.deliveryEnabled || delivery.active || this.bench || this.spectate) {
        this.pendingOfferGen.return(null)
        this.pendingOfferGen = null
      } else {
        const r = this.advanceGen(this.pendingOfferGen, this.frameBudget(2, 1.5, 1))
        if (r.done) {
          this.pendingOfferGen = null
          const made = r.value
          if (made && !this.jobBusy) {
            const { offer, route } = made
            // 依頼はサーバーへ登録してから提示する（基本報酬はサーバー計算が正）
            this.jobBusy = true
            void createJobOfferServer({
              kind: offer.kind,
              pickupName: offer.pickup.name,
              dropoffName: offer.dropoff.name,
              pickupX: offer.pickup.x,
              pickupZ: offer.pickup.z,
              dropoffX: offer.dropoff.x,
              dropoffZ: offer.dropoff.z,
              routeM: Math.round(offer.routeM),
              estSec: Math.round(offer.estSec),
            })
              .then(({ jobId, baseCoins }) => {
                offer.id = jobId
                offer.baseCoins = baseCoins
                if (!delivery.active && settings.deliveryEnabled) {
                  delivery.offer = offer
                  delivery.result = null
                  this.jobRoute = route
                  this.deliveryOfferExpiresAt = this.time + 60
                  this.showNotice(offer.kind === 'taxi' ? 'タクシー仕事の依頼が届きました（報酬3倍・安全運転のみ）' : '配達の依頼が届きました')
                } else {
                  cancelJobServer(jobId)
                }
              })
              .catch(() => {
                this.nextDeliveryOfferAt = this.time + 15
              })
              .finally(() => {
                this.jobBusy = false
              })
          } else if (!made) {
            this.nextDeliveryOfferAt = this.time + 15
          }
        }
      }
    }
    // 依頼の発生（約1分ごと。受注中・提示中・ベンチマーク・他プレイヤー視点中は出さない。
    // 生成は経路探索を含むため分割実行し、終わったフレームで提示する。
    // 1フレームの予算を小さくした分だけ生成に数秒かかることがあるため、
    // 予定時刻の10秒前から生成を始めて表示が遅れないようにする）
    if (
      settings.deliveryEnabled &&
      !delivery.offer &&
      !delivery.active &&
      !this.pendingOfferGen &&
      !this.jobBusy &&
      !this.bench &&
      !this.spectate &&
      this.time >= this.nextDeliveryOfferAt - 10
    ) {
      this.pendingOfferGen = this.makeDeliveryOfferSteps()
    }
    if (delivery.offer && !this.pendingAcceptGen && this.time > this.deliveryOfferExpiresAt) {
      cancelJobServer(delivery.offer.id)
      delivery.offer = null
      this.jobRoute = null
      this.nextDeliveryOfferAt = this.time + this.deliveryInterval()
    }

    const a = delivery.active
    // 表示の更新は4回/秒（reactive の書き換えで毎フレーム再描画しない）
    const uiTick = this.time - this.deliveryUiAt >= 0.25
    if (uiTick) {
      this.deliveryUiAt = this.time
      if (delivery.offer) delivery.offerRemainSec = Math.max(0, this.deliveryOfferExpiresAt - this.time)
    }
    if (!a) return

    this.deliveryElapsed += dt
    if (this.autopilot?.active) {
      this.deliveryAutoM += Math.abs(this.player.speed) * dt
      if (this.deliveryAutoM > 50 && !a.autoUsed) {
        a.autoUsed = true
        // サーバーへも申告して単調に記録する（地域再読み込み・再ログインで
        // クライアントの記憶が消えても70%減額を回避できないように）
        reportJobAutoServer(a.id)
      }
    }
    const target = a.phase === 'pickup' ? a.pickup : a.dropoff
    const dist = Math.hypot(target.x - this.player.position.x, target.z - this.player.position.z)
    if (uiTick) {
      a.distM = dist
      a.elapsedSec = this.deliveryElapsed
      a.autoM = this.deliveryAutoM
      a.stopSec = this.deliveryStop
    }
    // 完了判定: 目的地25m以内（高さも近い）で2秒止まる
    const arrived = dist <= 25 && Math.abs(target.y - this.player.position.y) <= 6 && Math.abs(this.player.speed) < 1
    this.deliveryStop = arrived ? this.deliveryStop + dt : 0
    if (this.deliveryStop < 2) return
    this.deliveryStop = 0
    a.stopSec = 0
    if (this.jobBusy) return
    if (a.phase === 'pickup') {
      this.jobBusy = true
      void pickupJobServer(a.id)
        .then(() => {
          a.phase = 'dropoff'
          a.distM = Math.hypot(a.dropoff.x - this.player.position.x, a.dropoff.z - this.player.position.z)
          // 配達地点（目的地）へのナビを自動でセットする。
          // 経路は依頼生成時に探索済みの集荷→配達経路をそのまま使う
          if (this.jobRoute) {
            this.setJobNavigation(
              this.jobDest(a.dropoff, a.kind === 'taxi' ? '目的地' : '配達地点'),
              this.jobRoute,
            )
            this.showNotice(a.kind === 'taxi' ? '乗客を乗せました。目的地へ案内します' : '集荷完了。配達地点へ案内します')
          } else {
            this.showNotice(a.kind === 'taxi' ? '乗客を乗せました。目的地へ向かってください' : '集荷完了。配達地点へ向かってください')
          }
        })
        .catch((e: unknown) => {
          this.showNotice(e instanceof Error ? e.message : '集荷の記録に失敗しました。もう一度止まってください')
        })
        .finally(() => {
          this.jobBusy = false
        })
      return
    }
    // 報酬・クエスト・完了数はサーバーが計算して確定する（クライアント申告は使わない）
    this.jobBusy = true
    void completeJobServer(a.id, a.autoUsed)
      .then((data) => {
        const result = data as unknown as DeliveryResult
        recordDelivery(result, a.pickup.name, a.dropoff.name, {
          coins: Number(data.coins ?? delivery.coins),
          questProgress: Number(data.questProgress ?? delivery.questProgress),
          completed: Number(data.completed ?? delivery.completed),
        })
        delivery.result = result
        this.clearJobNavigation()
        delivery.active = null
        this.jobRoute = null
        this.nextDeliveryOfferAt = this.time + this.deliveryInterval()
        this.showNotice(
          result.questBonusCoins > 0
            ? `クエスト達成！ 5回成功で +${result.questBonusCoins.toLocaleString()} コイン（合計 ${(result.totalCoins + result.questBonusCoins).toLocaleString()} コイン獲得）`
            : `${a.kind === 'taxi' ? 'タクシー仕事' : '配達'}完了！ ${result.totalCoins.toLocaleString()} コイン獲得`,
        )
      })
      .catch((e: unknown) => {
        this.showNotice(e instanceof Error ? e.message : '配達完了の記録に失敗しました。もう一度止まってください')
      })
      .finally(() => {
        this.jobBusy = false
      })
  }

  /**
   * 地図でクリックした (x, z) の近くにある道路を探す（半径 300m 以内で一番近いもの）。
   * 高架と下の一般道が重なっているときは、少しだけ首都高を優先する。
   */
  private findJump(
    x: number,
    z: number,
    roadKind: CaptureRoadKind = 'any',
    radius = 300,
  ): JumpTarget | null {
    let best: JumpTarget | null = null
    let bestScore = Infinity
    for (const e of this.net.edges) {
      // 撮影モードの車アンカー用（通常の地図ジャンプは any・半径300mのまま）
      if (roadKind === 'motorway' && e.kind !== 'motorway') continue
      if (roadKind === 'surface' && e.kind === 'motorway') continue
      if (Math.hypot(e.cx - x, e.cz - z) - e.radius > radius) continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i]
        const sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        const px = ax + sx * t, pz = az + sz * t
        const d = Math.hypot(x - px, z - pz)
        const score = d - (e.kind === 'motorway' ? 6 : 0) - (e.kind === 'service' ? -4 : 0)
        if (d > radius || score >= bestScore) continue
        bestScore = score
        const name = e.name || e.ref || (e.kind === 'motorway' ? '首都高速' : '一般道')
        best = { edgeId: e.id, s: e.cum[i] + Math.sqrt(l2) * t, x: px, z: pz, name, distance: d }
      }
    }
    return best
  }

  /**
   * ジャンプ先の道路へ車を移す（止まった状態で、道路の向きに合わせて置く）。
   * ジャンプは1回 JUMP_FEE コイン（不足でもマイナスにしてよい。高速料金と同じ扱い）。
   * 高速乗車中に下道へジャンプしたら、そこで降りたことにして乗車地点からの
   * 直線距離で高速料金を精算する。下道から高速へジャンプしたら、そこから
   * 入場したこととして乗車地点を記録する。高速→高速・下道→下道は出入り扱いなし
   * （高速→高速は乗車地点を引き継ぐ）。free はベンチマーク開始時の内部移動用で、
   * 料金も表示もなしに判定だけリセットする。
   */
  private jumpTo(t: JumpTarget, free = false, prepared = false): void {
    if (this.bench) return
    if (delivery.active) {
      this.showNotice('配達受注中はジャンプできません（配達をキャンセルすると使えます）')
      return
    }
    const e = this.net.edgeById(t.edgeId)
    const jumpDist = Math.hypot(t.x - this.player.position.x, t.z - this.player.position.z)
    if (!e || (this.regionStream && jumpDist > 600 && !prepared)) {
      // 遠方へのジャンプは、目的地エッジ自体が粗グラフで常駐していても
      // すぐには移らない。詳細タイル・道路索引・路面描画が揃う前に移ると
      // 移動先が描画されておらず、道路判定が取れない間のフォールバックで
      // 意図しない場所へ飛ばされることがある。画面を止めず裏で用意して
      // から移る（料金・高速精算は実際に移る時点で通常どおり行う）
      if (this.regionStream && Number.isFinite(t.x) && Number.isFinite(t.z)) {
        const seq = ++this.jumpPrepSeq
        void this.prepareAndJump(t, free, seq)
      } else {
        this.showNotice('ジャンプ先の道路が見つかりませんでした')
      }
      return
    }
    this.jumpPrepSeq++
    this.pendingJump = null
    const wasOnHighway = this.onHighway ?? this.player.hit?.edge.kind === 'motorway'
    const preJump = { x: this.player.position.x, z: this.player.position.z }
    const preJumpKind = this.player.hit ? this.classifyHighwayEdge(this.player.hit.edge) : null
    this.cancelAutopilot('ジャンプしたため、手動運転に戻ります')
    // 一方通行は一番左の車線、対面通行は左側（日本は左側通行）
    const lateral = e.oneway ? RoadNetwork.laneOffset(e, 0) : -e.width / 4
    this.player.placeOn(e, Math.min(Math.max(t.s, 1), e.length - 1), lateral)
    this.highwayPending = null
    if (free) {
      this.onHighway = null
      this.resetHighwayToll()
    } else {
      chargeCoins(JUMP_FEE)
      chargeServer('jump', JUMP_FEE)
      // 抜き打ちイベント開催中のジャンプは対象外（サーバーへ申告し、表示も対象外にする）
      this.conn?.sendJumped()
      if (serverEvent.current && !serverEvent.achieved) {
        serverEvent.jumped = true
        this.showNotice('ジャンプしたため、開催中の抜き打ちイベントは対象外になりました')
      }
      const nowOnHighway = e.kind === 'motorway'
      const p = this.player.position
      if (wasOnHighway && !nowOnHighway) {
        // 高速→下道: ここで降りたことにして精算する。入場地点が分からない
        // 回（高速上で再開）も従来どおりジャンプ前地点を起点に数える
        if (!this.highwayEntry) this.beginHighwayToll(preJump.x, preJump.z, preJumpKind)
        const { toll, segments } = this.settleHighwayToll(p.x, p.z)
        this.onHighway = false
        this.resetHighwayToll()
        if (toll >= HIGHWAY_TOLL_NOTICE_MIN_COINS) {
          this.showCenterNotice(
            '高速道路を降りました',
            `通行料金: ${toll.toLocaleString()}コイン`,
            `${this.highwayTollDetail(segments)}・ジャンプ料金: ${JUMP_FEE}コイン`,
          )
        } else {
          // 50コイン未満の精算表示は出さない（課金は従来どおり）。ジャンプ料金だけ知らせる
          this.showNotice(`ジャンプしました（-${JUMP_FEE} コイン）`)
        }
      } else if (!wasOnHighway && nowOnHighway) {
        // 下道→高速: ここから入場したことにする
        this.onHighway = true
        this.beginHighwayToll(p.x, p.z, this.classifyHighwayEdge(e))
        // 入場表示は料金50コイン分に達したときに出す（updateHighway）。ジャンプ料金だけ先に知らせる
        this.showNotice(`ジャンプしました（-${JUMP_FEE} コイン）`)
      } else {
        // 高速→高速は乗車地点を引き継ぐ。区分が変わる場合はジャンプ先で
        // 区間を切り、前の区間はジャンプ先までの直線で数える。下道→下道はそのまま
        this.onHighway = nowOnHighway
        if (!nowOnHighway) {
          this.resetHighwayToll()
        } else if (this.highwayEntry) {
          const kind = this.classifyHighwayEdge(e)
          if (kind && !this.highwayTollKind) {
            this.highwayTollKind = kind
          } else if (kind && kind !== this.highwayTollKind) {
            this.highwayKindPending = { kind, since: this.time, x: p.x, z: p.z }
            this.applyHighwayKindPending()
          }
        }
        this.showNotice(`ジャンプしました（-${JUMP_FEE} コイン）`)
      }
    }
    this.refreshHighwayTollEstimate()
    // カメラもすぐ車の後ろへ（遠くから飛んでこないように）
    this.camPos.set(
      this.player.position.x - this.player.forwardX * 8,
      this.player.position.y + 3,
      this.player.position.z - this.player.forwardZ * 8,
    )
    // 先読み半径はジャンプ直後から少しずつ広げる（streamAreas）。
    // 周りの読み込み中心も移動先へ寄せておき、次フレームで17系統を
    // 一斉に消化する「テレポート直後の重さ」を出さない
    this.jumpRampAt = this.time
    // 移動先の景色で濡れ路面反射を撮り直す（前の場所の映り込みを残さない）
    this.wetForceCapture = true
    // ジャンプ先の場所カード（G12。ベンチ等の内部移動 free では出さない）
    if (!free && !this.capture) {
      showPlaceCard('jump', this.player.position.x, this.player.position.z, this.clock.label, this.serverWeather)
    }
    this.streamCx = this.player.position.x
    this.streamCz = this.player.position.z
    this.streamRequeue = false
    if (this.streamQueue.length === 0) this.enqueueStreamTasks()
    this.lastStream = this.time
  }

  /** 画面上部に数秒だけお知らせを出す（自動運転の開始・解除・到着など） */
  private showNotice(text: string): void {
    hud.notice = text
    this.noticeUntil = this.time + 4
  }

  /**
   * 自動運転の解除・終了を知らせる画面を出す（見出し＋理由、5秒）。
   * 上部のお知らせ・ナビ案内とは別の場所（その下）に固定で出すので、
   * ほかのお知らせと重ならず、後から来たお知らせに上書きもされない。
   */
  private showAutopilotEnd(title: string, sub: string): void {
    hud.autopilotEnd = title
    hud.autopilotEndSub = sub
    this.autopilotEndUntil = this.time + 5
  }

  /**
   * 全プレイヤー向けテキストチャットを送信する（1回 CHAT_FEE コイン、送信後は60秒送れない）。
   * 送れなかったら理由を返す（送れたら null）。自分の表示はサーバーからの配信で出す。
   * オフライン・未接続・クールダウン中・空文は課金しない。
   */
  private sendChat(raw: string): string | null {
    const text = sanitizeChatText(raw)
    if (!text) return 'メッセージを入力してください'
    updateChatCooldown()
    if (chat.cooldownRemainSec > 0) return `チャットはあと${chat.cooldownRemainSec}秒送れません（1回${CHAT_FEE}コイン・60秒クールダウン）`
    if (!this.conn || this.conn.mode !== 'online' || hud.mode !== 'online') return 'オフラインではチャットを送信できません'
    if (!this.conn.sendChat(text)) return 'サーバーに接続できていないため送信できませんでした'
    chargeCoins(CHAT_FEE)
    chargeServer('chat', CHAT_FEE)
    pushFeedNotice(`チャット送信のため${CHAT_FEE}コイン消費`)
    startChatCooldown()
    return null
  }

  /** 画面中央に大きくお知らせを出す（高速道路への出入りなど。sub2 は注記の2行目） */
  private showCenterNotice(text: string, sub = '', sub2 = ''): void {
    hud.centerNotice = text
    hud.centerNoticeSub = sub
    hud.centerNoticeSub2 = sub2
    this.centerNoticeUntil = this.time + 3.5
  }

  /** 高速料金の区間状態を消す（降車・判定リセット時） */
  private resetHighwayToll(): void {
    this.highwayEntry = null
    this.highwayTripEntry = null
    this.highwayTollKind = null
    this.highwayTollSettled = emptyHighwayTollSegments()
    this.highwayKindPending = null
    this.highwayEntryNoticeShown = false
  }

  /** 高速へ入ったことにする（料金区間の起点と区分を記録する） */
  private beginHighwayToll(x: number, z: number, kind: HighwayTollKind | null): void {
    this.highwayEntry = { x, z }
    this.highwayTripEntry = { x, z }
    this.highwayTollKind = kind
    this.highwayTollSettled = emptyHighwayTollSegments()
    this.highwayKindPending = null
    this.highwayEntryNoticeShown = false
  }

  /**
   * エッジの料金区分。名前・番号で判別できないランプは、進める先を
   * たどって本線の区分を見る（入口ランプは入る先の高速の区分になる。
   * 出口ランプは先が一般道なので null のまま＝直前の区分を引き継ぐ）。
   * 先で両方の区分に分かれる場合は判別できないものとして null。
   */
  private classifyHighwayEdge(edge: Edge): HighwayTollKind | null {
    const direct = highwayTollKindOf(edge)
    if (direct || edge.kind !== 'motorway') return direct
    const seen = new Set<number>([edge.id])
    let frontier: { e: Edge; dist: number }[] = [{ e: edge, dist: 0 }]
    let found: HighwayTollKind | null = null
    for (let depth = 0; depth < 24 && frontier.length; depth++) {
      const next: { e: Edge; dist: number }[] = []
      for (const { e, dist } of frontier) {
        for (const id of e.next) {
          if (seen.has(id)) continue
          seen.add(id)
          const n = this.net.allEdgeById(id)
          if (!n || n.kind !== 'motorway') continue
          const kind = highwayTollKindOf(n)
          if (kind) {
            if (found && found !== kind) return null
            found = kind
          } else if (dist + n.length <= 3000) {
            next.push({ e: n, dist: dist + n.length })
          }
        }
      }
      frontier = next
    }
    return found
  }

  /** 乗り継ぎ候補があれば、その境界で今の区間を確定させる */
  private applyHighwayKindPending(): void {
    const pending = this.highwayKindPending
    if (!pending || !this.highwayEntry) return
    const kind = this.highwayTollKind ?? 'shutoko'
    const straightM = Math.hypot(pending.x - this.highwayEntry.x, pending.z - this.highwayEntry.z)
    if (kind === 'other') this.highwayTollSettled.otherM += straightM
    else this.highwayTollSettled.shutokoM += straightM
    this.highwayEntry = { x: pending.x, z: pending.z }
    this.highwayTollKind = pending.kind
    this.highwayKindPending = null
  }

  /** 今の地点までの区間ごとの直線距離（確定済み区間＋今の区間） */
  private currentHighwayTollSegments(x: number, z: number): HighwayTollSegments {
    const segments = { ...this.highwayTollSettled }
    if (this.highwayEntry) {
      const straightM = Math.hypot(x - this.highwayEntry.x, z - this.highwayEntry.z)
      // 区分が最後まで判別できなかった区間は従来どおり首都高の単価で数える
      if (this.highwayTollKind === 'other') segments.otherM += straightM
      else segments.shutokoM += straightM
    }
    return segments
  }

  /** 精算表示の内訳（区分ごとの直線距離×単価） */
  private highwayTollDetail(segments: HighwayTollSegments): string {
    const parts: string[] = []
    if (segments.shutokoM > 0) parts.push(`首都高 直線 ${(segments.shutokoM / 1000).toFixed(1)}km × 100コイン/km`)
    if (segments.otherM > 0) parts.push(`首都高以外 直線 ${(segments.otherM / 1000).toFixed(1)}km × 25コイン/km`)
    return parts.join('＋') || '直線 0.0km'
  }

  /**
   * 高速料金を精算する（区間ごとに単価を掛けて合算し、サーバーへも
   * 区分ごとに申告する。額はサーバーが距離と区分から決める）。
   * 入場地点が分からない回は精算しない。
   */
  private settleHighwayToll(x: number, z: number): { toll: number; segments: HighwayTollSegments } {
    const segments = emptyHighwayTollSegments()
    if (!this.highwayEntry) return { toll: 0, segments }
    this.applyHighwayKindPending()
    const total = this.currentHighwayTollSegments(x, z)
    const toll = highwayTollForSegments(total)
    chargeCoins(toll)
    if (total.shutokoM > 0) chargeServer('highway', highwayTollFor(total.shutokoM, 'shutoko'), total.shutokoM)
    if (total.otherM > 0) chargeServer('highway-other', highwayTollFor(total.otherM, 'other'), total.otherM)
    return { toll, segments: total }
  }

  /**
   * 高速道路への出入りの検知と高速料金。
   * 今いる道路（player.hit）の種別が motorway かどうかで判定する。道路の判定が
   * 取れない間（路外など）は直前の状態を保つ。入った地点を覚えておき、降りたときに
   * 入った地点からの直線距離に単価を掛けた料金を引く（首都高速は1kmあたり
   * 100コイン、それ以外の高速道路はその25%の25コイン。残高はマイナスに
   * なってよい）。首都高と他高速を乗り継いだ場合は乗り継ぎ地点で区間を
   * 分け、区間ごとの直線距離×単価を合算する。区分は路線名・番号で判別し
   * （highwayToll.ts）、判別できないランプは直前の区分を引き継ぐ。
   * スポーン直後の最初の判定では表示も料金もなし（高速上に再開した場合は
   * 入った地点が分からないので、その回の料金は引かない）。
   * 出入りの中央表示は、IC付近の側道で入ってすぐ出たときの0コイン精算表示を
   * 避けるため、料金が HIGHWAY_TOLL_NOTICE_MIN_COINS（50コイン分）
   * 以上になったときだけ出す。入場表示はその額に達した時点で一度だけ出し、
   * 50コイン未満で降りた場合は降車・精算表示を出さない（課金自体は従来どおりで、
   * 0コインのときは引かない）。乗車中の概算表示は従来どおり入場直後から出す。
   * ベンチマーク・他プレイヤー視点中は判定しない。
   * 乗車中は、区間ごとの直線距離で計算した料金の概算を
   * コイン残高の近くにリアルタイム表示する（精算と同じ計算。降りたら消す）。
   * 出入りと乗り継ぎの遷移は、判定が2秒続いてから確定する（並走する一般道の
   * 高架などを一瞬拾っただけで降りた扱いにして精算しないため。入場・降車・
   * 乗り継ぎ地点は遷移候補の最初の位置を使う）。
   */
  private updateHighway(): void {
    if (this.bench || this.spectate) {
      this.onHighway = null
      this.resetHighwayToll()
      this.highwayPending = null
      this.refreshHighwayTollEstimate()
      return
    }
    const hit = this.player.hit
    if (!hit) {
      this.refreshHighwayTollEstimate()
      return
    }
    const on = hit.edge.kind === 'motorway'
    if (this.onHighway === null) {
      this.onHighway = on
      this.resetHighwayToll()
      this.highwayPending = null
      this.refreshHighwayTollEstimate()
      return
    }
    if (on === this.onHighway) {
      this.highwayPending = null
      if (on && this.highwayEntry) {
        // 首都高⇔他高速の乗り継ぎ検知。区分が未判別だった区間は、
        // 本線で判別できた時点でその区分として数える（区間は切らない）
        const kind = this.classifyHighwayEdge(hit.edge)
        if (kind && !this.highwayTollKind) {
          this.highwayTollKind = kind
          this.highwayKindPending = null
        } else if (kind && kind !== this.highwayTollKind) {
          const p = this.player.position
          if (!this.highwayKindPending || this.highwayKindPending.kind !== kind) {
            this.highwayKindPending = { kind, since: this.time, x: p.x, z: p.z }
          } else if (this.time - this.highwayKindPending.since >= 2) {
            this.applyHighwayKindPending()
          }
        } else if (kind) {
          this.highwayKindPending = null
        }
      }
      this.refreshHighwayTollEstimate()
      this.maybeShowHighwayEntryNotice()
      return
    }
    const p = this.player.position
    if (!this.highwayPending || this.highwayPending.on !== on) {
      this.highwayPending = { on, since: this.time, x: p.x, z: p.z }
      this.refreshHighwayTollEstimate()
      return
    }
    if (this.time - this.highwayPending.since < 2) {
      this.refreshHighwayTollEstimate()
      return
    }
    const at = this.highwayPending
    this.highwayPending = null
    this.onHighway = on
    if (on) {
      this.beginHighwayToll(at.x, at.z, this.classifyHighwayEdge(hit.edge))
      this.refreshHighwayTollEstimate()
      // 入場表示は料金50コイン分に達したときに出す（maybeShowHighwayEntryNotice）
      return
    }
    if (!this.highwayEntry) {
      // 高速上で再開して入場地点が分からない回は精算しない。0コイン精算の
      // 表示も出さない（50コイン未満の降車表示を出さない方針に合わせる）
      this.resetHighwayToll()
      this.refreshHighwayTollEstimate()
      return
    }
    const { toll, segments } = this.settleHighwayToll(at.x, at.z)
    this.resetHighwayToll()
    this.refreshHighwayTollEstimate()
    if (toll < HIGHWAY_TOLL_NOTICE_MIN_COINS) return
    this.showCenterNotice(
      '高速道路を降りました',
      `通行料金: ${toll.toLocaleString()}コイン`,
      this.highwayTollDetail(segments),
    )
  }

  /**
   * 高速乗車中、料金が HIGHWAY_TOLL_NOTICE_MIN_COINS（50コイン分）
   * 以上になった時点で「高速道路に入りました」を一度だけ出す。IC付近の側道で
   * 高速判定に入ってすぐ出る場合は表示されないまま終わる。
   */
  private maybeShowHighwayEntryNotice(): void {
    if (!this.onHighway || !this.highwayEntry || this.highwayEntryNoticeShown) return
    const p = this.player.position
    const coins = highwayTollForSegments(this.currentHighwayTollSegments(p.x, p.z))
    if (coins < HIGHWAY_TOLL_NOTICE_MIN_COINS) return
    this.highwayEntryNoticeShown = true
    const rate =
      this.highwayTollKind === 'other'
        ? '直線距離1kmあたり25コイン（首都高速以外）'
        : this.highwayTollKind === 'shutoko'
          ? '直線距離1kmあたり100コイン（首都高速）'
          : '直線距離1kmあたり首都高速100コイン・それ以外25コイン'
    this.showCenterNotice('高速道路に入りました', `降りると、入った地点からの${rate}の高速料金がかかります`)
  }

  /**
   * 高速料金の概算表示を現在地で更新する。高速乗車中で入場地点が分かるときだけ
   * 精算と同じ区間計算の額と入場からの直線距離を渡し、それ以外は消す。
   */
  private refreshHighwayTollEstimate(): void {
    if (!this.onHighway || !this.highwayEntry || !this.highwayTripEntry) {
      setHighwayTollEstimate(null)
      return
    }
    const p = this.player.position
    setHighwayTollEstimate({
      coins: highwayTollForSegments(this.currentHighwayTollSegments(p.x, p.z)),
      straightM: Math.hypot(p.x - this.highwayTripEntry.x, p.z - this.highwayTripEntry.z),
    })
  }

  /**
   * 自動運転を解除する（解除した旨の画面を理由つきで出す。自動運転中でなければ何もしない）。
   * keepNav のときは目的地・案内を残して手動案内に切り替える（ブレーキ解除時）。
   * それ以外（ジャンプ・道路に戻る・追従相手の切断）は案内も終了する。
   * title は追従の解除など見出しを変えたいときだけ指定する。
   */
  private cancelAutopilot(reason: string, keepNav = false, title = '自動運転を解除しました'): void {
    const wasFollow = this.follow !== null
    this.follow = null
    if (wasFollow && !this.spectate) this.conn?.sendWatch(null)
    if (!this.autopilot?.active && !wasFollow) return
    this.releaseSignalPriority()
    this.autopilot?.cancel()
    hud.autopilot = ''
    if (this.nav?.autopilot) {
      if (keepNav) this.nav.autopilot = false
      else this.clearNavigation()
    }
    this.showAutopilotEnd(title, reason)
  }

  /** 他プレイヤーを自動追従する（自動運転でその車の後ろを追い続ける） */
  private startFollow(id: number): string | null {
    if (this.bench) return 'ベンチマーク実行中です'
    const target = this.remotes.get(id)
    if (!target) return 'そのプレイヤーは見つかりません（切断したかもしれません）'
    this.stopSpectate('')
    const dest = this.findJump(target.x, target.z)
    if (!dest) {
      if (this.regionStream) {
        hud.streamNotice = '追従先の道路を裏で読み込んでいます…'
        void this.regionStream.prepareArea(target.x, target.z, 1500, 0).then(() => {
          hud.streamNotice = ''
          if (!this.disposed) {
            const err = this.startFollow(id)
            if (err) this.showNotice(err)
          }
        })
        return null
      }
      return '対象の近くの道路が見つかりません'
    }
    const err = this.startAutopilot({ ...dest, name: target.name }, true)
    if (err) return err
    this.follow = { id, name: target.name, userId: target.userId, destX: target.x, destZ: target.z, plannedAt: this.time, lastX: target.x, lastZ: target.z }
    this.conn?.sendWatch(id)
    this.showNotice(`${playerLabel(target.name, target.userId)} への追従を開始しました（ブレーキで解除）`)
    return null
  }

  /** 他プレイヤー視点で見る（自分の車はその場に残り、視点だけ移る） */
  private startSpectate(id: number): string | null {
    if (this.bench) return 'ベンチマーク実行中です'
    const target = this.remotes.get(id)
    if (!target) return 'そのプレイヤーは見つかりません（切断したかもしれません）'
    this.spectate = { id, name: target.name, userId: target.userId }
    this.conn?.sendWatch(id)
    hud.spectate = `${target.name} の視点で見ています（自分の車はその場に残ります）`
    hud.spectateName = target.name
    hud.spectateUserId = target.userId ?? ''
    // 視点を対象の後ろへ一気に移す
    this.camPos.set(target.x - Math.cos(target.heading) * 6.2, target.y + 2.1, target.z + Math.sin(target.heading) * 6.2)
    this.showNotice(`${playerLabel(target.name, target.userId)} の視点に切り替えました`)
    return null
  }

  private stopSpectate(reason: string): void {
    if (!this.spectate) return
    this.spectate = null
    if (!this.follow) this.conn?.sendWatch(null)
    hud.spectate = ''
    hud.spectateName = ''
    hud.spectateUserId = ''
    if (reason) this.showNotice(reason)
  }

  /**
   * 追従・視点の対象を見張る（毎フレーム）。
   * 切断したら安全に解除して表示し、対象がジャンプ等で遠くへ移ったら経路を引き直す。
   */
  private updateFollowSpectate(): void {
    if (this.spectate && !this.remotes.get(this.spectate.id)) {
      const label = playerLabel(this.spectate.name, this.spectate.userId)
      this.stopSpectate('')
      this.showNotice(`${label} が切断したため、通常視点に戻りました`)
    }
    const f = this.follow
    if (!f) return
    const target = this.remotes.get(f.id)
    if (!target) {
      this.cancelAutopilot(`${playerLabel(f.name, f.userId)} が切断したため、手動運転に戻ります`, false, '追従を解除しました')
      this.autoBrakeHold = true
      return
    }
    const jumped = Math.hypot(target.x - f.lastX, target.z - f.lastZ) > 300
    f.lastX = target.x
    f.lastZ = target.z
    const destMoved = Math.hypot(target.x - f.destX, target.z - f.destZ)
    const dist = Math.hypot(target.x - this.player.position.x, target.z - this.player.position.z)
    // 対象が動いた・ジャンプした・到着して止まっている間に離れたら、経路を引き直す
    const needReplan =
      jumped ||
      (this.time - f.plannedAt > 5 && destMoved > 60) ||
      (!this.autopilot?.active && dist > 30 && this.time - f.plannedAt > 3)
    if (needReplan) {
      const dest = this.findJump(target.x, target.z)
      if (dest) {
        const err = this.startAutopilot({ ...dest, name: f.name }, true)
        if (!err) {
          f.destX = target.x
          f.destZ = target.z
          f.plannedAt = this.time
          if (jumped) this.showNotice(`${playerLabel(f.name, f.userId)} が移動したため、追従の経路を引き直しました`)
        } else {
          f.plannedAt = this.time // 失敗したら少し待って再試行する
        }
      } else {
        f.plannedAt = this.time
        void this.regionStream?.prepareArea(target.x, target.z, 1500, 1)
      }
    }
    const label = `追従中: ${playerLabel(f.name, f.userId)} まで ${dist < 1000 ? `${Math.round(dist)}m` : `${(dist / 1000).toFixed(1)}km`}（ブレーキで解除）`
    if (hud.autopilot !== label) hud.autopilot = label
  }

  /** 信号優先の要求を取り下げる（通過・解除・設定オフ） */
  private releaseSignalPriority(): void {
    if (this.sigReqEdge < 0) return
    this.sigReqEdge = -1
    this.conn?.sendSignalRelease()
  }

  /**
   * 自動運転中、次の信号が近づいたら優先要求を送る（1秒ごとに更新）。
   * 到着予測が16秒以内、または停止線まで55m以内（列で止まっている場合）で要求し、
   * 通過して次の信号に移ったら前の要求を解放する。
   * 「信号を無視する」オン・優先制御オフ・手動運転では要求しない。
   */
  private updateSignalPriority(): void {
    if (this.bench) return // ベンチマーク中は信号優先要求を出さない
    const ns = this.autopilot?.active ? this.autopilot.nextSignal : null
    const want =
      ns !== null &&
      settings.autopilotSignalPriority &&
      !settings.autopilotIgnoreSignals &&
      ns.dist <= 190 &&
      // 一度要求したら、通過するまで更新し続ける（列で遅れて ETA が伸びても切らさない）
      (ns.eta <= 16 || ns.dist <= 55 || this.sigReqEdge === ns.edge.id)
    if (!want) {
      // 通過した・遠ざかった・設定が変わった場合は解放する
      if (this.sigReqEdge >= 0 && (!ns || ns.edge.id !== this.sigReqEdge || ns.dist > 190 || !settings.autopilotSignalPriority || settings.autopilotIgnoreSignals)) {
        this.releaseSignalPriority()
      }
      return
    }
    if (this.sigReqEdge !== ns.edge.id) {
      this.releaseSignalPriority()
      this.sigReqEdge = ns.edge.id
      this.lastSigReq = 0
    }
    if (this.time - this.lastSigReq >= 0.9) {
      this.lastSigReq = this.time
      this.conn?.sendSignalRequest(ns.edge.id, ns.dist, ns.eta)
    }
  }

  /**
   * 現在位置から目的地までの経路を、自動運転と同じルール
   * （一方通行・方向規制・右左折禁止を守る向きのあるエッジのグラフ）で探す。
   * 自動運転の開始とナビ案内の開始・再検索で共通に使う。
   */
  private planRoute(
    t: JumpTarget,
    reroute = false,
  ): { ok: true; route: PlannedRoute; lanePos: number } | { ok: false; reason: string } {
    const gen = this.planRouteSteps(t, reroute)
    let r = gen.next()
    while (!r.done) r = gen.next()
    return r.value
  }

  /** planRoute の分割実行版（案件受注時の探索で固まらないため） */
  private *planRouteSteps(
    t: JumpTarget,
    reroute = false,
  ): Generator<
    void,
    { ok: true; route: PlannedRoute; lanePos: number } | { ok: false; reason: string },
    void
  > {
    if (!this.autopilot) return { ok: false, reason: '経路探索の準備ができていません' }
    // 今いる向きのあるエッジ（対面通行を逆向きに走っているときは逆向きのエッジ）
    let start: { edge: Edge; s: number; lanePos: number } | null = null
    const hit = this.player.hit
    if (hit && hit.edge.sim) {
      const along = this.player.forwardX * hit.dx + this.player.forwardZ * hit.dz
      if (along >= 0) {
        start = { edge: hit.edge, s: hit.s, lanePos: RoadNetwork.lanePosOf(hit.edge, hit.lateral) }
      } else if (!hit.edge.oneway && hit.edge.reverseId >= 0) {
        const r = this.net.allEdgeById(hit.edge.reverseId)
        if (r) start = { edge: r, s: r.length - hit.s, lanePos: RoadNetwork.lanePosOf(r, -hit.lateral) }
      } else if (reroute) {
        // コースアウト後の再検索では、一方通行を逆向きに走っていても
        // その道路の正しい向きで経路を引く（コースは向き直す方向に出る）。
        // ここで失敗し続けると案内が古い経路のまま残ってしまうため
        start = { edge: hit.edge, s: hit.s, lanePos: RoadNetwork.lanePosOf(hit.edge, hit.lateral) }
      } else {
        return { ok: false, reason: '一方通行を逆向きに走っているため、経路を引けません' }
      }
    } else {
      // 道路の外にいるときは、近くの道路で向きの合うものから始める。
      // 再検索時は駐車場や路地へ入り込んでいても引けるよう、許容距離を広げる
      const near = this.findJump(this.player.position.x, this.player.position.z)
      if (near && near.distance <= (reroute ? 120 : 40)) {
        const e = this.net.edgeById(near.edgeId)
        if (e?.sim) {
          const smp = this.net.sample(e, near.s, 0, { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 })
          const along = this.player.forwardX * smp.dx + this.player.forwardZ * smp.dz
          if (along >= 0) start = { edge: e, s: near.s, lanePos: 0 }
          else if (!e.oneway && e.reverseId >= 0) {
            const r = this.net.allEdgeById(e.reverseId)
            if (r) start = { edge: r, s: r.length - near.s, lanePos: 0 }
          } else if (reroute) {
            start = { edge: e, s: near.s, lanePos: 0 }
          }
        }
      }
      if (!start) return { ok: false, reason: '道路の上（またはすぐ近く）から案内を開始してください' }
    }
    if (!start) return { ok: false, reason: '道路の上（またはすぐ近く）から案内を開始してください' }
    const plan = yield* this.autopilot.planSteps(start, t, this.clock.hour)
    if (!plan.ok) return { ok: false, reason: plan.reason }
    return { ok: true, route: plan.route, lanePos: start.lanePos }
  }

  /**
   * ナビ案内を始める（コース表示と次の曲がり角の案内。autopilot は自動運転に紐づくか）。
   * fresh（新規開始）のときは、開始直後にコースアウトしてもすぐ再検索できるよう
   * 最終再検索時刻を過去に置く。再検索で引き直した直後は、経路に乗るまで
   * 少し待ってから次の再検索をする（引き直しの繰り返しを防ぐ）。
   */
  private setNavigation(
    dest: JumpTarget,
    route: PlannedRoute,
    autopilot: boolean,
    fresh = false,
  ): void {
    const tracker = new RouteTracker(this.net, route)
    this.nav = {
      dest,
      tracker,
      autopilot,
      offTime: 0,
      replannedAt: fresh ? this.time - 10 : this.time,
      replanError: '',
    }
    this.routeCourse.setRoute(tracker.points)
    this.navHudAt = 0
  }

  /** 目的地・案内をクリアする */
  private clearNavigation(reason = ''): void {
    // 経路復元の分割実行中にクリアされたら、復元で案内を蘇らせない
    if (this.pendingRestoreGen) this.restoreNavCancelled = true
    if (!this.nav) return
    this.nav = null
    this.routeCourse.clear()
    hud.navArrow = ''
    hud.navText = ''
    hud.navSub = ''
    if (reason) this.showNotice(reason)
  }

  /**
   * 地図で選んだ場所までナビ案内する（手動運転）。
   * 始められないときは理由を返す。自動運転中だった場合は自動運転を解除して
   * 手動案内に切り替える。
   */
  private startNavigation(t: JumpTarget): string | null {
    if (this.bench) return 'ベンチマーク実行中です'
    if (this.player.speed < -0.5) return '後退中は案内を開始できません。一度止まってください'
    if (!this.net.edgeById(t.edgeId) && this.regionStream) {
      hud.streamNotice = '目的地の道路を裏で読み込んでいます…'
      void this.regionStream.prepareArea(t.x, t.z, 1500, 0).then(() => {
        hud.streamNotice = ''
        if (!this.disposed && this.net.edgeById(t.edgeId)) {
          const err = this.startNavigation(t)
          if (err) this.showNotice(err)
        } else if (!this.disposed) this.showNotice('目的地の道路データを読み込めませんでした')
      })
      return null
    }
    const plan = this.planRoute(t)
    if (!plan.ok) return plan.reason
    if (this.autopilot?.active || this.follow) {
      const wasFollow = this.follow !== null
      this.follow = null
      this.releaseSignalPriority()
      this.autopilot?.cancel()
      hud.autopilot = ''
      this.showAutopilotEnd(
        wasFollow ? '追従を解除しました' : '自動運転を解除しました',
        '手動案内に切り替えました',
      )
    }
    this.setNavigation(t, plan.route, false, true)
    const km = plan.route.totalLength / 1000
    this.showNotice(
      `案内を開始しました（${t.name}まで約${km < 1 ? `${Math.round(plan.route.totalLength)}m` : `${km.toFixed(1)}km`}・地図から目的地をクリアできます）`,
    )
    return null
  }

  /**
   * 道を間違えたときに、現在位置から目的地まで経路を引き直す。
   * 自動運転中（autoDriving）は引き直した経路で自動運転をそのまま続け、
   * 本来の道へ直線で戻ろうとはしない。引き直せなければ自動運転を解除して
   * 安全に止まり、手動案内として再試行に任せる。
   * 経路を引き直せたら true。
   */
  private rerouteNavigation(autoDriving: boolean): boolean {
    if (!this.nav) return false
    const dest = this.nav.dest
    // 一方通行を逆向きに走っているとき、引き直した経路は正しい向き
    // （＝車の後ろ向き）に出る。そのまま自動運転を再開すると後ろの
    // 経路へ無理に転回しようとするため、自動運転は解除して手動案内にする
    const hit = this.player.hit
    const wrongWayOneway =
      autoDriving &&
      hit !== null &&
      hit.edge.sim &&
      hit.edge.oneway &&
      this.player.forwardX * hit.dx + this.player.forwardZ * hit.dz < -0.5
    const plan = wrongWayOneway
      ? { ok: false as const, reason: '一方通行を逆向きに走っています' }
      : this.planRoute(dest, true)
    if (plan.ok) {
      if (autoDriving && this.autopilot) {
        this.autopilot.start(plan.route, plan.lanePos)
        hud.autopilotEnd = ''
        hud.autopilotEndSub = ''
        this.autoBrakeHold = false
      }
      this.setNavigation(dest, plan.route, autoDriving)
      const km = plan.route.totalLength / 1000
      const dist = km < 1 ? `${Math.round(plan.route.totalLength)}m` : `${km.toFixed(1)}km`
      this.showNotice(
        autoDriving
          ? `道を間違えたため、現在位置から経路を引き直しました（${dest.name}まで約${dist}・自動運転を続けます）`
          : `経路から外れたため、現在位置から案内を引き直しました（${dest.name}まで約${dist}）`,
      )
      return true
    }
    if (autoDriving) {
      // 引き直せないまま元の経路へ直線で戻ろうとしないよう解除して止まる。
      // 案内は手動案内として残し、通常の再検索で再試行する
      this.nav.replanError = plan.reason
      this.cancelAutopilot(
        `経路を引き直せなかったため、手動運転に戻ります（${plan.reason}）。案内は続けます`,
        true,
      )
      this.autoBrakeHold = true
      this.navHudAt = 0
      return false
    }
    // 失敗したら理由を案内表示に出し、少し待って自動で再試行する
    if (!this.nav.replanError) {
      this.showNotice(`経路を再計算できませんでした（${plan.reason}）。再試行します`)
    }
    this.nav.replanError = plan.reason
    this.navHudAt = 0
    return false
  }

  /**
   * ナビ案内の進捗・次の曲がり角表示・コース表示を更新する（毎フレーム）。
   * コースアウトしたら現在位置から目的地まで自動で再計算して引き直す。
   * 自動運転中も同じで、引き直した経路で自動運転を続ける（元の経路へ
   * 直線で戻ろうとしない）。他プレイヤー追従中は対象の移動に合わせて
   * 別途引き直すため、ここでは再検索しない。
   * コースアウトの判定（offRoute.ts）は横ずれだけでは足りないため3通り:
   * 大きく外れた（35m超）・平行路や曲がり損ね（経路のレッグでない道路）・
   * 逆向き走行。自動運転中は直線で戻ろうとする前に引き直せるよう、
   * 手動案内より短い時間・小さい横ずれで判定する。
   * 目的地に着いたら案内を終了する（自動運転中は到着表示を自動運転側に任せる）。
   */
  private updateNavigation(dt: number): void {
    if (!this.nav) return
    const p = this.player.position
    const upd = this.nav.tracker.update(p.x, p.z, {
      dx: this.player.forwardX,
      dz: this.player.forwardZ,
      speed: this.player.speed,
    })
    this.routeCourse.update(upd.progress)
    if (upd.arrived && !this.autopilot?.active) {
      this.clearNavigation(`目的地（${this.nav.dest.name}）に到着しました。案内を終了します`)
      return
    }
    const autoDriving =
      this.nav.autopilot && !!this.autopilot?.active && !this.follow && !this.bench
    const manual = !this.nav.autopilot || !this.autopilot?.active
    const hitEdge = this.player.hit?.edge
    const onRouteEdge = hitEdge ? this.nav.tracker.isOnRouteEdge(hitEdge.id) : false
    const need =
      !upd.arrived && (manual || autoDriving)
        ? offRouteNeedSeconds({
            offDist: upd.offDist,
            onRouteEdge,
            wrongWay: upd.wrongWay,
            speed: this.player.speed,
            autopilot: autoDriving,
          })
        : null
    const offRoute = need !== null
    if (offRoute) {
      this.nav.offTime += dt
      if (this.nav.offTime > need && this.time - this.nav.replannedAt > 4) {
        this.nav.replannedAt = this.time
        this.nav.offTime = 0
        hud.navSub = '経路から外れたため、経路を再計算中…'
        if (this.rerouteNavigation(autoDriving)) return
      }
    } else {
      this.nav.offTime = 0
      if ((manual || autoDriving) && !upd.wrongWay && upd.offDist <= 14) this.nav.replanError = ''
    }
    // HUD の案内表示は4回/秒だけ写す（コースアウト・再計算失敗の表示は即時）
    if (this.time - this.navHudAt < 0.25 && !offRoute && !this.nav.replanError) return
    this.navHudAt = this.time
    const remain =
      upd.remaining < 1000 ? `${Math.round(upd.remaining)}m` : `${(upd.remaining / 1000).toFixed(1)}km`
    if (upd.next) {
      const label = maneuverLabel(upd.next)
      hud.navArrow = label.arrow
      hud.navText = label.text
      hud.navSub = [upd.next.roadName ? `${upd.next.roadName}へ` : '', `残り ${remain}`]
        .filter(Boolean)
        .join(' ・ ')
    } else {
      hud.navArrow = '↑'
      hud.navText = `目的地まで ${remain}`
      hud.navSub = this.nav.dest.name
    }
    if (manual && this.nav.replanError) {
      hud.navSub = `経路を再計算できません（${this.nav.replanError}）。再試行します`
    } else if (offRoute) {
      hud.navSub = upd.wrongWay
        ? '経路と逆向きに走っています。再計算します…'
        : '経路から外れています。再計算します…'
    }
  }

  /**
   * 地図で選んだ場所まで自動運転で行く。始められないときは理由を返す。
   * 自動運転中も同じ経路でコースと次の曲がり角を表示する。
   */
  private startAutopilot(t: JumpTarget, quiet = false): string | null {
    if (this.bench) return 'ベンチマーク実行中です'
    if (!this.autopilot) return '自動運転の準備ができていません'
    if (this.player.speed < -0.5) return '後退中は自動運転を開始できません。一度止まってください'
    if (!this.net.edgeById(t.edgeId) && this.regionStream) {
      hud.streamNotice = '目的地の道路を裏で読み込んでいます…'
      void this.regionStream.prepareArea(t.x, t.z, 1500, 0).then(() => {
        hud.streamNotice = ''
        if (!this.disposed && this.net.edgeById(t.edgeId)) {
          const err = this.startAutopilot(t, quiet)
          if (err && !quiet) this.showNotice(err)
        } else if (!this.disposed && !quiet) this.showNotice('目的地の道路データを読み込めませんでした')
      })
      return null
    }
    const plan = this.planRoute(t)
    if (!plan.ok) return plan.reason
    this.autopilot.start(plan.route, plan.lanePos)
    hud.autopilotEnd = ''
    hud.autopilotEndSub = ''
    this.autoBrakeHold = false
    this.setNavigation(t, plan.route, true, true)
    const km = plan.route.totalLength / 1000
    if (!quiet) {
      this.showNotice(
        `自動運転を開始しました（${t.name}まで約${km < 1 ? `${Math.round(plan.route.totalLength)}m` : `${km.toFixed(1)}km`}・ブレーキで解除）`,
      )
    }
    return null
  }

  private lastPosSave = 0

  private onVisibility = (): void => {
    if (document.visibilityState === 'hidden') {
      this.savePosition()
      // バックグラウンドでは定期更新が止まるため、隠れる時点で
      // セッションフラグの鮮度を更新しておく（フラグ自体は消さない。
      // 隠れたままOSに落とされたら次回省メモリになる）
      this.writePlaySession()
    }
  }

  private savePosition = (): void => {
    if (this.bench || this.capture) return // ベンチマーク・撮影中の位置で再開位置を上書きしない
    // 現在位置・オドメーター・燃料はサーバーDBへ保存する（localStorage には保存しない）
    const p = this.player.position
    sendProgress({
      odometerKm: this.gauges.odometerKm,
      fuel: this.gauges.fuel,
      position: { x: p.x, y: p.y, z: p.z, h: this.player.heading },
    })
  }

  /**
   * 開始位置の優先順位: 地域再読み込みで残した位置 → サーバーDBに保存された
   * 最後の位置 → 新規スポーン地点（行幸通り＋10件からランダム。spawnPoints.ts）。
   * 新規地点はネットワーク読み込み前に決めてあり（タイル常駐の中心に使うため）、
   * ここでは実エッジへ解決して、一番左の車線に道路の向きで置く。
   * 広くて交通の邪魔になりにくい地上の道ばかりを選んである
   * （以前は神田橋付近の首都高上だったが MOB の邪魔になるため地上に変えた）。
   */
  private spawn(): void {
    this.gauges.setInitial(accountProgress.fuel, accountProgress.odometerKm)
    if (this.capture) return // 車アンカーへの配置は placeCaptureCar が行う
    const region = takeRegionPos()
    if (region) {
      this.player.placeAt(region.x, region.y, region.z, region.h)
      this.camPos.set(
        region.x - this.player.forwardX * 8,
        region.y + 3,
        region.z - this.player.forwardZ * 8,
      )
      return
    }
    const saved = accountProgress.position
    if (validSavedPosition(saved)) {
      this.player.placeAt(saved.x, saved.y, saved.z, saved.h)
      this.camPos.set(
        saved.x - this.player.forwardX * 8,
        saved.y + 3,
        saved.z - this.player.forwardZ * 8,
      )
      return
    }
    // 新規開始。読み込み前に決めた地点を実エッジへ解決する。
    // 地点が決まっていない場合（地域再読み込み位置があったのにタイルが
    // 無くて位置が残らなかった等）や、データ再生成で候補が見つからない
    // 場合は、従来どおり行幸通り→内堀通り→都心環状線の順に落とす
    const resolved = this.newSpawnPoint
      ? resolveSpawnPoint(this.net, this.newSpawnPoint)
      : null
    if (resolved) {
      console.info(
        `[スポーン] 新規開始: ${resolved.point.label}（edge ${resolved.edge.id}、` +
          `${resolved.edge.simLanes}車線の一番左）`,
      )
      this.player.placeOn(
        resolved.edge,
        resolved.s,
        RoadNetwork.laneOffset(resolved.edge, 0),
      )
    } else {
      if (this.newSpawnPoint) {
        console.warn(
          `[スポーン] ${this.newSpawnPoint.label} の候補エッジが見つからないため従来の開始地点に落とします`,
        )
      }
      const uchibori = this.net.edges
        .filter((e) => e.sim && e.oneway && e.lanes >= 3 && e.name.includes('内堀通り'))
        .sort((a, b) => b.length - a.length)[0]
      const c1 = this.net.edges
        .filter((e) => e.sim && !e.link && e.name.includes('都心環状線'))
        .sort((a, b) => b.length - a.length)[0]
      const gyoko = resolveSpawnPoint(this.net, SPAWN_POINTS[0])?.edge
      const e = gyoko ?? uchibori ?? c1 ?? this.net.simEdges[0] ?? this.net.edges[0]
      // 区間の真ん中あたり、一番左の車線に道路の向きで置く（交差点から離す）
      this.player.placeOn(e, e.length * 0.45, RoadNetwork.laneOffset(e, 0))
    }
    this.camPos.set(
      this.player.position.x - this.player.forwardX * 8,
      this.player.position.y + 3,
      this.player.position.z - this.player.forwardZ * 8,
    )
  }


  /** 路面マテリアルを集める（雨の日に粗さを下げて濡れた路面にするため） */
  private collectRoadMaterials(): void {
    // 路面タイルは遅延生成されるので、種類が増えたら取り直す
    this.roadMats = this.roads.surfaceMaterials()
  }

  /**
   * ヘッドライトの配光。主灯（遠くまで届く）＋補助灯（手前を横に広く照らす）の2灯で
   * 日本のロービームらしくする。補助灯は主灯の色と明るさに追従する。
   * 主灯の角度・向きは PlayerCar がロービーム／パッシングで切り替える
   * （ライトカット。glare.ts の LOW_BEAM / HIGH_BEAM）。
   * 補助灯はフォグランプ相当としてパッシング中もライトカットしたままにする。
   */
  private setupHeadlight(): void {
    this.player.object.traverse((o) => {
      if ((o as THREE.SpotLight).isSpotLight && !this.headSpot) this.headSpot = o as THREE.SpotLight
    })
    if (!this.headSpot) return
    // 主灯は遠距離配光（glare.ts の LOW_BEAM）。PlayerCar 側の初期値とそろえる
    this.headSpot.decay = LOW_BEAM.decay
    this.headSpot.distance = LOW_BEAM.distance
    const fill = new THREE.SpotLight(0xfff2dd, 0, FOG_BEAM.distance, FOG_BEAM.angle, FOG_BEAM.penumbra, FOG_BEAM.decay)
    fill.position.copy(this.headSpot.position)
    fill.target.position.set(
      fill.position.x + 24,
      fill.position.y - Math.tan(FOG_BEAM.aimDown) * 24,
      0,
    )
    this.player.object.add(fill, fill.target)
    this.headFill = fill
  }

  private setupPostprocessing(): void {
    // EffectComposer.dispose() は描画先と copyPass しか解放しないため、
    // Bloom/GTAO/SMAA 等の各パスの描画先も先に解放する（画質変更・ベンチマーク時のGPUリーク対策）
    this.composer?.passes.forEach((pass) => pass.dispose?.())
    this.composer?.dispose()
    this.composer = null
    this.bloom = null
    this.grade = null
    this.fxaa = null
    this.smaa = null
    this.dof = null
    this.sharpen = null
    // postFx 0（低・中画質）は色調グレードのみ（G1。時刻位相の暖/冷分離は
    // 全画質で効かせる）。素の OutputPass の代わりに融合パスを1枚通すだけで、
    // パス数・描画先は増えない。周辺減光・粒子感等は fxLevel で止める
    const light = this.quality.postFx < 1 || !this.quality.bloom
    // 描画先は最初から内部解像度で確保する。表示サイズで作って直後の
    // resize(true) で当て直すと、確保し直しが1回余分に走る
    const cssSize = this.renderer.getSize(new THREE.Vector2())
    const pr = this.effectivePixelRatio(cssSize.x, cssSize.y)
    const size = new THREE.Vector2(Math.max(1, Math.round(cssSize.x * pr)), Math.max(1, Math.round(cssSize.y * pr)))
    // 環境遮蔽（GTAO）と被写界深度は、本番の描画の深度をそのまま使う
    // （シーンをもう一度描かずに済む。以前の被写界深度は BokehPass が深度用に
    // シーン全体を描き直していて、最高画質では描画命令と頂点処理がほぼ倍になっていた）
    let depthTexture: THREE.DepthTexture | undefined
    if (!light && (this.quality.ao || this.quality.postFx >= 3)) {
      depthTexture = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedInt248Type)
      depthTexture.format = THREE.DepthStencilFormat
    }
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      // 低画質はHDRの効果がないので8bitで描く（HalfFloatは帯域を倍食う）
      type: this.quality.lite ? THREE.UnsignedByteType : THREE.HalfFloatType,
      stencilBuffer: true,
      depthBuffer: true,
      // undefined を渡すと three.js が落ちるので、使うときだけ指定する
      ...(depthTexture ? { depthTexture } : {}),
      // ポストプロセスを通すと通常のアンチエイリアスが効かないので、ここで効かせる
      samples: this.quality.aa === 'msaa' || this.quality.aa === 'msaa-smaa' ? this.quality.msaa : 0,
    })
    this.composer = new EffectComposer(this.renderer, target)
    // EffectComposer は描画先の大きさを論理サイズ、倍率をキャンバスの倍率として
    // 取り込むため、内部解像度基準へ直してからパスを足す（addPass の setSize が
    // 論理サイズ×倍率で呼ばれる）
    const composerInternals = this.composer as unknown as { _pixelRatio: number; _width: number; _height: number }
    composerInternals._pixelRatio = pr
    composerInternals._width = cssSize.x
    composerInternals._height = cssSize.y
    this.composer.addPass(new RenderPass(this.scene, this.camera))
    if (light) {
      this.grade = new OutputGradePass()
      this.grade.uniforms.fxLevel.value = this.quality.postFx
      this.composer.addPass(this.grade)
      this.sharpen = new ShaderPass(SharpenShader)
      this.composer.addPass(this.sharpen)
      precompilePassMaterials(this.renderer, this.composer.passes)
      return
    }
    // 被写界深度は GTAO より前に置く。本番描画の深度が入っている描画先を
    // 読めるのはこの位置だけで、GTAO の後ろだと深度が上書き済みになるため。
    // ぼけるのは500mより先だけで、その距離では GTAO（半径2.2m）の効きは
    // ほぼないので、順序を替えても見た目は変わらない
    if (this.quality.postFx >= 3) {
      // 被写界深度（最高画質のみ）。
      // ピントは自車の少し先、遠景と手前だけがわずかにぼける程度に弱くかける
      // 運転に支障がないよう、500m 先まではぼかさない（ピントより手前は全くぼかさず、500m から先だけ
      // 遠いほど少しずつぼける。2000m あたりで一番強いぼけ）
      const dof = new ShaderPass(BokehShader, 'tColor')
      // 深度は本番描画の深度テクスチャをそのまま読む（DEPTH_PACKING 0）。
      // BokehPass は深度用にシーン全体を描き直すため使わない
      dof.material.defines = { DEPTH_PACKING: 0, PERSPECTIVE_CAMERA: 1 }
      dof.uniforms.focus.value = 500
      dof.uniforms.aperture.value = 0.0000027
      dof.uniforms.maxblur.value = 0.0025
      dof.uniforms.aspect.value = this.camera.aspect
      // 空（半径9000mの球）は被写界深度でぼかさない。星や月がぼんやりした点にならないようにする
      dof.material.fragmentShader = dof.material.fragmentShader.replace(
        'float factor = ( focus + viewZ );',
        'float factor = viewZ < -6000.0 ? 0.0 : min( 0.0, focus + viewZ );',
      )
      dof.material.needsUpdate = true
      const dofRender = dof.render.bind(dof)
      dof.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
        dof.uniforms.tDepth.value = readBuffer.depthTexture
        dof.uniforms.nearClip.value = this.camera.near
        dof.uniforms.farClip.value = this.camera.far
        dof.uniforms.aspect.value = this.camera.aspect
        dofRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive)
      }
      this.dof = dof
      this.composer.addPass(dof)
    }
    if (this.quality.ao) {
      // 接地感（タイヤと路面、壁と地面の境目の暗がり）
      // 法線は深度から求める（法線を描くためにシーン全体をもう一度描くと、描画命令が倍になって重い）
      const ao = new GTAOPass(this.scene, this.camera, size.x, size.y, { depthTexture })
      // GTAO の出力は「入力をコピーしてから AO を乗算ブレンド」。
      // 被写界深度があるとき（最高画質）はブレンド先が被写界深度の出力で、
      // GTAO が読んだ本番描画の深度とは別の描画先になるため、コピーを省いて
      // 入力へ直接乗算できる（WQHD・HalfFloat のフルスクリーンコピーは
      // 1回で約59MBの読み書きになる）。描画先の入れ替え（needsSwap）もしない。
      // 被写界深度がないとき（高画質）は直接乗算すると、直前に深度として
      // 読んだ深度ステンシルテクスチャが付いたままの描画先へ描く
      // フィードバック状態になり、ドライバによって路面だけ真っ黒になった
      // （2026-12-17）。その場合はコピー＋もう一方へのブレンドに戻す
      // （quality.ts の useDirectGtaoBlend 参照）
      const directBlend = useDirectGtaoBlend(this.quality)
      ao.needsSwap = !directBlend
      type AoInternals = {
        gtaoMaterial: THREE.ShaderMaterial
        pdMaterial: THREE.ShaderMaterial
        depthRenderMaterial: THREE.ShaderMaterial
        copyMaterial: THREE.ShaderMaterial
        blendMaterial: THREE.ShaderMaterial
        _renderPass: (
          renderer: THREE.WebGLRenderer,
          material: THREE.ShaderMaterial,
          target: THREE.WebGLRenderTarget | null,
          clearColor?: number,
          clearAlpha?: number,
        ) => void
      }
      const aoIn = ao as unknown as AoInternals
      const aoRenderPass = aoIn._renderPass.bind(ao)
      let aoReadBuffer: THREE.WebGLRenderTarget | null = null
      // 被写界深度がない場合の「入力コピー＋乗算ブレンド」2パスを、
      // 入力×AO係数の1パスへ融合する（rendering/gtaoComposite.ts）。
      // 深度テクスチャは読まず、書き先も入力と別の描画先なので、
      // 直接乗算で起きたフィードバック（路面が真っ黒）にはならない
      const composite = directBlend ? null : createGtaoComposite()
      if (composite) {
        const aoDispose = ao.dispose.bind(ao)
        ao.dispose = () => {
          composite.dispose()
          aoDispose()
        }
      }
      aoIn._renderPass = (renderer, material, target, clearColor, clearAlpha) => {
        if (directBlend && material === aoIn.copyMaterial) return // コピーは省略（下の乗算を入力へ直接かける）
        if (directBlend && material === aoIn.blendMaterial && aoReadBuffer) {
          aoRenderPass(renderer, material, aoReadBuffer)
          return
        }
        if (composite && aoReadBuffer && material === aoIn.copyMaterial &&
          aoIn.copyMaterial.uniforms.tDiffuse.value === aoReadBuffer.texture) {
          return // コピーは省略（次の融合パスで入力を直接読む）
        }
        if (composite && aoReadBuffer && material === aoIn.blendMaterial) {
          composite.setInputs(
            aoReadBuffer.texture,
            aoIn.blendMaterial.uniforms.tDiffuse.value as THREE.Texture,
            ao.blendIntensity,
          )
          aoRenderPass(renderer, composite.material, target, clearColor, clearAlpha)
          return
        }
        aoRenderPass(renderer, material, target, clearColor, clearAlpha)
      }
      const aoRender = ao.render.bind(ao)
      ao.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
        // 本番描画の深度は、被写界深度がある場合は入れ替え後の writeBuffer 側、
        // ない場合は readBuffer 側に入っている
        const d = (this.dof ? writeBuffer : readBuffer).depthTexture
        if (d && ao.depthTexture !== d) {
          ao.depthTexture = d
          aoIn.gtaoMaterial.uniforms.tDepth.value = d
          aoIn.pdMaterial.uniforms.tDepth.value = d
          aoIn.depthRenderMaterial.uniforms.tDepth.value = d
        }
        aoReadBuffer = readBuffer
        try {
          aoRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive)
        } finally {
          aoReadBuffer = null
        }
      }
      // 暗がりはぼんやりしたものなので、半分の解像度で計算する（WQHD・4K で GPU の負担が大きいため）
      const aoSetSize = ao.setSize.bind(ao)
      ao.setSize = (w, h) => aoSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)))
      ao.blendIntensity = 0.85
      ao.updateGtaoMaterial({ radius: 2.2, distanceExponent: 1.2, thickness: 1.2, scale: 1.0, samples: this.quality.aoSamples })
      this.composer.addPass(ao)
    }
    // にじむのは本当に強い光源（ヘッドライトの芯・街灯）だけに絞る。
    // 店の看板・店内（上限0.85程度）が広い面積でにじんで白飛びしないよう、
    // 閾値・強さ・半径は glare.ts で抑える（高・最高のみ。時刻で毎フレーム更新）
    const bloom0 = bloomParams(0, 0, 0)
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(size.x / 2, size.y / 2),
      bloom0.strength,
      bloom0.radius,
      bloom0.threshold,
    )
    this.composer.addPass(this.bloom)
    // トーンマッピング＋色空間変換と仕上げグレードは1パスに融合する
    // （内部解像度の描画先の読み書き1往復を省く。計算と順序は従来どおり。
    // rendering/outputGradePass.ts）
    this.grade = new OutputGradePass()
    this.grade.uniforms.fxLevel.value = this.quality.postFx
    this.composer.addPass(this.grade)
    // ポストAAは最後に1パスでかける。SMAAはFXAAより輪郭のジャギーが
    // 残りにくく、動的解像度で内部解像度が下がったときも効く（高・最高）。
    // 最高はMSAA（ジオメトリの縁）とSMAA（テクスチャ・看板文字の縁）を併用
    if (this.quality.aa === 'fxaa') {
      this.fxaa = new ShaderPass(FXAAShader)
      this.composer.addPass(this.fxaa)
    } else if (this.quality.aa === 'smaa' || this.quality.aa === 'msaa-smaa') {
      this.smaa = new SMAAPass()
      this.composer.addPass(this.smaa)
    }
    // 最後に画面の本来の解像度へ拡大しながら輪郭をくっきりさせる（FXAA・内部解像度の低さによるぼやけを戻す）
    this.sharpen = new ShaderPass(SharpenShader)
    this.composer.addPass(this.sharpen)
    // パスのシェーダーを並行コンパイル開始しておく（初回描画・画質変更
    // 直後のフレームでまとめてコンパイルが走る停止を避ける）
    precompilePassMaterials(this.renderer, this.composer.passes)
  }

  /** 自分の画面の天気（設定で晴れ固定なら晴れ。サーバーの天気そのものは変えない） */
  private effectiveWeather(): WeatherKind {
    if (this.bench) return 'clear' // ベンチマークは晴れ固定
    if (this.capture) return weatherBlends(this.capture).gameWeather
    return settings.alwaysClear ? 'clear' : this.serverWeather
  }

  /** forceOffline はベンチマーク用（サーバーに接続せずブラウザ内シミュレーションで完結させる） */
  private connect(forceOffline = false): void {
    this.conn?.close()
    hud.netUpBytesPerSec = 0
    hud.netDownBytesPerSec = 0
    const url = forceOffline ? '' : settings.serverUrl.trim()
    const conn: Connection = url
      ? new RemoteConnection(url, settings.playerName, settings.carModel, settings.plate, settings.carColor, settings.carOptions, accountToken(), this.quality.mobRadius, this.net)
      : new LocalConnection(`${DATA}/road/network`, forceOffline ? BENCH_TRAFFIC : settings.offlineTraffic)
    conn.onTraffic = (snap) => {
      if (this.bench) this.bench.trafficReady = true
      this.traffic.setSnapshot(snap, this.time)
    }
    // つなぎ直したら実効信号は初期状態から（サーバーが今の状態を送り直す）
    this.signalControl = new SignalControl()
    if (this.autopilot) this.autopilot.signalControl = this.signalControl
    this.sigReqEdge = -1
    conn.onSignals = (list) => {
      for (const u of list) this.signalControl.apply(u)
    }
    conn.onCongestion = (segs) => (this.congestion = segs)
    conn.onChat = (name, userId, text, admin) => pushFeedChat(name, userId, text, admin)
    conn.onCoinAdjust = (delta, balanceAfter, reason) => {
      // DBへ反映済みの絶対残高で上書きする（古いサーバーでは増減分だけ反映）
      const balance = balanceAfter !== undefined ? (setCoins(balanceAfter), balanceAfter) : adjustCoins(delta)
      const sign = delta > 0 ? `+${delta.toLocaleString()}` : delta.toLocaleString()
      if (reason === 'event') {
        serverEvent.achieved = true
        this.showCenterNotice('抜き打ちイベント達成！', `+${delta.toLocaleString()} コイン（残高 ${balance.toLocaleString()} コイン）`)
        pushFeedNotice(`抜き打ちイベント達成のため${delta.toLocaleString()}コイン付与`)
      } else {
        pushFeedNotice(`管理者によりコインが${delta > 0 ? '増え' : '減り'}ました（${sign}コイン・残高 ${balance.toLocaleString()} コイン）`)
      }
    }
    conn.onEvent = (event, achieved, jumped) => {
      const isNew = serverEvent.current?.id !== event.id
      setServerEvent(event, achieved, jumped)
      // 住所（都県＋市区町村＋町名、一都三県）を引いてイベントカードと中央お知らせに出す。
      // 先読み済みなら即時、未読み込みでも小さいファイルなので短く待つ。
      // 引けなければ従来どおり道路名だけ出す
      void (async () => {
        const addrPromise = lookupAddress(event.x, event.z)
        // 中央お知らせは1秒まで待ち、遅れた分はイベントカードだけ後から埋める
        void addrPromise.then((a) => {
          if (a && serverEvent.current?.id === event.id) serverEvent.address = a.text
        })
        const addr = await Promise.race([
          addrPromise,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
        ])
        if (serverEvent.current?.id !== event.id) return // 終了・次のイベントに替わっていたら出さない
        if (isNew && !achieved) {
          this.showCenterNotice(
            `今から10分でこの場所に来たら${event.reward.toLocaleString()}コイン付与！`,
            addr ? `${addr.text} 付近（${event.name}）` : `${event.name} 付近`,
            `半径${event.radius}m・地図に表示（期間中にジャンプすると対象外）`,
          )
          pushFeedNotice(
            `抜き打ちイベント開催: ${addr ? `${addr.text}（${event.name}）` : event.name} 付近に10分以内に来たら${event.reward.toLocaleString()}コイン`,
          )
        }
      })()
    }
    conn.onEventEnd = (_id, reward, achievedCount) => {
      if (serverEvent.current) {
        pushFeedNotice(
          serverEvent.achieved
            ? `抜き打ちイベント終了（達成済み・${reward.toLocaleString()}コイン付与）`
            : `抜き打ちイベント終了（達成${achievedCount}人）`,
        )
      }
      clearServerEvent()
    }
    conn.onPlayers = (list, total) => {
      this.remotes.setList(list, this.time)
      hud.players = total ?? list.length
    }
    conn.onPlayersFar = (list, total) => {
      this.remotes.setFarList(list, this.time)
      if (total !== undefined) hud.players = total
    }
    conn.onPlayersMeta = (list) => this.remotes.setMeta(list)
    // 時刻：オンラインはサーバーに合わせる。オフラインは設定の時刻から
    if (this.capture) {
      this.clock.setHour(this.capture.hour, 0, true)
      this.displayHour = this.capture.hour
    } else if (!url) {
      this.clock.setHour(settings.offlineHour, rateFromDayMinutes(settings.offlineDayMinutes))
    }
    conn.onTime = (hour, rate) => {
      if (this.bench || this.capture) return // ベンチマーク・撮影中は時刻固定
      // 初回同期だけ即座に合わせ、再接続・管理者変更は表示を滑らかに寄せる
      this.clock.sync(hour, rate, !this.timeSynced)
      this.timeSynced = true
    }
    conn.onWind = (w) => {
      if (this.bench || this.capture) return // ベンチマーク・撮影中は風なし固定
      this.windTarget = w
    }
    conn.onWeather = (w) => {
      if (this.bench || this.capture) return // ベンチマーク・撮影中は天候固定
      this.serverWeather = w
    }
    conn.onStatus = (status, myId, detail) => {
      hud.mode = status
      // メンテナンス中・更新案内などの表示文（通常時は空で消える）
      if (detail !== undefined) hud.connectionDetail = detail
      if (myId !== undefined) this.remotes.myId = myId
    }
    this.conn = conn
  }

  /** 設定画面で変更されたときに呼ぶ */
  applySettings(what: 'quality' | 'memory' | 'server' | 'plate' | 'traffic' | 'time'): void {
    if (!this.player || this.bench || this.capture) return // 撮影中は条件を変えない
    if (what === 'time') {
      // サーバーにつないでいるときはサーバーの時刻が優先
      if (this.conn?.mode === 'offline') {
        this.clock.setHour(settings.offlineHour, rateFromDayMinutes(settings.offlineDayMinutes))
      }
    } else if (what === 'memory') {
      // メモリ使用量だけの変更では省メモリ固定・劣化段階を解除しない
      this.refreshStreamProfile(true)
    } else if (what === 'quality') {
      // 手動で画質を変えたら省メモリ固定と劣化段階は解除し、新しい
      // 画質の予算で測り直す（ユーザーの選択を優先する）
      this.memorySaver = false
      this.quality = resolveQuality(settings.quality, settings.customQuality)
      this.resetMemoryStage()
      this.applyQualityEffects()
      this.refreshStreamProfile(true)
      this.conn?.setMobRadius(this.quality.mobRadius)
    } else if (what === 'server') {
      this.connect()
    } else if (what === 'plate') {
      settings.plate = sanitizePlate(settings.plate, settings.carModel)
      this.player.setModel(settings.carModel)
      this.player.setPlate(settings.plate)
      this.player.setColor(settings.carColor)
      settings.carOptions = sanitizeCarOptions(settings.carOptions, settings.carModel)
      this.player.setOptions(settings.carOptions)
      this.conn?.sendPlate(settings.playerName, settings.carModel, settings.plate, settings.carColor, settings.carOptions)
    } else if (what === 'traffic') {
      this.conn?.setTrafficCount(settings.offlineTraffic)
    }
  }

  /** 公園システム向けの画質読み替え（低画質でも主要な樹木群と構造は残す） */
  private parkQuality(): { treeDensity: number; propDensity: number; detail: boolean; shadows: boolean } {
    return {
      treeDensity: this.quality.treeDensity,
      propDensity: this.quality.propDensity,
      detail: this.quality.treeDensity >= 0.35,
      shadows: this.quality.shadows,
    }
  }

  /**
   * Props の低木入力（G10）を Shrubs へ渡す。増えた分だけ追加し、
   * evict で減ったら全件渡し直す（戻ったときに二重にならないため）。
   * 低画質で無効な間は計画自体を遅らせ、有効化されたときに渡す。
   * 公園の木（habitat 'park'）は ParkSystem が木の位置を公開していないため
   * 未接続（公園内部の低木は公園側の描画で出る）
   */
  private syncShrubInputs(): void {
    if (!this.props || !this.shrubs) return
    const trees = this.props.shrubTrees
    const strips = this.props.shrubStrips
    if (trees.length < this.shrubFedTrees || strips.length < this.shrubFedStrips) {
      this.shrubFed = false
    }
    if (!this.shrubs.enabled) return
    if (!this.shrubFed) {
      this.shrubs.setInputs(trees, strips)
      this.shrubFed = true
    } else if (trees.length > this.shrubFedTrees || strips.length > this.shrubFedStrips) {
      this.shrubs.addInputs(trees.slice(this.shrubFedTrees), strips.slice(this.shrubFedStrips))
    } else {
      return
    }
    this.shrubFedTrees = trees.length
    this.shrubFedStrips = strips.length
  }

  /**
   * G8 の画質段階。Game はプリセット名を持たない（カスタム画質がある）ため、
   * barrierGateForDensity と同じ境界で treeDensity から段階を決める
   * （低0.1・中0.4・高0.7・最高1）。lite は setQuality 側で無効化する
   */
  private barrierQualityLevel(): BarrierQualityLevel {
    const d = this.quality.treeDensity
    return d < 0.25 ? 'low' : d < 0.55 ? 'mid' : d < 0.85 ? 'high' : 'ultra'
  }

  /** this.quality の内容を描画へ反映する（設定変更とベンチマークのプリセット切替で共用） */
  private applyQualityEffects(): void {
    // 低画質の軽量表示: インテリア・影・反射・環境マップの計算自体をしない。
    // 影は shadowMap ごと切り（生成もサンプリングもなし）、補助ヘッドライトも消して
    // 全マテリアルのライト計算を1灯分減らす（主灯は夜の視認性のため残す）
    const lite = this.quality.lite
    this.env.setLite(lite)
    this.buildings.setLite(lite)
    this.landmarks?.setLite(lite)
    this.roads.setLite(lite)
    this.escortLights?.setQuality(lite) // 低画質でも光の流れは維持
    setReflectiveLite(lite)
    if (this.headFill) this.headFill.visible = !lite
    const shadowEnabled = this.quality.shadows
    if (this.renderer.shadowMap.enabled !== shadowEnabled) {
      this.renderer.shadowMap.enabled = shadowEnabled
      this.scene.traverse((o) => {
        const mesh = o as THREE.Mesh
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
        for (const m of mats) m.needsUpdate = true
      })
    }
    this.roads.setLightPools(this.quality.lightPools)
    this.env.setShadows(this.quality.shadows, this.quality.shadowMapSize, this.quality.shadowRadius)
    setBuildingShadowRadius(this.buildings.material, this.quality.shadowRadius)
    this.landmarks?.setShadowRadius(this.quality.shadowRadius)
    this.env.setEnvSize(this.quality.envSize)
    this.env.setWaterTier(clampWaterTier(this.quality.waterQuality))
    setCarTextureScale(this.quality.textureScale)
    this.weatherFx.setCount(this.effectiveWeather() === 'rain' ? this.quality.rainParticles : 0)
    this.env.setPetalCount(this.quality.petalParticles)
    this.pedestrians?.setQuality(clampWaterTier(this.quality.waterQuality))
    this.roads.setBridgeRailingEnabled(this.quality.detailRadius >= 1400)
    // hero-surface PBR（G14）は高画質以上だけ。初回有効化で遅延読み込みし、
    // 読めなければ手続き生成のまま（撮影モードでも世界の詳細として残す）
    this.roads.setHeroPbrEnabled(heroGate(this.quality.detailRadius, this.quality.lite))
    // K3 ヒーローJCT上書き（essential hook）: 高画質以上=全部、中画質=部分。
    // 道路タイルは作り直し、案内標識は以後の計画分から効く
    const heroJctQ = heroJctQualityFor(this.quality.detailRadius, this.quality.lite)
    this.roads.setHeroJctQuality(heroJctQ)
    this.guideSigns?.setHeroJctQuality(heroJctQ)
    // 生垣・フェンス・門（G8）は中画質以上だけ（低・lite では描かない）
    this.barriers?.setQuality(this.barrierQualityLevel(), lite)
    // 送電鉄塔・送電線（K9）と物流密度（K10）も中画質以上だけ
    this.powerLines?.setQuality(this.barrierQualityLevel(), lite)
    this.env.setLogisticsQuality(this.barrierQualityLevel(), lite)
    // 建物のファサード凹凸（G5）は高・最高だけ（橋の高欄と同じゲート。
    // 内部でも LOD2 半径と lite で止まる）
    this.buildings.setFacadeReliefEnabled(this.quality.detailRadius >= 1400)
    // 路面デカール（G4）: 低0・中1・高2・最高3。プリセットの詳細半径
    // （低500・中900・高1400・最高2000）で判定し、カスタムも同じ物差しにする
    const decalLevel: DecalQualityLevel = lite
      ? 0
      : this.quality.detailRadius >= 2000
        ? 3
        : this.quality.detailRadius >= 1400
          ? 2
          : 1
    setRoadDecalQuality(decalLevel)
    this.props?.setDensity(this.quality.propDensity, this.quality.treeDensity)
    // 低木（G10）は中画質以上だけ。有効化されたら未投入の入力を渡す
    this.shrubs?.setDensity(this.quality.treeDensity, lite)
    this.syncShrubInputs()
    this.parks?.setQuality(this.parkQuality())
    const shadowType = shadowMapTypeFor(this.quality)
    if (this.renderer.shadowMap.type !== shadowType) {
      this.renderer.shadowMap.type = shadowType
      this.scene.traverse((o) => {
        const mesh = o as THREE.Mesh
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
        for (const m of mats) m.needsUpdate = true
      })
    }
    this.dynRes.reset()
    this.renderer.shadowMap.needsUpdate = true
    this.applyCarDetail()
    this.setupPostprocessing()
    this.resize(true)
  }

  // ---- グラフィック自動設定ベンチマーク ----
  // オフライン接続に切り替えて首都高C1の固定区間を自動運転し、低→中→高→最高を
  // 順に試してフレーム時間を測り、目標fpsを満たす一番上のプリセットを採用して保存する。
  // サーバーには接続しないので信号優先要求・違反歴・事故記録・他プレイヤーへの影響はない。
  // 終了・中断したら元の位置・車種・カメラ・接続・設定に戻す（採用時は画質だけ変わる）。

  private startBenchmark(): string | null {
    if (this.capture) return '撮影モード中はベンチマークを開始できません'
    if (delivery.active) return '配達受注中はベンチマークを開始できません（配達をキャンセルしてください）'
    if (this.bench) return 'ベンチマーク実行中です'
    // 劣化中だと計測条件が変わるため、段階を戻してから測る
    this.resetMemoryStage()
    if (!this.player || !this.autopilot) return '準備ができていません'
    const route = pickBenchRoute(this.net.edges)
    if (!route) return 'ベンチマーク経路が見つかりませんでした'
    const startEdge = this.net.edgeById(route.startEdgeId)
    if (!startEdge) return 'ベンチマーク経路が見つかりませんでした'
    const plan = this.autopilot.plan(
      { edge: startEdge, s: route.startS },
      { edgeId: route.destEdgeId, s: route.destS, name: 'ベンチマーク終点' },
      BENCH_HOUR,
    )
    if (!plan.ok) return `ベンチマーク経路を作れませんでした（${plan.reason}）`
    // 実行中の自動運転・信号優先要求は取り下げる
    this.releaseSignalPriority()
    this.autopilot.cancel()
    hud.autopilot = ''
    hud.mapOpen = false
    const saved = {
      x: this.player.position.x,
      y: this.player.position.y,
      z: this.player.position.z,
      h: this.player.heading,
      camera: hud.camera,
    }
    this.jumpTo({ edgeId: route.startEdgeId, s: route.startS, x: 0, z: 0, name: 'ベンチマーク始点', distance: 0 }, true)
    this.autopilot.options = { ignoreSpeedLimit: false, ignoreSignals: false }
    this.autopilot.start(plan.route, RoadNetwork.lanePosOf(startEdge, RoadNetwork.laneOffset(startEdge, 0)))
    this.autoBrakeHold = false
    // 固定条件: セダン・追従カメラ・昼12時・晴れ・風なし・開始速度50km/h
    this.player.setModel('sedan')
    hud.camera = 'chase'
    this.player.vx = this.player.forwardX * BENCH_START_SPEED
    this.player.vz = this.player.forwardZ * BENCH_START_SPEED
    this.player.speed = BENCH_START_SPEED
    this.bench = { phase: 'settle', levelIndex: 0, phaseT: 0, frames: [], results: [], trafficReady: false, saved }
    benchmark.running = true
    benchmark.finished = false
    benchmark.adopted = null
    benchmark.results = []
    benchmark.message = ''
    benchmark.label = '準備中（オフラインで計測します）'
    benchmark.progress = 0
    this.connect(true)
    this.clock.setHour(BENCH_HOUR, 0, true)
    this.displayHour = BENCH_HOUR
    this.serverWeather = 'clear'
    this.cloudBlend = 0
    this.rainBlend = 0
    this.wetBlend = 0
    this.windTarget = { dir: 0, speed: 0, gust: 0 }
    this.windGust = 0
    this.showNotice('ベンチマークを開始しました（ブレーキまたはボタンで中断）')
    return null
  }

  /** ベンチマークの進行（毎フレーム呼ぶ）。rawDt は実フレーム間隔（秒） */
  private updateBenchmark(rawDt: number): void {
    const b = this.bench
    if (!b) return
    // タブ切替等の大きな間隔でフェーズが飛ばないよう上限を付ける
    b.phaseT += Math.min(rawDt, 0.25)
    const perLevel = BENCH_WARMUP_SEC + BENCH_MEASURE_SEC
    const total = BENCH_SETTLE_SEC + perLevel * BENCH_LEVELS.length
    const done =
      b.phase === 'settle'
        ? Math.min(b.phaseT, BENCH_SETTLE_SEC)
        : BENCH_SETTLE_SEC + b.levelIndex * perLevel + Math.min(b.phaseT, b.phase === 'warmup' ? BENCH_WARMUP_SEC : perLevel)
    benchmark.progress = Math.min(1, done / total)
    if (!this.autopilot?.active) {
      this.endBenchmark(null, '自動運転が終了したためベンチマークを中断しました（元の設定に戻しました）')
      return
    }
    if (b.phase === 'settle') {
      // MOB配信が始まって読み込みが落ち着くまで待つ（Workerが応答しない場合は15秒で進む）
      if ((b.trafficReady && b.phaseT >= BENCH_SETTLE_SEC) || b.phaseT >= 15) this.beginBenchLevel(0)
    } else if (b.phase === 'warmup') {
      if (b.phaseT >= BENCH_WARMUP_SEC) {
        b.phase = 'measure'
        b.phaseT = 0
        b.frames = []
      }
    } else {
      b.frames.push(rawDt * 1000)
      if (b.phaseT >= BENCH_MEASURE_SEC) {
        const level = BENCH_LEVELS[b.levelIndex]
        const result = makeResult(level, b.frames, this.dynRes.scale)
        b.results.push(result)
        benchmark.results = [...b.results]
        // 軽い順に試すので、目標未達が出た時点でそれより重い画質も満たせない。
        // 残りを測らず打ち切り、目標を満たした最後の画質（最低でも未達なら「低」）で確定する
        if (result.pass && b.levelIndex + 1 < BENCH_LEVELS.length) {
          this.beginBenchLevel(b.levelIndex + 1)
        } else {
          const adopted = chooseLevel(b.results)
          settings.quality = adopted
          settings.customQuality = { ...QUALITY[adopted] }
          // ベンチマークは現在のレンダリング解像度のまま測る（実際のプレイ条件に合わせる）。
          // 採用するのは画質プリセットだけで、レンダリング解像度は変えない
          settings.benchmarkResult = {
            level: adopted,
            at: new Date().toISOString(),
            renderScale: settings.renderScale,
            results: b.results,
          }
          const cutNote = result.pass
            ? ''
            : adopted === level
              ? `「${QUALITY[level].label}」でも目標未達のため計測を打ち切り、`
              : `「${QUALITY[level].label}」が目標未達のため計測を打ち切り、`
          this.endBenchmark(
            adopted,
            `${cutNote}「${QUALITY[adopted].label}」画質を採用して設定に保存しました（後から手動で変えられます）`,
          )
        }
      }
    }
  }

  private beginBenchLevel(index: number): void {
    const b = this.bench
    if (!b) return
    const level: QualityLevel = BENCH_LEVELS[index]
    b.levelIndex = index
    b.phase = 'warmup'
    b.phaseT = 0
    b.frames = []
    // 設定（settings）は書き換えず、描画だけプリセットに切り替える
    this.quality = { ...QUALITY[level] }
    this.applyQualityEffects()
    benchmark.label = `「${QUALITY[level].label}」画質を計測中（${index + 1} / ${BENCH_LEVELS.length}）`
  }

  private cancelBenchmark(): void {
    if (!this.bench) return
    this.endBenchmark(null, 'ベンチマークを中断しました（元の設定に戻しました）')
  }

  /** ベンチマーク終了・中断の後片付け（元の位置・車種・カメラ・接続に戻す） */
  private endBenchmark(adopted: QualityLevel | null, message: string): void {
    const b = this.bench
    if (!b) return
    this.bench = null
    this.releaseSignalPriority()
    this.autopilot?.cancel()
    hud.autopilot = ''
    this.autoBrakeHold = false
    hud.camera = b.saved.camera
    // 画質は設定どおりに戻す（採用時は settings.quality が採用プリセットになっている）
    this.memorySaver = false
    this.quality = resolveQuality(settings.quality, settings.customQuality)
    this.resetMemoryStage()
    this.applyQualityEffects()
    // 車種・ナンバー等を設定どおりに戻す
    this.player.setModel(settings.carModel)
    this.player.setPlate(settings.plate)
    this.player.setColor(settings.carColor)
    this.player.setOptions(sanitizeCarOptions(settings.carOptions, settings.carModel))
    // 元の位置へ戻して、元の接続（オンライン／オフライン）につなぎ直す
    this.player.placeAt(b.saved.x, b.saved.y, b.saved.z, b.saved.h)
    this.camPos.set(
      b.saved.x - this.player.forwardX * 8,
      b.saved.y + 3,
      b.saved.z - this.player.forwardZ * 8,
    )
    this.lastStream = -1
    // 表示時刻は NaN リセットで跳ばせず、再接続後の同期で滑らかに戻す
    this.connect()
    benchmark.running = false
    benchmark.finished = true
    benchmark.adopted = adopted
    benchmark.label = adopted ? 'ベンチマーク完了' : 'ベンチマーク中断'
    benchmark.progress = adopted ? 1 : benchmark.progress
    benchmark.message = message
    this.showNotice(message)
  }

  /** 高画質のときだけガラスを透過にする。中・高: ボディに景色が映る。MOB のナンバーは画質によらず出す */
  private applyCarDetail(): void {
    const on = this.quality.carDetail
    this.traffic.setHighDetail(on)
    this.player.setGlassTransparent(on)
    this.remotes.setGlassTransparent(on)
    // 低画質ではホイールの描画とタイヤの回転を省略
    this.traffic.setWheelsEnabled(this.quality.wheels)
    this.player.setWheelsEnabled(this.quality.wheels)
    this.remotes.setWheelsEnabled(this.quality.wheels)
    this.reflection?.dispose()
    this.reflection = null
    setBodyEnvMap(null)
    if (this.quality.reflectionSize > 0) {
      this.reflection = new CarReflection(this.quality.reflectionSize, this.quality.reflectionFaces)
    }
    // 雨の路面反射（低・中ではなし。高は512・170m四方、最高は1024・260m四方。
    // G3: 高・最高では車だけでなく空・近くの建物・街路樹も映す。
    // 画質変更では作り直さず resize で大きさだけ替える）
    if (this.quality.wetReflectionSize <= 0) {
      if (this.wetReflection) {
        this.scene.remove(this.wetReflection.root)
        this.wetReflection.dispose()
        this.wetReflection = null
      }
    } else if (this.wetReflection) {
      const extent = this.quality.wetReflectionSize >= 1024 ? 260 : 170
      if (this.wetReflection.resize(this.quality.wetReflectionSize, extent)) {
        this.wetForceCapture = true
      }
    } else {
      const extent = this.quality.wetReflectionSize >= 1024 ? 260 : 170
      this.wetReflection = new WetRoadReflection(this.quality.wetReflectionSize, extent)
      this.scene.add(this.wetReflection.root)
      this.wetForceCapture = true
    }
    // 水面の平面反射（高は512を3フレームに1回、最高は1024を2フレームに1回。
    // 撮るのは水域の近くにいるときだけなので、陸地では負荷ゼロ）
    this.waterReflection?.dispose()
    this.waterReflection = null
    this.waterPlanarStrength = 0
    const waterParams = waterTierParams(clampWaterTier(this.quality.waterQuality))
    if (waterParams.planarSize > 0) {
      this.waterReflection = new WaterReflection(waterParams.planarSize)
    } else {
      this.env.setWaterPlanar(null, null, 0)
    }
  }

  // ---- ドラッグで視点を回す ----
  private onPointerDown = (e: PointerEvent): void => {
    if (this.capture) return // 撮影中はドラッグで視点を動かさない
    if (this.dragId !== -1) return
    this.dragId = e.pointerId
    this.dragSign = -1 // マウスもタッチも、ドラッグした向きに視点が向く
    this.dragX = e.clientX
    this.dragY = e.clientY
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.dragId) return
    const dx = e.clientX - this.dragX
    const dy = e.clientY - this.dragY
    this.dragX = e.clientX
    this.dragY = e.clientY
    this.camYaw -= dx * 0.006 * this.dragSign
    // 下にドラッグすると上から見下ろす（マウス・タッチ共通）
    this.camPitch = Math.min(0.9, Math.max(-0.25, this.camPitch - dy * 0.004 * this.dragSign))
    this.lastDragAt = this.time
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId === this.dragId) this.dragId = -1
  }

  /**
   * 実際に3Dを描く内部解像度の倍率。
   * 画質の解像度倍率 × レンダリング解像度（設定 50/75/100/150/200%）× 動的解像度。
   * レンダリング解像度が上限になり、動的解像度はその範囲内で fps に合わせて下げる
   * （動的解像度オフ時はレンダリング解像度どおりの固定スケール）。
   * 150/200% はスーパーサンプリングで、最後のパスで表示解像度へ縮小する。
   */
  /** メモリ段階ごとの内部総画素上限。R3: 段階2以下では上限なし（旧: 段階2以上で一律1280x720）。 */
  private memoryPixelCap(): number {
    if (this.memorySaver || this.memoryStage >= 4) return 1280 * 720
    if (this.memoryStage >= 3) return 1920 * 1080
    return Infinity
  }

  private effectivePixelRatio(w: number, h: number): number {
    const ratio = this.quality.pixelRatio * settings.renderScale * this.dynRes.scale * memoryResolutionScale(this.memoryStage)
    return limitRenderRatio(ratio, w, h, this.renderer.capabilities.maxTextureSize, this.memoryPixelCap())
  }

  /**
   * 動的解像度の倍率の上限。通常は1（画質の解像度倍率×レンダリング解像度どおり）。
   * 最高画質だけ、余力があるときに内部解像度が表示の1.5倍相当になるまで
   * 上げてスーパーサンプリングに回す（最高画質の解像度倍率の上限1.5倍の範囲内。
   * 表示倍率が1のデスクトップでは従来その上限に届かず、GPU が遊んでいた）。
   * レンダリング解像度を下げている（50/75%）場合は利用者の指定を優先して上げない。
   * ベンチマーク中も上げない（採用判定の条件を変えないため）。
   */
  private dynamicMaxScale(): number {
    if (this.bench || settings.quality !== 'ultra' || settings.renderScale < 1) return 1
    const cap = 1.5 / (this.quality.pixelRatio * settings.renderScale)
    return Math.min(1.5, Math.max(1, cap))
  }

  /**
   * 裏側の分割処理（周りの読み込み・依頼生成）の1フレーム予算。
   * フレームに余力があるときは多めに消化して早く終わらせ、重いときは
   * 少なめにしてフレーム落ちを悪化させない。
   */
  private frameBudget(lightMs: number, normalMs: number, heavyMs: number): number {
    // R3: EMAだけだとスパイク直後も最大予算で裏側処理を積み、長フレームが
    // 連鎖する。前フレーム実時間も見て、直後に予算を絞る。
    const recent = Math.max(this.perf.frame, Math.min(this.prevFrameMs, 50))
    return recent < 11 ? lightMs : recent < 19 ? normalMs : heavyMs
  }

  /**
   * 画面に出す解像度の倍率（キャンバスの解像度）。3D は内部の解像度（effectivePixelRatio）で描き、
   * 最後のパスでこの解像度へ拡大する（ブラウザに引き伸ばさせるとぼやけるため）。
   * 拡大のパスは軽いが、低画質はスマホの高解像度の画面で重くならないよう 1.25 倍まで。
   *
   * 動的解像度（dynRes.scale）には連動させない。内部解像度が動くたびに
   * キャンバスの描画バッファまで作り直すと、クリア済みのバッファが
   * 一瞬表示されて黒くチラ付く（GPU が忙しいと半分だけ黒いまま合成される）。
   * 最高画質のスーパーサンプリング分は上限（dynamicMaxScale）で先に確保しておく
   */
  private outputPixelRatio(): number {
    const dpr = globalThis.devicePixelRatio || 1
    const cap = this.quality.lite ? 1.25 : this.quality.postFx < 1 || !this.quality.bloom ? 1.5 : 2
    const base = this.quality.pixelRatio * settings.renderScale
    const maxInternal = base * this.dynamicMaxScale()
    return Math.max(Math.min(dpr, cap), Math.min(maxInternal, Math.max(cap, base)))
  }

  private resize(force = false): void {
    const w = this.container.clientWidth || 1
    const h = this.container.clientHeight || 1
    const pr = this.effectivePixelRatio(w, h)
    const out = limitRenderRatio(this.outputPixelRatio(), w, h, this.renderer.capabilities.maxTextureSize,
      this.memorySaver || this.memoryStage >= 3 ? 1920 * 1080 : Infinity)
    // キャンバスと内部解像度（ポストプロセスの描画先）の変更を分けて扱う。
    // three.js の renderer.setSize は、大きさ・倍率が同じでも canvas.width へ
    // 代入するため描画バッファがクリアされる。動的解像度だけが変わったときに
    // ここを通ると、60fps を下回って解像度を下げ始めた瞬間に黒くチラ付く
    // （GPU が忙しいと、クリア済みのバッファが半分だけ黒いまま合成される）。
    // ResizeObserver は大きさが変わらなくても発火することがあるため、ここで止める
    const canvasKey = `${w}x${h}@${out.toFixed(3)}`
    const composerKey = `${w}x${h}@${pr.toFixed(3)}`
    // force は描画先（composer）を作り直した直後の当て直し用。キャンバスは
    // 大きさ・出力倍率が実際に変わったときだけ触る（force でも触らない）
    const canvasChanged = canvasKey !== this.lastCanvasKey
    const composerChanged = force || composerKey !== this.lastComposerKey
    if (!canvasChanged && !composerChanged) return
    this.lastCanvasKey = canvasKey
    this.lastComposerKey = composerKey
    if ((canvasChanged || composerChanged) && this.renderedFrames > 10) {
      this.resizeCount++
      console.info(
        `[画面] 解像度変更 ${this.resizeCount}回目: ${w}x${h} 内部倍率${pr.toFixed(2)} 出力倍率${out.toFixed(2)}（動的解像度${this.dynRes.scale.toFixed(2)}、キャンバス${canvasChanged ? '変更' : 'そのまま'}）`,
      )
    }
    hud.pixelRatio = pr
    if (canvasChanged) {
      this.renderer.setDrawingBufferSize(w, h, out)
      this.renderer.domElement.style.width = '100%'
      this.renderer.domElement.style.height = '100%'
      this.camera.aspect = w / h
      this.camera.updateProjectionMatrix()
    }
    if (composerChanged && this.composer) {
      // setPixelRatio は内部で setSize を呼ぶため、そのまま続けて setSize すると
      // 描画先の再確保が2回走る。倍率だけ先に差し替えて1回で済ませる
      ;(this.composer as unknown as { _pixelRatio: number })._pixelRatio = pr
      this.composer.setSize(w, h)
    }
    if (composerChanged && this.fxaa) {
      this.fxaa.uniforms.resolution.value.set(1 / (w * pr), 1 / (h * pr))
    }
    if (composerChanged && this.sharpen) {
      this.sharpen.uniforms.texel.value.set(1 / Math.round(w * pr), 1 / Math.round(h * pr))
      // 拡大の倍率が大きいほど強めに戻すが、強すぎるとAAで消したジャギーが戻るので上限を抑える
      const up = Math.max(0, 1 - pr / out)
      // アンチエイリアスなし（低画質）は、強くするとギザギザが目立つので控えめに
      this.sharpen.uniforms.sharpness.value = Math.min(this.quality.aa === 'none' ? 0.8 : 0.85, 0.3 + (this.fxaa || this.smaa ? 0.15 : 0) + up * 0.45)
    }
  }

  /**
   * 周りの読み込み17系統を待ち行列に入れる。中心・向き・営業時刻は
   * 実行時に this.streamCx 等から読む（消化中に移動しても古い中心で作らない）。
   * 順番は足元に近い物（道路・建物）から。店看板・施設看板・小物は
   * 描画命令の主因なので、画質ごとの detailRadius で切る
   * （低画質で描画命令2499・10fpsになったため。道路・建物より短くてよい）
   */
  private enqueueStreamTasks(): void {
    this.sweepGate.begin()
    if (this.streamTasks) {
      this.streamQueue.push(...this.streamTasks)
      return
    }
    const q = this.streamQueue
    // メモリ予算制の劣化段階2以上では読み込み半径を縮める（保持タイルが
    // 減り、遠ざかった分の破棄が進む）。段階は実行時に読む
    const radiusScale = () => memoryRadiusScale(this.memoryStage) * (this.regionStream?.lagging ? 0.85 : 1)
    const detail = () => Math.min(this.quality.roadRadius, this.quality.detailRadius) * radiusScale()
    q.push(
      () => {
        this.refreshRoadTiles()
        // もう要らない場所の生成を取り消す（ジャンプ・遠ざかり）
        this.uploadQueue.advanceGeneration()
      },
      () => this.buildings.update(this.streamCx, this.streamCz, this.quality.buildingRadius * radiusScale(), this.quality.lod2Radius * radiusScale(), this.streamFront),
      () => this.buildingCollider.update(this.streamCx, this.streamCz),
      () => this.terrain?.update(this.streamCx, this.streamCz, this.quality.roadRadius * radiusScale()),
      () => this.railway.update(this.streamCx, this.streamCz, this.quality.roadRadius * radiusScale()),
      () => this.landmarks?.update(this.streamCx, this.streamCz, this.quality.viewDistance, this.streamFront),
      () => this.guideSigns?.update(this.streamCx, this.streamCz, this.quality.detailRadius * radiusScale(), this.streamFront),
      () => this.regSigns?.update(this.streamCx, this.streamCz, Math.min(900, detail())),
      () => this.countrySigns?.update(this.streamCx, this.streamCz, Math.min(900, detail())),
      () => this.props?.update(this.streamCx, this.streamCz, Math.min(1400, detail()), this.streamFront),
      // 低木（G10）は表示距離を画質ゲート側で頭打ちにする。撮影モードでも
      // 世界の詳細として残す（実写比較で植栽も比べるため隠さない）
      () => this.shrubs?.update(this.streamCx, this.streamCz, detail()),
      // 生垣・フェンス・門（G8）。表示距離は画質ゲート側で頭打ちになる。
      // 撮影モードでも世界の詳細として残す（実写比較で比べるため隠さない）
      () => this.barriers?.update(this.streamCx, this.streamCz, detail(), this.streamFront),
      // 送電鉄塔・送電線（K9）。表示距離は画質ゲート側で頭打ちになる
      () => this.powerLines?.update(this.streamCx, this.streamCz, detail(), this.streamFront),
      // 店・施設の明かりは営業時間で点け消しする（表示時刻。昼固定設定では昼の営業状態）
      () => this.shops?.update(this.streamCx, this.streamCz, detail(), this.streamFront, this.streamLitHour),
      () => this.buildingSigns?.update(this.streamCx, this.streamCz, detail(), this.streamFront),
      () => this.rooftopBillboards?.update(this.streamCx, this.streamCz, detail(), this.streamFront),
      () => this.parking?.update(this.streamCx, this.streamCz, detail()),
      () => this.facilities?.update(this.streamCx, this.streamCz, detail(), this.streamFront, this.streamLitHour),
      () => this.autoFacilities?.update(this.streamCx, this.streamCz, detail(), this.streamFront, this.streamLitHour),
      () => this.poiProps?.update(this.streamCx, this.streamCz, detail(), this.streamFront),
      () => this.busStops?.update(this.streamCx, this.streamCz, detail(), this.streamFront),
      () => this.largeFacilities?.update(this.streamCx, this.streamCz, detail(), this.streamFront),
      () => this.parks?.update(this.streamCx, this.streamCz, detail()),
    )
    this.streamTasks = q.slice()
  }

  /** 店の看板タイルを、1回の更新でまとめて作らず共通予算で1枚ずつ作る */
  private deferShopTiles(shops: Shops): void {
    shops['buildTile'] = deferTiles({
      queue: this.uploadQueue, kind: '店', build: shops['buildTile'].bind(shops),
      layers: [shops['signLayers'], shops['awningLayers']],
      alive: (t) => !t.built && shops['tiles'].includes(t),
      distance: (t) => this.focusDistance(t.cx, t.cz),
      discard: (t) => shops['disposeTile'](t),
    })
  }

  /** 施設の看板タイル（給油所・コンビニ等の自動配置も同じ仕組み） */
  private deferFacilityTiles(facilities: Facilities): void {
    facilities['buildTile'] = deferTiles({
      queue: this.uploadQueue, kind: '施設', layers: [facilities['layers']],
      build: (t) => { facilities['buildTileInner'](t); t.built = true },
      alive: (t) => {
        if (t.built) return false
        for (const v of facilities['tiles'].values()) if (v === t) return true
        return false
      },
      distance: (t) => this.focusDistance(t.cx, t.cz),
      discard: (t) => facilities['disposeTile'](t),
    })
  }

  private focusDistance(x: number, z: number): number {
    const f = this.streamFocus()
    return Math.hypot(x - f.x, z - f.z)
  }

  private streamFocus(): { x: number; z: number } {
    return Number.isNaN(this.streamCx) ? this.player.position : { x: this.streamCx, z: this.streamCz }
  }

  /**
   * 路面タイルの要・不要、表示範囲、LOD を当て直す。生成そのものは
   * roadSlicer が共通予算で進めるので、ここは待ち行列へ入れるだけで軽い
   */
  private refreshRoadTiles(): void {
    const { x, z } = this.streamFocus()
    const scale = memoryRadiusScale(this.memoryStage) * (this.regionStream?.lagging ? 0.85 : 1)
    this.roads.update(x, z, this.quality.roadRadius * scale, this.streamFront)
    this.collectRoadMaterials()
    // 先に作った移動先のタイルは、そこが更新の中心になるまで守る。移った直後は
    // まだ元の場所が中心なので、すぐ外すと足元の路面が捨てられる
    if (!this.pendingJump && this.roadSlicer) {
      if (performance.now() > this.roadGuardUntil) this.roadSlicer.protect(null)
      else this.roadSlicer.releaseGuardAt(x, z)
    }
  }

  /**
   * 読み込み画面が出ている間に、足元まわりの路面を作っておく。以前は最初の
   * 1フレームで4枚以上をまとめて作り、そのフレームだけで数秒止まることがあった。
   * 材質も揃うので、続くシェーダーの事前コンパイルの対象にもなる
   */
  private async primeRoadTiles(timeoutMs: number): Promise<void> {
    const started = performance.now()
    this.refreshRoadTiles()
    while (this.roadSlicer?.pending && !this.disposed && !this.graphicsLost) {
      const spent = performance.now() - started
      if (spent > timeoutMs) break
      this.uploadQueue.drain(16, 16 * 1024 * 1024)
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    console.info(`[読み込み] 足元の路面: ${Math.round(performance.now() - started)}ms（残り${this.roadSlicer?.pending ?? 0}枚）`)
  }

  /**
   * 待ち行列を予算（ms）まで消化する。最低1系統は進めるので、
   * 重い系統が1つあっても止まらない。戻り値はかかった時間（ms）
   */
  private runStreamTasks(budgetMs: number, minimum: number): number {
    if (this.streamQueue.length === 0) return 0
    const started = performance.now()
    do {
      const task = this.streamQueue.shift()!
      task()
      minimum--
    } while (this.streamQueue.length > 0 && (minimum > 0 || performance.now() - started < budgetMs))
    if (!this.streamQueue.length) {
      this.firstStreamDone = true
      this.sweepGate.finish()
      this.finalLoadingDiag?.sweepFinished()
    }
    if (this.streamQueue.length === 0 && this.streamRequeue) {
      this.streamRequeue = false
      this.enqueueStreamTasks()
    }
    return performance.now() - started
  }

  /**
   * 地域再読み込み・手動リロード・プレイ画面の出入りをまたぐ継続状態を
   * sessionStorage へ残す（形式と切り分けは regionResume.ts）。
   * 報酬に直結する値は入れず、仕事は id と地点詳細だけを残して
   * 復元時にサーバーの現在仕事と照合する。
   */
  private snapshotRegionResume = (): void => {
    if (this.bench || this.capture || !this.player || this.disposed) return
    const point = (pt: DeliveryPoint) => ({
      x: pt.x, y: pt.y, z: pt.z, edgeId: pt.edgeId, s: pt.s,
      name: pt.name, address: pt.address ?? '',
    })
    let job: ResumeJob | null = null
    if (delivery.active) {
      const a = delivery.active
      job = {
        id: a.id, kind: a.kind, state: 'active',
        pickup: point(a.pickup), dropoff: point(a.dropoff),
        routeM: a.routeM, baseCoins: a.baseCoins, estSec: a.estSec,
        mode: a.mode, phase: a.phase, targetSec: a.targetSec,
        elapsedSec: this.deliveryElapsed,
        violations: a.violations, accidents: a.accidents,
        autoM: this.deliveryAutoM, autoUsed: a.autoUsed,
        offerRemainSec: 0,
      }
    } else if (delivery.offer) {
      const o = delivery.offer
      job = {
        id: o.id, kind: o.kind, state: 'offer',
        pickup: point(o.pickup), dropoff: point(o.dropoff),
        routeM: o.routeM, baseCoins: o.baseCoins, estSec: o.estSec,
        mode: 'legal', phase: 'pickup', targetSec: 0,
        elapsedSec: 0, violations: 0, accidents: 0,
        autoM: 0, autoUsed: false,
        offerRemainSec: Math.max(0, this.deliveryOfferExpiresAt - this.time),
      }
    }
    // 追従中の目的地は相手の現在地で、再読み込み後には意味を持たないため残さない
    const nav = this.nav && !this.follow
      ? {
          dest: {
            edgeId: this.nav.dest.edgeId, s: this.nav.dest.s,
            x: this.nav.dest.x, z: this.nav.dest.z, name: this.nav.dest.name,
          },
          autopilot: this.nav.autopilot && !!this.autopilot?.active && !this.spectate,
        }
      : null
    saveRegionResume({
      userId: account.user?.userId ?? '',
      job,
      nav,
      highway: this.onHighway
        ? {
            entry: this.highwayEntry,
            noticeShown: this.highwayEntryNoticeShown,
            tripEntry: this.highwayTripEntry,
            kind: this.highwayTollKind,
            settled: { ...this.highwayTollSettled },
          }
        : null,
      camera: hud.camera,
      lightsOn: this.player.lightsOn,
      indicator: this.manualIndicator,
      hazard: this.hazardOn,
      // 速度は自動運転の再開時だけ引き継ぐ（手動運転で読み込み直後に
      // 勝手に走り出すと危険なため、手動では止まった状態から再開する）
      autopilotSpeed: nav?.autopilot ? Math.max(0, this.player.speed) : 0,
      drivingCoinSec: this.drivingCoinSec,
      chatCooldownUntilMs: chatCooldownUntilMs(),
      memoryStage: this.memoryStage,
    })
  }

  /**
   * サーバーの現在仕事の地点を DeliveryPoint にする。保存済みの地点詳細
   * （edgeId・s・高さ・住所）が同じ場所を指していればそれを使い、
   * なければ座標から近くの道路へ寄せる（寄せられなければ edgeId -1 で
   * ナビだけ出せず、地図ピン・ビーコン・完了判定は座標で動く）。
   */
  private resumeJobPoint(
    name: string,
    x: number,
    z: number,
    saved: ResumeJob['pickup'] | undefined,
  ): DeliveryPoint {
    if (saved && Math.hypot(saved.x - x, saved.z - z) < 50) return { ...saved }
    const jump = this.findJump(x, z)
    if (jump && jump.distance < 100) {
      const edge = this.net.edgeById(jump.edgeId)
      const y = edge
        ? this.net.sample(edge, jump.s, 0, { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }).y
        : (this.terrain?.sample(x, z) ?? 0)
      return { x: jump.x, y, z: jump.z, edgeId: jump.edgeId, s: jump.s, name: name || jump.name, address: '' }
    }
    return {
      x, y: this.terrain?.sample(x, z) ?? 0, z,
      edgeId: -1, s: 0, name: name || '一般道', address: '',
    }
  }

  /**
   * 仕事（提示中・受注中）を復元する。サーバーの現在仕事があれば
   * 報酬まわり（基本報酬・モード・集荷済みか・経過・違反/事故・
   * 自動運転使用）はすべてサーバーの値を使い、保存は地点詳細だけに使う。
   * サーバーに現在仕事が無い場合（古いサーバー等）は、期限内の保存が
   * あれば表示・継続用に復元する（完了・集荷の可否は従来どおり
   * サーバーAPIが判定するので、取消済みの仕事で報酬は出ない）。
   * 復元できたら true。
   */
  private restoreJob(resume: RegionResume | null): boolean {
    // 同じタブでプレイ画面へ戻ってきた場合はモジュール状態が残っている
    if (delivery.active) {
      this.deliveryElapsed = delivery.active.elapsedSec
      this.deliveryAutoM = delivery.active.autoM
      return true
    }
    if (delivery.offer) return true
    const server: ServerCurrentJob | null = accountProgress.currentJob
    const saved = resume?.job ?? null
    const nowSec = Date.now() / 1000
    if (!server && !saved) return false
    if (server && server.status === 'offered' && server.expiresAt <= nowSec) return false
    const sameJob = server !== null && saved !== null && saved.id === server.id
    const pickup = server
      ? this.resumeJobPoint(server.pickupName, server.pickupX, server.pickupZ, sameJob ? saved.pickup : undefined)
      : { ...saved!.pickup }
    const dropoff = server
      ? this.resumeJobPoint(server.dropoffName, server.dropoffX, server.dropoffZ, sameJob ? saved.dropoff : undefined)
      : { ...saved!.dropoff }
    const offer: DeliveryOffer = {
      id: server?.id ?? saved!.id,
      kind: server?.kind ?? saved!.kind,
      pickup,
      dropoff,
      routeM: server?.routeM ?? saved!.routeM,
      baseCoins: server?.baseCoins ?? saved!.baseCoins,
      estSec: server?.estSec ?? saved!.estSec,
    }
    this.fillDeliveryAddresses(offer)
    const isActive = server ? server.status !== 'offered' : saved!.state === 'active'
    if (!isActive) {
      const remain = server
        ? server.expiresAt - nowSec
        : (saved!.offerRemainSec - (Date.now() - resume!.savedAt) / 1000)
      if (remain <= 0) return false
      if (!settings.deliveryEnabled) return false
      delivery.offer = offer
      delivery.result = null
      this.jobRoute = null
      this.deliveryOfferExpiresAt = this.time + remain
      delivery.offerRemainSec = remain
      return true
    }
    const phase = server
      ? (server.status === 'picked' ? 'dropoff' as const : 'pickup' as const)
      : saved!.phase
    const elapsed = server?.acceptedAt
      ? Math.max(0, nowSec - server.acceptedAt)
      : (saved?.elapsedSec ?? 0)
    const autoUsed = (server?.autoUsed ?? false) || (sameJob ? saved.autoUsed : false)
    const autoM = sameJob ? saved.autoM : (autoUsed ? 51 : 0)
    this.deliveryElapsed = elapsed
    this.deliveryStop = 0
    this.deliveryAutoM = autoM
    const target = phase === 'pickup' ? pickup : dropoff
    delivery.active = {
      ...offer,
      mode: server?.mode ?? saved?.mode ?? 'legal',
      phase,
      elapsedSec: elapsed,
      targetSec: server?.targetSec || saved?.targetSec || offer.estSec,
      violations: server?.violations ?? saved?.violations ?? 0,
      accidents: server?.accidents ?? saved?.accidents ?? 0,
      autoM,
      autoUsed,
      distM: Math.hypot(target.x - this.player.position.x, target.z - this.player.position.z),
      stopSec: 0,
    }
    delivery.result = null
    // 保存側だけが自動運転使用を知っている場合はサーバーへ申告し直す
    if (autoUsed && server && !server.autoUsed) reportJobAutoServer(offer.id)
    return true
  }

  /**
   * 地域再読み込み・手動リロード後の復元（start の後半、自動運転の
   * 準備ができてから呼ぶ）。仕事・高速料金の起点・カメラ・ライト・
   * ウィンカー/ハザード・運転コイン蓄積・チャットクールダウン・
   * メモリ劣化段階を戻し、ナビ・自動運転の経路は分割実行で引き直す。
   * 保存が無くてもサーバーに受注中の仕事があればそれだけ復元する
   * （タブを閉じて開き直した場合）。
   */
  private restoreRegionResume(): void {
    const resume = takeRegionResume(Date.now(), account.user?.userId ?? '')
    const jobRestored = this.restoreJob(resume)
    if (!resume && !jobRestored) return
    if (resume) {
      hud.camera = resume.camera
      this.player.setLightsOverride(resume.lightsOn)
      this.manualIndicator = resume.indicator
      this.hazardOn = resume.hazard
      this.drivingCoinSec = resume.drivingCoinSec
      restoreChatCooldown(resume.chatCooldownUntilMs)
      if (resume.memoryStage > 0) {
        // 再読み込みでメモリは解放済みのため段階4を持ち込まない（段階2まで）
        this.memoryStage = restoredMemoryStage(resume.memoryStage)
        this.memoryController.reset(this.memoryStage)
        hud.memoryStage = this.memoryStage
        hud.memoryReloadSuggested = false
        this.lastStream = -1
        this.conn?.setMobRadius(this.quality.mobRadius * memoryRadiusScale(this.memoryStage))
        this.refreshStreamProfile()
        this.resize()
      }
      if (resume.highway?.entry) {
        // 高速乗車中のまま再読み込みした場合は入場地点を引き継ぎ、
        // 降りたときに通常どおり精算する（従来は入場地点不明で無課金だった）
        this.onHighway = true
        this.highwayEntry = resume.highway.entry
        this.highwayTripEntry = resume.highway.tripEntry ?? resume.highway.entry
        this.highwayTollKind = resume.highway.kind ?? null
        this.highwayTollSettled = resume.highway.settled ?? emptyHighwayTollSegments()
        this.highwayKindPending = null
        this.highwayEntryNoticeShown = resume.highway.noticeShown
        this.refreshHighwayTollEstimate()
      }
    }
    // ナビの復元先: 保存された目的地（手動で変えた目的地を含む）を優先し、
    // 無ければ受注中の仕事の現在フェーズの地点へ案内する
    let dest: JumpTarget | null = null
    let autopilot = false
    if (resume?.nav) {
      dest = { ...resume.nav.dest, distance: 0 }
      autopilot = resume.nav.autopilot
    } else if (delivery.active) {
      const a = delivery.active
      dest = this.jobDest(
        a.phase === 'pickup' ? a.pickup : a.dropoff,
        a.kind === 'taxi'
          ? (a.phase === 'pickup' ? '乗客地点' : '目的地')
          : (a.phase === 'pickup' ? '集荷地点' : '配達地点'),
      )
    }
    const speed = resume?.autopilotSpeed ?? 0
    if (jobRestored || dest) {
      const label = delivery.active
        ? (delivery.active.kind === 'taxi' ? 'タクシー仕事' : '配達')
        : delivery.offer
          ? (delivery.offer.kind === 'taxi' ? 'タクシー仕事の依頼' : '配達の依頼')
          : ''
      this.showNotice(
        label
          ? `${label}を引き継ぎました${dest ? '（案内を再開します）' : ''}`
          : '目的地への案内を引き継ぎました',
      )
    }
    if (!dest && !delivery.active && !delivery.offer) return
    this.restoreNavCancelled = false
    this.pendingRestoreGen = this.restoreRouteSteps(dest, autopilot, speed)
  }

  /**
   * 復元した目的地への経路と、集荷→配達の経路（集荷完了時のナビ用）を
   * 分割実行で引き直す。自動運転中だった場合は経路が引けたら自動運転も
   * 再開し、速度も引き継ぐ。引けなければ手動案内の再検索に任せる
   * （目的地自体は地図からクリアできる）。
   */
  private *restoreRouteSteps(
    dest: JumpTarget | null,
    autopilot: boolean,
    speed: number,
  ): Generator<void, void, void> {
    // 集荷→配達の経路（提示中・集荷フェーズのとき。集荷完了時に使う）
    const job = delivery.active ?? delivery.offer
    if (job && this.autopilot && (!delivery.active || delivery.active.phase === 'pickup')) {
      const pickupEdge = this.net.edgeById(job.pickup.edgeId)
      if (pickupEdge && job.dropoff.edgeId >= 0) {
        const plan = yield* this.autopilot.planSteps(
          { edge: pickupEdge, s: job.pickup.s },
          { edgeId: job.dropoff.edgeId, s: job.dropoff.s, name: job.dropoff.name },
          this.clock.hour,
        )
        if (plan.ok) this.jobRoute = plan.route
      }
    }
    if (!dest || dest.edgeId < 0 || this.restoreNavCancelled) return
    const plan = yield* this.planRouteSteps(dest, true)
    // 探索中にユーザーが別の目的地を設定・クリアしていたら上書きしない
    if (this.restoreNavCancelled || (this.nav && this.nav.dest !== dest)) return
    if (!plan.ok) {
      this.showNotice(`案内を再開できませんでした（${plan.reason}）。地図から目的地を設定し直してください`)
      return
    }
    if (autopilot && this.autopilot) {
      this.autopilot.start(plan.route, plan.lanePos)
      hud.autopilotEnd = ''
      hud.autopilotEndSub = ''
      this.autoBrakeHold = false
      this.setNavigation(dest, plan.route, true, true)
      if (speed > 0) {
        const v = Math.min(speed, 100 / 3.6)
        this.player.vx = this.player.forwardX * v
        this.player.vz = this.player.forwardZ * v
        this.player.speed = v
      }
      this.showNotice(`自動運転を再開しました（${dest.name}まで案内します・ブレーキで解除）`)
    } else {
      this.setNavigation(dest, plan.route, false, true)
    }
  }

  /** 画質・端末メモリ・ヒープ上限・メモリ設定から先読みプロファイルを決める */
  private computeStreamProfile(): StreamMemoryProfile {
    const level = budgetLevelFor(settings.quality, this.quality, this.memorySaver)
    const heapLimit = (performance as { memory?: { jsHeapSizeLimit?: number } }).memory?.jsHeapSizeLimit ?? null
    return streamProfileFor({
      level,
      mode: settings.memoryMode,
      deviceMemoryGb: deviceMemoryGb(),
      heapLimitBytes: heapLimit,
      memorySaver: this.memorySaver,
      stage: this.memoryStage,
    })
  }

  private refreshStreamProfile(force = false): void {
    if (!this.quality) return
    const next = this.computeStreamProfile()
    if (!force && this.streamProfile?.tier === next.tier) return
    this.streamProfile = next
    this.regionStream?.setProfile(next)
    this.lastRegionStreamAt = -10
  }

  /** 連続走行の先読みを開始する（タイル分割データがある場合だけ） */
  private setupRegionStream(): void {
    if (!this.tileNet || this.regionStream) return
    this.streamProfile = this.computeStreamProfile()
    const tileNet = this.tileNet
    this.regionStream = new RegionStream(
      this.net,
      tileNet.loader,
      tileNet.manifest,
      tileNet.coarseEdgeIds,
      tileNet.residentTileKeys,
      this.streamProfile,
      {
        onIntegrated: (result, _key, cx, cz) => {
          // ここでは待ち行列へ入れるだけ。実際の増分更新は
          // processIntegrationJobs が段階・予算・近さ順で消化する
          this.integrationJobs.push({ result, cx, cz, stage: 0 })
        },
        onEvict: (ids, removed, x, z, keepRadius) => {
          // 道路番号から道路を引く索引は、番号が消えるのと同時に外す
          this.index.evictEdges(ids)
          new EdgeGrid(this.net).evictEdges(ids)
          evictRoadSegCells(this.net, x, z, keepRadius)
          this.deliveryCandidateGrid = null
          // 残りは数km先の見えない物の片付け。まとめると1フレームで数百msになる
          // ため、1系統ずつ分ける（順番は変えない。processIntegrationJobs）
          this.evictionSteps.push(
            () => this.roads.layout.evictEdges(ids),
            () => this.roadSlicer!.evictStreamed(ids, x, z, keepRadius),
            () => this.signals?.evictEdges(ids, x, z, keepRadius),
            () => this.medianWarnings?.evictFar(x, z, keepRadius),
            () => this.escortLights?.evictFar(x, z, keepRadius),
            () => this.guideSigns?.evictFar(x, z, keepRadius),
            () => this.regSigns?.evictFar(x, z, keepRadius, removed),
            () => {
              this.props?.evictFar(x, z, keepRadius, ids)
              this.syncShrubInputs()
            },
            () => evictJunctions(this.net, x, z, keepRadius + 1000),
          )
        },
      },
    )
    console.info(
      `[道路タイル] 連続走行先読み開始: ${this.streamProfile.tier} 先読み${this.streamProfile.prefetchRadius}m 保持${this.streamProfile.keepRadius}m キャッシュ${Math.round(this.streamProfile.cacheBytes / 1048576)}MB`,
    )
  }

  /** 先読み・保護の対象範囲と経路エッジを集める */
  private streamAreas(): { desired: StreamArea[]; protectedAreas: StreamArea[]; protectedIds: Set<number> } {
    const profile = this.streamProfile ?? this.computeStreamProfile()
    const p = this.player.position
    const desired: StreamArea[] = []
    const protectedAreas: StreamArea[] = []
    const protectedIds = new Set<number>()
    const speed = Math.abs(this.player.speed)
    const lead = Math.sign(this.player.speed) * Math.min(2500, speed * 45)
    const lx = p.x + this.player.forwardX * lead
    const lz = p.z + this.player.forwardZ * lead
    // ジャンプ直後は先読み半径を2,600mから少しずつ広げる。最初から
    // 最大半径（最大9,000m）ぶんを一斉に取得・統合すると、移動先の
    // 周りが揃った後も30秒ほど読み込みで画面が重くなるため。
    // 進行方向と目的地・ジャンプ先の優先読みは従来どおり
    const rampAge = this.time - this.jumpRampAt
    const prefetchRadius = rampAge < 30
      ? Math.min(profile.prefetchRadius, 2600 + rampAge * 220)
      : profile.prefetchRadius
    desired.push({ x: p.x, z: p.z, radius: Math.min(750, prefetchRadius), priority: 0 })
    desired.push({ x: p.x, z: p.z, radius: prefetchRadius, priority: 2 })
    desired.push({ x: lx, z: lz, radius: prefetchRadius * 0.75, priority: 1 })
    protectedAreas.push({ x: p.x, z: p.z, radius: 0 })
    protectedAreas.push({ x: lx, z: lz, radius: prefetchRadius * 0.5 })
    if (this.player.hit) protectedIds.add(this.player.hit.edge.id)
    if (this.nav) {
      desired.push({ x: this.nav.dest.x, z: this.nav.dest.z, radius: 900, priority: 3 })
      protectedAreas.push({ x: this.nav.dest.x, z: this.nav.dest.z, radius: 900 })
      for (const leg of this.nav.tracker.route.legs) protectedIds.add(leg.edge.id)
      const pts = this.nav.tracker.remainingXz()
      let acc = 0
      for (let i = 2; i + 1 < pts.length && acc < 14000; i += 2) {
        const d = Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1])
        acc += d
        if (i % 40 === 0) desired.push({ x: pts[i], z: pts[i + 1], radius: 1600, priority: 4 })
      }
    }
    const job = delivery.active ?? delivery.offer
    if (job) {
      for (const pt of [job.pickup, job.dropoff]) {
        desired.push({ x: pt.x, z: pt.z, radius: 900, priority: 3 })
        protectedAreas.push({ x: pt.x, z: pt.z, radius: 900 })
        protectedIds.add(pt.edgeId)
      }
    }
    if (this.jobRoute) for (const leg of this.jobRoute.legs) protectedIds.add(leg.edge.id)
    if (this.follow) {
      const target = this.remotes.get(this.follow.id)
      if (target) {
        desired.push({ x: target.x, z: target.z, radius: 1200, priority: 3 })
        protectedAreas.push({ x: target.x, z: target.z, radius: 1200 })
      }
    }
    if (this.spectate) {
      const target = this.remotes.get(this.spectate.id)
      if (target) {
        desired.push({ x: target.x, z: target.z, radius: profile.prefetchRadius * 0.7, priority: 2 })
        protectedAreas.push({ x: target.x, z: target.z, radius: 1200 })
      }
    }
    if (this.pendingJump) {
      desired.push({ x: this.pendingJump.target.x, z: this.pendingJump.target.z, radius: 2200, priority: 0 })
      protectedAreas.push({ x: this.pendingJump.target.x, z: this.pendingJump.target.z, radius: 2200 })
      protectedIds.add(this.pendingJump.target.edgeId)
    }
    return { desired, protectedAreas, protectedIds }
  }

  /**
   * 連続走行の先読みを進める。初回読み込み画面は出さず、先読みが
   * 追いつかない間だけ小さな表示と遠方簡略化（表示半径0.85倍）にする。
   * 速度制限は掛けない（粗グラフの幹線は常駐し、詳細は後から埋まる）。
   */
  private updateRegionStream(_dt: number): void {
    const stream = this.regionStream
    if (!stream || !this.player || this.bench) return
    if (this.time - this.lastRegionStreamAt >= 0.5) {
      this.lastRegionStreamAt = this.time
      const { desired, protectedAreas, protectedIds } = this.streamAreas()
      stream.updateDesired(desired, protectedAreas, protectedIds, this.player.position.x, this.player.position.z)
      const st = stream.stats()
      hud.streamStats =
        `道路タイル ${st.residentTiles}枚 常駐${st.residentEdges.toLocaleString()}本 ` +
        `先読み待ち${st.pendingFetch + st.pendingIntegrate} 統合後待ち${this.integrationJobs.length} ` +
        `キャッシュ${Math.round(st.cacheBytes / 1048576)}MB ${this.streamProfile?.tier ?? ''}`
      hud.streamNotice = this.pendingJump
        ? 'ジャンプ先の道路を裏で読み込んでいます…'
        : st.lagging
          ? '道路データを先読み中…'
          : ''
    }
    // 統合と統合後の増分更新は、フレームの余力に合わせて予算を絞る。
    // ジャンプ準備中だけ多めに消化して、待たせ過ぎないようにする
    const profile = this.streamProfile ?? this.computeStreamProfile()
    const budget = this.pendingJump ? this.frameBudget(6, 4, 2) : this.frameBudget(5, 3, 1.5)
    const started = performance.now()
    stream.step(Math.min(profile.integrationBudgetMs, budget * (this.integrationJobs.length ? 0.5 : 1)))
    // 予算超過時も統合後の更新を最低1段進めて滞留を防ぐ。
    this.processIntegrationJobs(Math.max(0, budget - (performance.now() - started)))
    if (this.time - this.lastRegionEvictAt >= 1) {
      this.lastRegionEvictAt = this.time
      stream.evict(this.player.position.x, this.player.position.z)
      this.ensurePlannerCoverage(this.player.position.x, this.player.position.z)
    }
  }

  /**
   * 遠ざかって捨てた粗グラフ分の小物・標識・信号を、戻ったときに作り直す。
   * 詳細タイル統合時にも同じ範囲を渡すが、粗グラフだけの場所へ戻る場合は
   * 統合が起きないため、中心が1.5km動くごとに近傍常駐エッジを渡し直す。
   * 各プランナーの計画済み印・重複判定で二重にはならない。
   */
  private ensurePlannerCoverage(x: number, z: number): void {
    const last = this.plannerCoverageAt
    if (last && Math.hypot(x - last.x, z - last.z) < 1500) return
    this.plannerCoverageAt = { x, z }
    // 全エッジ走査＋各プランナーを同じフレームで実行しない。
    // 統合後ジョブと同じ待ち行列で段階・予算消化する
    this.integrationJobs.push({ result: null, cx: x, cz: z, stage: 0 })
  }

  /**
   * 統合後ジョブを段階・予算・近さ順で消化する。
   * 段階0（交差点・索引・路面）だけ先に済ませば走行と描画は成立し、
   * 信号・標識・小物は後から埋まっても見た目の欠けは小さい。
   * ジャンプ準備中は移動先に近いジョブを優先する
   */
  private processIntegrationJobs(budgetMs: number): void {
    const started = performance.now()
    // 片付けを先に終える。同じ道路が戻ってきたとき、統合（追加）の後に
    // 古い片付けが走って消してしまわないように、順番を守る
    while (this.evictionSteps.length) {
      try {
        this.evictionSteps.shift()!()
      } catch (e) {
        console.warn('[道路タイル] 遠ざかった範囲の片付けに失敗しました（走行は続けます）', e)
      }
      if (performance.now() - started >= budgetMs) return
    }
    if (!this.integrationJobs.length) return
    const focus = this.pendingJump?.target ?? this.player.position
    // 同期処理中は基準点が動かないため、キュー全体のソートは1回で足りる。
    this.integrationJobs.sort((a, b) =>
      (a.cx - focus.x) ** 2 + (a.cz - focus.z) ** 2 - ((b.cx - focus.x) ** 2 + (b.cz - focus.z) ** 2))
    do {
      const job = this.integrationJobs[0]
      try {
        if (this.stepIntegrationJob(job)) {
          job.stage++
          job.cursor = 0
          job.phase = 0
        }
      } catch (e) {
        console.warn('[道路タイル] 統合後の更新に失敗しました（走行は続けます）', e)
        job.stage = 99
      }
      if (job.stage > 4) this.integrationJobs.shift()
    } while (this.integrationJobs.length && performance.now() - started < budgetMs)
  }

  /**
   * 統合後ジョブを1小分けだけ進める。段階が終わったら true。
   * 以前は段階ごとに無制限の同期処理で、交差点再計算（半径2,600m）が
   * 密な市街地で1回数百ms級になり、ジャンプ準備でタイルごとに
   * 積み上がってブラウザが固まって見えた（2026-12-24 実画面）。
   * 交差点計算はジェネレータ、常駐走査とプランナー投入は件数で刻む
   */
  private stepIntegrationJob(job: (typeof this.integrationJobs)[number]): boolean {
    const profile = this.streamProfile ?? this.computeStreamProfile()
    const cursor = job.cursor ?? 0
    if (job.stage === 0) {
      const phase = job.phase ?? 0
      if (phase === 0) {
        if (job.result) {
          const added = job.result.added
          const end = Math.min(added.length, cursor + 1000)
          addRoadSegEdges(this.net, added.slice(cursor, end))
          job.cursor = end
          if (end < added.length) return false
          job.junctionGen = extendJunctionsSteps(
            this.net,
            job.cx,
            job.cz,
            Math.min(profile.junctionRadius, 2600),
          )
          job.phase = 1
        } else {
          job.phase = 2
        }
        job.cursor = 0
        job.nearResident = []
        job.nearGround = []
        return false
      }
      if (phase === 1) {
        const r = job.junctionGen!.next()
        if (!r.done) return false
        job.junctionExt = r.value
        job.junctionGen = undefined
        this.net.focus = {
          x: this.player.position.x,
          z: this.player.position.z,
          radius: profile.junctionRadius,
        }
        job.phase = 2
        job.cursor = 0
        return false
      }
      const radius = job.result ? 2200 : 2600
      if (phase === 2 || phase === 3) {
        const list = phase === 2 ? this.net.edges : this.net.groundEdges
        const out = phase === 2 ? job.nearResident! : job.nearGround!
        const end = Math.min(list.length, cursor + 20000)
        for (let i = cursor; i < end; i++) {
          const e = list[i]
          const dx = e.cx - job.cx
          const dz = e.cz - job.cz
          const d = Math.sqrt(dx * dx + dz * dz) - e.radius
          if (d <= radius) out.push(e)
        }
        job.cursor = end
        if (end < list.length) return false
        job.phase = phase + 1
        job.cursor = 0
        return false
      }
      if (phase === 4) {
        const near = job.nearResident ?? []
        const end = Math.min(near.length, cursor + 500)
        this.index.addEdges(near.slice(cursor, end))
        job.cursor = end
        if (end < near.length) return false
        job.phase = 5
        job.cursor = 0
        return false
      }
      if (phase === 5 && job.result) {
        const added = job.result.added
        // 1本ごとに、計算済みの配置すべてと近さを比べる（配置数×本数）。
        // 3,000本ずつだと1回で400ms級になったため細かく刻む（R4 実測）
        const end = Math.min(added.length, cursor + 200)
        this.roads.layout.addEdges(added.slice(cursor, end))
        job.cursor = end
        if (end < added.length) return false
        job.phase = 6
        job.cursor = 0
        return false
      }
      if (job.result && job.junctionExt) {
        const ext = job.junctionExt
        this.roadSlicer!.addStreamed(job.result.added, ext.added, ext.removed, ext.touchedEdgeIds, job.cx, job.cz)
        job.junctionExt = undefined
      }
      return true
    }
    if (job.stage === 1) {
      const ground = job.nearGround ?? []
      const near = job.nearResident ?? []
      const total = ground.length + near.length
      const end = Math.min(total, cursor + 3000)
      if (cursor < ground.length) {
        this.signals?.addEdges(ground.slice(cursor, Math.min(end, ground.length)))
      }
      if (end > ground.length) {
        this.medianWarnings?.addEdges(near.slice(Math.max(0, cursor - ground.length), end - ground.length))
        this.escortLights?.addEdges(near.slice(Math.max(0, cursor - ground.length), end - ground.length))
      }
      job.cursor = end
      return end >= total
    }
    if (job.stage === 2) {
      this.guideSigns?.addEdges(job.nearResident ?? [], job.nearGround ?? [], job.cx, job.cz, 2200)
      return true
    }
    if (job.stage === 3) {
      const near = job.nearResident ?? []
      const ground = job.nearGround ?? []
      // 規制標識は近傍をまとめて渡す前提（重複判定・図版更新を1回にする）
      // ため刻まず1小分けで実行する。常駐全走査はしない
      this.regSigns?.addEdges(near, ground)
      return true
    }
    this.props?.addEdges(job.nearResident ?? [])
    this.syncShrubInputs()
    if (job.result) {
      new EdgeGrid(this.net).addEdges(job.result.added)
      this.deliveryCandidateGrid = null
      this.deliveryCandidateSource = null
      this.deliveryCandidateSourceLength = -1
    }
    return true
  }

  /** 指定範囲の統合後ジョブが終わるまで待つ（ジャンプ先の描画・索引待ち） */
  private async waitIntegrationJobs(x: number, z: number, radius: number, seq: number): Promise<void> {
    const deadline = Date.now() + 20000
    while (
      !this.disposed &&
      seq === this.jumpPrepSeq &&
      Date.now() < deadline &&
      this.integrationJobs.some((j) => Math.hypot(j.cx - x, j.cz - z) <= radius)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  /** 地図の遠方クリック地点まわりを用意してからジャンプ候補を探す */
  private async prepareJumpTarget(x: number, z: number): Promise<JumpTarget | null> {
    const found = this.findJump(x, z)
    if (found && this.net.edgeById(found.edgeId)) return found
    if (!this.regionStream) return found
    hud.streamNotice = '近くの道路を探しています…'
    await this.regionStream.prepareArea(x, z, 1500, 0)
    hud.streamNotice = ''
    return this.findJump(x, z)
  }

  /** 遠方ジャンプ先を裏で用意してから瞬間移動する（画面は止めない） */
  private async prepareAndJump(t: JumpTarget, free: boolean, seq: number): Promise<void> {
    if (!this.regionStream) return
    this.pendingJump = { target: t, free, seq }
    hud.streamNotice = 'ジャンプ先の道路を裏で読み込んでいます…'
    this.lastRegionStreamAt = -10
    try {
      const ok = await this.regionStream.prepareArea(t.x, t.z, 2200, 0)
      // タイル統合だけでなく、索引・路面・信号・標識・小物の増分更新が
      // 移動先まわりで終わるまで待つ。揃う前に移ると移動先が描画されて
      // おらず、道路判定が取れない間のフォールバックで変な場所へ
      // 飛ばされることがあるため
      await this.waitIntegrationJobs(t.x, t.z, 2600, seq)
      if (this.disposed || seq !== this.jumpPrepSeq) return
      // 移動先の路面・建物・地形も先に作り始めておく（移った直後に
      // 空っぽの景色と一斉生成の重さが出ないようにする）。
      // 系統ごとにフレームを空ける（同期で続けて実行すると、その間
      // 入力も描画も止まってブラウザが固まって見えるため）
      const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      try {
        // 路面は共通予算で少しずつ作る。移る前に足元が揃うまで待ち、
        // その間、今いる場所の更新で移動先のタイルが捨てられないよう守る
        this.roadSlicer?.protect({ x: t.x, z: t.z, radius: this.quality.roadRadius })
        this.roads.update(t.x, t.z, this.quality.roadRadius, null)
        const waitFrom = performance.now()
        do {
          await nextFrame()
          if (this.disposed || seq !== this.jumpPrepSeq) return
          const waited = performance.now() - waitFrom
          // 立つ場所の1枚は必ず待つ。周りは待たせすぎない範囲で待つ（遅い端末向け）
          const within = waited < 2000 ? 700 : waited < 5000 ? 300 : 0
          if (waited > 15000 || !this.roadSlicer?.missingAt(t.x, t.z, within)) break
        } while (true)
        this.collectRoadMaterials()
        if (this.disposed || seq !== this.jumpPrepSeq) return
        this.buildings.update(t.x, t.z, this.quality.buildingRadius, this.quality.lod2Radius, null)
        await nextFrame()
        if (this.disposed || seq !== this.jumpPrepSeq) return
        this.terrain?.update(t.x, t.z, this.quality.roadRadius)
      } catch (e) {
        console.warn('[ジャンプ] 移動先の先行描画に失敗しました（移動は続けます）', e)
      }
      if (delivery.active) {
        this.showNotice('配達受注中はジャンプできません（配達をキャンセルすると使えます）')
        return
      }
      if (!this.net.edgeById(t.edgeId)) {
        this.showNotice(ok ? 'ジャンプ先の道路が見つかりませんでした' : 'ジャンプ先の道路データを読み込めませんでした（その場に留まります）')
        return
      }
      // prepared=true が無いと jumpTo が「600m超の遠方ジャンプ」とみなして
      // 準備を最初からやり直し、完了→再準備を延々と繰り返して
      // ブラウザごと固まる（2026-12-24 本番で発生した不具合の原因）
      this.jumpTo(t, free, true)
    } catch (e) {
      console.warn('[ジャンプ] ジャンプ先の準備に失敗しました（その場に留まります）', e)
      if (!this.disposed && seq === this.jumpPrepSeq) {
        this.showNotice('ジャンプ先の道路データを読み込めませんでした（その場に留まります）')
      }
    } finally {
      this.roadGuardUntil = performance.now() + 3000
      // 自分の準備が最新のときだけ表示と保留を片付ける（後発のジャンプ
      // 準備や通常ジャンプが既に引き継いでいたら触らない）
      if (seq === this.jumpPrepSeq && this.pendingJump?.seq === seq) {
        this.pendingJump = null
        hud.streamNotice = ''
      }
    }
  }

  /** 次のフレームを頼む。delayMs は受信処理のために空ける時間（finalIoGapMs） */
  private scheduleFrame(delayMs: number): void {
    if (delayMs <= 0) {
      this.raf = requestAnimationFrame(this.loop)
      return
    }
    // このフレームの描画の反映（待たされるのは主にここ）が終わってから数え始める。
    // 先に数えると、待っている間に期限が来て合間が空かない
    setTimeout(() => {
      setTimeout(() => {
        if (!this.disposed && !this.graphicsLost) this.raf = requestAnimationFrame(this.loop)
      }, delayMs)
    }, 0)
  }

  private loop = (timestamp?: number): void => {
    if (this.disposed || this.graphicsLost) return
    const frameStart = performance.now()
    // 前のフレームとの間に、フレームの外で走った処理（途中で例外が出ても
    // 計測が止まらないよう、抜けたことはマイクロタスクで知る）
    const off = this.offFrame.take()
    this.offFrame.inFrame = true
    queueMicrotask(this.leaveFrame)
    this.timer.update(timestamp)
    const rawDt = this.timer.getDelta()
    // 次のフレームは最初に頼む（途中で例外が出ても止まらないように）。
    // 最終処理中の極端な低fpsだけ、合間に受信処理の時間を少し空ける
    const ioGap = this.finalLoading ? finalIoGapMs(rawDt * 1000, this.prevFrameMs) : 0
    this.scheduleFrame(ioGap)
    const dt = Math.min(rawDt, 0.1)
    this.frameNo++
    // 前フレームの内訳を、実間隔（rawDt）と対応付けて記録する。
    // 旧ログは今フレームの内訳を前フレームの間隔に対して出しており、
    // 原因フレームとずれていた（frameDiagnostics.ts）
    if (this.hasPrevFrameParts && !document.hidden) {
      const prevMs = rawDt * 1000
      this.spikeRecorder.record(prevMs, this.prevFrameParts)
      if (prevMs > 50 && this.renderedFrames > 10 && frameStart - this.lastLongFrameLogAt > 5000) {
        this.lastLongFrameLogAt = frameStart
        const fp = this.prevFrameParts
        const attributed = fp.stream + fp.traffic + fp.reflect + fp.render + fp.otherCpu
        console.info(
          `[画面] 長いフレーム ${Math.round(prevMs)}ms（前フレーム内訳: 読み込み${fp.stream.toFixed(1)}［地域${fp.region.toFixed(1)}］・MOB${fp.traffic.toFixed(1)}・反射${fp.reflect.toFixed(1)}・描画提出${fp.render.toFixed(1)}・その他CPU${fp.otherCpu.toFixed(1)}・うち共通予算${this.uploadMs.toFixed(1)}・フレーム外${off.ms.toFixed(1)}${off.detail ? `［${off.detail}］` : ''}・未帰属${Math.max(0, prevMs - attributed - off.ms).toFixed(1)}ms［GC/非同期完了/GPU待ち等の候補］、GPU平均${this.gpuTimer?.emaMs != null ? `${this.gpuTimer.emaMs.toFixed(1)}ms` : '計測なし'}、動的解像度${this.dynRes.scale.toFixed(2)}、解像度変更${this.resizeCount}回）`,
        )
      }
    }
    // 動的解像度: 実フレーム時間と GPU 実時間で調整する（最高画質は余力を
    // スーパーサンプリングに回すため上限が1を超えることがある）
    // R3 anti-windup: 最終読み込み中・ジャンプ直後（読み込み負荷が原因で
    // GPU律速ではない）と、メモリ画素上限が実効解像度を決めている間
    // （動的を下げても実解像度が変わらず負荷が減らない）は下げを凍結する。
    const capRatio = Number.isFinite(this.memoryPixelCap())
      ? Math.sqrt(this.memoryPixelCap() / Math.max(1, this.container.clientWidth * this.container.clientHeight))
      : Infinity
    const uncapped = this.quality.pixelRatio * settings.renderScale * this.dynRes.scale * memoryResolutionScale(this.memoryStage)
    const freezeLower = this.finalLoading !== null
      || this.time - this.jumpRampAt < 3
      || uncapped > capRatio * 1.01
    if (this.capture) {
      // 撮影中は動的解像度を止めて scale=1 固定（解像度が条件に混ざらないように）
      if (this.dynRes.scale !== 1) {
        this.dynRes.scale = 1
        this.resize()
      }
    } else if (this.dynRes.update(rawDt * 1000, this.quality, this.dynamicMaxScale(), this.gpuTimer?.emaMs ?? null, { freezeLower })) this.resize()
    // メモリ予算チェック（7.5秒ごと。ヒープとジオメトリ／テクスチャ数を見る）
    this.memoryCheckIn -= rawDt
    if (this.memoryCheckIn <= 0) {
      this.memoryCheckIn = 7.5
      this.checkMemoryBudget()
    }
    this.time += dt
    // 最終処理中の周囲更新は実時間で0.5秒ごとにする。this.time は1フレーム0.1秒までしか
    // 進まないため、低fpsでは「0.5秒」が数秒〜十数秒に伸びて残作業がなかなか減らない
    if (this.finalLoading && rawDt > dt) this.lastStream -= rawDt - dt
    const regionStart = performance.now()
    this.updateRegionStream(dt)
    const regionMs = performance.now() - regionStart
    const userInput = this.input.update(Math.abs(this.player.speed) * 3.6)
    updateChatCooldown()
    if (this.bench) this.updateBenchmark(rawDt)
    let input: InputState = userInput
    const simTime = this.traffic.simTime(this.time)
    if (hud.notice && this.time > this.noticeUntil) hud.notice = ''
    if (hud.autopilotEnd && this.time > this.autopilotEndUntil) {
      hud.autopilotEnd = ''
      hud.autopilotEndSub = ''
    }
    if (hud.centerNotice && this.time > this.centerNoticeUntil) {
      hud.centerNotice = ''
      hud.centerNoticeSub = ''
      hud.centerNoticeSub2 = ''
    }
    this.updateFollowSpectate()
    // 他プレイヤー視点中は自分の車をその場に残す（運転入力は通さず、動いていたら止める）
    if (this.spectate && !this.autopilot?.active) {
      input = { ...userInput, throttle: 0, steer: 0, brake: Math.abs(this.player.speed) > 0.25 ? 0.8 : 0 }
    }
    // 自動運転中は、ブレーキを押すと解除してそのまま手動に戻る
    if (this.autopilot?.active) {
      if (userInput.brake > 0.05) {
        if (this.bench) this.cancelBenchmark()
        else if (this.follow) this.cancelAutopilot('ブレーキ操作のため、手動運転に戻ります', false, '追従を解除しました')
        else this.cancelAutopilot('ブレーキ操作のため、手動運転に戻ります（案内は続けます）', true)
      } else {
        // オプションは設定から毎フレーム写す（地図ポップアップ等で変えたらそのまま効く）。
        // ベンチマーク中は無視オプションなし固定（信号優先要求も出さない）
        this.autopilot.options = this.bench
          ? { ignoreSpeedLimit: false, ignoreSignals: false }
          : {
              ignoreSpeedLimit: settings.autopilotIgnoreSpeedLimit,
              ignoreSignals: settings.autopilotIgnoreSignals,
            }
        // 追従相手そのものを追い越したり、ベンチマークの条件が変わったりしないよう切る
        this.autopilot.allowOvertake = !this.bench && !this.follow
        const res = this.autopilot.update(
          dt,
          {
            x: this.player.position.x,
            y: this.player.position.y,
            z: this.player.position.z,
            heading: this.player.heading,
            speed: this.player.speed,
          },
          simTime,
          this.clock.hour,
          this.collectAutopilotObstacles(),
          WHEELBASE[this.bench ? 'sedan' : settings.carModel] ?? 2.7,
        )
        input = { ...res.input, horn: userInput.horn, flash: userInput.flash }
        if (res.status === 'driving') this.updateSignalPriority()
        else this.releaseSignalPriority()
        if (res.status === 'driving') {
          const dist =
            res.remaining < 1000 ? `${Math.round(res.remaining)}m` : `${(res.remaining / 1000).toFixed(1)}km`
          const flags = [
            settings.autopilotIgnoreSpeedLimit ? '速度制限無視' : '',
            settings.autopilotIgnoreSignals ? '信号無視' : '',
            this.sigReqEdge >= 0 ? '信号優先中' : '',
          ].filter(Boolean)
          const label = `自動運転中・目的地まで ${dist}（${[...flags, 'ブレーキで解除'].join('・')}）`
          if (hud.autopilot !== label) hud.autopilot = label
        } else if (res.status === 'reroute' && this.nav?.autopilot && !this.follow && !this.bench) {
          // 道を間違えた: 現在位置から経路を引き直して自動運転を続ける
          // （引き直せなければ rerouteNavigation が解除して止める）
          this.nav.replannedAt = this.time
          this.nav.offTime = 0
          this.rerouteNavigation(true)
        } else if (this.follow) {
          // 追従中は到着・失敗で終わりにせず、対象が動いたら updateFollowSpectate が引き直す。
          // リルート要求も追従側の引き直しに任せるため、ここでは解除だけする
          if (res.status === 'reroute') this.autopilot.cancel()
          this.autoBrakeHold = true
        } else {
          if (res.status === 'reroute') this.autopilot.cancel()
          hud.autopilot = ''
          // 到着したら案内も終了。経路から外れて解除されたら手動案内に切り替えて再検索に任せる
          if (res.status === 'arrived') this.clearNavigation()
          else if (this.nav?.autopilot) this.nav.autopilot = false
          this.showAutopilotEnd(
            res.status === 'arrived' ? '自動運転を終了しました' : '自動運転を解除しました',
            res.reason,
          )
          this.autoBrakeHold = true
        }
      }
    } else if (this.autoBrakeHold) {
      // 到着・解除のあと、止まるまでブレーキを保持する（坂道で転がらないように）
      if (Math.abs(this.player.speed) > 0.25 && userInput.throttle === 0) {
        input = { ...userInput, throttle: 0, brake: 0.8 }
      } else {
        this.autoBrakeHold = false
      }
    }

    // 空ぶかし（V キーを押している間。自動運転・他プレイヤー視点中は無効）:
    // ギアを N に入れたことにして、車にはアクセルを伝えない（ブレーキ・ハンドルはそのまま効く）
    // クラッチ・MTのNでも駆動を切る（空ぶかしと同じ扱い）
    const clutchCut = (userInput.clutch ?? 0) > 0.6 || (userInput.transmission === 'MT' && userInput.gear === 'N')
    const revving = (!!userInput.rev || clutchCut) && !this.autopilot?.active && !this.spectate
    if (revving) input = { ...input, rev: true, throttle: 0 }
    else if (input.rev) input = { ...input, rev: false }
    // 路面の濡れと風を物理へ（風は下で前フレームに求めた値。トンネルの中では乾き、風も止む）
    {
      const w = windVector(this.windDir)
      this.player.setRoadWeather(this.wetBlend, w.x * this.windGust, w.z * this.windGust, this.tunnelBlend)
    }
    // MTのRではアクセルで後退する（ブレーキペダルは止まるためだけに使う）
    if (!this.autopilot?.active && !this.spectate && userInput.transmission === 'MT' && userInput.gear === 'R' && !revving) {
      input = userInput.brake > 0.05
        ? { ...input, throttle: 0, brake: userInput.brake }
        : { ...input, throttle: 0, brake: userInput.throttle, reverseDrive: true }
    }
    // カメラ軸・左右/後方確認（右スティック等）
    if (!this.spectate) {
      const camX = userInput.cameraX ?? 0
      const camY = userInput.cameraY ?? 0
      const camSens = this.input.profile.tuning.gamepad.cameraSensitivity
      if (camX !== 0 || camY !== 0) {
        this.camYaw -= camX * dt * 2.4 * camSens
        this.camPitch = Math.min(0.9, Math.max(-0.25, this.camPitch + camY * dt * 1.6 * camSens))
        this.lastDragAt = this.time
      }
      if (userInput.lookBack) {
        this.camYaw = Math.PI
        this.lastDragAt = this.time
        this.lookBackWas = true
      } else if (this.lookBackWas) {
        this.camYaw = 0
        this.lookBackWas = false
      } else if (userInput.lookX) {
        this.camYaw = userInput.lookX * (Math.PI / 2)
        this.lastDragAt = this.time
      }
    }
    // 物理は細かい一定の刻みで進める（速度が上がっても安定するように）
    this.accum += dt
    while (this.accum >= PHYSICS_STEP) {
      this.player.update(PHYSICS_STEP, input, this.traffic.obstacles)
      this.accum -= PHYSICS_STEP
    }
    // 画面の更新は刻みと揃わないので、最後の刻みの途中の位置を描く（144Hz などでのがたつきを消す）
    this.player.interpolate(this.accum / PHYSICS_STEP)
    // MOB にぶつかった: 相手を押す（サーバーへ）・交通事故を数える
    this.handleImpacts()
    // 運転中は1分で1コイン溜まる。時速20kmを超えて走っている間だけカウントし、
    // 停車中・時速20km以下は数えない（蓄積は保持し、再び走り出したら続きから）。
    // 自動運転中（追従含む）は付与されない。ベンチマーク中（計測用の走行）と他プレイヤー視点中
    // （自分の車は止まったまま）は対象外。毎分のチャット通知は煩いので出さず、
    // コイン残高の表示だけが増える。dt は上限0.1秒に丸めてあるため、
    // タブを離れている間にまとめて溜まることもない
    if (!this.bench && !this.spectate && !this.autopilot?.active && !this.follow && Math.abs(this.player.speed) * 3.6 > DRIVING_COIN_MIN_SPEED_KMH) {
      this.drivingCoinSec += dt
      while (this.drivingCoinSec >= DRIVING_COIN_INTERVAL_SEC) {
        this.drivingCoinSec -= DRIVING_COIN_INTERVAL_SEC
        earnCoins(1)
        drivingCoinServer()
      }
    }
    // クラクション（自分の車は H キーを押している間。音は設定の重ね合わせ）。
    // 1回押すごとに1コイン引く（押しっぱなしでは1回分だけ。離して押し直すごとに1コイン。
    // コイン不足でもマイナスにしてよい高速料金と同じ扱い）。
    // 設定画面の試聴はここを通らないので無料
    const hornFreqs = settings.hornFreqs.slice(0, settings.hornCount)
    this.myHorn.setSound(hornFreqs, settings.hornType)
    if (input.horn && !this.hornWasPressed) {
      chargeCoins(HORN_FEE)
      chargeServer('horn', HORN_FEE)
      pushFeedNotice(`ホーン使用のため${HORN_FEE}コイン消費`)
    }
    this.hornWasPressed = input.horn
    if (input.horn !== this.myHorn.playing) {
      if (input.horn) this.myHorn.start()
      else this.myHorn.stop()
    }
    // パッシング（F キー／ゲームパッド X を押している間）
    this.player.setFlash(input.flash || this.highBeamOn)
    // ウィンカー・ハザード（自動運転中は自動運転の指示、ハザードは手動トグルが優先）
    const indicator = this.autopilot?.active ? input.indicator : (userInput.indicator !== 0 ? userInput.indicator : this.manualIndicator)
    this.player.setIndicator(this.hazardOn ? 2 : indicator, this.time)
    // バック中の警告音。このゲームには R ギアの状態がないので、実際に後退している間だけ鳴らす
    // （バックランプと同じ -0.3m/s で鳴らし始め、止まりかけの境目で鳴ったり止んだりしないよう -0.1m/s で止める）
    this.reverseBeeping = this.reverseBeeping ? this.player.speed < -0.1 : this.player.speed < -0.3
    this.myReverseBeeper.update(this.reverseBeeping, settings.reverseVolume)
    // エンジン（疑似ATの段と回転数）とエンジン音。車種が変わったらエンジンも替える
    if (this.engineModel !== settings.carModel) {
      this.engineModel = settings.carModel
      const spec = ENGINES[settings.carModel] ?? ENGINES.sedan
      this.engineSound.setSpec(spec)
    }
    // 段と回転数は物理と同じ変速機から読む（別々に計算すると、変速の瞬間や段がずれる）
    this.gearbox = this.player.powertrain.gearbox
    this.gaugeInput.load = this.gearbox.load
    this.gaugeInput.speedKmh = Math.abs(this.player.speed) * 3.6
    this.gauges.update(dt, this.gaugeInput)
    // ゲームパッド振動・FFB要求（FFBは出力先未対応のため計算のみ）
    {
      const gearLabel = this.gearbox.neutral ? 'N' : `${this.gearbox.gear}`
      const shifted = this.prevGearLabel !== '' && gearLabel !== this.prevGearLabel
      this.prevGearLabel = gearLabel
      const feel = this.player.feel
      feel.abs = this.player.absActive
      feel.tcs = this.player.tcsActive
      feel.brake = input.reverseDrive ? 0 : input.brake
      feel.rpmRatio = this.gearbox.spec.redline > 0 ? this.gearbox.rpm / this.gearbox.spec.redline : 0
      feel.shifted = shifted
      this.haptics.update(performance.now(), feel, this.input.profile.tuning.gamepad.vibration)
      this.ffb.update({
        speedKmh: Math.abs(this.player.speed) * 3.6,
        steer: userInput.steer,
        frontGrip: Math.max(0, 1 - Math.max(0, this.player.slip - 0.7)),
        kickback: 0,
        crash: Math.min(1, this.player.crashed * 2.5),
        steerVelocity: 0,
      }, this.input.profile.tuning.ffb)
    }
    // エンジン音の大きさ: 止まっているとき（アイドリング）は 70%、走っているとき・空ぶかし中は 200%
    // （時速0〜10kmでなめらかに切り替え。空ぶかしは N に入っている間 200%）
    {
      const kmh = Math.abs(this.player.speed) * 3.6
      const want = this.gearbox.neutral ? 2.0 : 0.7 + (2.0 - 0.7) * Math.min(1, kmh / 10)
      this.engineMix += (want - this.engineMix) * Math.min(1, dt * 3)
    }
    this.engineSound.update(this.gearbox.rpm, this.gearbox.load, this.gearbox.shiftDip, settings.engineVolume * this.engineMix)
    // 風: 1秒ごとの値をなめらかにつなぎ、向かい風・横風に分けて風の音へ。雨粒も風で流す（物理へは上の setRoadWeather で渡す）
    {
      const w = this.windTarget
      this.windGust += (w.gust - this.windGust) * Math.min(1, dt * 1.2)
      let dd = w.dir - this.windDir
      dd = ((dd + 540) % 360) - 180
      this.windDir = (((this.windDir + dd * Math.min(1, dt * 0.8)) % 360) + 360) % 360
      const wv = windVector(this.windDir)
      const wx = wv.x * this.windGust
      const wz = wv.z * this.windGust
      const fx = Math.cos(this.player.heading)
      const fz = -Math.sin(this.player.heading)
      const head = -(wx * fx + wz * fz)
      const cross = wx * -fz + wz * fx
      this.windSound.update(this.player.speed * 3.6, this.windGust, head, cross, settings.carModel, settings.windVolume, dt)
      this.weatherFx.setWind(wx, wz)
      // 雨の音（雨の降り方・路面の濡れは前のフレームの値。トンネルの中ではほぼ聞こえない）
      this.rainSound.update(this.rainBlend, this.wetBlend, this.player.speed * 3.6, this.windGust, this.tunnelBlend, settings.carModel, settings.rainVolume)
    }

    const p = this.player.position
    // 現在地・オドメーター・燃料をサーバーへ保存（10秒ごと。再読み込みでここから再開できる）
    if (this.time - this.lastPosSave > 10) {
      this.lastPosSave = this.time
      this.savePosition()
    }
    // 周りの読み込み（0.5秒ごとに待ち行列へ入れ、1フレーム数msの予算で
    // 少しずつ消化する。17系統を同じフレームで一斉に更新すると、各系統の
    // 上限の合計でそのフレームだけ数十msかかる周期的なカクつきになるため。
    // 前方優先表示で視点を大きく回したら、消化中の分も新しい向きで作り、
    // 終わったらもう1周して振り向いた先が欠けて見えないようにする）
    const frontNow = this.quality.frontOnly ? this.cameraForward() : null
    const frontYaw = frontNow ? Math.atan2(frontNow.x, frontNow.z) : 0
    const yawTurned = frontNow !== null &&
      Math.abs(Math.atan2(Math.sin(frontYaw - this.lastFrontYaw), Math.cos(frontYaw - this.lastFrontYaw))) > 0.3
    let minimumTasks = 1
    if (this.time - this.lastStream > 0.5 || yawTurned) {
      this.lastStream = this.time
      this.lastFrontYaw = frontYaw
      // 他プレイヤー視点中は、見ている先の周りを読み込む
      const sp = this.spectate ? this.remotes.get(this.spectate.id) : null
      const cx = sp ? sp.x : p.x
      const cz = sp ? sp.z : p.z
      // 初回・大移動では道路、建物、衝突、地形まで先に揃える。
      const initial = Number.isNaN(this.streamCx)
      const teleported = initial || Math.hypot(cx - this.streamCx, cz - this.streamCz) > 300
      this.streamCx = cx
      this.streamCz = cz
      this.streamFront = frontNow
        ? (this.streamFrontObj.x = frontNow.x, this.streamFrontObj.z = frontNow.z, this.streamFrontObj)
        : null
      this.streamLitHour = Number.isNaN(this.displayHour) ? 12 : this.displayHour
      if (teleported) {
        this.streamQueue.length = 0
        this.streamRequeue = false
        minimumTasks = 4
      }
      if (this.streamQueue.length === 0) this.enqueueStreamTasks()
      else if (yawTurned) this.streamRequeue = true
    }
    const streamBudget = this.finalLoading
      ? finalStreamBudgetMs(this.frameBudget(5, 3, 1.5), rawDt * 1000, this.prevFrameMs)
      : this.frameBudget(5, 3, 1.5)
    this.prevFrameMs = rawDt * 1000
    this.frameParts.region = regionMs
    this.frameParts.stream = regionMs + this.runStreamTasks(streamBudget - regionMs - off.ms, minimumTasks)
    // 路面の生成と形状の転送。ほかの読み込みとフレーム外の処理が使った残りで進める
    const target = this.pendingJump?.target
    const share = uploadFrameBudget({
      baseMs: streamBudget, usedMs: this.frameParts.stream, offFrameMs: off.ms, frameMs: rawDt * 1000,
      oldestWaitMs: this.uploadQueue.oldestWaitMs(), loading: this.finalLoading !== null,
      urgent: !!this.roadSlicer && (this.roadSlicer.missingAt(p.x, p.z) || (!!target && this.roadSlicer.missingAt(target.x, target.z, 300))),
      stale: !!this.roadSlicer?.busyAt(p.x, p.z),
    })
    this.uploadMs = this.uploadQueue.drain(share.ms, share.bytes).elapsedMs
    this.frameParts.stream += this.uploadMs
    const trafficStart = performance.now()
    this.traffic.update(this.time, p.x, p.y, p.z, Math.min(this.quality.viewDistance, this.quality.mobRadius * memoryRadiusScale(this.memoryStage)), this.quality.frontOnly ? this.cameraForward() : null)
    this.frameParts.traffic = performance.now() - trafficStart
    this.remotes.update(dt, this.time)
    // 料金所のETCバー開閉（自車・他プレイヤー・近くのMOBが近づくと開く。
    // 判定は到着までの時間基準なので時速200kmでも間に合う。TollBooths.ts 参照）
    if (this.tollBooths) {
      const sp = this.spectate ? this.remotes.get(this.spectate.id) : null
      // 毎フレーム数百個のオブジェクトを作り捨てないよう、入れ物を使い回す
      const list = this.tollVehicles
      const pool = this.tollVehiclePool
      list.length = 0
      const put = (x: number, y: number, z: number, vx: number, vz: number, halfLen: number) => {
        let o = pool[list.length]
        if (!o) pool.push((o = { x: 0, y: 0, z: 0, vx: 0, vz: 0, halfLen: 0 }))
        o.x = x; o.y = y; o.z = z; o.vx = vx; o.vz = vz; o.halfLen = halfLen
        list.push(o)
      }
      put(p.x, p.y, p.z, this.player.forwardX * this.player.speed, this.player.forwardZ * this.player.speed, 2.2)
      for (const r of this.remotes.list()) put(r.x, r.y, r.z, Math.cos(r.heading) * r.v, -Math.sin(r.heading) * r.v, 2.2)
      for (const o of this.traffic.obstacles) put(o.x, o.y, o.z, o.dx * o.v, o.dz * o.v, o.len / 2)
      this.tollBooths.update(dt, sp ? sp.x : p.x, sp ? sp.z : p.z, list)
    }
    this.buildings.tick(this.time)

    // 位置をサーバー（または Worker）に送る（10回/秒）
    if (this.time - this.lastSend > 0.1 && this.conn) {
      this.lastSend = this.time
      const st: PlayerState = {
        x: p.x, y: p.y, z: p.z, h: this.player.heading, v: this.player.speed,
        lights: this.player.lightsOn, brake: this.player.braking,
        auto: this.autopilot?.active === true,
      }
      if (input.horn) st.horn = true
      if (input.flash) st.flash = true
      if (this.hazardOn) st.hazard = true
      else if (indicator !== 0) st.indicator = indicator
      st.hornFreqs = hornFreqs
      st.hornType = settings.hornType
      const lane = this.laneState()
      if (lane) {
        st.e = lane.edge.id
        st.s = lane.s
        st.l = lane.l
      }
      this.conn.sendState(st)
    }

    // 天候（サーバーが決めた天気。変わっても数秒かけて移る。路面は雨が止んでもしばらく濡れている）
    if (this.capture) {
      // 撮影中はブレンドを毎フレーム固定する（1回入れるだけでは
      // after-rain の濡れが乾く方向へ戻り、雲量も目標へ寄ってしまう）
      const blends = weatherBlends(this.capture)
      this.serverWeather = blends.gameWeather
      this.cloudBlend = blends.cloudBlend
      this.rainBlend = blends.rainBlend
      this.wetBlend = blends.wetBlend
      this.weatherFx.setCount(this.rainBlend > 0 ? this.quality.rainParticles : 0)
    } else {
      const weather = this.effectiveWeather()
      const cloudTarget = weather === 'clear' ? 0 : weather === 'cloudy' ? 0.72 : 1
      const rainTarget = weather === 'rain' ? 1 : 0
      const blendK = 1 - Math.exp(-dt * 0.45)
      this.cloudBlend += (cloudTarget - this.cloudBlend) * blendK
      this.rainBlend += (rainTarget - this.rainBlend) * blendK
      const wetTarget = Math.max(this.rainBlend, weather === 'rain' ? 1 : 0)
      this.wetBlend += (wetTarget - this.wetBlend) * (1 - Math.exp(-dt * (wetTarget > this.wetBlend ? 0.5 : 0.06)))
      if (weather === 'rain') this.weatherFx.setCount(this.quality.rainParticles)
      else if (this.rainBlend < 0.02) this.weatherFx.setCount(0)
    }

    // トンネルの明暗順応（今いる道路がトンネルかどうか。出入口の天井のない掘割は外とみなす）
    const on = this.player.hit
    const inTunnel = on?.edge.tunnel === true && !this.roads?.layout.underpass.openAt(on.edge, on.s)
    this.tunnelBlend += ((inTunnel ? 1 : 0) - this.tunnelBlend) * (1 - Math.exp(-dt * (inTunnel ? 1.6 : 0.9)))

    // 時刻と明るさ（サーバーの時計は裏で進め続け、「昼にする」設定のときだけ見た目の時刻を12時に寄せる。
    // HUD の時計と時間帯の規制はサーバーの時刻のまま。表示時刻の補間は GameClock 内で、
    // 同期補正・再接続・タブ復帰でも跳ばない。タブ復帰の経過を捨てないよう rawDt を渡す）
    if (this.capture) this.clock.setHour(this.capture.hour, 0, true)
    this.clock.setDisplayOverride(!this.bench && !this.capture && settings.alwaysDay ? 12 : null)
    this.clock.update(rawDt)
    this.displayHour = this.clock.displayHour
    const sky = computeSky(this.displayHour, this.sky, this.cloudBlend, this.rainBlend)
    this.roads.setNight(sky.night, this.tunnelBlend)
    this.medianWarnings?.setNight(Math.max(sky.night, this.tunnelBlend))
    setPlateNight(sky.night)
    this.traffic.setNight(sky.night)
    this.traffic.setWet(this.wetBlend)
    // hero-surface（G14）の濡れ。粗さを下げて色を沈める（無効時は無害）
    this.roads.setHeroWet(this.wetBlend)
    // トンネル内では昼でもヘッドライトが点く
    this.player.setNight(Math.max(sky.night, this.tunnelBlend * 0.9))
    this.remotes.setNight(sky.night)
    this.guideSigns?.setNight(sky.night)
    this.signals?.setNight(sky.night)
    this.regSigns?.setNight(sky.night)
    this.countrySigns?.setNight(sky.night)
    applySkyToBuildings(this.buildings.material, sky)
    this.shops?.setNight(sky.night)
    this.landmarks?.setSky(sky)
    this.rooftopBillboards?.setNight(sky.night)
    if (this.cloudBlend > 0.03) {
      // 曇り・雨の昼はビルの窓明かりが増える
      const u = this.buildings.material.uniforms
      u.litRatio.value += 0.16 * this.cloudBlend * sky.day
      u.windowGlow.value += 0.35 * this.cloudBlend * sky.day
    }
    // 濡れた路面: 粗さを下げて街灯・テールランプ・空を映す。色も少し沈む。
    // 下げすぎるとヘッドライトの鏡面反射が白く伸びて眩しいため glare.ts で抑える
    if (this.roadMats.length > 0) {
      const wet = wetRoadParams(this.wetBlend, this.quality.lite)
      for (const m of this.roadMats) {
        m.roughness = wet.roughness
        m.envMapIntensity = wet.envMapIntensity
        m.color.setRGB(wet.shade, wet.shade, wet.shade * 1.02)
      }
    }
    // ヘッドライト: 雨・トンネルでは少し強く。補助灯は主灯に追従
    if (this.headSpot && this.headFill) {
      this.headSpot.intensity *= headlightBoost(this.rainBlend, this.tunnelBlend)
      this.headFill.position.copy(this.headSpot.position)
      this.headFill.color.copy(this.headSpot.color)
      this.headFill.intensity = this.headSpot.intensity * HEADLIGHT_FILL_RATIO
    }
    // 露出: 夜と雨天は少し上げ、トンネル内は目が慣れるように上げる。
    // 出口では一瞬まぶしくなってから戻る（tunnelBlend の戻りの遅さで表現）
    const exposureTarget =
      (1 + 0.1 * sky.night + 0.07 * this.rainBlend * sky.day + 0.05 * sky.sunset) *
      (1 + 0.38 * this.tunnelBlend * sky.day + 0.12 * this.tunnelBlend * sky.night)
    this.exposure += (exposureTarget - this.exposure) * (1 - Math.exp(-dt * 1.8))
    this.renderer.toneMappingExposure = this.exposure
    if (this.bloom) {
      // 昼は白線などが光ってしまうので、にじむのは本当に明るいものだけにする。
      // 夜・雨でも店のファサードが白飛びしない範囲に抑える（glare.ts）
      const bloom = bloomParams(sky.day, this.rainBlend, this.tunnelBlend, sky.sunset)
      this.bloom.threshold = bloom.threshold
      this.bloom.strength = bloom.strength
      this.bloom.radius = bloom.radius
    }

    this.updateCamera(dt)
    // 雨粒はカメラの周りに降らせる
    this.weatherFx.update(dt, this.camera.position, this.rainBlend, sky.night)
    this.pedestrians?.update(dt, this.player.position)
    if (this.grade) {
      const u = this.grade.uniforms
      u.time.value = this.time
      u.night.value = sky.night
      u.sunset.value = sky.sunset
      // 曇天では夕焼けの暖色寄せ・ブルーアワーを弱める（G1）
      u.cloud.value = this.cloudBlend
      // 夏の正午グレード（K4）: 太陽高度が高い昼だけ効く
      u.daylight.value = daylightFactorForSunElevation(sky.sunElevationDeg)
      u.vignette.value = 0.4 + 0.14 * sky.night + 0.12 * this.tunnelBlend
      u.speedBlur.value = Math.min(1, Math.max(0, (Math.abs(this.player.speed) - 22) / 45))
      // 太陽の画面位置（レンズフレア用。画面外・背後・曇り・トンネルでは消える）
      this.sunScreen.copy(sky.sunDir).multiplyScalar(1000).add(this.camera.position).project(this.camera)
      const facing = sky.sunDir.dot(this.camera.getWorldDirection(this.camDir))
      u.sunPos.value.set(this.sunScreen.x * 0.5 + 0.5, this.sunScreen.y * 0.5 + 0.5)
      u.flare.value =
        Math.max(0, facing) *
        (sky.day * 0.8 + sky.sunset) *
        (1 - this.cloudBlend) *
        (1 - this.tunnelBlend) *
        (this.sunScreen.z < 1 ? 1 : 0)
    }
    this.env.update(this.camera, this.time, this.quality.viewDistance, sky, this.player.position)
    // 公園灯の点灯・地面の濡れ・立体草の風（PointLight は使わない）
    this.parks?.tick(this.time, sky.cityLights, this.wetBlend, 1 + this.rainBlend * 0.8)
    // 影マップは太陽・月の角度変化と移動量で更新要否を決める
    // （画質設定の間隔は最小間隔。静止時は描き直さず、高速走行では追いつく）
    if (
      this.quality.shadows &&
      this.env.consumeShadowUpdate(this.frameNo, this.quality.shadowUpdateInterval)
    ) {
      this.renderer.shadowMap.needsUpdate = true
    }
    this.signals?.update(simTime, this.camera.position, this.signalControl)
    this.medianWarnings?.update(simTime, this.camera.position)
    // エスコートライトの位相は simTime（再接続で跳ぶ）でなく単調な this.time を使う。
    // 光は誘導速度で道路上を一定速度で流れ、車速との相対で見え方が変わる
    this.escortLights?.update(this.time, this.camera.position, {
      night: sky.night, tunnel: this.tunnelBlend, wet: this.wetBlend,
    })
    if (!this.bench) {
      this.checkSignals(simTime, dt)
      this.checkBlocking(simTime)
    }
    // 地域再読み込み後の経路復元（分割実行。依頼生成と同じく固まらない予算で）
    if (this.pendingRestoreGen) {
      if (this.bench) {
        this.pendingRestoreGen = null
      } else {
        const r = this.advanceGen(this.pendingRestoreGen, 4)
        if (r.done) this.pendingRestoreGen = null
      }
    }
    this.updateDelivery(dt)
    if (serverEvent.current) {
      serverEvent.remainSec = Math.max(0, serverEvent.remainSec - dt)
      serverEvent.distM = Math.hypot(serverEvent.current.x - p.x, serverEvent.current.z - p.z)
      this.eventBeacon.showEvent(
        serverEvent.current.x,
        serverEvent.current.y,
        serverEvent.current.z,
        serverEvent.achieved ? 'achieved' : serverEvent.jumped ? 'jumped' : 'active',
      )
      this.eventBeacon.update(this.time)
    } else {
      this.eventBeacon.hide()
    }
    this.updateNavigation(dt)
    // 配達／タクシーの集荷・配送先ビーコン（地図ピンの色に合わせ、向かっている方を目立たせる。
    // 提示中は両方とも控えめに出して、受注判断の目安にする）
    {
      const job = delivery.active ?? delivery.offer
      if (job) {
        const phase = delivery.active ? delivery.active.phase : null
        const pickupColor = job.kind === 'taxi' ? 0xb8860b : 0xe07b1f
        this.pickupBeacon.show(job.pickup.x, job.pickup.y, job.pickup.z, pickupColor, phase === 'pickup' ? 1 : phase === 'dropoff' ? 0.22 : 0.4)
        this.dropoffBeacon.show(job.dropoff.x, job.dropoff.y, job.dropoff.z, 0x1f9d55, phase === 'dropoff' ? 1 : phase === 'pickup' ? 0.22 : 0.4)
        this.pickupBeacon.update(this.time)
        this.dropoffBeacon.update(this.time)
      } else {
        this.pickupBeacon.hide()
        this.dropoffBeacon.hide()
      }
    }
    this.updateHighway()
    this.junctions.update(this.camera)

    // ミニマップ（1秒に15回）
    if (ui.minimap && this.time - this.lastMinimap > 1 / 15) {
      this.lastMinimap = this.time
      this.minimap.draw(
        ui.minimap,
        {
          x: p.x,
          z: p.z,
          fx: this.player.forwardX,
          fz: this.player.forwardZ,
          speed: this.player.speed,
          range: settings.minimapRange,
        },
        this.traffic.positions,
        this.traffic.visibleCount,
        this.remotes.positions,
        this.congestion,
        delivery.active
          ? { pickup: delivery.active.pickup, dropoff: delivery.active.dropoff, phase: delivery.active.phase, kind: delivery.active.kind }
          : delivery.offer
            ? { pickup: delivery.offer.pickup, dropoff: delivery.offer.dropoff, phase: 'pickup' as const, kind: delivery.offer.kind }
            : null,
        serverEvent.current
          ? { x: serverEvent.current.x, z: serverEvent.current.z, radius: serverEvent.current.radius }
          : null,
        this.nav ? this.nav.tracker.remainingXz() : null,
      )
    }

    // 車のボディに映る景色（自分の車の少し上から、2フレームに1方向ずつ撮る）。
    // 近くの建物・道路・空だけを写す（看板・遠くの道路まで写すと、シーンをもう一度丸ごと描くことになり重い）。
    // MOB は画質「最高」だけ写す。影マップ更新（間隔の倍数フレーム）と
    // 同じフレームに重ならないよう、位相をずらして撮る
    const reflectStart = performance.now()
    // 変換が確定したので、行列更新はここで1回だけ。以後の反射・影・
    // 本描画は同じ matrixWorld を使い回す（rendering/frameRender.ts）
    prepareSceneForRender(this.scene)
    // 描画命令数の集計は反射も含めた1フレーム分にする（従来は本描画だけ）
    this.renderer.info.reset()
    // GPU 実時間は反射区間＋本描画区間の合計で測る（gpuTimer.ts）
    this.gpuTimer?.beginFrame()
    const reflectInterval = Math.max(1, this.quality.reflectionInterval)
    if (this.reflection && this.frameNo % reflectInterval === reflectInterval - 1) {
      this.reflectPos.set(p.x, p.y + 1.2, p.z)
      this.roads.setReflectionView(true, p.x, p.z)
      // 小物・店先・看板・駐車場・料金所・雨粒なども写さない（以前は写していて、映り込み1方向ごとに
      // シーンをほぼ丸ごと描き直すことになり、その回のフレームだけ大きく重くなっていた。
      // 映り込みの画像は64〜256pxと小さく、これらは数ピクセル以下で見分けられない）
      const hide = this.reflectHide
      hide.length = 0
      hide.push(
        this.player.object,
        this.junctions.root,
        this.guideSigns?.root ?? null,
        this.regSigns?.root ?? null,
        this.countrySigns?.root ?? null,
        this.signals?.root ?? null,
        this.medianWarnings?.root ?? null,
        this.escortLights?.root ?? null,
        this.railway.root,
        this.props?.group ?? null,
        this.tollBooths?.group ?? null,
        this.shops?.group ?? null,
        this.parking?.group ?? null,
        this.facilities?.group ?? null,
        this.autoFacilities?.group ?? null,
        this.poiProps?.group ?? null,
        this.busStops?.group ?? null,
        this.buildingSigns?.group ?? null,
        this.rooftopBillboards?.group ?? null,
        this.weatherFx.root,
        this.remotes.root,
        ...(this.quality.reflectTraffic ? [] : [this.traffic.root]),
      )
      const hideFiltered = this.reflectHideFiltered
      hideFiltered.length = 0
      for (const o of hide) if (o !== null) hideFiltered.push(o)
      this.gpuTimer?.begin()
      try {
        this.reflection.update(this.renderer, this.scene, this.reflectPos, hideFiltered)
      } finally {
        this.gpuTimer?.end()
        this.roads.setReflectionView(false)
      }
      setBodyEnvMap(this.reflection.texture)
    }

    // 雨で濡れた路面への映り込み（高・最高のみ。G3: 車に加えて空・近くの
    // 建物の塊・大型施設・ランドマーク・街路樹も映す。撮る間隔・近距離
    // ゲート・追加描画命令の上限は wetRoadReflectionPolicy.ts が決め、
    // 高は3フレームに1回・最高は2フレームに1回が最小間隔になる）。
    // 濃さは路面の濡れ具合に連動するので、雨が止んで乾くにつれて消える
    if (this.wetReflection) {
      if (this.wetBlend > 0.01) {
        const sources = this.wetSources
        sources.length = 0
        const pushSource = (
          object: THREE.Object3D,
          kind: WetReflectionSource['kind'],
          filterByTag = false,
        ) => {
          let src = this.wetSourcePool[sources.length]
          if (!src) this.wetSourcePool.push((src = { object, kind }))
          src.object = object
          src.kind = kind
          src.filterByTag = filterByTag
          sources.push(src)
        }
        pushSource(this.env.sky, 'sky')
        pushSource(this.buildings.root, 'building')
        if (this.largeFacilities) pushSource(this.largeFacilities.group, 'building')
        if (this.landmarks) pushSource(this.landmarks.group, 'building')
        // 小物と街路樹が混ざるため、樹木・生垣の印が付いた物だけを映す
        if (this.props) pushSource(this.props.group, 'tree', true)
        pushSource(this.player.object, 'car')
        pushSource(this.traffic.root, 'car')
        pushSource(this.remotes.root, 'car')
        this.gpuTimer?.begin()
        try {
          this.wetReflection.update(
            this.renderer,
            this.scene,
            this.camera,
            p,
            [this.player.object, this.traffic.root, this.remotes.root],
            this.wetBlend,
            sky.night,
            this.time,
            { sources, frameNo: this.frameNo, forceCapture: this.wetForceCapture },
          )
        } finally {
          this.gpuTimer?.end()
          this.wetForceCapture = false
        }
      } else {
        this.wetReflection.setStrength(this.wetBlend, sky.night, this.time, p)
      }
    }

    // 水面への平面反射（対岸のビル・橋・車が映る）。水域の近くでだけ撮り、
    // 濃さは近づく・離れるでなめらかに変える。車体反射・濡れ路面反射と
    // 同じフレームに重ならないよう位相をずらす
    if (this.waterReflection) {
      const params = waterTierParams(clampWaterTier(this.quality.waterQuality))
      const nearWater = this.env.waterNear(p.x, p.z, 380)
      const target = nearWater ? 0.92 : 0
      this.waterPlanarStrength += (target - this.waterPlanarStrength) * 0.08
      if (nearWater && this.frameNo % params.planarInterval === 0) {
        this.roads.setReflectionView(true, p.x, p.z)
        const keep: THREE.Object3D[] = [
          this.env.sky,
          this.buildings.root,
          this.roads.root,
          this.player.object,
          this.traffic.root,
          this.remotes.root,
        ]
        if (this.landmarks) keep.push(this.landmarks.group)
        if (this.largeFacilities) keep.push(this.largeFacilities.group)
        if (this.terrain) keep.push(this.terrain.root)
        // 鉄道橋・信号・案内標識も水面に映る（万世橋周辺の鉄道橋など）
        keep.push(this.railway.root)
        if (this.signals) keep.push(this.signals.root)
        if (this.medianWarnings) keep.push(this.medianWarnings.root)
        if (this.guideSigns) keep.push(this.guideSigns.root)
        this.gpuTimer?.begin()
        try {
          this.waterReflection.update(this.renderer, this.scene, this.camera, keep)
        } finally {
          this.gpuTimer?.end()
          this.roads.setReflectionView(false)
        }
      }
      this.env.setWaterPlanar(
        this.waterReflection.texture,
        this.waterReflection.textureMatrix,
        this.waterPlanarStrength,
      )
    }

    this.frameParts.reflect = performance.now() - reflectStart
    updateListener(this.camera)
    this.updateOtherEngineSounds(dt)
    const renderStart = performance.now()
    this.gpuTimer?.begin()
    try {
      if (this.composer) this.composer.render(dt)
      else this.renderer.render(this.scene, this.camera)
    } finally {
      this.gpuTimer?.end()
      this.gpuTimer?.endFrame()
    }
    this.renderedFrames++
    const nowMs = performance.now()
    const k = 0.05
    this.perf.cpu += (renderStart - frameStart - this.perf.cpu) * k
    this.perf.render += (nowMs - renderStart - this.perf.render) * k
    this.perf.frame += (rawDt * 1000 - this.perf.frame) * k
    this.frameStats.push(nowMs, rawDt * 1000)
    if (!document.hidden) {
      this.peakFrameMs = Math.max(this.peakFrameMs, rawDt * 1000)
      if (rawDt >= 0.25) this.stalls++
    }
    this.updateFinalLoading(nowMs, rawDt * 1000)
    // このフレームの内訳を保存し、次フレーム冒頭で実間隔と対応付ける
    this.prevFrameParts.stream = this.frameParts.stream
    this.prevFrameParts.region = this.frameParts.region
    this.prevFrameParts.traffic = this.frameParts.traffic
    this.prevFrameParts.reflect = this.frameParts.reflect
    this.prevFrameParts.render = nowMs - renderStart
    this.prevFrameParts.otherCpu = Math.max(
      0,
      renderStart - frameStart - this.frameParts.stream - this.frameParts.traffic - this.frameParts.reflect,
    )
    this.hasPrevFrameParts = true

    this.updateHud()
  }

  /**
   * ほかの車（MOB・他プレイヤー）のエンジン音を更新する。
   * 聞く位置はカメラ（updateListener と同じ）で、距離・左右のパン・ドップラーは
   * audio.ts の OtherEngineSounds が付ける。候補は MOB（500m以内、自転車除く）と
   * 他プレイヤー全員（距離の絞り込みは音側で行う）
   */
  private updateOtherEngineSounds(dt: number): void {
    const list = this.otherEngineSources
    const pool = this.otherEngineSourcePool
    list.length = 0
    const put = (
      key: string,
      model: string,
      x: number,
      y: number,
      z: number,
      vx: number,
      vz: number,
      braking: boolean,
    ) => {
      let o = pool[list.length]
      if (!o) pool.push((o = { key: '', model: 'sedan', x: 0, y: 0, z: 0, vx: 0, vz: 0, braking: false }))
      o.key = key
      o.model = model
      o.x = x
      o.y = y
      o.z = z
      o.vx = vx
      o.vz = vz
      o.braking = braking
      list.push(o)
    }
    for (const av of this.traffic.audioVehicles) {
      put(`mob:${av.id}`, av.model, av.x, av.y, av.z, av.dx * av.v, av.dz * av.v, av.braking)
    }
    for (const r of this.remotes.list()) {
      put(
        `player:${r.id}`,
        r.model,
        r.x,
        r.y,
        r.z,
        Math.cos(r.heading) * r.v,
        -Math.sin(r.heading) * r.v,
        false,
      )
    }
    const front = this.cameraForward()
    const sp = this.spectate ? this.remotes.get(this.spectate.id) : null
    const listenerVx = sp
      ? Math.cos(sp.heading) * sp.v
      : this.player.forwardX * this.player.speed
    const listenerVz = sp
      ? -Math.sin(sp.heading) * sp.v
      : this.player.forwardZ * this.player.speed
    this.otherEngineSounds.update(
      dt,
      {
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z,
        fx: front.x,
        fz: front.z,
        vx: listenerVx,
        vz: listenerVz,
      },
      list,
      settings.otherEngineVolume,
    )
  }

  /** カメラの前方（水平成分）。低画質の前方優先表示に使う */
  private camForwardScratch = { x: 0, z: 1 }
  /** 戻り値は使い回し。保持する側は値をコピーすること（streamFront参照） */
  private cameraForward(): { x: number; z: number } {
    const d = this.camera.getWorldDirection(this.camDir)
    const len = Math.hypot(d.x, d.z) || 1
    this.camForwardScratch.x = d.x / len
    this.camForwardScratch.z = d.z / len
    return this.camForwardScratch
  }

  private updateCamera(dt: number): void {
    // 他プレイヤー視点: 対象の車の後方から見る（ドラッグで回せるのは通常視点と同じ）
    const sp = this.spectate ? this.remotes.get(this.spectate.id) : null
    const p = sp ? { x: sp.x, y: sp.y, z: sp.z } : this.player.position
    const fx = sp ? Math.cos(sp.heading) : this.player.forwardX
    const fz = sp ? -Math.sin(sp.heading) : this.player.forwardZ
    const speed = sp ? Math.abs(sp.v) : Math.abs(this.player.speed)
    const mode = hud.camera
    // ドラッグをやめて 1.5秒たったら、視点を少しずつ後ろに戻す
    const dragging = this.dragId !== -1
    if (!dragging && this.time - this.lastDragAt > 1.5) {
      const k = Math.exp(-dt * 2.5)
      this.camYaw = Math.atan2(Math.sin(this.camYaw), Math.cos(this.camYaw)) * k
      this.camPitch *= k
    }
    const cy = Math.cos(this.camYaw), sy = Math.sin(this.camYaw)
    // 回した後の「前」方向
    const lx = fx * cy - fz * sy
    const lz = fx * sy + fz * cy
    if (mode === 'hood' && !sp) {
      this.camera.position.set(p.x + fx * 1.7, p.y + 1.15, p.z + fz * 1.7)
      this.camLook.set(this.camera.position.x + lx * 30, p.y + 1.0 - this.camPitch * 25, this.camera.position.z + lz * 30)
      this.camPos.copy(this.camera.position)
    } else {
      const dist = mode === 'far' ? 11 : 6.2
      const height = (mode === 'far' ? 4 : 2.1) + this.camPitch * dist
      const want = this.camWant.set(p.x - lx * dist, p.y + height, p.z - lz * dist)
      // 対象がジャンプ等で遠くへ移ったら、視点も一気に移す
      if (sp && this.camPos.distanceTo(want) > 120) this.camPos.copy(want)
      // 少し遅れて追いかける（ドラッグ中はすぐに）
      this.camPos.lerp(want, dragging ? 1 : 1 - Math.exp(-dt * 6))
      // トンネルの天井・高架の床をすり抜けないよう、車より極端に高く／低くしない
      // 横から見るときは、高架の壁（約1m）に隠れないように少し高くする
      const minY = p.y + 0.8 + 1.2 * Math.abs(Math.sin(this.camYaw))
      this.camPos.y = Math.min(Math.max(this.camPos.y, minY), p.y + Math.max(height, minY - p.y) + 1)
      this.camera.position.copy(this.camPos)
      this.camLook.set(p.x + lx * 4, p.y + 1.1, p.z + lz * 4)
    }
    // ぶつかったときの揺れ
    if (this.player.crashed > 0) {
      const a = this.player.crashed * 0.25
      this.camera.position.x += (Math.random() - 0.5) * a
      this.camera.position.y += (Math.random() - 0.5) * a
    }
    this.camera.lookAt(this.camLook)
    // スピード感（速いほど視野を広く）
    const fov = 62 + Math.min(18, speed * 0.22)
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * Math.min(1, dt * 3)
      this.camera.updateProjectionMatrix()
    }
    if (this.capture) {
      // 固定点撮影: カメラを車から切り離して条件どおりに固定する
      // （ドラッグ復帰・衝突揺れ・速度連動FOVはここで上書きされる）。
      // 高さは車アンカー路面（車を置いたエッジの高さ）からの cameraHeightM
      const cap = this.capture
      const xz = captureCameraXz(cap)
      const dir = captureLookDirection(cap)
      this.camera.position.set(xz.x, this.player.position.y + cap.cameraHeightM, xz.z)
      this.camPos.copy(this.camera.position)
      this.camLook.set(
        xz.x + dir.x * 100,
        this.camera.position.y + dir.y * 100,
        xz.z + dir.z * 100,
      )
      this.camera.lookAt(this.camLook)
      if (this.camera.fov !== cap.fovDeg) {
        this.camera.fov = cap.fovDeg
        this.camera.updateProjectionMatrix()
      }
    }
  }

  /** 自動運転に渡す障害物（MOB＋他プレイヤー）。配列は使い回す */
  private collectAutopilotObstacles(): AutoObstacle[] {
    const out = this.autoObstacles
    out.length = 0
    for (const o of this.traffic.obstacles) out.push(o)
    for (const o of this.remotes.obstacles()) out.push(o)
    return out
  }

  private updateHud(): void {
    this.stats.frames++
    const now = this.time
    if (now - this.stats.last < 0.25) return
    const elapsed = now - this.stats.last
    hud.fps = Math.round(this.stats.frames / elapsed)
    this.stats.frames = 0
    this.stats.last = now
    const info = this.renderer.info.render
    hud.drawCalls = info.calls
    hud.triangles = info.triangles
    hud.frameMs = this.perf.frame
    // 1% Low は性能表示がONのときだけ算出する（記録自体は常時。frameStats.ts）
    if (settings.showStats) hud.fpsLow1 = this.frameStats.low1Fps(performance.now())
    // WebSocket 通信量は1秒ごとに更新する。性能表示を後からONにしても
    // 直近1秒の値が出るよう、表示OFFでもサンプルだけは進める
    const netStats = this.conn?.sampleNetStats(performance.now())
    if (netStats) {
      hud.netUpBytesPerSec = netStats.upBytesPerSec
      hud.netDownBytesPerSec = netStats.downBytesPerSec
    } else if (!this.conn || this.conn.mode === 'offline') {
      hud.netUpBytesPerSec = 0
      hud.netDownBytesPerSec = 0
    }
    hud.cpuMs = this.perf.cpu
    hud.renderMs = this.perf.render
    hud.gpuMs = this.gpuTimer?.emaMs ?? 0
    // hud.pixelRatio は実際に描画先が変わった resize() で更新済み。
    hud.mobVisible = this.traffic.visibleCount
    hud.buildings = this.buildings.buildingCount
    hud.lod2 = this.buildings.lod2Count
    if (settings.showStats) {
      // ヒープとGPU保持数は軽いので性能表示の更新（4回/秒）に合わせる。
      // 系統別タイル数等の集計はメモリ予算チェック（7.5秒ごと）側
      const sample = this.memorySample()
      hud.heapMb = sample.heapUsedBytes === null ? -1 : sample.heapUsedBytes / (1024 * 1024)
      hud.heapLimitMb = sample.heapLimitBytes === null ? -1 : sample.heapLimitBytes / (1024 * 1024)
      hud.geometries = sample.geometries
      hud.textures = sample.textures
      hud.deviceMemoryGb = deviceMemoryGb() ?? -1
      const w = this.container.clientWidth || 1
      const h = this.container.clientHeight || 1
      const bd = resolutionBreakdown({
        qualityPixelRatio: this.quality.pixelRatio,
        renderScale: settings.renderScale,
        dynamicScale: this.dynRes.scale,
        memoryScale: memoryResolutionScale(this.memoryStage),
        width: w, height: h,
        maxTextureSize: this.renderer.capabilities.maxTextureSize,
        maxPixels: this.memoryPixelCap(),
      })
      const spike = this.spikeRecorder.snapshot()
      const up = this.uploadQueue.stats()
      hud.perfDetail =
        `解像度内訳 ユーザー×${bd.userScale.toFixed(2)} 動的×${bd.dynamicScale.toFixed(2)} メモリ×${bd.memoryScale.toFixed(2)}` +
        `${Number.isFinite(bd.pixelCapScale) ? ` 画素上限×${bd.pixelCapScale.toFixed(2)}` : ''} → ×${bd.effective.toFixed(2)}（要因:${bd.limiter}）` +
        ` / 実描画 ${Math.round(w * bd.effective)}x${Math.round(h * bd.effective)}` +
        (spike.worstMs > 0 ? ` / 最長${Math.round(spike.worstMs)}ms（主因:${spike.dominantPart} 未帰属${Math.round(spike.worstUnattributedMs)}ms）` : '') +
        ` / 共通予算 待ち${up.queued}件・1回の最大${up.maxStepMs.toFixed(1)}ms${up.maxStepKind ? `（${up.maxStepKind}）` : ''}・最長待ち${(up.maxWaitMs / 1000).toFixed(1)}秒・形状${Math.round((this.uploadLedger.snapshot(0).gpuEstimatedBytes) / 1048576)}MB以上` +
        (this.dynRes.lastReason ? ` / 動的:${this.dynRes.lastReason}` : '')
      const d = this.lastMemoryDecision
      hud.memoryDetail = d && this.lastMemoryBudget
        ? `メモリ判定 段階${d.stage}（目標${d.targetStage}・主因:${d.dominant}）予算${this.lastMemoryLevel} 実効${Math.round(this.lastMemoryBudget.heapBytes / (1024 * 1024))}MB` +
          ` 逼迫 ヒープ${d.heapPressure.toFixed(2)} ジオ${d.geometryPressure.toFixed(2)} テクス${d.texturePressure.toFixed(2)}` +
          (d.cooldownRemainingMs > 0 ? ` 回復待ち${Math.ceil(d.cooldownRemainingMs / 1000)}秒` : '')
        : ''
    }
    hud.problem = this.buildings.problem
    hud.clock = this.clock.label
    // 場所・時刻・天気の常時表示（G12。天気はサーバーの天気で、
    // 「晴れ固定」でも表示はサーバー側のまま。住所引きは間引かれる）
    updatePlaceHud(this.player.position.x, this.player.position.z, this.serverWeather)

    const kmh = this.player.speed * 3.6
    hud.speedKmh = Math.round(Math.abs(kmh))
    // 段（バックは R、前進は D と段の数字）と回転数
    hud.gear = this.input.transmission === 'MT'
      ? String(this.input.gear)
      : this.gearbox.neutral ? 'N' : kmh < -1 ? 'R' : `D${this.gearbox.gear}`
    hud.rpm = Math.round(this.gearbox.rpm / 50) * 50
    hud.redline = this.gearbox.spec.redline
    // スピードメーターの上限は車種の最高段の上限を20km/h刻みに切り上げ
    hud.speedMax = Math.ceil(this.gearbox.spec.gears[this.gearbox.spec.gears.length - 1] / 20) * 20
    hud.lightsOn = this.player.lightsOn
    hud.fuel = this.gauges.fuel
    hud.odometerKm = this.gauges.odometerKm
    hud.wind = this.windTarget.speed < 0.5 ? 'なし' : `${windDirName(this.windTarget.dir)} ${this.windTarget.speed.toFixed(1)}m/s`
    const e = this.player.edge
    hud.limit = e ? e.limit : 0
    hud.roadName = e ? e.name || e.ref || (e.kind === 'motorway' ? '首都高速' : '一般道') : '道路外'
    // 速度違反の検知（赤切符のみ取り締まるイメージで、一般道は制限+30km/h以上、
    // 高速道路は制限+40km/h以上で速度違反。1回の超過を1件と数える。
    // 違反歴・法定遵守モードのボーナス減額もこの判定に連動する）
    const overMargin = e?.kind === 'motorway' ? 40 : 30
    const over = !!e && Math.abs(kmh) >= e.limit + overMargin
    if (over && !hud.overSpeed && now - this.overSince > 2 && !this.bench) {
      hud.violations++
      if (delivery.active) delivery.active.violations++
      recordViolation('速度超過', `${hud.roadName}（制限${e!.limit}km/h・${hud.speedKmh}km/h）`)
    }
    if (!over && hud.overSpeed) this.overSince = now
    hud.overSpeed = over
    if (hud.violationText && this.time > this.violationUntil) hud.violationText = ''
  }

  dispose(): void {
    // 場所HUDのカード・タイマーを残さない（G12）
    resetPlaceHud()
    const wasCapture = this.capture !== null
    // 撮影モードの後片付け（HUD表示と設定パッチを元へ戻す。G13）
    this.endCaptureMode()
    // プレイ画面を離れて戻ってきたときも配達・ナビ等を継続できるよう残す
    // （撮影中の位置・状態は残さない）
    if (!wasCapture) this.snapshotRegionResume()
    this.myHorn.stop()
    this.myReverseBeeper.stop()
    this.mobHorn.stop()
    this.engineSound.stop()
    this.otherEngineSounds.stop()
    this.windSound.stop()
    this.rainSound.stop()
    if (!wasCapture) this.savePosition()
    // プレイ終了は正常終了としてセッションフラグを消す
    window.removeEventListener('pageshow', this.onPageShowPlaySession)
    this.endPlaySession()
    hud.memoryReloadSuggested = false
    hud.memoryStage = 0
    setGaugeSaver(null)
    window.removeEventListener('pagehide', this.savePosition)
    window.removeEventListener('pagehide', this.snapshotRegionResume)
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.disposed = true
    this.stopNameWatch?.()
    this.stopNameWatch = null
    if (this.nameSendTimer) clearTimeout(this.nameSendTimer)
    this.nameSendTimer = null
    cancelAnimationFrame(this.raf)
    this.reflection?.dispose()
    this.wetReflection?.dispose()
    this.waterReflection?.dispose()
    setBodyEnvMap(null)
    this.resizeObserver?.disconnect()
    this.haptics.stop()
    this.ffb.emergencyStop()
    this.input.dispose()
    this.renderer?.domElement.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.onPointerUp)
    // 途中の形状と待ち行列を先に片付ける（各系統の破棄はそのあと）
    this.uploadGate?.dispose()
    this.roadSlicer?.dispose()
    this.uploadQueue.clear()
    this.gpuUploader?.dispose()
    this.uploadLedger.clear()
    this.pedestrians?.dispose()
    this.pedestrians = null
    this.guideSigns?.dispose()
    this.guideSigns = null
    this.medianWarnings?.dispose()
    this.medianWarnings = null
    this.escortLights?.dispose()
    this.escortLights = null
    this.parks?.dispose()
    this.parks = null
    this.facilities?.dispose()
    this.autoFacilities?.dispose()
    this.buildings?.dispose()
    ui.worldMap = null
    ui.mapLive = null
    ui.findJump = null
    ui.prepareJumpTarget = null
    ui.jumpTo = null
    ui.startAutopilot = null
    ui.startNavigation = null
    ui.navigationDest = null
    ui.clearNavigation = null
    ui.otherPlayers = null
    ui.followPlayer = null
    ui.spectatePlayer = null
    ui.stopSpectate = null
    hud.spectate = ''
    hud.spectateName = ''
    hud.spectateUserId = ''
    ui.acceptDelivery = null
    ui.declineDelivery = null
    ui.cancelDelivery = null
    ui.startBenchmark = null
    ui.cancelBenchmark = null
    benchmark.running = false
    benchmark.finished = false
    hud.mapOpen = false
    hud.finalLoading = false
    hud.finalLoadingDetail = ''
    this.finalLoading = null
    this.finalLoadingDiag = null
    this.finalLoadingResult = null
    hud.autopilot = ''
    hud.navArrow = ''
    hud.navText = ''
    hud.navSub = ''
    hud.notice = ''
    hud.streamNotice = ''
    hud.streamStats = ''
    this.jumpPrepSeq++
    this.pendingJump = null
    this.regionStream?.dispose()
    this.regionStream = null
    this.conn?.close()
    this.weatherFx.dispose()
    this.props?.dispose()
    if (this.shrubs) {
      this.scene.remove(this.shrubs.group)
      this.shrubs.dispose()
      this.shrubs = null
    }
    if (this.barriers) {
      this.scene.remove(this.barriers.group)
      this.barriers.dispose()
      this.barriers = null
    }
    if (this.powerLines) {
      this.scene.remove(this.powerLines.group)
      this.powerLines.dispose()
      this.powerLines = null
    }
    this.gpuTimer?.dispose()
    this.longTasks.dispose()
    this.composer?.passes.forEach((pass) => pass.dispose?.())
    this.composer?.dispose()
    // 開発用フックが破棄済みGame全体を保持し続けないようにする（自分のときだけ消す）
    const g = globalThis as { __game?: Game }
    if (g.__game === this) delete g.__game
    this.renderer?.dispose()
    this.renderer?.domElement.remove()
  }
}
