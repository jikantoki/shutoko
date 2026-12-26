/**
 * 案内標識（青看板・緑看板）。
 *
 *   緑（首都高の分岐）… 分岐の手前に、門型の柱で道路の上に掲げる。柱は左右の壁（ガードレール）の上から立て、
 *                       看板は自分の車線の上に収める（対向車線・隣の道路の上にはみ出さない）。
 *                       行き先は OSM の destination、なければ分岐点の名前（○○出口・○○JCT）や
 *                       分岐の先の路線名（湾岸線など）から自動で作る。矢印は分岐する側に向ける
 *   交差点名           … 信号機の腕に掛ける（Signals.ts）
 *   青（交差点案内）   … 片道2車線以上の道路が2方向以上交わる信号交差点
 *                       （交わる道は片道1車線の幹線や名前のある道でもよい）の、
 *                       各進入方向30m手前に
 *                       歩道側の支柱から水平アーム2本で張り出す片持ち式で掲げる。
 *                       2車線以上では車線が増えるごとに板を1.2倍ずつ大きくし（4車線以上は
 *                       3車線分の1.44倍で頭打ち）、板の中心を道路のちょうど中央に置く
 *                       （4車線以上は左から2車線目と3車線目の境界。街路樹に埋まらないよう
 *                       アームを長くする）。
 *                       板の下端は路面から5m以上（坂道でも下回らないよう余裕を持たせる）。
 *                       十字矢印で直進・左折・右折の行き先と
 *                       路線番号シールド（国道はおにぎり型、都道・県道は六角形）を出す。
 *                       行き先は destination、なければ進む先の道路名や、その先の
 *                       名前付き信号交差点名から作る。
 *                       直進のみの進入方向は十字矢印ではなく距離標識風にする
 *                       （左に上向き矢印とシールド、右に行き先＋距離を遠い順に
 *                       最大3段。行き先と距離は道路をたどって名前付き信号
 *                       交差点を集めて決める）。
 *                       中央分離帯などで20m以内に交差点が分かれている場合は、
 *                       同じ進入方向の案内を手前側の交差点の看板1枚にまとめる
 *                       （奥側で曲がる方向の行き先も手前の看板に含める）。
 *                       青看板から更に300m手前まで信号が1つもない場合は、
 *                       その300m手前に同じ内容＋下部に「この先300m」の
 *                       予告青看板も出す（300m地点が道路の続きにない場合は出さない）。
 *                       トンネル内（天井5.5m）では通常の大きさだと上半分が
 *                       天井に埋まって見えないため、緑・青とも縦横同率に
 *                       縮小した小型看板（板の高さ1.0m、下端は路面から4.4m、
 *                       上端は天井の0.1m下）を天井から吊るす。レイアウトは
 *                       通常版と同一なので情報は全部入る
 *   青（行き先）       … 一般道で destination の入っている分岐の道路名看板。
 *                       青看板と同じく交差点30m手前に車線数連動の大きさで
 *                       片持ち式に掲げ、近接するものは1枚にまとめ、同じ進入
 *                       方向に青看板がある場合は重なるので出さない。
 *                       表示できる内容が何もない青看板も出さない
 *   入口（緑）         … 一般道から首都高・高速道路の入口ランプへ向かう進入方向の
 *                       約100m手前に、入口名・路線名・方面・曲がる向きを出す。
 *                       同じ進入方向から2方向の入口へ行ける場合は1枚にまとめる。
 *                       出口ランプ・JCT渡り線・PA/SA入口には出さない
 *   路線番号           … 国道（おにぎり型）・都道（六角形＋路線名の補助標識）・首都高速（緑の盾型）を、
 *                       道路沿いに一定間隔で立てる。番号・路線名はエッジの ref / name から自動で作る。
 *                       青看板が出る規模の交差点では、通過した直後（20m先）にも
 *                       流出方向の国道・都道標識を立てる
 *
 * 数が多いので、車の近くのものだけ作り、遠くなったら捨てる（文字の画像も使い回す）。
 *
 * 重なり・過密の間引き（guideSigns/crowd.ts）: 緑・青・道路名・入口案内は、
 * 運転者が見える距離から見た投影矩形が重なる2枚を同時に出さない。
 * 本標識（分岐・交差点の地点）を最優先に、予告看板から先に間引く。
 * 高架の上下・対向方向・平行な隣の道路は投影が重ならないので残る。
 * 分岐の矢印は板の並び順ではなく、接続先の実際のずれで決める
 * （両方向とも左へ分かれる分岐で右矢印を出す誤案内を防ぐ）。
 *
 * 配置計画（全標識の Spec 生成）はコンストラクタで同期実行しない。
 * 緑→青→道路名→路線番号の順序（重複判定・間隔判定がこの順序に依存する）を
 * 保ったまま、各工程をジェネレータにして実時間予算で少しずつ進める。
 * 進捗と残作業は progress / pendingWork で読め、Game 側の最終読み込み判定へ
 * そのまま足せる。メッシュ・テクスチャ生成も update() の中で予算化し、
 * プレイヤーに近く・前方にある標識から作る。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoadNetwork, junctionsOf, roadsideBlock, type Edge } from '@shutoko/shared'
import { WALL_GAP, type RoadLayout } from './RoadLayout.ts'
import { drawJctAdvance, drawJctMain, jctName, jctSignAt, type SignArrow, type SignRow } from './jctSigns.ts'
// K3 ヒーローJCT: 緑看板の位置上書き（heroJct.ts。登録簿の半径内・高画質以上だけ）
import { HERO_JCT_SITES } from './landmarkRegistry.ts'
import {
  heroJctGuideSignShift, heroJctOverrideAt, type HeroJctQuality,
} from './heroJct.ts'
import { guidePxPerM, textureFactor } from './textureMemory.ts'
import {
  exitGuidableFromAny,
  isGreenSignFork,
  isRestAreaName,
  prefRouteLabel,
  selectGreenForkOuts,
} from './guideSignFork.ts'
import type { BoundaryIndex } from './boundaries.ts'
import { GuideSignJobQueue, type GuideSignPumpResult } from './guideSigns/scheduler.ts'
import { blueExitBucket, crowdConflict, forkArrow } from './guideSigns/crowd.ts'
import { roadTextPlacements } from './roadMarkings/roadText.ts'
import { guideMarkingBrightness } from './roadMarkings/markingRules.ts'
import {
  entranceArrow,
  entranceText,
  entranceTitle,
  isEntranceApproach,
  isEntranceRamp,
  type EntranceArrow,
  type EntranceText,
} from './guideSignEntrance.ts'

/** 壁（ガードレール）の高さ。RoadBuilder の PARAPET と同じ */
const WALL_TOP = 1.0
/** 緑看板の板の高さと、路面から板の中心までの高さ（板の下端は路面から5.1m。青看板と同じく最低5mに坂道分の余裕を足した値） */
const GREEN_H = 2.3
const GREEN_CLEARANCE = 5.1
const GREEN_Y = GREEN_CLEARANCE + GREEN_H / 2
/** 青看板の板の大きさ（旧 4.8×2.7m の75%。縦横比は維持） */
const BLUE_W = 3.6
const BLUE_H = 2.025
/** 青看板の下端と路面の間隔。最低5mに、坂道や路面の凹凸分の余裕を足した値 */
const BLUE_CLEARANCE = 5.1
/** 青看板を交差点の何m手前に置くか（信号機と近すぎないよう30m） */
const BLUE_DIST = 30
/** 予告青看板を青看板の何m手前に置くか */
const BLUE_ADVANCE_DIST = 300
/** トンネルの天井高（RoadBuilder の TUNNEL_H と同じ）。通常の看板（下端5.1m＋高さ2m超）は
 *  上半分が天井に埋まって見えないため、トンネル内では小型看板にする */
const TUNNEL_CEILING = 5.5
/** トンネル内小型看板の板の高さと下端（上端は天井の0.1m下、下端4.4mで車両の通行高さは確保） */
const TUNNEL_SIGN_H = 1.0
const TUNNEL_SIGN_BOTTOM = TUNNEL_CEILING - 0.1 - TUNNEL_SIGN_H

type Kind = 'green' | 'blue' | 'blueDest' | 'entrance' | 'marking' | 'route'

/** 路線番号看板のシールド1枚分 */
interface RouteShield {
  /** 路線番号（15、317、C1、B など） */
  ref: string
  kind: 'national' | 'pref' | 'expressway'
  /** 首都高速の路線名2文字（都環、湾岸など） */
  label?: string
  /** 都道府県道の所在地の都道府県（埼玉県など。標識の上下の文字に使う） */
  pref?: string
}

/** 路線番号看板（重複区間はシールドを2枚まで重ねる） */
interface RouteSign {
  shields: RouteShield[]
  /** 都道の補助標識に出す路線名（山手通りなど） */
  aux?: string
  /** 板の中心から柱の下端までの高さ */
  poleDrop: number
}

interface Panel {
  arrow: 'up' | 'left' | 'right'
  text: string
  sub?: string
  /** 路線番号（C1、6 など。シールドで描く） */
  ref?: string
  /** 英語表記 */
  en?: string
  /** 白地の案内パネル（JCT名＋距離） */
  note?: boolean
  /**
   * 首都高のIC出口看板（実写の「飯田橋 / Iidabashi / 出口 502 / EXIT / 400m」と分岐の矢印）。
   * side = 出口の側（左出口・右出口）、num = 出口番号、dist = 分岐までの距離（分岐の地点では無し）
   */
  exit?: { side: 'left' | 'right'; num?: string; dist?: string }
  /** 首都高の JCT の予告標識（dist あり）・本標識（dist なし）。看板全体の中身で、ほかの板とは並べない */
  jct?: { left: SignRow[]; right: SignRow[]; arrows: [SignArrow, SignArrow]; name: string; en?: string; dist?: string }
  /** 出口看板の隣の本線側の板に「次は Next」を付ける（text は次の JCT 名） */
  next?: boolean
}

/** 出口番号データ（data/extras/exits.json。tools/osm/extract_exits.py が作る） */
export interface ExitInfo {
  x: number
  z: number
  name?: string
  en?: string
  ref?: string
}

/** OSM の英語名を看板向けに整える（末尾の Exit・Entrance を外し、語頭を大文字に。「Higashi ikebukuro」→「Higashi Ikebukuro」） */
function signEnglish(en: string | undefined): string | undefined {
  if (!en) return undefined
  const t = en
    .replace(/\s*(Exit|Entrance|Ramp|Interchange)$/i, '')
    .replace(/(^|[\s-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase())
    .trim()
  return t || undefined
}

/** 出入口・JCT の名前から「出口」「出入口」「ジャンクション」などを外した地名 */
function junctionBase(name: string): string {
  return name.replace(/(出入口|出口|入口|ジャンクション|JCT)$/, '').trim()
}

/** 青看板の1方向分の行き先（text が空なら矢印だけ） */
interface BlueDest {
  text: string
  en?: string
  /** 路線番号（シールドで描く） */
  ref?: string
  /** 国道ならおにぎり型、都道・県道なら六角形 */
  national?: boolean
}

/** 距離標識風の青看板（直進のみ）の1段分 */
interface BlueDistanceRow {
  text: string
  en?: string
  /** 看板からの距離（km。分からなければ省略） */
  km?: number
}

/** 入口案内1方向分（同じ進入方向から複数入口へ行ける場合は複数並ぶ） */
interface EntranceEntry extends EntranceText {
  en?: string
  /** 路線名2文字（都環・湾岸など。盾型シールド用） */
  label?: string
  arrow: EntranceArrow
}

interface EntranceSign {
  header: string
  /** 「100m先」など。近い場合は出さない */
  distLabel?: string
  entries: EntranceEntry[]
}

interface BlueSign {
  straight?: BlueDest
  left?: BlueDest
  right?: BlueDest
  /** 直進のみのときの距離標識風の段（遠い順に最大3段） */
  distance?: BlueDistanceRow[]
  /** 横矢印中央の帯に出す、交差する道路の名前（左折先／右折先。同じなら両方同じ） */
  crossNameLeft?: string
  crossNameRight?: string
  roadRef?: string
  roadNational?: boolean
  /** 予告青看板（下部に「この先300m」の帯を出す） */
  advance300?: boolean
}

interface Spec {
  kind: Kind
  x: number
  y: number
  z: number
  yaw: number
  w: number
  h: number
  panels: Panel[]
  /** 青看板（交差点案内）の内容 */
  blue?: BlueSign
  /** 入口案内（一般道から高速入口へ）の内容 */
  entrance?: EntranceSign
  /** 路線番号看板の内容 */
  route?: RouteSign
  /** 青看板: 柱の位置（板の中心から。左がマイナス） */
  poleZ?: number
  /** 青看板: 進入方向の片道車線数・交差点までの距離・板中心の横位置（道路中心から。左がマイナス） */
  blueLanes?: number
  blueDist?: number
  blueLateral?: number
  /** 門型の柱の間隔（緑看板のみ） */
  span: number
  /** 緑看板: 左右の柱の位置（道路の中心から。右がプラス、NaN = その側は柱なし＝片持ち） */
  spanL?: number
  spanR?: number
  /** トンネル内の小型看板（天井から吊るす）／トンネル内で壁の内側へ寄せた路線番号標識 */
  tunnel?: boolean
  /** 重なり間引きの優先度（大きい方が残る。本標識 > 予告看板） */
  priority?: number
  /** 同じ分岐・交差点の看板群（群内は物理的に交わる場合だけ間引く） */
  crowdGroup?: string
  /** 路面文字（marking のみ。止まれ・バス専用・速度数字等。矢印なしで文字だけ描く） */
  roadText?: string
  key: string
}

interface Live {
  spec: Spec
  mesh: THREE.Group
  /** 共有マテリアルのキー（remove で参照を返す） */
  matKey: string
  /** 共有ジオメトリのキー（remove で参照を返す） */
  geoKeys: string[]
}

/** GuideSigns の生成・進行オプション（省略時は従来どおり自動で進む） */
export interface GuideSignsOptions {
  /** false なら自動ポンプを回さない（pump() を外から呼ぶ。テスト・統合用） */
  autoStart?: boolean
  /** 初期計画中の1フレーム予算（ms）。既定 4 */
  loadingBudgetMs?: number
  /** 初期計画後の1フレーム予算（ms）。既定 1.2 */
  budgetMs?: number
  /** update() 1回でメッシュ生成に使う予算（ms）。既定 1.2 */
  meshBudgetMs?: number
  /** 最初の注視点（メッシュ生成の優先順位に使う。update() でも更新される） */
  focus?: { x: number; z: number; front?: { x: number; z: number } | null }
  /** 時刻取得（テスト用） */
  now?: () => number
  /** K3 ヒーローJCT上書きの画質段階（計画時に効く。既定 off） */
  heroJctQuality?: HeroJctQuality
}

/** 生成の進捗・残作業・実測値。pendingWork は最終読み込みの残作業へ足せる件数 */
export interface GuideSignsProgress {
  /** 計画ジョブの残り（待ち＋実行中）＋近傍で未生成のメッシュ数 */
  pendingWork: number
  queuedJobs: number
  runningJobs: number
  completedJobs: number
  failedJobs: number
  cancelledJobs: number
  /** 初期計画（緑・青・道路名・路線番号）が終わったか */
  initialPlanned: boolean
  disposed: boolean
  /** 計画済み標識数 */
  plannedSpecs: number
  /** メッシュ化して保持している標識数 */
  liveMeshes: number
  /** 近傍にあるが予算待ちで未生成のメッシュ数（直近 update 時点） */
  pendingMeshes: number
  textures: number
  materials: number
  /** 保持中メッシュの描画命令数の目安（子メッシュ総数） */
  drawCallEstimate: number
  /** 生成に使った実時間の合計（ms、計画のみ） */
  planningMs: number
  /** 1回の pump の最大実時間（ms） */
  maxPumpMs: number
  /** ジェネレータ1区間の最大実時間（ms） */
  maxStepMs: number
  /**
   * 共有索引（交差点・路側）の初回構築を除く1区間の最大実時間（ms）。
   * 初回構築はネットワークごとに1回だけの同期処理で、初期読み込み中の
   * guide-warmup ジョブに分離してある（warmupMs）。走行中の追加計画
   * （addEdges）は構築済みのため、この値がフレーム影響の目安になる
   */
  maxStepMsExcludingWarmup: number
  /** 共有索引の初回構築にかかった実時間（ms。構築済みならほぼ0） */
  warmupMs: number
  /** メッシュ1件生成の最大実時間（ms。テクスチャ描画を含む） */
  maxCreateMs: number
  lastError: string | null
}

const GREEN = '#0a6b3a'
const BLUE = '#0a62ad'
const NEAR = { green: 900, blue: 320, blueDest: 320, entrance: 500, marking: 700, route: 300 }

/** 「首都高速都心環状線」→「都心環状線」 */
function shortRoute(name: string): string {
  return name.replace(/^首都高速(道路)?/, '').replace(/^\d+号/, (m) => m) || name
}

/** よく出る地名・路線名の英語表記 */
const EN: Record<string, string> = {
  羽田: 'Haneda', 銀座: 'Ginza', 横浜: 'Yokohama', 成田: 'Narita', 箱崎: 'Hakozaki',
  江戸橋: 'Edobashi', 向島: 'Mukojima', 湾岸: 'Bayshore', 都心環状: 'Inner Circular',
  台場: 'Daiba', 深川: 'Fukagawa', 小松川: 'Komatsugawa', 中央環状: 'Central Circular',
  新宿: 'Shinjuku', 渋谷: 'Shibuya', 池袋: 'Ikebukuro', 上野: 'Ueno', 品川: 'Shinagawa',
  目黒: 'Meguro', 大橋: 'Ohashi', 板橋: 'Itabashi', 埼玉: 'Saitama', 千葉: 'Chiba',
  葛西: 'Kasai', 有明: 'Ariake', 豊洲: 'Toyosu', 木場: 'Kiba', 辰巳: 'Tatsumi',
  汐留: 'Shiodome', 芝浦: 'Shibaura', 大井: 'Oi', 平和島: 'Heiwajima', 川崎: 'Kawasaki',
  浮島: 'Ukishima', 浦安: 'Urayasu', 市川: 'Ichikawa', 船橋: 'Funabashi', 松戸: 'Matsudo',
  練馬: 'Nerima', 高速埼玉大宮: 'Saitama-Omiya', 三郷: 'Misato', 川口: 'Kawaguchi',
  戸田: 'Toda', 美女木: 'Bijogi', 大宮: 'Omiya', 東北: 'Tohoku', 常磐: 'Joban',
  関越: 'Kan-etsu', 中央: 'Chuo', 東名: 'Tomei', 第三京浜: 'Daisan-Keihin',
  横浜横須賀: 'Yokohama-Yokosuka', 館山: 'Tateyama', 京葉: 'Keiyo', 東関東: 'Higashi-Kanto',
  新空港: 'Shinkuko', アクアライン: 'Aqua-Line', 圏央: 'Ken-O', 外環: 'Gaikan',
  首都高: 'Shutoko', 空港: 'Airport', 方面: '',
}

/** 行き先の英語表記を作る（分からなければ空） */
function englishOf(text: string): string {
  const route = text.match(/^(?:\d+号)?(.+?)線$/)
  if (route) {
    const en = EN[route[1]]
    return en ? `${en} Route` : ''
  }
  const parts = text.split(/[・／/]/).map((t) => EN[t.replace(/方面$/, '')] ?? '')
  return parts.every(Boolean) ? parts.join(' / ') : ''
}

export class GuideSigns {
  readonly root = new THREE.Group()
  private specs: Spec[] = []
  /** 計画済み標識の空間索引（重複判定と近傍検索用。300m格子） */
  private specGrid = new Map<number, Spec[]>()
  private live = new Map<Spec, Live>()
  private textures = new Map<string, { tex: THREE.CanvasTexture; refs: number }>()
  /** テクスチャキーごとの共有マテリアル（同じ絵の看板で使い回す） */
  private materials = new Map<string, { mat: THREE.Material; refs: number; kind: Kind }>()
  /** 形が同じ部品の共有ジオメトリ（路線番号の板・柱、路面標示） */
  private geometries = new Map<string, { geo: THREE.BufferGeometry; refs: number }>()
  private sharedGeos = new WeakSet<THREE.BufferGeometry>()
  private poleMat = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.6, metalness: 0.5 })
  private frameMat = new THREE.MeshStandardMaterial({ color: 0xcfc8b8, roughness: 0.55, metalness: 0.35 })
  /** 看板の裏側・側面（ただの金属板。シルバーで、夜間の発光は乗せない） */
  private silverMat = new THREE.MeshStandardMaterial({ color: 0xb9bdc4, roughness: 0.35, metalness: 0.85 })
  private glow = 0.2
  /** 路面標示（分岐矢印・路面文字）の明るさ */
  private markingBrightness = guideMarkingBrightness(0)

  private readonly nowFn: () => number
  private readonly queue: GuideSignJobQueue
  private readonly loadingBudgetMs: number
  private readonly budgetMs: number
  private readonly meshBudgetMs: number
  private readonly autoStart: boolean
  private disposedFlag = false
  private initialPlannedFlag = false
  private initialJobsLeft = 7
  private plannedWaiters: ((planned: boolean) => void)[] = []
  private pumpHandle: unknown = null
  private pumpUsesRaf = false
  private lastPumpAt = 0
  private focusX = NaN
  private focusZ = NaN
  private focusFront: { x: number; z: number } | null = null
  private pendingMeshCount = 0
  private lastDetailRadius = 900
  /** K3 ヒーローJCT上書きの画質段階（計画済み標識は動かさず、以後の計画に効く） */
  private heroJctQuality: HeroJctQuality = 'off'
  private maxCreateMs = 0
  /** addEdges の重複投入防止（同じ中心・半径が待ち行列にある間は足さない） */
  private queuedAddEdges = new Set<string>()

  constructor(
    private net: RoadNetwork,
    /** 道路の重なりの整理結果（壁の位置）。看板の柱を壁の上に立てるのに使う */
    private layout?: RoadLayout,
    /** 出口番号・英語名（data/extras/exits.json。無ければ出口番号の枠を出さない） */
    private exits: ExitInfo[] = [],
    /** 行政界（都道府県道標識の都道府県名を所在地に合わせる。無ければ東京式） */
    private boundaries?: BoundaryIndex | null,
    options: GuideSignsOptions = {},
  ) {
    this.nowFn = options.now ?? (() => performance.now())
    this.queue = new GuideSignJobQueue(this.nowFn)
    this.loadingBudgetMs = options.loadingBudgetMs ?? 4
    this.heroJctQuality = options.heroJctQuality ?? 'off'
    this.budgetMs = options.budgetMs ?? 1.2
    this.meshBudgetMs = options.meshBudgetMs ?? 1.2
    this.autoStart = options.autoStart !== false
    if (options.focus) this.setFocus(options.focus.x, options.focus.z, options.focus.front)
    // 順序は従来どおり緑→青→道路名→入口→路線番号。重複判定・間隔判定・
    // 青看板との重なり判定・通過直後の路線番号がこの順序に依存するため、
    // 優先度で入れ替えない。addEdges（走行中の近傍追加）は青の後・
    // 道路名の前に割り込ませる（優先度25）。青との重なり判定が済んでから
    // 道路名を計画でき、初期計画の残りを待たずに近傍分が出る
    const settleInitial = () => {
      if (--this.initialJobsLeft <= 0 && !this.initialPlannedFlag) {
        this.initialPlannedFlag = true
        const waiters = this.plannedWaiters
        this.plannedWaiters = []
        for (const w of waiters) w(!this.disposedFlag)
      }
    }
    this.queue.enqueue('guide-green', 10, this.buildGreenSteps(), settleInitial)
    // 青看板の配置判定が使う共有索引（交差点・路側）は初回だけ同期構築が重い。
    // 青の計画の途中で不意に止まる形にせず、初期読み込み中の専用ジョブに分離する
    this.queue.enqueue('guide-warmup', 15, this.warmupSteps(), settleInitial)
    this.queue.enqueue('guide-blue', 20, this.buildBlueSignsSteps(), settleInitial)
    this.queue.enqueue('guide-blue-dest', 30, this.buildBlueDestSteps(), settleInitial)
    this.queue.enqueue('guide-entrance', 35, this.buildEntranceSteps(), settleInitial)
    this.queue.enqueue('guide-route', 40, this.buildRouteSignsSteps(), settleInitial)
    this.queue.enqueue('guide-road-text', 45, this.buildRoadTextSteps(), settleInitial)
    this.schedulePump()
  }

  /** 注視点（プレイヤー位置と前方）。メッシュ生成の優先順位に使う */
  setFocus(x: number, z: number, front?: { x: number; z: number } | null): void {
    this.focusX = x
    this.focusZ = z
    if (front !== undefined) this.focusFront = front
  }

  /** 最終読み込みの残作業に足せる件数。計画が終わるまで0にならない */
  get pendingWork(): number {
    return this.queue.pendingWork + this.pendingMeshCount
  }

  get initialPlanned(): boolean {
    return this.initialPlannedFlag
  }

  get disposed(): boolean {
    return this.disposedFlag
  }

  /** 初期計画の完了を待つ。dispose されたら false で解決する */
  whenPlanned(): Promise<boolean> {
    if (this.initialPlannedFlag) return Promise.resolve(!this.disposedFlag)
    return new Promise((resolve) => this.plannedWaiters.push(resolve))
  }

  get progress(): GuideSignsProgress {
    const q = this.queue.stats()
    let drawCalls = 0
    for (const l of this.live.values()) {
      l.mesh.traverse((o) => {
        if (o instanceof THREE.Mesh) drawCalls++
      })
    }
    return {
      pendingWork: this.pendingWork,
      queuedJobs: q.queued,
      runningJobs: q.running,
      completedJobs: q.completed,
      failedJobs: q.failed,
      cancelledJobs: q.cancelled,
      initialPlanned: this.initialPlannedFlag,
      disposed: this.disposedFlag,
      plannedSpecs: this.specs.length,
      liveMeshes: this.live.size,
      pendingMeshes: this.pendingMeshCount,
      textures: this.textures.size,
      materials: this.materials.size,
      drawCallEstimate: drawCalls,
      planningMs: q.totalMs,
      maxPumpMs: q.maxPumpMs,
      maxStepMs: q.maxStepMs,
      maxStepMsExcludingWarmup: Math.max(
        0,
        ...Object.entries(q.maxStepMsByLabel)
          .filter(([label]) => label !== 'guide-warmup')
          .map(([, ms]) => ms),
      ),
      warmupMs: q.maxStepMsByLabel['guide-warmup'] ?? 0,
      maxCreateMs: this.maxCreateMs,
      lastError: q.lastError,
    }
  }

  /**
   * 計画ジョブを予算（ms）まで進める。自動ポンプとは別に、Game 側が
   * 最終読み込みの予算で追加で進めたいときに呼ぶ。予算が0でも最低1区間進む
   */
  pump(budgetMs: number): GuideSignPumpResult {
    if (this.disposedFlag) {
      return { steps: 0, elapsedMs: 0, completed: 0, failed: 0, remaining: 0 }
    }
    const result = this.queue.pump(budgetMs)
    if (result.remaining > 0) this.schedulePump()
    return result
  }

  /** 自動ポンプ: 1フレームに1回、予算分だけ計画を進める */
  private schedulePump(): void {
    if (!this.autoStart || this.disposedFlag || this.pumpHandle !== null) return
    if (this.queue.idle && this.pendingMeshCount === 0) return
    const tick = () => {
      this.pumpHandle = null
      if (this.disposedFlag) return
      const at = this.nowFn()
      const interval = this.lastPumpAt ? at - this.lastPumpAt : 16.7
      this.lastPumpAt = at
      // 初期計画中は読み込み予算、終わったら通常予算。低fpsでは
      // フレーム間隔の8%まで広げて、実時間で終わらない事態を避ける
      // （上限12ms。フレーム自体が数百msの環境では相対的に小さい）
      const base = this.initialPlannedFlag ? this.budgetMs : this.loadingBudgetMs
      const budget = Math.min(12, Math.max(base, interval * 0.08))
      this.queue.pump(budget)
      // 予算待ちの近傍メッシュも自動で進める。update() が止まっても
      // pendingWork が0へ収束する（最終読み込みが終わらない事態を避ける）
      if (this.pendingMeshCount > 0 && Number.isFinite(this.focusX)) {
        this.update(this.focusX, this.focusZ, this.lastDetailRadius, this.focusFront)
      }
      this.schedulePump()
    }
    const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => unknown }).requestAnimationFrame
    if (typeof raf === 'function') {
      this.pumpUsesRaf = true
      this.pumpHandle = raf(tick)
    } else {
      this.pumpUsesRaf = false
      this.pumpHandle = setTimeout(tick, 16)
    }
  }

  private cancelScheduledPump(): void {
    if (this.pumpHandle === null) return
    if (this.pumpUsesRaf) {
      const cancel = (globalThis as { cancelAnimationFrame?: (h: unknown) => void }).cancelAnimationFrame
      cancel?.(this.pumpHandle)
    } else {
      clearTimeout(this.pumpHandle as ReturnType<typeof setTimeout>)
    }
    this.pumpHandle = null
  }

  /**
   * 破棄する。待ち行列・自動ポンプを止め、保持中のメッシュ・テクスチャ・
   * マテリアル・共有ジオメトリを解放する。以後の update / addEdges / pump は
   * 何もしない。再初期化は新しい GuideSigns を作ること
   */
  dispose(): void {
    if (this.disposedFlag) return
    this.disposedFlag = true
    this.cancelScheduledPump()
    this.queue.dispose()
    for (const live of [...this.live.values()]) this.remove(live)
    this.live.clear()
    for (const t of this.textures.values()) t.tex.dispose()
    this.textures.clear()
    for (const m of this.materials.values()) m.mat.dispose()
    this.materials.clear()
    for (const g of this.geometries.values()) g.geo.dispose()
    this.geometries.clear()
    this.poleMat.dispose()
    this.frameMat.dispose()
    this.silverMat.dispose()
    this.root.clear()
    this.entranceRampsByNode = null
    this.entranceInfoByRamp.clear()
    this.pendingMeshCount = 0
    const waiters = this.plannedWaiters
    this.plannedWaiters = []
    for (const w of waiters) w(false)
  }

  // ---------------------------------------------------------------
  // 計画済み標識の空間索引
  // ---------------------------------------------------------------
  private static readonly SPEC_CELL = 300
  private static specCellKey(x: number, z: number): number {
    const gx = Math.floor(x / GuideSigns.SPEC_CELL)
    const gz = Math.floor(z / GuideSigns.SPEC_CELL)
    return (gx + 32768) * 65536 + (gz + 32768)
  }

  private addSpec(spec: Spec): void {
    this.specs.push(spec)
    const k = GuideSigns.specCellKey(spec.x, spec.z)
    ;(this.specGrid.get(k) ?? this.specGrid.set(k, []).get(k)!).push(spec)
  }

  /** 半径 r 以内の計画済み標識を列挙する（判定は呼び出し側） */
  private specsNear(x: number, z: number, r: number, visit: (s: Spec) => boolean): void {
    const cell = GuideSigns.SPEC_CELL
    const gx0 = Math.floor((x - r) / cell)
    const gx1 = Math.floor((x + r) / cell)
    const gz0 = Math.floor((z - r) / cell)
    const gz1 = Math.floor((z + r) / cell)
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        const list = this.specGrid.get((gx + 32768) * 65536 + (gz + 32768))
        if (!list) continue
        for (const s of list) if (visit(s)) return
      }
    }
  }

  /**
   * 重なり間引きの内訳。checked は候補数、thinned は優先度の低い候補を
   * 出さなかった数、removedLower は後から来た本標識のために先に置いた
   * 予告看板を取り除いた数。conflicts は判定で重なった組の総数
   */
  readonly crowdCounts = {
    checked: 0,
    conflicts: 0,
    thinned: 0,
    removedLower: 0,
    byReason: { physical: 0, occlusion: 0, spacing: 0 } as Record<string, number>,
    thinnedByKind: {} as Record<string, number>,
    /** 間引いた組の例（最大8件。実画面確認の場所特定用） */
    examples: [] as string[],
  }

  /** 共有索引の初回構築だけを行うジョブ（青看板の計画前に済ませる） */
  private *warmupSteps(): Generator<void, void, void> {
    yield
    // 交差点の床判定と路側判定の索引。構築済みのネットワークではほぼ即返る。
    // 実データ（中心部半径5km・一般道7.5万本）では初回構築が最大区間になるため、
    // ここに分離して progress.warmupMs で測れるようにする
    junctionsOf(this.net).contains(0, 0)
    roadsideBlock(this.net, 0, 0)
  }

  /** 計画済み標識を1枚取り除く（索引・保持メッシュ・件数も合わせる） */
  private removeSpec(spec: Spec): void {
    const i = this.specs.indexOf(spec)
    if (i >= 0) this.specs.splice(i, 1)
    const list = this.specGrid.get(GuideSigns.specCellKey(spec.x, spec.z))
    if (list) {
      const j = list.indexOf(spec)
      if (j >= 0) list.splice(j, 1)
    }
    const live = this.live.get(spec)
    if (live) this.remove(live)
    if (spec.kind === 'blue' && spec.blue?.advance300) this.blueAdvanceCount--
    if (spec.kind === 'blueDest') this.blueDestCount--
    if (spec.kind === 'entrance') {
      this.entranceCount--
      this.entranceDirectionCount -= spec.entrance?.entries.length ?? 0
    }
    if (spec.tunnel) {
      if (spec.kind === 'green') this.greenTunnelCount--
      else if (spec.kind === 'blue') this.blueTunnelCount--
      else if (spec.kind === 'blueDest') this.blueDestTunnelCount--
    }
  }

  /**
   * 重なり判定を通してから標識を置く。投影矩形が重なる既存の板があれば、
   * 優先度の低い方を間引く（本標識が後から来たら先の予告看板を外す）。
   * 同じ分岐・交差点の群内は、板どうしが物理的に交わる場合だけ間引く
   * （予告と本標識は距離が離れているので通常は当たらない）。
   * 置けたら true、間引いたら false
   */
  /**
   * K3 ヒーローJCT上書きの画質段階。計画済みの標識は動かさないため、
   * 画質変更後に計画される分（addEdges 等）から効く。起動時の段階は
   * Game がコンストラクタの heroJctQuality で渡す（essential hook）。
   */
  setHeroJctQuality(q: HeroJctQuality): void {
    this.heroJctQuality = q
  }

  private addSpecCrowd(spec: Spec): boolean {
    // K3 ヒーローJCT内（高画質以上）の緑看板は、分岐の鼻先や遮音壁に
    // 隠れにくいよう進行方向の手前へ少し寄せる（移動量は登録値×効きで
    // 上限つき。重なり間引きは移動後の位置で判定する。トンネル内の
    // 小型看板は天井・壁との関係があるため動かさない。勾配・カーブに
    // 沿った高さ・横位置の補正はしない近似で、移動量は最大8m級に抑える）
    if (spec.kind === 'green' && !spec.tunnel && this.heroJctQuality === 'high') {
      const shift = heroJctGuideSignShift(
        heroJctOverrideAt(HERO_JCT_SITES, spec.x, spec.z, this.heroJctQuality))
      if (shift > 0) {
        // yaw = atan2(-dz, dx) なので進行方向は (cos yaw, -sin yaw)
        spec.x -= Math.cos(spec.yaw) * shift
        spec.z += Math.sin(spec.yaw) * shift
      }
    }
    this.crowdCounts.checked++
    const priority = spec.priority ?? 0
    const losers: Spec[] = []
    let blocked = false
    this.specsNear(spec.x, spec.z, 70, (sp) => {
      if (sp.kind !== 'green' && sp.kind !== 'blue' && sp.kind !== 'blueDest' && sp.kind !== 'entrance') {
        return false
      }
      if (Math.hypot(sp.x - spec.x, sp.z - spec.z) > 70) return false
      const verdict = crowdConflict(sp, spec)
      if (!verdict.conflict) return false
      if (spec.crowdGroup && sp.crowdGroup === spec.crowdGroup && verdict.reason !== 'physical') {
        return false
      }
      this.crowdCounts.conflicts++
      this.crowdCounts.byReason[verdict.reason!]++
      if (this.crowdCounts.examples.length < 8) {
        this.crowdCounts.examples.push(
          `${sp.kind}+${spec.kind} ${verdict.reason} along=${verdict.along.toFixed(1)} ` +
            `lat=${verdict.lateral.toFixed(1)} ratio=${verdict.overlapRatio.toFixed(2)} ` +
            `at ${spec.x.toFixed(0)},${spec.z.toFixed(0)} y=${sp.y.toFixed(1)}/${spec.y.toFixed(1)} ` +
            `yaw=${sp.yaw.toFixed(2)}/${spec.yaw.toFixed(2)} w=${sp.w.toFixed(1)}/${spec.w.toFixed(1)}`,
        )
      }
      if ((sp.priority ?? 0) >= priority) blocked = true
      else losers.push(sp)
      return false
    })
    if (blocked) {
      this.crowdCounts.thinned++
      this.crowdCounts.thinnedByKind[spec.kind] = (this.crowdCounts.thinnedByKind[spec.kind] ?? 0) + 1
      return false
    }
    for (const loser of losers) {
      this.removeSpec(loser)
      this.crowdCounts.removedLower++
      this.crowdCounts.thinnedByKind[loser.kind] = (this.crowdCounts.thinnedByKind[loser.kind] ?? 0) + 1
    }
    this.addSpec(spec)
    return true
  }

  get count(): number {
    return this.specs.length
  }

  /** メモリ計測用: 形を作って保持している案内標識の数 */
  get retainedCount(): number {
    return this.live.size
  }

  /** 青看板（交差点案内）の枚数と対象交差点数 */
  get blueCount(): number {
    return this.specs.filter((s) => s.kind === 'blue' && !s.blue?.advance300).length
  }
  /** 予告青看板（この先300m）の枚数 */
  blueAdvanceCount = 0
  blueJunctions = 0
  /** 表示できる内容がなく出さなかった青看板の数 */
  blueEmptySkipped = 0
  /** 道路名看板（行き先）の枚数と、青看板と重なるため出さなかった数 */
  blueDestCount = 0
  blueDestSkippedOverlap = 0
  /** 入口案内の枚数・案内した入口方向数と、近すぎる/重なるため出さなかった進入方向数 */
  entranceCount = 0
  entranceDirectionCount = 0
  entranceSkippedOverlap = 0
  /** 入口ランプ候補（開始ノード→ランプ）と、ランプごとの合流先・表示文字の覚え */
  private entranceRampsByNode: Map<number, Edge[]> | null = null
  private entranceInfoByRamp = new Map<
    number,
    { main: Edge; text: EntranceText; en?: string } | null
  >()
  /** 青看板の交差道路名の内訳（左右同じ／左右で違う／片側だけ／なし） */
  readonly blueCrossNameCounts = { same: 0, different: 0, oneSide: 0, none: 0 }
  /** 20m以内の近接交差点で1枚にまとめた進入方向グループ数と、吸収した進入エッジ数 */
  blueMergedGroups = 0
  blueMergedApproaches = 0
  /** 青看板対象交差点の流出エッジ（通過直後の路線番号標識に使う） */
  private blueExitEdges: Edge[] = []

  /** IC出口看板（実写の首都高の出口案内）を出した分岐の数と、出口番号が分かった数・左右の内訳。
   *  nextJct は「次は」板を出す分岐（分岐地点の看板だけに並ぶ）、
   *  advanceNextRemoved は距離表示のある予告看板（1km・500m・200m手前）から外した「次は」板の枚数 */
  readonly exitSignCounts = { junctions: 0, numbered: 0, left: 0, right: 0, nextJct: 0, advanceNextRemoved: 0 }

  /** トンネル内の小型看板の枚数（緑・青＝予告含む・道路名）と、壁の内側へ寄せた路線番号標識の枚数 */
  greenTunnelCount = 0
  blueTunnelCount = 0
  blueDestTunnelCount = 0
  routeTunnelCount = 0
  /** 路線番号看板の枚数（国道・都道・首都高速の内訳） */
  readonly routeCounts = { national: 0, pref: 0, expressway: 0 }
  /** 青看板対象交差点を通過した直後（20m先）に立てた国道・都道標識の枚数と内訳 */
  routePostJunctionCount = 0
  readonly routePostCounts = { national: 0, pref: 0 }

  // ---------------------------------------------------------------
  // 緑看板（首都高の分岐）
  // ---------------------------------------------------------------
  private *buildGreenSteps(): Generator<void, void, void> {
    const net = this.net
    const outOf = new Map<number, Edge[]>()
    const inOf = new Map<number, Edge[]>()
    let scan = 0
    for (const e of net.simEdges) {
      ;(outOf.get(e.from) ?? outOf.set(e.from, []).get(e.from)!).push(e)
      ;(inOf.get(e.to) ?? inOf.set(e.to, []).get(e.to)!).push(e)
      if (++scan % 1024 === 0) yield
    }
    // 分岐点の名前は格子索引で引く。従来は分岐ごとに全件を線形探索していた
    yield* this.buildJunctionGridSteps()
    // ランプの先が一般道かを見るための、ランプ終点ノードから出るエッジだけの索引
    yield* this.buildEdgesFromSteps()
    scan = 0
    for (const [node, outs] of outOf) {
      // 分岐でないノードの走査も刻む（首都高のノード数ぶん回るため）
      if (++scan % 512 === 0) yield
      const ins = inOf.get(node) ?? []
      if (outs.length < 2 || ins.length === 0) continue
      const main = ins.reduce((a, b) => (b.lanes > a.lanes ? b : a))
      if (!isGreenSignFork(main)) continue
      const n = main.pointCount - 1
      const nx = main.xs[n], nz = main.zs[n]
      // 分岐点の名前（○○出口・○○JCT）。80m以内で最も近いもの
      const jname = this.junctionNameNear(nx, nz)
      // 左右の判定（分岐して 60m 先の位置を、本線の向きの右方向で比べる）
      const fdx = main.xs[n] - main.xs[n - 1], fdz = main.zs[n] - main.zs[n - 1]
      const fl = Math.hypot(fdx, fdz) || 1
      const rx = -fdz / fl, rz = fdx / fl
      const side = (e: Edge) => {
        const s = Math.min(60, e.length)
        const i = Math.min(e.segmentAt(s) + 1, e.pointCount - 1)
        return (e.xs[i] - nx) * rx + (e.zs[i] - nz) * rz
      }
      // 3分岐以上（本線＋出口＋JCT が同一ノード等）は従来無言で欠落していた。
      // 本線の続きと最も大きく分かれる分岐の2枚構成に落としてでも案内する
      const picked = selectGreenForkOuts(
        outs.map((e) => ({ e, link: e.link, lanes: e.lanes, name: e.name, ref: e.ref, side: side(e) })),
        main,
      )
      if (!picked) continue
      const [a, b] = [picked[0].e, picked[1].e]
      const sa = side(a), sb = side(b)
      const left = sa < sb ? a : b
      const right = left === a ? b : a
      const straight = (e: Edge) => !e.link && (e.name === main.name || (!left.link === !right.link ? false : true))
      const panelFor = (e: Edge, sideValue: number): Panel => {
        const text = e.dest || this.routeAhead(e, jname)
        // 矢印は板の並び順ではなく接続先の実際のずれで決める。両方向とも
        // 左へ分かれる分岐（本線が右へ曲がる等）で右矢印を出さない
        const arrow = straight(e) && !e.link ? 'up' : forkArrow(sideValue)
        const sub = e.link && (isRestAreaName(text) || isRestAreaName(jname))
          ? '休憩施設'
          : e.link && /出口|出入口/.test(jname)
            ? '出口'
            : undefined
        const num = text.match(/^(\d+)号/)
        const ref = !e.link ? (num ? num[1] : e.ref || undefined) : undefined
        return { arrow, text, sub, ref, en: englishOf(text) || undefined }
      }
      const sideOf = (e: Edge) => (e === left ? Math.min(sa, sb) : Math.max(sa, sb))
      let basePanels = [panelFor(left, sideOf(left)), panelFor(right, sideOf(right))]
      const jshort = jname
        ? jname.replace(/ジャンクション$/, ' JCT').replace(/出入口$/, '').replace(/出口$/, '')
        : ''
      // IC の出口（片方が一般道へ降りるランプ、もう片方が本線）は、実写の出口看板にする。
      // JCT（首都高どうしの分岐）は従来の看板のまま
      const exitEdge = [left, right].find((e) => e.link && this.leadsToGround(e))
      const mainEdge = exitEdge === left ? right : left
      let icExit = !!exitEdge && !mainEdge.link && !/ジャンクション|JCT/.test(jname) && !isRestAreaName(jname)
      let exitInfo: { side: 'left' | 'right'; num?: string; name: string; en?: string } | null = null
      // 出口の名前（分岐点に名前が無ければ、ランプの少し先＝100m の出入口の点からも探す）。
      // 同じ分岐で複数回引くのでエッジごとに覚える
      const exitLookupCache = new Map<number, { info: ExitInfo | undefined; name: string }>()
      const exitLookup = (edge: Edge) => {
        const cached = exitLookupCache.get(edge.id)
        if (cached) return cached
        let info = this.exitInfoAt(nx, nz, jname)
        if (!info?.name && !jname) {
          const rs = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
          net.sample(edge, Math.min(100, edge.length), 0, rs)
          info = this.exitInfoAt(rs.x, rs.z, '', 400) ?? info
        }
        const name = junctionBase(jname) || (info?.name ? junctionBase(info.name) : '') || edge.dest.split(/[;|]/)[0] || ''
        const result = { info, name }
        exitLookupCache.set(edge.id, result)
        return result
      }
      // PA・SA（休憩施設）の入口は出口ではない。「出口 EXIT」看板にせず、
      // 施設名＋英語＋「休憩施設」の板にする（実物の休憩施設案内）。
      // 分岐点の名前が「幕張PA（下り）」のように方向付きでも拾う
      const restEdge = [left, right].find(
        (e) => e.link && (isRestAreaName(jname) || isRestAreaName(e.dest) || isRestAreaName(exitLookup(e).name)),
      )
      if (restEdge) {
        icExit = false
        const panelSide = restEdge === left ? 'left' : 'right'
        const side = forkArrow(sideOf(restEdge)) === 'right' ? 'right' : 'left'
        const other = panelSide === 'left' ? right : left
        const { info, name } = exitLookup(restEdge)
        const restName = isRestAreaName(jname)
          ? jname
          : isRestAreaName(name)
            ? name
            : restEdge.dest.split(/[;|]/).map((t) => t.trim()).find((t) => isRestAreaName(t)) || name || jname
        const restPanel: Panel = {
          arrow: side,
          text: restName,
          en: signEnglish(info?.en) || englishOf(restName) || undefined,
          sub: '休憩施設',
        }
        const mainPanel: Panel = { ...panelFor(other, sideOf(other)), arrow: 'up' }
        basePanels = panelSide === 'left' ? [restPanel, mainPanel] : [mainPanel, restPanel]
      }
      if (icExit && exitEdge) {
        const panelSide = exitEdge === left ? 'left' : 'right'
        // 出口の側は板の並びではなく実際のずれで決める（出口板の矢印方向になる）
        const side = forkArrow(sideOf(exitEdge)) === 'right' ? 'right' : 'left'
        const { info, name } = exitLookup(exitEdge)
        exitInfo = { side, num: info?.ref && /^\d+$/.test(info.ref) ? info.ref : undefined, name, en: name ? signEnglish(info?.en) || englishOf(name) || undefined : undefined }
        // 本線側の板: 次の JCT（「次は Next 竹橋JCT」）。見つからなければ本線の行き先。
        // 「次は」板が出口看板と並ぶのは、距離表示のない分岐地点（0m）の看板だけ。
        // 距離表示のある予告看板（1km・500m・200m手前）では下の配置ループで外す
        const nextJ = this.nextJunction(mainEdge, outOf)
        const mainPanel: Panel = nextJ
          ? { arrow: 'up', text: nextJ.name, en: nextJ.en, ref: mainEdge.ref || main.ref || undefined, next: true }
          : { ...panelFor(mainEdge, sideOf(mainEdge)), arrow: 'up' }
        const exitPanel: Panel = { arrow: side, text: name, en: exitInfo.en, exit: { side, num: exitInfo.num } }
        basePanels = panelSide === 'left' ? [exitPanel, mainPanel] : [mainPanel, exitPanel]
        this.exitSignCounts.junctions++
        this.exitSignCounts[side]++
        if (exitInfo.num) this.exitSignCounts.numbered++
        if (nextJ) this.exitSignCounts.nextJct++
      }
      // JCT（首都高どうしの分岐）は、実写の JCT の標識にする（jctSigns.ts）
      const jct = !icExit && !restEdge && /ジャンクション|JCT$/.test(jname)
        ? { ...this.jctRows(nx, nz, basePanels), arrows: jctArrows(main, left, right, sideOf(left), sideOf(right)), ...jctSignName(jname) }
        : null
      // 分岐から dist m 手前の位置。前の分岐より手前になる場合は null（配置しない）
      const walkBack = (dist: number): { edge: Edge; at: number } | null => {
        let cur: Edge | undefined = main
        let remain = dist
        while (cur && remain > cur.length) {
          remain -= cur.length
          // cur の始点が前の分岐なら、それより手前には置かない
          if ((outOf.get(cur.from)?.length ?? 0) >= 2) return null
          const prevs: Edge[] = (inOf.get(cur.from) ?? []).filter(
            (f) => f.kind === 'motorway' && !f.link && f !== cur,
          )
          cur = prevs.sort(
            (a, b) =>
              Number(b.name === main.name && !!main.name) - Number(a.name === main.name && !!main.name) ||
              b.lanes - a.lanes,
          )[0]
        }
        if (!cur) return null
        return { edge: cur, at: cur.length - remain }
      }
      // 緑看板は分岐の 1km・500m・200m・0m 手前の4か所。
      // 置く順序は本標識（0m）から予告の順にする。近い分岐が続く所で
      // 下流の予告が上流の本標識と重なる場合は、予告の方が間引かれる
      for (const dist of [0, 200, 500, 1000]) {
        const pos = walkBack(dist)
        if (!pos) continue
        let panels: Panel[] = basePanels.map((p) => ({ ...p, exit: p.exit ? { ...p.exit } : undefined }))
        if (icExit) {
          // 出口看板は距離を板の中に書く（1km・500m・200m。分岐の地点では無し）。白い距離パネルは出さない
          const ep = panels.find((p) => p.exit)!
          ep.exit!.dist = dist >= 1000 ? `${dist / 1000}km` : dist > 0 ? `${dist}m` : undefined
          // 距離表示（「○○m先」）のある予告看板では「次は」板を並べない。
          // 「次は」が出口看板と並ぶのは距離表示のない分岐地点（0m）の看板だけ。
          // 次の JCT が見つからず本線の行き先を出している板（next なし）はそのまま残す
          if (dist > 0 && panels.some((p) => p.next)) {
            panels = panels.filter((p) => !p.next)
            this.exitSignCounts.advanceNextRemoved++
          }
        } else if (jct) {
          const d = dist >= 1000 ? `${dist / 1000}km` : dist > 0 ? `${dist}m` : undefined
          panels = [{ arrow: 'up', text: `${jct.name}JCT`, jct: { ...jct, dist: d } }]
        } else if (restEdge) {
          // 休憩施設は板に施設名が出ているので、白いパネルは距離だけ（分岐地点では出さない）
          if (dist > 0) {
            panels.splice(1, 0, {
              arrow: 'up',
              text: dist >= 1000 ? `${dist / 1000}km` : `${dist}m`,
              note: true,
            })
          }
        } else if (jshort || dist > 0) {
          panels.splice(1, 0, {
            arrow: 'up',
            text: jshort || `${dist}m`,
            sub: jshort && dist > 0 ? `${dist}m` : undefined,
            note: true,
          })
        }
        const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
        net.sample(pos.edge, pos.at, 0, smp)
        const sp = this.spanAt(pos.edge, pos.at)
        // 看板は柱（壁）の内側に収める。対向車線や隣の道路の上にはみ出さない
        const w0 = Math.min(12, Math.max(6.5, pos.edge.width * 0.95), sp.inner - 0.7)
        // トンネル内は天井（5.5m）に収まる小型看板にする。縦横同率に縮小するので
        // レイアウトは通常版と同一で、行き先・英語・矢印・距離パネルは全部入る
        const tunnel = this.underCeiling(pos.edge, pos.at)
        const w = tunnel ? w0 * (TUNNEL_SIGN_H / GREEN_H) : w0
        const placed = this.addSpecCrowd({
          kind: 'green',
          x: smp.x,
          y: smp.y + (tunnel ? TUNNEL_SIGN_BOTTOM + TUNNEL_SIGN_H / 2 : GREEN_Y),
          z: smp.z,
          yaw: Math.atan2(-smp.dz, smp.dx),
          w,
          h: tunnel ? TUNNEL_SIGN_H : GREEN_H,
          panels,
          span: pos.edge.width / 2 + 0.6,
          spanL: sp.l,
          spanR: sp.r,
          tunnel: tunnel || undefined,
          priority: dist === 0 ? 100 : dist === 200 ? 80 : dist === 500 ? 70 : 60,
          crowdGroup: `fork:${node}`,
          key: `g|${tunnel ? 't|' : ''}${w.toFixed(1)}|${panels.map((p) => p.arrow + p.text + (p.sub ?? '') + (p.ref ?? '') + (p.exit ? `x${p.exit.side}${p.exit.num ?? ''}${p.exit.dist ?? ''}` : '') + (p.next ? 'n' : '') + (p.jct ? `j${JSON.stringify(p.jct)}` : '')).join('|')}`,
        })
        if (placed && tunnel) this.greenTunnelCount++
        // 1枚ごとに区切る（分岐1件で予告3枚＋本標識を一括で置かない）
        yield
      }
      // 路面標示は分岐の手前 500m・200m・100m の3か所だけ（各車線に矢印＋路線番号）
      for (const dist of [500, 200, 100]) {
        const pos = walkBack(dist)
        if (!pos) continue
        const cur = pos.edge
        for (let lane = 0; lane < cur.lanes; lane++) {
          const off = RoadNetwork.laneOffset(cur, lane)
          const ms = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
          net.sample(cur, pos.at, off, ms)
          this.addSpec({
            kind: 'marking',
            x: ms.x,
            y: ms.y + 0.07,
            z: ms.z,
            yaw: Math.atan2(-ms.dz, ms.dx),
            w: 1.7,
            h: 8,
            panels: [{ arrow: 'up', text: cur.ref ?? '' }],
            span: 0,
            key: `m|${cur.ref ?? ''}`,
          })
        }
      }
      // 1分岐ぶん（予告3枚＋本標識＋路面標示）で区切る
      yield
    }
  }

  /**
   * 天井のあるトンネルの中か。出入口の空の見える掘割（Underpass.ts）では、吊るす天井がないので
   * トンネル用の小型看板にせず、外と同じ看板を立てる
   */
  private underCeiling(e: Edge, at: number): boolean {
    if (!e.tunnel) return false
    if (!this.layout) return true
    const back = e.reverseOf >= 0
    const base = (back ? this.net.edgeById(e.reverseOf) : e) ?? e
    return !this.layout.underpass.openAt(base, back ? e.length - at : at)
  }

  /** JCT の標識の左右の行き先。表（jctSigns.ts）になければ、分岐の先の路線名から作る */
  private jctRows(x: number, z: number, panels: Panel[]): { left: SignRow[]; right: SignRow[] } {
    const hit = jctSignAt(x, z)
    if (hit) return hit
    const rows = (p: Panel): SignRow[] =>
      itemsOf(p).map((it, i) => ({ refs: i === 0 && p.ref ? [p.ref] : [], ja: it.ja, en: it.en || undefined }))
    return { left: rows(panels[0]), right: rows(panels[1]) }
  }

  /**
   * 緑看板の柱の位置。道路の左右の壁（ガードレール）の位置を RoadLayout から取る。
   * 分岐・合流で壁がない側（隣の道路と路面がつながっている側）は NaN（柱を立てず片持ちにする）
   */
  private spanAt(e: Edge, at: number): { l: number; r: number; inner: number } {
    const hw = e.width / 2 + WALL_GAP
    const lay = this.layout?.get(e)
    if (!lay) return { l: -hw, r: hw, inner: hw * 2 }
    // 前後の頂点のうち近い方
    const i = e.segmentAt(at)
    const k = at - e.cum[i] > e.cum[i + 1] - at ? i + 1 : i
    const sc = lay.scale[k] || 1
    const l = lay.wallL[k] / sc
    const r = lay.wallR[k] / sc
    // 看板を載せてよい幅: 壁があれば壁の間、なければ自分の路面の端まで
    const il = Number.isNaN(l) ? Math.max(-hw, lay.clipL[k] / sc) : l
    const ir = Number.isNaN(r) ? Math.min(hw, lay.clipR[k] / sc) : r
    if (Number.isNaN(l) && Number.isNaN(r)) return { l: -hw, r: hw, inner: ir - il }
    return { l, r, inner: ir - il }
  }

  // ---------------------------------------------------------------
  // 分岐点名・出口番号の索引（従来は分岐ごとに全件を線形探索していた）
  // ---------------------------------------------------------------
  private junctionGrid: Map<number, { x: number; z: number; name: string; order: number }[]> | null = null
  private exitsByBase: Map<string, { info: ExitInfo; order: number }[]> | null = null
  private exitsGrid: Map<number, { info: ExitInfo; order: number }[]> | null = null

  private static gridKey(x: number, z: number, cell: number): number {
    return (Math.floor(x / cell) + 32768) * 65536 + (Math.floor(z / cell) + 32768)
  }

  /**
   * 路面文字（止まれ・バス専用/優先・最高速度数字）。
   * データのある規制だけを描く（roadMarkings/roadText.ts）。初期計画は
   * 常駐エッジ分、addEdges では追加エッジ分だけを足す。
   */
  private *buildRoadTextSteps(onlyIds?: Set<number>): Generator<void, void, void> {
    const net = this.net
    let scan = 0
    for (const e of net.simEdges) {
      if (++scan % 1024 === 0) yield
      if (onlyIds && !onlyIds.has(e.id)) continue
      if (e.link) continue
      const placements = roadTextPlacements(e)
      for (const pl of placements) {
        const off = RoadNetwork.laneOffset(e, pl.lane)
        const ms = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
        net.sample(e, pl.at, off, ms)
        // 近傍に同じ文字が既にあれば重複させない（addEdges の再投入対策）
        let dup = false
        this.specsNear(ms.x, ms.z, 8, (sp) => {
          if (sp.roadText === pl.text && Math.hypot(sp.x - ms.x, sp.z - ms.z) < 8) {
            dup = true
            return true
          }
          return false
        })
        if (dup) continue
        this.addSpec({
          kind: 'marking',
          x: ms.x,
          y: ms.y + 0.07,
          z: ms.z,
          yaw: Math.atan2(-ms.dz, ms.dx),
          w: 1.7,
          h: 8,
          panels: [],
          span: 0,
          roadText: pl.text,
          key: `rt|${pl.text}`,
        })
      }
    }
  }

  private *buildJunctionGridSteps(): Generator<void, void, void> {
    if (this.junctionGrid) return
    const grid = new Map<number, { x: number; z: number; name: string; order: number }[]>()
    let order = 0
    let scan = 0
    for (const pt of this.net.points) {
      if (++scan % 2048 === 0) yield
      if (pt.kind !== 'motorway_junction' || !pt.name) continue
      const item = { x: pt.x, z: pt.z, name: pt.name, order: order++ }
      const k = GuideSigns.gridKey(pt.x, pt.z, 80)
      ;(grid.get(k) ?? grid.set(k, []).get(k)!).push(item)
    }
    this.junctionGrid = grid
    // 出口番号データもここで索引化する（名前引きと、名前なし時の近傍引き）
    const byBase = new Map<string, { info: ExitInfo; order: number }[]>()
    const egrid = new Map<number, { info: ExitInfo; order: number }[]>()
    this.exits.forEach((info, i) => {
      if (info.name) {
        const base = junctionBase(info.name)
        ;(byBase.get(base) ?? byBase.set(base, []).get(base)!).push({ info, order: i })
      }
      const k = GuideSigns.gridKey(info.x, info.z, 200)
      ;(egrid.get(k) ?? egrid.set(k, []).get(k)!).push({ info, order: i })
    })
    this.exitsByBase = byBase
    this.exitsGrid = egrid
  }

  /** 80m以内で最も近い分岐点名。同距離は従来の全件走査と同じく先に出たもの */
  private junctionNameNear(x: number, z: number): string {
    if (!this.junctionGrid) {
      // 索引未構築（通常は buildGreenSteps が先に作る）でも従来どおり答える
      let name = ''
      let best = 80
      for (const pt of this.net.points) {
        if (pt.kind !== 'motorway_junction' || !pt.name) continue
        const d = Math.hypot(pt.x - x, pt.z - z)
        if (d < best) {
          best = d
          name = pt.name
        }
      }
      return name
    }
    let name = ''
    let best = 80
    let bestOrder = Infinity
    const cell = 80
    for (let gx = Math.floor((x - 80) / cell); gx <= Math.floor((x + 80) / cell); gx++) {
      for (let gz = Math.floor((z - 80) / cell); gz <= Math.floor((z + 80) / cell); gz++) {
        for (const pt of this.junctionGrid.get((gx + 32768) * 65536 + (gz + 32768)) ?? []) {
          const d = Math.hypot(pt.x - x, pt.z - z)
          if (d < best || (bestOrder !== Infinity && d === best && pt.order < bestOrder)) {
            best = d
            bestOrder = pt.order
            name = pt.name
          }
        }
      }
    }
    return name
  }

  /**
   * ランプ終点ノードから出るエッジの索引を作る。従来は全エッジ分の
   * Map を作っていたが、要るのは首都高ランプの終点（と、その先のランプの
   * 終点）から出る分だけなので、対象ノードを先に集めてから走査する。
   * 走査自体は全エッジぶん残るため、刻んで yield する
   */
  private *buildEdgesFromSteps(): Generator<void, void, void> {
    if (this.edgesFrom) return
    const targets = new Set<number>()
    let scan = 0
    for (const e of this.net.simEdges) {
      if (e.link) targets.add(e.to)
      if (++scan % 2048 === 0) yield
    }
    const map = new Map<number, Edge[]>()
    scan = 0
    for (const x of this.net.edges) {
      if (targets.has(x.from)) {
        ;(map.get(x.from) ?? map.set(x.from, []).get(x.from)!).push(x)
      }
      if (++scan % 2048 === 0) yield
    }
    this.edgesFrom = map
  }

  /**
   * ランプが一般道へ降りるか（IC の出口）。ランプをたどって首都高の本線に合流すれば JCT。
   * 3km 先までに一般道（motorway 以外）へつながれば出口とみなす
   */
  private leadsToGroundCache = new Map<number, boolean>()
  private leadsToGround(e: Edge): boolean {
    const cached = this.leadsToGroundCache.get(e.id)
    if (cached !== undefined) return cached
    // 首都高の道路の next には首都高の道路しか入っていないので、終点から出る一般道は節点で引く
    if (!this.edgesFrom) {
      this.edgesFrom = new Map()
      for (const x of this.net.edges) (this.edgesFrom.get(x.from) ?? this.edgesFrom.set(x.from, []).get(x.from)!).push(x)
    }
    const seen = new Set<number>()
    const stack: { edge: Edge; len: number }[] = [{ edge: e, len: 0 }]
    let result = false
    while (stack.length) {
      const { edge, len } = stack.pop()!
      if (seen.has(edge.id) || len > 3000) continue
      seen.add(edge.id)
      const nexts = [...edge.next.map((n) => this.net.edgeById(n)).filter((x): x is Edge => !!x), ...(this.edgesFrom.get(edge.to) ?? [])]
      // ランプがそこで終わる（一般道へ降りた先がデータに無い）のも出口
      if (nexts.length === 0) {
        result = true
        break
      }
      let hit = false
      for (const nx of nexts) {
        if (nx.kind !== 'motorway') {
          hit = true
          break
        }
        if (!nx.link) continue // 本線に合流 = JCT 側
        stack.push({ edge: nx, len: len + edge.length })
      }
      if (hit) {
        result = true
        break
      }
    }
    this.leadsToGroundCache.set(e.id, result)
    return result
  }
  private edgesFrom: Map<number, Edge[]> | null = null

  /**
   * 分岐点の近く（250m 以内）の出口番号データ。
   * 誤案内防止のため、名前が分かる分岐では名前が一致するものだけを採用する
   * （従来は不一致でも+200mペナルティだけで、近ければ別出口の番号・英語名を
   * 出しえた）。名前が無い分岐では実距離150m以内のものだけに限る
   * （隣の出口の番号を拾わないため。番号が出ない出口が増えるのは許容）
   */
  private exitInfoAt(x: number, z: number, jname: string, range = 250): ExitInfo | undefined {
    const base = junctionBase(jname)
    let best: ExitInfo | undefined
    let bestD = range
    let bestOrder = Infinity
    const consider = (r: ExitInfo, order: number) => {
      const dist = Math.hypot(r.x - x, r.z - z)
      if (!base && dist > 150) return
      const d = dist + (r.ref ? 0 : 50)
      if (d < bestD || (best !== undefined && d === bestD && order < bestOrder)) {
        bestD = d
        bestOrder = order
        best = r
      }
    }
    if (base && this.exitsByBase) {
      for (const { info, order } of this.exitsByBase.get(base) ?? []) consider(info, order)
      return best
    }
    if (!base && this.exitsGrid) {
      const cell = 200
      for (let gx = Math.floor((x - 150) / cell); gx <= Math.floor((x + 150) / cell); gx++) {
        for (let gz = Math.floor((z - 150) / cell); gz <= Math.floor((z + 150) / cell); gz++) {
          for (const { info, order } of this.exitsGrid.get((gx + 32768) * 65536 + (gz + 32768)) ?? []) {
            consider(info, order)
          }
        }
      }
      return best
    }
    // 索引未構築時の従来経路
    this.exits.forEach((r, i) => {
      if (base && (!r.name || junctionBase(r.name) !== base)) return
      consider(r, i)
    })
    return best
  }

  /**
   * 本線をたどって、次の JCT（首都高どうしの分岐）を探す（20km 先まで）。
   * 名前は「竹橋JCT」、英語は exits.json の英語名から「Junction」を外したもの
   */
  private nextJunctionCache = new Map<number, { name: string; en?: string } | null>()
  private nextJunction(from: Edge, outOf: Map<number, Edge[]>): { name: string; en?: string } | null {
    const cached = this.nextJunctionCache.get(from.id)
    if (cached !== undefined) return cached
    let cur: Edge | undefined = from
    let len = 0
    const seen = new Set<number>()
    let result: { name: string; en?: string } | null = null
    while (cur && len < 20000 && !seen.has(cur.id)) {
      seen.add(cur.id)
      len += cur.length
      const n = cur.pointCount - 1
      const x = cur.xs[n], z = cur.zs[n]
      const outs: Edge[] = outOf.get(cur.to) ?? []
      if (outs.length >= 2) {
        const jname = this.junctionNameNear(x, z)
        if (/ジャンクション|JCT/.test(jname)) {
          const base = junctionBase(jname)
          const info = this.exitInfoAt(x, z, jname)
          const en = (info?.en ?? '').replace(/\s*(Junction|junction|JCT)$/, '').trim() || EN[base] || undefined
          result = { name: `${base}JCT`, en }
          break
        }
      }
      const name: string = cur.name
      const ahead: Edge[] = outs.filter((e) => !e.link)
      cur = ahead.find((e) => !!name && e.name === name) ?? ahead[0]
    }
    this.nextJunctionCache.set(from.id, result)
    return result
  }

  /** 分岐の先の行き先（出口の名前、または合流する路線の名前） */
  private routeAhead(e: Edge, jname: string): string {
    if (e.link && isRestAreaName(jname)) return jname.replace(/出入口|出口/, '')
    if (e.link && /出口|出入口/.test(jname)) return jname.replace(/出入口|出口/, '')
    // 1.5km 先まで、ランプでない首都高を探してその路線名を使う
    let cur: Edge | undefined = e
    let len = 0
    while (cur && len < 1500) {
      if (!cur.link && cur.name) return shortRoute(cur.name)
      len += cur.length
      cur = cur.next.length ? this.net.allEdgeById(cur.next[0]) : undefined
    }
    if (e.link) return jname ? jname.replace(/ジャンクション|JCT/, '') + '方面' : '出口'
    return shortRoute(e.name || e.ref || '首都高速')
  }

  // ---------------------------------------------------------------
  // 道路名看板（行き先の入っている一般道の分岐。交差点名の板は信号機が掛ける）
  // 青看板と同じルールで置く: 交差点の30m手前、車線数連動の大きさと横位置、
  // 歩道側の支柱から片持ちアーム、裏側シルバー。近接した交差点・分離した
  // 車線で同じ行き先が重なる場合は1枚にまとめ、同じ進入方向に青看板が
  // 既にある場合は重なるので出さない（行き先は青看板側にも出る）
  // ---------------------------------------------------------------
  private *buildBlueDestSteps(
    only?: { ids: ReadonlySet<number>; x: number; z: number; radius: number; candidates?: Edge[] },
  ): Generator<void, void, void> {
    const net = this.net
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    // 重なり・重複判定は計画済み標識の空間索引で引く。従来は候補ごとに
    // 全標識を走査していて、標識数×候補数の二重ループになっていた。
    // 増分更新で従来が対象範囲（中心から半径+500m以内）に限っていた分は、
    // その条件もそのまま残す（今回置いた分は範囲外でも重複判定に入れる）
    const runPlaced = new Set<Spec>()
    const inScope = (sp: Spec) =>
      !only || runPlaced.has(sp) || Math.hypot(sp.x - only.x, sp.z - only.z) <= only.radius + 500
    // 増分更新では常駐全エッジ（粗グラフ全域分を含む）を毎タイル走査しない。
    // 呼び出し側が渡す近傍候補だけを見る（判定条件は従来どおり）
    let scan = 0
    for (const e of only?.candidates ?? net.edges) {
      if (++scan % 1024 === 0) yield
      if (only && !only.ids.has(e.id) && Math.hypot(e.cx - only.x, e.cz - only.z) - e.radius > only.radius) continue
      const text = e.dest.trim()
      if (!text || e.kind === 'motorway' || e.length < 20) continue
      // 配置判定（交差点・路側の判定を含む）は候補ごとに重いので刻む
      yield
      for (const pid of e.prev) {
        const approach = net.allEdgeById(pid)
        if (!approach || approach.kind === 'motorway') continue
        const angle = angleDiff(headingAtEnd(approach), headingAtStart(e))
        if (Math.abs(angle) > 2.6) continue // Uターン
        const place = this.bluePlacement(approach, undefined, smp)
        if (!place) continue
        const spec: Spec = {
          kind: 'blueDest',
          x: place.x,
          y: place.y,
          z: place.z,
          yaw: place.yaw,
          w: place.W,
          h: place.H,
          panels: [{ arrow: angle < -0.5 ? 'left' : angle > 0.5 ? 'right' : 'up', text }],
          poleZ: place.poleLateral - place.boardLateral,
          blueLanes: place.lanes,
          blueDist: place.dist,
          blueLateral: place.boardLateral,
          span: 0,
          tunnel: place.tunnel || undefined,
          priority: 50,
          crowdGroup: `dest:${approach.id}`,
          key: `d|${place.tunnel ? 't|' : ''}${text}|${angle < -0.5 ? 'l' : angle > 0.5 ? 'r' : 'u'}`,
        }
        // 同じ進入方向の青看板と重なる場合は出さない
        let overlapsBlue = false
        this.specsNear(spec.x, spec.z, 35, (sp) => {
          if (
            sp.kind === 'blue' &&
            inScope(sp) &&
            Math.hypot(sp.x - spec.x, sp.z - spec.z) < 35 &&
            Math.abs(angleDiff(sp.yaw, spec.yaw)) < 0.5
          ) {
            overlapsBlue = true
            return true
          }
          return false
        })
        if (overlapsBlue) {
          this.blueDestSkippedOverlap++
          continue
        }
        // 近接交差点・分離車線で同じ行き先が重なる場合は1枚にまとめる
        let dup = false
        this.specsNear(spec.x, spec.z, 45, (sp) => {
          if (
            sp.kind === 'blueDest' &&
            inScope(sp) &&
            sp.panels[0].text === text &&
            Math.hypot(sp.x - spec.x, sp.z - spec.z) < 45 &&
            Math.abs(angleDiff(sp.yaw, spec.yaw)) < 0.5
          ) {
            dup = true
            return true
          }
          return false
        })
        if (dup) continue
        // 投影矩形の重なりでも間引く（中心距離だけでは板幅の重なりを見落とす）
        if (!this.addSpecCrowd(spec)) {
          this.blueDestSkippedOverlap++
          continue
        }
        runPlaced.add(spec)
        this.blueDestCount++
        if (spec.tunnel) this.blueDestTunnelCount++
      }
    }
  }

  // ---------------------------------------------------------------
  // 入口案内（一般道から首都高・高速道路の入口ランプへ）
  // 入口ランプは一般道の進入エッジが終わるノードから始まるため、
  // ノードで進入方向と結び付ける。先が本線へ合流するランプだけを
  // 対象にし、出口ランプ・JCT渡り線・PA/SA入口は出さない。
  // 同じ進入方向から複数方向の入口へ行ける場合は1枚にまとめる
  // ---------------------------------------------------------------
  private *buildEntranceRampIndexSteps(): Generator<void, void, void> {
    if (this.entranceRampsByNode) return
    const map = new Map<number, Edge[]>()
    let scan = 0
    for (const e of this.net.simEdges) {
      if (++scan % 2048 === 0) yield
      if (!isEntranceRamp(e)) continue
      ;(map.get(e.from) ?? map.set(e.from, []).get(e.from)!).push(e)
    }
    this.entranceRampsByNode = map
  }

  /**
   * 入口ランプの合流先本線と表示文字。ランプをたどって本線（ランプでない
   * motorway）へ届かなければ入口ではない（一般道へ降りる出口・行き止まり）。
   * 分岐して一般道へ降りる枝があっても、本線へ届く枝があれば入口として扱う
   */
  private entranceInfo(
    ramp: Edge,
  ): { main: Edge; text: EntranceText; en?: string } | null {
    const cached = this.entranceInfoByRamp.get(ramp.id)
    if (cached !== undefined) return cached
    const net = this.net
    let main: Edge | null = null
    const seen = new Set<number>()
    const stack: { edge: Edge; len: number }[] = [{ edge: ramp, len: 0 }]
    while (stack.length && !main) {
      const { edge, len } = stack.pop()!
      if (seen.has(edge.id) || len > 3000 || edge.kind !== 'motorway') continue
      seen.add(edge.id)
      if (!edge.link) {
        main = edge
        break
      }
      const nexts = [
        ...edge.next.map((id) => net.allEdgeById(id)).filter((x): x is Edge => !!x),
        ...(this.edgesFrom?.get(edge.to) ?? []),
      ]
      // 本線へ直接つながる枝を先に見る（合流先の路線名を安定させる）。
      // stack は後入れ先出しなので、優先度の低い枝から積む
      nexts.sort((a, b) => Number(b.link) - Number(a.link) || a.lanes - b.lanes)
      for (const nx of nexts) {
        if (nx.kind === 'motorway') stack.push({ edge: nx, len: len + edge.length })
      }
    }
    if (!main) {
      this.entranceInfoByRamp.set(ramp.id, null)
      return null
    }
    // 合流先の名前・番号・行き先が欠けていれば、本線を少し先までたどって拾う
    let mainName = main.name
    let mainRef = main.ref
    let mainDest = main.dest
    let cur: Edge | undefined = main
    let scanned = 0
    const visited = new Set<number>()
    while (cur && scanned < 1500 && (!mainName || !mainRef || !mainDest) && !visited.has(cur.id)) {
      visited.add(cur.id)
      scanned += cur.length
      if (!mainName && cur.name) mainName = cur.name
      if (!mainRef && cur.ref) mainRef = cur.ref
      if (!mainDest && cur.dest) mainDest = cur.dest
      cur = cur.next
        .map((id) => net.allEdgeById(id))
        .filter((x): x is Edge => !!x && x.kind === 'motorway' && !x.link)
        .sort((a, b) => Number(b.name === mainName && !!mainName) - Number(a.name === mainName && !!mainName) || b.lanes - a.lanes)[0]
    }
    const x = ramp.xs[0]
    const z = ramp.zs[0]
    const jname = this.junctionNameNear(x, z)
    const info = this.exitInfoAt(x, z, jname)
    if (isRestAreaName(jname) || isRestAreaName(ramp.dest) || isRestAreaName(info?.name)) {
      this.entranceInfoByRamp.set(ramp.id, null)
      return null
    }
    const text = entranceText({
      junctionName: jname,
      infoName: info?.name,
      rampDest: ramp.dest,
      mainName,
      mainRef,
      mainDest,
    })
    const result = {
      main,
      text,
      en: signEnglish(info?.en) || englishOf(text.name) || undefined,
    }
    this.entranceInfoByRamp.set(ramp.id, result)
    return result
  }

  private *buildEntranceSteps(
    only?: { ids: ReadonlySet<number>; x: number; z: number; radius: number; candidates?: Edge[]; groundCandidates?: Edge[] },
  ): Generator<void, void, void> {
    const net = this.net
    yield* this.buildJunctionGridSteps()
    yield* this.buildEdgesFromSteps()
    yield* this.buildEntranceRampIndexSteps()
    const rampsByNode = this.entranceRampsByNode!
    // 進入方向ごとに、そこから行ける入口方向を集める
    const groups = new Map<number, { approach: Edge; entries: EntranceEntry[]; rampIds: Set<number> }>()
    const collect = (approach: Edge) => {
      if (!isEntranceApproach(approach) || approach.length < 10) return
      const ramps = rampsByNode.get(approach.to)
      if (!ramps?.length) return
      let group = groups.get(approach.id)
      if (!group) {
        group = { approach, entries: [], rampIds: new Set() }
        groups.set(approach.id, group)
      }
      for (const ramp of ramps) {
        if (group.rampIds.has(ramp.id)) continue
        const arrow = entranceArrow(angleDiff(headingAtEnd(approach), headingAtStart(ramp)))
        if (!arrow) continue
        const info = this.entranceInfo(ramp)
        if (!info) continue
        group.rampIds.add(ramp.id)
        const entry: EntranceEntry = {
          ...info.text,
          en: info.en,
          label: expresswayLabel(info.text.route) || undefined,
          arrow,
        }
        // 同じ進入方向で同じ案内が二重になるランプ（分離した入口車線等）は1方向にまとめる
        const dup = group.entries.some(
          (e) => e.arrow === entry.arrow && e.name === entry.name && e.route === entry.route && e.dest === entry.dest,
        )
        if (!dup) group.entries.push(entry)
      }
    }
    let scan = 0
    if (only) {
      for (const e of only.groundCandidates ?? []) {
        if (++scan % 1024 === 0) yield
        // 入口ランプの合流先探索は1件ごとに区切る（長い単一処理にしない）
        if (only.ids.has(e.id)) {
          collect(e)
          yield
        }
      }
      // 入口ランプ自体が新しく常駐した場合は、既存の一般道進入方向も探す
      // （通常は粗グラフでランプが常駐しているため、この走査はまれ）
      const addedRampNodes = new Set(
        (only.candidates ?? []).filter((e) => isEntranceRamp(e)).map((e) => e.from),
      )
      if (addedRampNodes.size) {
        scan = 0
        for (const e of net.groundEdges) {
          if (++scan % 2048 === 0) yield
          if (!addedRampNodes.has(e.to)) continue
          if (Math.hypot(e.cx - only.x, e.cz - only.z) - e.radius > only.radius + 500) continue
          collect(e)
          yield
        }
      }
    } else {
      for (const e of net.groundEdges) {
        if (++scan % 2048 === 0) yield
        // 入口ランプの開始ノードで終わる進入方向だけが対象（大半はここで落ちる）。
        // 合流先探索は1件ごとに区切る
        if (rampsByNode.has(e.to)) {
          collect(e)
          yield
        }
      }
    }

    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const arrowOrder = { left: 0, up: 1, right: 2 } as const
    for (const group of groups.values()) {
      yield
      if (!group.entries.length) continue
      const entries = [...group.entries]
        .sort((a, b) => arrowOrder[a.arrow] - arrowOrder[b.arrow] || a.route.localeCompare(b.route) || a.name.localeCompare(b.name))
        .slice(0, 3)
      const approach = group.approach
      let place = this.bluePlacement(approach, undefined, smp, 100, false)
      if (!place || place.dist < 25) {
        this.entranceSkippedOverlap++
        continue
      }
      const overlaps = (x: number, z: number, yaw: number, kinds: Kind[], dist: number): boolean => {
        let hit = false
        this.specsNear(x, z, dist, (sp) => {
          if (
            kinds.includes(sp.kind) &&
            Math.hypot(sp.x - x, sp.z - z) < dist &&
            Math.abs(angleDiff(sp.yaw, yaw)) < 0.5
          ) {
            hit = true
            return true
          }
          return false
        })
        return hit
      }
      // 同じ進入方向の入口案内が既にあれば二重に立てない（addEdges の再投入・分離車線）
      if (overlaps(place.x, place.z, place.yaw, ['entrance'], 45)) continue
      // 青看板・道路名看板と重なる場合は、もう少し手前へ逃がす。逃がせなければ
      // 板を重ねずに見送る（入口が近いこと自体は青看板の行き先でも分かる）
      if (overlaps(place.x, place.z, place.yaw, ['blue', 'blueDest'], 30)) {
        const farther = this.bluePlacement(approach, undefined, smp, 160, false)
        if (farther && farther.dist >= 130 && !overlaps(farther.x, farther.z, farther.yaw, ['blue', 'blueDest', 'entrance'], 30)) {
          place = farther
        } else {
          this.entranceSkippedOverlap++
          continue
        }
      }
      const header = entries.some((e) => e.header === '首都高速入口') ? '首都高速入口' : '高速入口'
      const distLabel = place.dist >= 60 ? `${Math.round(place.dist / 10) * 10}m先` : undefined
      const entrance: EntranceSign = { header, distLabel, entries }
      // 入口名・路線・方面・矢印を読む板なので、青看板より少し大きくする。
      // トンネル内は天井に収まる小型のまま（bluePlacement が縮小済み）
      const W = place.tunnel ? place.W : Math.min(7.6, Math.max(place.W * 1.35, 3.4 + entries.length * 1.5))
      const H = place.tunnel ? place.H : Math.max(place.H * 1.15, entries.length > 1 ? 2.6 : 2.3)
      const key =
        `e|${place.tunnel ? 't|' : ''}${header}|${distLabel ?? ''}|` +
        entries.map((e) => `${e.arrow}:${e.name}:${e.en ?? ''}:${e.route}:${e.ref}:${e.label ?? ''}:${e.dest}`).join('|')
      const placed = this.addSpecCrowd({
        kind: 'entrance',
        x: place.x,
        // 板を大きくした分だけ中心を上げ、下端の clearance を保つ
        y: place.y + (H - place.H) / 2,
        z: place.z,
        yaw: place.yaw,
        w: W,
        h: H,
        panels: [],
        entrance,
        poleZ: place.poleLateral - place.boardLateral,
        blueLanes: place.lanes,
        blueDist: place.dist,
        blueLateral: place.boardLateral,
        span: 0,
        tunnel: place.tunnel || undefined,
        priority: 85,
        crowdGroup: `entrance:${approach.id}`,
        key,
      })
      if (!placed) {
        this.entranceSkippedOverlap++
        continue
      }
      this.entranceCount++
      this.entranceDirectionCount += entries.length
    }
  }

  // ---------------------------------------------------------------
  // 青看板（片道2車線以上の道路が交わる信号交差点の案内標識）
  // ---------------------------------------------------------------
  private *buildBlueSignsSteps(
    only?: { ids: ReadonlySet<number>; x: number; z: number; radius: number; groundCandidates?: Edge[] },
  ): Generator<void, void, void> {
    const net = this.net
    // 名前付き信号の索引を先に刻んで作る（初回問い合わせで一括構築しない）
    yield* this.buildNamedSignalGridSteps()
    // 進入エッジ: 信号があり、ランプでない一般道。
    // 片道1車線でも、幹線（trunk〜secondary）や名前・路線番号のある道は
    // 交差する道として数える（名前のない細い道との交差だけでは出さない）
    const approaches: Edge[] = []
    let scan = 0
    for (const e of only?.groundCandidates ?? net.groundEdges) {
      if (++scan % 1024 === 0) yield
      if (
        (!only || only.ids.has(e.id) || Math.hypot(e.cx - only.x, e.cz - only.z) - e.radius <= only.radius + 120) &&
        (e.signal >= 0 || e.innerSignal) &&
        !e.link &&
        (e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary' || e.kind === 'tertiary') &&
        (e.simLanes >= 2 || e.kind !== 'tertiary' || e.name !== '' || e.ref !== '')
      ) {
        approaches.push(e)
      }
    }
    // 進入エッジの終点は交差点ごとに分かれている（停止線の位置）ので、
    // 終点が45m以内のものを1つの交差点としてまとめる
    const parent = approaches.map((_, i) => i)
    const compSize = new Int32Array(approaches.length).fill(1)
    // union-find は反復でたどる。再帰だと橋渡し順の挿入で parent 鎖が
    // 橋渡し回数に比例して伸び、数万件でスタックが溢れる（実測で再現）。
    // union by size で深さ自体も対数級に抑える
    const find = (i: number): number => {
      let root = i
      while (parent[root] !== root) root = parent[root]
      while (parent[i] !== root) {
        const next = parent[i]
        parent[i] = root
        i = next
      }
      return root
    }
    const union = (a: number, b: number): void => {
      let ra = find(a)
      let rb = find(b)
      if (ra === rb) return
      if (compSize[ra] < compSize[rb]) [ra, rb] = [rb, ra]
      parent[rb] = ra
      compSize[ra] += compSize[rb]
    }
    const CELL = 45
    const grid = new Map<number, number[]>()
    for (let i = 0; i < approaches.length; i++) {
      if (i % 512 === 1023) yield
      const e = approaches[i]
      const n = e.pointCount - 1
      const cx = Math.floor(e.xs[n] / CELL)
      const cz = Math.floor(e.zs[n] / CELL)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const j of grid.get((cx + dx + 32768) * 65536 + (cz + dz + 32768)) ?? []) {
            const o = approaches[j]
            const m = o.pointCount - 1
            if (Math.hypot(e.xs[n] - o.xs[m], e.zs[n] - o.zs[m]) < CELL) {
              union(i, j)
            }
          }
        }
      }
      const k = (cx + 32768) * 65536 + (cz + 32768)
      ;(grid.get(k) ?? grid.set(k, []).get(k)!).push(i)
    }
    const clusters = new Map<number, Edge[]>()
    for (let i = 0; i < approaches.length; i++) {
      if (i % 1024 === 1023) yield
      const r = find(i)
      ;(clusters.get(r) ?? clusters.set(r, []).get(r)!).push(approaches[i])
    }

    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const blueExitIds = new Set(this.blueExitEdges.map((e) => e.id))
    // 同じ流出エッジの行き先探索を交差点ごとに繰り返さないための覚え
    // （この実行の中だけ。タイル追加で先の道路が増えたら作り直す）
    const destCache = new Map<string, BlueDest>()
    const distCache = new Map<string, BlueDistanceRow[]>()
    let clusterScan = 0
    for (const cluster of clusters.values()) {
      if (++clusterScan % 2 === 0) yield
      if (only && !cluster.some((e) => only.ids.has(e.id))) continue
      // 進入方向ごとにまとめる（中央分離帯のある道路は同じ方向に2本ある）。
      // 方向が24度以内のものは同じ腕の候補として集め、その中で終点が
      // 進行方向に20m以内で連なるものは「近接した交差点」として1枚に統合する。
      // 中央分離帯を挟んで交差点が分かれていると、手前側の看板が左折だけを
      // 案内したり、右折案内の看板が分離帯の中に立ったりするため、
      // 統合した看板は手前側（最も上流）の進入エッジに置き、奥側で曲がる
      // 方向の行き先も含める。20mより離れた同方向の交差点は別々に扱う
      interface Arm {
        /** 看板を置く代表（最も手前側）の進入エッジ */
        edge: Edge
        heading: number
        /** 統合した進入エッジ全部（行き先は全員分を集める） */
        approaches: Edge[]
        /** 統合した中での最大車線数（板の大きさと対象判定に使う） */
        lanes: number
      }
      const byHeading: { heading: number; edges: Edge[] }[] = []
      for (const e of [...cluster].sort((a, b) => b.simLanes - a.simLanes || b.length - a.length)) {
        const heading = headingAtEnd(e)
        const group = byHeading.find((g) => Math.abs(angleDiff(g.heading, heading)) < 0.42)
        if (group) group.edges.push(e)
        else byHeading.push({ heading, edges: [e] })
      }
      const arms: Arm[] = []
      for (const group of byHeading) {
        const hx = Math.cos(group.heading)
        const hz = Math.sin(group.heading)
        const proj = (e: Edge) => {
          const n = e.pointCount - 1
          return e.xs[n] * hx + e.zs[n] * hz
        }
        // 代表は従来どおり車線の多い方（対象判定と板の大きさの基準）。
        // 代表の終点から進行方向に20m以内にある進入エッジを統合し、
        // 看板はその中で最も手前側の進入エッジに置く。20mより離れた
        // 同方向の進入エッジは従来どおり代表に吸収されて看板は増えない
        // 交差点の内側の区間（中央分離帯を渡る所）は、看板が分離帯の中に立つので代表にしない
        const representative = group.edges.find((e) => !e.innerSignal) ?? group.edges[0]
        const merged = group.edges
          .filter((e) => Math.abs(proj(e) - proj(representative)) <= 20)
          .sort((a, b) => proj(a) - proj(b))
        const edge = merged[0]
        arms.push({
          edge,
          heading: headingAtEnd(edge),
          approaches: merged,
          lanes: Math.max(...group.edges.map((e) => e.simLanes)),
        })
      }
      // 対象は、腕が3つ以上あって交わる腕の組（35°〜145°）があり、
      // 片道2車線以上の腕が2つ以上ある交差点。交わる道が片道1車線の
      // 幹線や名前のある道でも対象になる（直進だけの信号や、
      // 名前のない細い道との交差は出さない）
      if (arms.length < 3) continue
      if (arms.filter((a) => a.lanes >= 2).length < 2) continue
      let crossing = false
      for (let i = 0; i < arms.length && !crossing; i++) {
        for (let j = i + 1; j < arms.length; j++) {
          const d = Math.abs(angleDiff(arms[i].heading, arms[j].heading))
          if (d > 0.61 && d < 2.53) crossing = true // 35°〜145°
        }
      }
      if (!crossing) continue
      this.blueJunctions++
      for (const arm of arms) {
        if (arm.approaches.length > 1) {
          this.blueMergedGroups++
          this.blueMergedApproaches += arm.approaches.length - 1
        }
        // 通過直後の路線番号標識のために、流出方向を全部集めておく
        // （看板を出さない1車線 tertiary の進入方向からの流出も含める）
        for (const approach of arm.approaches) {
          for (const id of approach.next) {
            const e = net.allEdgeById(id)
            if (!e || e.kind === 'motorway' || e.link) continue
            if (Math.abs(angleDiff(arm.heading, headingAtStart(e))) > 2.6) continue // Uターン
            if (!blueExitIds.has(e.id)) {
              blueExitIds.add(e.id)
              this.blueExitEdges.push(e)
            }
          }
        }
        // 看板は片道2車線以上の進入方向と、片道1車線でも幹線
        // （trunk〜secondary）の進入方向に出す。1車線の tertiary 側には出さない。
        // 統合した場合は、どれか1つでも条件を満たせば出す
        if (!arm.approaches.some((e) => e.simLanes >= 2 || e.kind !== 'tertiary')) continue
        const armSpecs = yield* this.blueSpecForSteps(
          arm.edge, arm.heading, smp, arm.approaches, arm.lanes, destCache, distCache,
        )
        for (const spec of armSpecs) {
          // 重複判定は空間索引で引く（従来は全標識走査だった）
          let dup = false
          this.specsNear(spec.x, spec.z, 6, (sp) => {
            if (
              sp.kind === spec.kind &&
              sp.key === spec.key &&
              Math.hypot(sp.x - spec.x, sp.z - spec.z) < 6 &&
              Math.abs(angleDiff(sp.yaw, spec.yaw)) < 0.2
            ) {
              dup = true
              return true
            }
            return false
          })
          if (dup) continue
          // 本標識を先に置き、予告は重なれば間引く（優先度は blueSpecForSteps 側）。
          // 件数は実際に置けた分だけ数える
          if (this.addSpecCrowd(spec)) {
            if (spec.blue?.advance300) this.blueAdvanceCount++
            if (spec.tunnel) this.blueTunnelCount++
          }
        }
        // 1進入方向ぶん（行き先探索＋配置判定）で区切る
        yield
      }
    }
  }

  /**
   * 1つの進入方向分の青看板（交差点の30m手前、歩道側の支柱から片持ち）と、
   * 条件を満たせば予告青看板。行き先探索・距離標識・配置判定を区切って
   * yield する（1進入方向ぶんを単一の長い処理にしない）
   */
  private *blueSpecForSteps(
    approach: Edge,
    heading: number,
    smp: { x: number; y: number; z: number; dx: number; dz: number; grade: number },
    /** 20m以内で統合した進入エッジ全部（行き先は全員分を集める） */
    merged: Edge[] = [approach],
    /** 板の大きさに使う車線数（統合した中での最大） */
    lanesOverride?: number,
    /** 同じ実行の中での行き先探索の覚え（流出エッジ＋直進かどうか） */
    destCache?: Map<string, BlueDest>,
    distCache?: Map<string, BlueDistanceRow[]>,
  ): Generator<void, Spec[], void> {
    const net = this.net
    // 交差点から出ていく方向を直進・左折・右折に分ける。
    // 近接交差点を統合した場合は、奥側の交差点で曲がる方向も含める
    const exits: { edge: Edge; angle: number }[] = []
    const seenExit = new Set<number>()
    // 常時禁止（右左折禁止・指定方向外）の流出は案内しない。
    // 規制標識（RegSigns）は禁止を出しているのに青看板がその方向を案内する
    // 矛盾を防ぐ。時間帯規制は時刻で可否が変わるため除外しない。
    // 統合した進入エッジのどれかから行ける方向は案内する
    for (const from of merged) {
      for (const id of from.next) {
        const e = net.allEdgeById(id)
        if (!e || e.kind === 'motorway' || e.link || seenExit.has(e.id)) continue
        // その流出へ実際に進める進入エッジだけを禁止判定の対象にする
        // （進めない進入エッジに禁止が無いことを根拠に案内しない）
        const banSources = merged.filter((m) => m.next.includes(e.id)).map((m) => m.turnBans)
        if (!exitGuidableFromAny(banSources, e.id)) continue
        const angle = angleDiff(heading, headingAtStart(e))
        if (Math.abs(angle) > 2.6) continue // Uターン
        seenExit.add(e.id)
        exits.push({ edge: e, angle })
      }
    }
    // 1つの流出は直進・左折・右折のどれか1つにだけ入れる。従来は範囲が
    // 重なっていて、斜めの流出が直進と左折の両方に同じ行き先で出ていた
    const pick = (bucket: 'straight' | 'left' | 'right', target: number): Edge | undefined =>
      exits
        .filter((x) => blueExitBucket(x.angle) === bucket)
        .sort((a, b) => Math.abs(a.angle - target) - Math.abs(b.angle - target))[0]?.edge
    const straightEdge = pick('straight', 0)
    const leftEdge = pick('left', -Math.PI / 2)
    const rightEdge = pick('right', Math.PI / 2)
    if (!straightEdge && !leftEdge && !rightEdge) return []
    yield
    const destOf = (exit: Edge, straight: boolean): BlueDest => {
      const key = `${exit.id}|${straight ? 1 : 0}`
      const hit = destCache?.get(key)
      if (hit) return hit
      const made = this.blueDestOf(exit, straight)
      destCache?.set(key, made)
      return made
    }
    const blue: BlueSign = {
      straight: straightEdge ? destOf(straightEdge, true) : undefined,
      left: leftEdge ? destOf(leftEdge, false) : undefined,
      right: rightEdge ? destOf(rightEdge, false) : undefined,
    }
    // 直進のみの看板は、十字矢印ではなく距離標識風（左に上向き矢印と
    // シールド、右に行き先＋距離を複数段）にする
    if (straightEdge && !leftEdge && !rightEdge) {
      const key = `${straightEdge.id}|${approach.id}`
      const hit = distCache?.get(key)
      if (hit) blue.distance = hit
      else {
        blue.distance = this.blueDistanceRows(straightEdge, approach, blue.straight)
        distCache?.set(key, blue.distance)
      }
    }
    // 横矢印中央の帯: 交差する道路（左折先・右折先）の名前。
    // 走っている道路の名前ではない。左右で名前が違う場合は帯を左右に分けて
    // それぞれの名前を出す（実物の方向案内標識でも交差道路名は横矢印上に置く）
    const approachName = cleanRoadName(approach.name)
    const crossName = (exit?: Edge): string | undefined => {
      if (!exit) return undefined
      let cur: Edge | undefined = exit
      let dist = 0
      const visited = new Set<number>()
      for (let hop = 0; cur && hop < 8 && dist < 400 && !visited.has(cur.id); hop++) {
        visited.add(cur.id)
        const name = cleanRoadName(cur.name)
        if (name.length >= 3 && name !== approachName) return name
        dist += cur.length
        const heading = headingAtEnd(cur)
        const next: Edge | undefined = cur.next
          .map((id) => net.allEdgeById(id))
          .filter((e): e is Edge => !!e && e.kind !== 'motorway' && !e.link)
          .sort((a, b) => Math.abs(angleDiff(heading, headingAtStart(a))) - Math.abs(angleDiff(heading, headingAtStart(b))))[0]
        if (!next || Math.abs(angleDiff(heading, headingAtStart(next))) > 0.7) break
        cur = next
      }
      return undefined
    }
    yield
    blue.crossNameLeft = crossName(leftEdge)
    blue.crossNameRight = crossName(rightEdge)
    // 直進シールドの補完用に、走っている道路の番号だけは保持する
    const ref = numericRef(approach.ref)
    if (ref) {
      blue.roadRef = ref
      blue.roadNational = isNational(approach.name, ref)
    }
    // 行き先・道路名・シールドなど表示できる内容が何もない看板は出さない
    // （矢印だけの看板になるため。直進のみで距離標識の行き先も取れなかったものを含む）
    const hasContent =
      [blue.straight, blue.left, blue.right].some((d) => d && (d.text || d.ref)) ||
      (blue.distance?.some((r) => r.text) ?? false) ||
      blue.crossNameLeft ||
      blue.crossNameRight ||
      blue.roadRef
    if (!hasContent) {
      this.blueEmptySkipped++
      return []
    }
    if (blue.crossNameLeft && blue.crossNameRight) {
      this.blueCrossNameCounts[blue.crossNameLeft === blue.crossNameRight ? 'same' : 'different']++
    } else if (blue.crossNameLeft || blue.crossNameRight) this.blueCrossNameCounts.oneSide++
    else this.blueCrossNameCounts.none++
    yield
    const place = this.bluePlacement(approach, lanesOverride, smp)
    if (!place) return []
    const { W, H, poleLateral, boardLateral, lanes, dist } = place
    const key =
      'b|' +
      [blue.crossNameLeft ?? '', blue.crossNameRight ?? '', blue.roadRef ?? '']
        .concat(
          [blue.straight, blue.left, blue.right].map((d) =>
            d ? `${d.text}/${d.ref ?? ''}/${d.national ? 'n' : 'p'}` : '-',
          ),
        )
        .concat(
          blue.distance
            ? ['dist:' + blue.distance.map((r) => `${r.text}/${r.km?.toFixed(2) ?? ''}`).join(',')]
            : [],
        )
        .join('|')
    const spec: Spec = {
      kind: 'blue',
      x: place.x,
      y: place.y,
      z: place.z,
      yaw: place.yaw,
      w: W,
      h: H,
      panels: [],
      blue,
      poleZ: poleLateral - boardLateral,
      blueLanes: lanes,
      blueDist: dist,
      blueLateral: boardLateral,
      span: 0,
      tunnel: place.tunnel || undefined,
      priority: 90,
      crowdGroup: `blue:${approach.id}`,
      key: place.tunnel ? `${key}|t` : key,
    }
    const specs = [spec]
    yield
    // 予告青看板: 青看板から更に300m手前まで信号が1つもなく、300m手前の
    // 地点が同じ道路の続きにある場合だけ、同じ内容＋「この先300m」を出す。
    // 距離標識風の場合は段の距離に0.3kmを足す
    const advPlace = this.bluePlacement(approach, lanesOverride, smp, dist + BLUE_ADVANCE_DIST, true)
    if (advPlace) {
      const advBlue: BlueSign = {
        ...blue,
        advance300: true,
        distance: blue.distance?.map((r) => ({
          ...r,
          km: r.km !== undefined ? r.km + BLUE_ADVANCE_DIST / 1000 : undefined,
        })),
      }
      specs.push({
        kind: 'blue',
        x: advPlace.x,
        y: advPlace.y,
        z: advPlace.z,
        yaw: advPlace.yaw,
        w: advPlace.W,
        h: advPlace.H,
        panels: [],
        blue: advBlue,
        poleZ: advPlace.poleLateral - advPlace.boardLateral,
        blueLanes: advPlace.lanes,
        blueDist: advPlace.dist,
        blueLateral: advPlace.boardLateral,
        span: 0,
        tunnel: advPlace.tunnel || undefined,
        // 予告は本標識より優先度を下げ、重なれば予告から間引く
        priority: 40,
        crowdGroup: `blue:${approach.id}`,
        key: `${key}|adv300${advPlace.tunnel ? '|t' : ''}`,
      })
    }
    return specs
  }

  /**
   * 青看板・道路名看板の共通の配置。交差点の30m手前（エッジが細切れなので
   * prev を遡る。手前の信号交差点を越える場合はその交差点の先に寄せ、
   * 15m未満しか取れない場合は置かない）に、車線数連動の大きさで置く。
   * exact=true（予告青看板）は targetDist ちょうどの地点に置く場合だけ
   * 成功とし、途中に信号交差点がある・道路の続きが途切れる・大きく
   * 曲がる・細い道に変わる場合は置かない。
   * 1車線: 基準サイズのまま、板の左端が支柱中心から0.25m車道側の位置より
   * 2m道路中央へ寄せる。2車線: 1.2倍、3車線: 1.44倍で、板の中心を道路の
   * ちょうど中央に置く。4車線以上: 大きさは3車線分で頭打ち、板の中心は
   * 左から数えて2車線目と3車線目の境界。支柱は歩道側（道路の左脇）
   */
  private bluePlacement(
    approach: Edge,
    lanesOverride: number | undefined,
    smp: { x: number; y: number; z: number; dx: number; dz: number; grade: number },
    targetDist: number = BLUE_DIST,
    exact: boolean = false,
  ): {
    x: number
    y: number
    z: number
    yaw: number
    W: number
    H: number
    poleLateral: number
    boardLateral: number
    lanes: number
    dist: number
    /** 置く場所がトンネル内（小型看板にする） */
    tunnel: boolean
  } | null {
    const net = this.net
    let cur: Edge = approach
    let remain = targetDist
    let walked = 0
    while (remain > cur.length) {
      remain -= cur.length
      walked += cur.length
      const candidates = cur.prev
        .map((id) => net.allEdgeById(id))
        .filter((e): e is Edge => !!e && e.kind !== 'motorway' && !e.link && (exact || (e.signal < 0 && !e.innerSignal)))
      if (!candidates.length) {
        if (exact) return null
        break
      }
      // 続きの道路は、真っ直ぐで同じ名前・路線番号のものを優先する
      const score = (e: Edge) =>
        Math.abs(angleDiff(headingAtStart(cur), headingAtEnd(e))) -
        (exact && cur.name && e.name === cur.name ? 0.3 : 0) -
        (exact && cur.ref && e.ref === cur.ref ? 0.3 : 0)
      candidates.sort((a, b) => score(a) - score(b) || b.simLanes - a.simLanes)
      const prev = candidates[0]
      if (exact) {
        // 途中に信号交差点がある、大きく曲がる、細い道に変わる場合は置かない
        if (prev.signal >= 0 || prev.innerSignal) return null
        if (Math.abs(angleDiff(headingAtStart(cur), headingAtEnd(prev))) > 0.9) return null
        if (!['trunk', 'primary', 'secondary', 'tertiary'].includes(prev.kind)) return null
      }
      cur = prev
    }
    let at = Math.max(0, cur.length - remain)
    // 支柱が交差点の中・ほかの道路の車道の上・中央分離帯の中に立つ所は、立てられる所まで 20m まで手前へ下げる
    // （予告看板は位置が決まっているので動かさない。橋・トンネルは平面で判定できないので見ない）
    if (!exact && !cur.bridge && !cur.tunnel) {
      for (let back = 0; back <= 20 && back <= at; back += 2) {
        net.sample(cur, at - back, -(cur.width / 2 + 0.7), smp)
        if (junctionsOf(net).contains(smp.x, smp.z) || roadsideBlock(net, smp.x, smp.z)) continue
        at -= back
        break
      }
    }
    const dist = walked + (cur.length - at) // 交差点までの距離（手前の信号に寄せた場合は30m未満）
    if (exact) {
      if (Math.abs(dist - targetDist) > 0.01) return null
      // 交差点のすぐ先（上流側の交差点の出口付近）に立つ場合は置かない
      if (at < 5 && cur.prev.some((id) => { const pe = net.allEdgeById(id); return !!pe && (pe.signal >= 0 || pe.innerSignal) })) return null
    } else if (dist < BLUE_DIST / 2) return null
    const lanes = lanesOverride ?? approach.simLanes
    const scale = lanes >= 2 ? Math.pow(1.2, Math.min(lanes, 3) - 1) : 1
    let W = BLUE_W * scale
    let H = BLUE_H * scale
    // トンネル内は天井に収まる小型看板にする（縦横同率に縮小。支柱は壁の外に
    // なってしまうため立てず、天井から吊るす。create 側で切り替える）
    const tunnel = this.underCeiling(cur, at)
    if (tunnel && H > TUNNEL_SIGN_H) {
      W *= TUNNEL_SIGN_H / H
      H = TUNNEL_SIGN_H
    }
    const centerY = tunnel
      ? TUNNEL_SIGN_BOTTOM + H / 2 // 板の下端は路面から4.4m、上端は天井の0.1m下
      : BLUE_CLEARANCE + H / 2 // 板の下端は路面から5.1m（最低5m以上）
    const poleLateral = -(cur.width / 2 + 0.7)
    const carriageway = approach.oneway ? approach.width : approach.width / 2
    const laneBoundary = -approach.width / 2 + (carriageway / lanes) * 2
    const boardLateral = lanes >= 4 ? laneBoundary : lanes >= 2 ? 0 : poleLateral + 0.25 + W / 2 + 2
    net.sample(cur, at, boardLateral, smp)
    return {
      x: smp.x,
      y: smp.y + centerY,
      z: smp.z,
      yaw: Math.atan2(-smp.dz, smp.dx),
      W,
      H,
      poleLateral,
      boardLateral,
      lanes,
      dist,
      tunnel,
    }
  }

  /**
   * 進む先の行き先を作る。destination があればそれ、直進はその先の
   * 名前付き信号交差点名、なければ道路名。路線番号は進む先から拾う。
   * どれも取れなければ text は空（矢印だけ出す）
   */
  private blueDestOf(exit: Edge, straight: boolean): BlueDest {
    const net = this.net
    let name = ''
    let ref = ''
    let national = false
    let signalName = ''
    let cur: Edge | undefined = exit
    let dist = 0
    const maxDist = straight ? 1200 : 600
    for (let hop = 0; cur && hop < 12 && dist < maxDist; hop++) {
      if (!name && cur.name) name = cur.name
      if (!ref) {
        ref = numericRef(cur.ref)
        if (ref) national = isNational(cur.name || name, ref)
      }
      dist += cur.length
      // その先の名前付き信号交差点（直進の行き先地名に使う）
      if (straight && !signalName && dist > 150) {
        const n = cur.pointCount - 1
        signalName = this.namedSignalNear(cur.xs[n], cur.zs[n], 30)
      }
      if (name && ref && (!straight || signalName)) break
      // 次はなるべく真っ直ぐで、同じ名前・番号の道路をたどる
      const heading = headingAtEnd(cur)
      const nexts: Edge[] = cur.next
        .map((id) => net.allEdgeById(id))
        .filter((e): e is Edge => !!e && e.kind !== 'motorway' && !e.link)
        .sort((a, b) => {
          const score = (e: Edge) =>
            Math.abs(angleDiff(heading, headingAtStart(e))) -
            (name && e.name === name ? 0.5 : 0) -
            (ref && numericRef(e.ref) === ref ? 0.5 : 0)
          return score(a) - score(b)
        })
      const next = nexts[0]
      if (!next || Math.abs(angleDiff(heading, headingAtStart(next))) > 1.2) break
      cur = next
    }
    const destTag = exit.dest.split(/[;|]/)[0]?.trim() ?? ''
    let text = destTag || (straight ? signalName : '') || cleanRoadName(name)
    if (text.length > 9) text = text.slice(0, 9)
    return {
      text,
      en: text ? englishOf(text) || undefined : undefined,
      ref: ref || undefined,
      national: ref ? national : undefined,
    }
  }

  /**
   * 直進のみの青看板に出す、距離標識風の行き先（遠い順に最大3段）。
   * 道路を直進方向にたどり、途中の名前付き信号交差点を距離とともに集めて、
   * 近い・中くらい・遠い、の間隔が空くように選ぶ。集まらなければ
   * 直進の行き先1段だけにする。
   */
  private blueDistanceRows(exit: Edge, approach: Edge, straight?: BlueDest): BlueDistanceRow[] {
    const net = this.net
    const name = exit.name || approach.name
    const ref = numericRef(exit.ref) || numericRef(approach.ref)
    const candidates: { text: string; en?: string; dist: number }[] = []
    const seen = new Set<string>()
    const visited = new Set<number>()
    let cur: Edge | undefined = exit
    let dist = BLUE_DIST // 看板は交差点の30m手前
    for (let hop = 0; cur && hop < 80 && dist < 8000; hop++) {
      if (visited.has(cur.id)) break
      visited.add(cur.id)
      dist += cur.length
      const n = cur.pointCount - 1
      const sig = this.namedSignalInfoNear(cur.xs[n], cur.zs[n], 30)
      if (
        sig &&
        dist >= 250 &&
        sig.name.length >= 2 &&
        sig.name.length <= 8 &&
        !seen.has(sig.name)
      ) {
        seen.add(sig.name)
        candidates.push({ text: sig.name, en: sig.en, dist })
      }
      const heading = headingAtEnd(cur)
      const nexts: Edge[] = cur.next
        .map((id) => net.allEdgeById(id))
        .filter((e): e is Edge => !!e && e.kind !== 'motorway' && !e.link && !visited.has(e.id))
        .sort((a, b) => {
          const score = (e: Edge) =>
            Math.abs(angleDiff(heading, headingAtStart(e))) -
            (name && e.name === name ? 0.5 : 0) -
            (ref && numericRef(e.ref) === ref ? 0.5 : 0)
          return score(a) - score(b)
        })
      const next = nexts[0]
      if (!next || Math.abs(angleDiff(heading, headingAtStart(next))) > 1.2) break
      cur = next
    }
    // 近い・中くらい・遠いの目安距離に近いものを、間隔を空けて選ぶ
    const picked: typeof candidates = []
    for (const target of [500, 1500, 3500]) {
      const pool = candidates.filter(
        (c) => !picked.includes(c) && picked.every((p) => Math.abs(p.dist - c.dist) >= 500),
      )
      if (!pool.length) break
      pool.sort(
        (a, b) =>
          Math.abs(Math.log(a.dist / target)) +
            Math.max(0, [...a.text].length - 5) * 0.08 -
            (Math.abs(Math.log(b.dist / target)) + Math.max(0, [...b.text].length - 5) * 0.08),
      )
      picked.push(pool[0])
    }
    // 3段に満たなければ、間隔の空いた残りの候補で補う（遠い方から）
    for (const c of [...candidates].sort((a, b) => b.dist - a.dist)) {
      if (picked.length >= 3) break
      if (picked.includes(c)) continue
      if (picked.every((p) => Math.abs(p.dist - c.dist) >= 350)) picked.push(c)
    }
    if (!picked.length) {
      // 名前付き交差点が集まらなければ、直進の行き先（なければ道路名）を1段だけ出す
      const text = straight?.text || cleanRoadName(name)
      return text ? [{ text, en: straight?.en || englishOf(text) || undefined }] : []
    }
    // 実写の距離標識は遠い行き先が上、近い行き先が下
    return picked
      .sort((a, b) => b.dist - a.dist)
      .map((c) => ({
        text: c.text,
        en: c.en || englishOf(c.text) || undefined,
        km: c.dist / 1000,
      }))
  }

  // 名前付き信号は格子索引で引く。以前は青看板の行き先探索のたびに
  // 全件（2026-12-24実測18,325件）を線形探索していて、常駐分だけで
  // 約59,678回×全件となり青看板生成の大半（VM実測約33秒）を占めていた。
  // 問い合わせ半径は30mなので100m格子の近傍9セルだけ見れば足りる
  private namedSignalGrid: Map<number, { x: number; z: number; name: string; en?: string; order: number }[]> | null = null
  private *buildNamedSignalGridSteps(): Generator<void, void, void> {
    if (this.namedSignalGrid) return
    const grid = new Map<number, { x: number; z: number; name: string; en?: string; order: number }[]>()
    let order = 0
    let scan = 0
    for (const p of this.net.points) {
      if (++scan % 2048 === 0) yield
      if (p.kind !== 'traffic_signals' || !p.name) continue
      const item = { x: p.x, z: p.z, name: p.name, en: p.en, order: order++ }
      const key = GuideSigns.gridKey(p.x, p.z, 100)
      ;(grid.get(key) ?? grid.set(key, []).get(key)!).push(item)
    }
    this.namedSignalGrid = grid
  }
  private namedSignalInfoNear(
    x: number,
    z: number,
    r: number,
  ): { name: string; en?: string } | null {
    const CELL = 100
    if (!this.namedSignalGrid) {
      // 通常は buildBlueSignsSteps が刻んで作る。未構築でも従来どおり答える
      const gen = this.buildNamedSignalGridSteps()
      while (!gen.next().done) { /* 同期で最後まで */ }
    }
    let best: { name: string; en?: string } | null = null
    let bestOrder = Infinity
    let bd = r
    const cx0 = Math.floor((x - r) / CELL)
    const cx1 = Math.floor((x + r) / CELL)
    const cz0 = Math.floor((z - r) / CELL)
    const cz1 = Math.floor((z + r) / CELL)
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        for (const p of this.namedSignalGrid!.get((cx + 32768) * 65536 + (cz + 32768)) ?? []) {
          const d = Math.hypot(p.x - x, p.z - z)
          // 同距離は従来の全件走査と同じく先に出たものを残す
          if (d < bd || (d === bd && p.order < bestOrder)) {
            bd = d
            bestOrder = p.order
            best = { name: p.name, en: p.en }
          }
        }
      }
    }
    return best
  }

  private namedSignalNear(x: number, z: number, r: number): string {
    return this.namedSignalInfoNear(x, z, r)?.name ?? ''
  }

  // ---------------------------------------------------------------
  // 路線番号看板（国道・都道・首都高速）
  // ---------------------------------------------------------------
  /**
   * 道路沿いに一定間隔で路線番号看板を立てる。
   *   一般道（国道・都道）… 進む向きの左脇に約400mおき。重複区間（ref が「4;5」など）は
   *                          シールドを2枚まで重ねる。都道は路線名の補助標識を下に付ける
   *   首都高速            … 左の壁の上に約500mおき（ランプには立てない）
   *   トンネル内          … 左脇の位置のままだと壁の外側に出て見えなくなるため、
   *                          看板一枚分（壁に埋まる分はさらに）内側へ寄せて立てる
   * 候補は100mごとに置き、同じ看板が同じ向きで間隔未満の距離にあれば捨てることで、
   * エッジが細切れでも間隔がそろう。青看板・緑看板の近く（40m以内）には立てない。
   */
  private *buildRouteSignsSteps(): Generator<void, void, void> {
    const net = this.net
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    // 番号や名前が欠けたエッジのために、路線名⇔番号の対応をデータ全体から作る
    // （例: ref のない「首都高速都心環状線」→ C1、name のない ref=C1 → 都心環状線）
    const refOfName = new Map<string, Map<string, number>>()
    const nameOfRef = new Map<string, Map<string, number>>()
    const tally = (m: Map<string, Map<string, number>>, k: string, v: string, len: number) => {
      if (!k || !v) return
      const inner = m.get(k) ?? m.set(k, new Map()).get(k)!
      inner.set(v, (inner.get(v) ?? 0) + len)
    }
    let scan = 0
    for (const e of net.edges) {
      if (++scan % 2048 === 0) yield
      if (e.kind !== 'motorway' || e.link) continue
      tally(refOfName, e.name, e.ref, e.length)
      tally(nameOfRef, e.ref, e.name, e.length)
    }
    const bestOf = (m: Map<string, Map<string, number>>, k: string): string => {
      let best = ''
      let bl = 0
      for (const [v, len] of m.get(k) ?? []) {
        if (len > bl) {
          bl = len
          best = v
        }
      }
      return best
    }

    // 置いた看板の場所（同じ看板・同じ向きの間隔チェックと、看板同士の重なり回避）。
    // 間隔チェックは従来、同じ看板の全設置場所を候補ごとに走査していた
    // （候補数×設置数）。500m格子で近傍だけ見る形に替える（最大間隔460m）
    const placedGrid = new Map<number, { key: string; x: number; z: number; fx: number; fz: number }[]>()
    const allPlaced = new Map<number, { x: number; z: number }[]>()
    const nearPlaced = (x: number, z: number): boolean => {
      const cx = Math.floor(x / 50)
      const cz = Math.floor(z / 50)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const p of allPlaced.get((cx + dx + 32768) * 65536 + (cz + dz + 32768)) ?? []) {
            if (Math.hypot(p.x - x, p.z - z) < 12) return true
          }
        }
      }
      return false
    }
    // 既存の青看板・緑看板の近くには立てない（計画済み標識の索引をそのまま使う）
    const nearGuide = (x: number, z: number): boolean => {
      let hit = false
      this.specsNear(x, z, 40, (sp) => {
        if (
          (sp.kind === 'blue' || sp.kind === 'green' || sp.kind === 'blueDest' || sp.kind === 'entrance') &&
          Math.hypot(sp.x - x, sp.z - z) < 40
        ) {
          hit = true
          return true
        }
        return false
      })
      return hit
    }

    // 看板内容のキーは route オブジェクトごとに覚える（候補ごとに文字列を作らない）
    const routeKeyCache = new WeakMap<RouteSign, string>()
    const tryPlace = (
      e: Edge,
      s: number,
      lateral: number,
      route: RouteSign,
      w: number,
      h: number,
      centerY: number,
      gap: number,
      opts: { ignoreGuide?: boolean; tunnel?: boolean } = {},
    ): boolean => {
      net.sample(e, s, lateral, smp)
      let key = routeKeyCache.get(route)
      if (key === undefined) {
        key =
          'r|' +
          route.shields.map((sh) => `${sh.kind}:${sh.ref}:${sh.label ?? ''}:${sh.pref ?? ''}`).join('+') +
          '|' +
          (route.aux ?? '')
        routeKeyCache.set(route, key)
      }
      // 同じ看板が同じ向きで gap 未満の距離にあれば立てない（近傍格子だけ見る）
      const cell = 500
      const cx = Math.floor(smp.x / cell)
      const cz = Math.floor(smp.z / cell)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const p of placedGrid.get((cx + dx + 32768) * 65536 + (cz + dz + 32768)) ?? []) {
            if (p.key !== key) continue
            if (p.fx * smp.dx + p.fz * smp.dz > 0.6 && Math.hypot(p.x - smp.x, p.z - smp.z) < gap) return false
          }
        }
      }
      // 別の路線の看板と重なる場所（交差点の角など）にも立てない
      if (nearPlaced(smp.x, smp.z)) return false
      if (!opts.ignoreGuide && nearGuide(smp.x, smp.z)) return false
      const pk = (cx + 32768) * 65536 + (cz + 32768)
      ;(placedGrid.get(pk) ?? placedGrid.set(pk, []).get(pk)!).push({
        key, x: smp.x, z: smp.z, fx: smp.dx, fz: smp.dz,
      })
      const ak = GuideSigns.gridKey(smp.x, smp.z, 50)
      ;(allPlaced.get(ak) ?? allPlaced.set(ak, []).get(ak)!).push({ x: smp.x, z: smp.z })
      this.routeCounts[route.shields[0].kind]++
      if (opts.tunnel) this.routeTunnelCount++
      this.addSpec({
        kind: 'route',
        x: smp.x,
        y: smp.y + centerY,
        z: smp.z,
        yaw: Math.atan2(-smp.dz, smp.dx),
        w,
        h,
        panels: [],
        route,
        span: 0,
        tunnel: opts.tunnel || undefined,
        key,
      })
      return true
    }

    // 設置位置の都道府県（行政界データで判定。県境をまたぐ道路でも
    // 標識ごとに所在地の県名になる）
    const prefAt = (e: Edge, s: number): string | undefined => {
      if (!this.boundaries) return undefined
      const t = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      net.sample(e, s, 0, t)
      return this.boundaries.areaAt(t.x, t.z)?.prefecture
    }
    // 一般道の路線番号看板の内容を作る（重複区間は国道を上に、最大2枚まで。
    // 都道は路線名の補助標識を下に付ける。国道だけのときは付けない）
    // 同じ路線・同じ道路名の候補が何万件も来るので、内容は覚えて使い回す
    // （route は読み取り専用。spec 間で共有しても描画は変わらない）
    const groundSignCache = new Map<string, { route: RouteSign; w: number; h: number; centerY: number }>()
    const groundRouteSign = (
      refs: string[],
      roadName: string,
      postJunction = false,
      pref?: string,
    ): { route: RouteSign; w: number; h: number; centerY: number } => {
      const cacheKey = `${refs.join(';')}|${roadName}|${postJunction ? 1 : 0}|${pref ?? ''}`
      const hit = groundSignCache.get(cacheKey)
      if (hit) return hit
      const shields: RouteShield[] = [...new Set(refs)]
        .sort((a, b) => Number(isNational(roadName, b)) - Number(isNational(roadName, a)))
        .slice(0, 2)
        .map((ref) => ({ ref, kind: isNational(roadName, ref) ? 'national' : 'pref', pref }) as RouteShield)
      let aux = ''
      if (shields.some((sh) => sh.kind === 'pref')) {
        const name = cleanRoadName(roadName)
        if (name.length >= 2 && name.length <= 9 && !/[（(;]/.test(name)) aux = name
      }
      // 交差点直後は規制標識（転回禁止など、0.6m四方・中心高2.45m）と
      // 同じ大きさにする。一定間隔分は従来どおり少し大きめ
      const scale = postJunction ? 0.6 : 1
      const shieldH = (shields.length > 1 ? 1.9 : 1.0) * scale
      const auxH = aux ? 0.42 * scale : 0
      const h = shieldH + auxH
      const w = Math.max(1.05, aux ? Math.min(1.5, 0.3 * aux.length + 0.25) : 0) * scale
      const centerY = postJunction ? 2.45 - auxH / 2 : 2.15 + h / 2
      const made = {
        route: { shields, aux: aux || undefined, poleDrop: centerY },
        w,
        h,
        centerY,
      }
      groundSignCache.set(cacheKey, made)
      return made
    }
    const refsCache = new Map<string, string[]>()
    const refsOf = (e: Edge): string[] => {
      const hit = refsCache.get(e.ref)
      if (hit) return hit
      const made = e.ref
        .split(/[;,\s]/)
        .map((t) => t.trim())
        .filter((t) => /^\d{1,3}$/.test(t) || /^副\d{1,2}$/.test(t))
      refsCache.set(e.ref, made)
      return made
    }

    // 左脇の横位置。トンネル内ではそのままだと壁（路面端+0.15m）の外側に出て
    // 見えなくなるため、看板一枚分内側へ寄せる。寄せても板の外側の縁が壁に
    // 埋まる場合は、縁が壁の0.05m内側に収まるまでさらに寄せる
    const sideLateral = (e: Edge, w: number, offset: number): number => {
      const normal = -(e.width / 2 + offset)
      if (!e.tunnel) return normal
      return -Math.min(e.width / 2 + offset - w, e.width / 2 + 0.1 - w / 2)
    }

    // 青看板が出る規模の交差点を通過した直後（20m先）の国道・都道標識。
    // 一定間隔の看板より先に置くことで、間隔チェックにより近くの
    // 一定間隔分が間引かれて重複しない（交差点直後の標識を優先する）。
    // 青看板自体は交差点の30m手前にあるので、40m以内の回避は適用しない
    let postScan = 0
    for (const exit of this.blueExitEdges) {
      if (++postScan % 16 === 0) yield
      // 流出方向の先の路線番号と道路名を拾う。番号は原則その道路自体の
      // ものだけを使い、短い接続区間（30m以下）を挟む場合だけ真っ直ぐに
      // 近い方をたどって先の番号を見る（別の道路の番号を誤って出さない）
      let refs = refsOf(exit)
      let roadName = exit.name
      let cur: Edge = exit
      let scanned = 0
      const visited = new Set<number>([exit.id])
      while ((!refs.length || !roadName) && exit.length <= 30 && scanned < 60) {
        const heading = headingAtEnd(cur)
        const next = cur.next
          .map((id) => net.allEdgeById(id))
          .filter((e): e is Edge => !!e && e.kind !== 'motorway' && !e.link && !visited.has(e.id))
          .sort(
            (a, b) =>
              Math.abs(angleDiff(heading, headingAtStart(a))) -
              Math.abs(angleDiff(heading, headingAtStart(b))),
          )[0]
        if (!next || Math.abs(angleDiff(heading, headingAtStart(next))) > 1.2) break
        visited.add(next.id)
        scanned += cur.length
        cur = next
        if (!refs.length) refs = refsOf(cur)
        if (!roadName) roadName = cur.name
      }
      if (!refs.length) continue
      // 交差点から20m先の位置（横断歩道のすぐ脇に入らないよう10mからずらした）（流出エッジが短ければ次のエッジへ進む）
      let placeEdge: Edge = exit
      let remain = 20
      const placeVisited = new Set<number>()
      while (remain > placeEdge.length && !placeVisited.has(placeEdge.id)) {
        placeVisited.add(placeEdge.id)
        remain -= placeEdge.length
        const heading = headingAtEnd(placeEdge)
        const next = placeEdge.next
          .map((id) => net.allEdgeById(id))
          .filter((e): e is Edge => !!e && e.kind !== 'motorway' && !e.link && !placeVisited.has(e.id))
          .sort(
            (a, b) =>
              Math.abs(angleDiff(heading, headingAtStart(a))) -
              Math.abs(angleDiff(heading, headingAtStart(b))),
          )[0]
        if (!next) break
        placeEdge = next
      }
      if (placeEdge.link) continue
      const s = Math.min(remain, Math.max(0, placeEdge.length - 2))
      const { route, w, h, centerY } = groundRouteSign(refs, roadName, true, prefAt(placeEdge, s))
      // 同じ標識が同じ向きで80m以内にあれば重複として立てない
      // （近接する交差点が続く場合の二重設置を避ける）
      if (tryPlace(placeEdge, s, sideLateral(placeEdge, w, 0.9), route, w, h, centerY, 80, { ignoreGuide: true, tunnel: placeEdge.tunnel })) {
        this.routePostJunctionCount++
        this.routePostCounts[route.shields[0].kind as 'national' | 'pref']++
      }
    }

    // 一般道（国道・都道）
    const GROUND_GAP = 400
    scan = 0
    for (const e of net.groundEdges) {
      if (++scan % 256 === 0) yield
      if (e.link || e.length < 30) continue
      if (e.kind !== 'trunk' && e.kind !== 'primary' && e.kind !== 'secondary') continue
      const refs = refsOf(e)
      if (!refs.length) continue
      let cand = 0
      for (let s = 25; s < e.length - 15; s += 50) {
        if (++cand % 8 === 0) yield
        const { route, w, h, centerY } = groundRouteSign(refs, e.name, false, prefAt(e, s))
        tryPlace(e, s, sideLateral(e, w, 0.9), route, w, h, centerY, GROUND_GAP * 0.92, { tunnel: e.tunnel })
      }
    }

    // 首都高速
    const MW_GAP = 500
    scan = 0
    for (const e of net.simEdges) {
      if (++scan % 256 === 0) yield
      if (e.link || e.length < 30) continue
      const name = e.name || bestOf(nameOfRef, e.ref)
      let ref = e.ref || bestOf(refOfName, e.name)
      if (!ref) {
        const m = name.match(/(\d+)号/)
        if (m) ref = m[1]
      }
      if (!ref || !/^[A-Z]?\d{0,2}$/.test(ref)) continue
      const label = expresswayLabel(name)
      // 名前と番号が食い違う短い区間（都心環状線なのに ref=3 など）は名前側に合わせる
      if (label === '都環') ref = 'C1'
      if (label === '中央') ref = 'C2'
      const h = 1.3
      const centerY = WALL_TOP + 0.75
      const route: RouteSign = {
        shields: [{ ref, kind: 'expressway', label: label || undefined }],
        // トンネル内は壁の上ではなく内側に寄せるため、柱は路面まで伸ばす
        poleDrop: e.tunnel ? centerY : centerY - WALL_TOP,
      }
      let cand = 0
      for (let s = 40; s < e.length - 20; s += 50) {
        if (++cand % 8 === 0) yield
        tryPlace(e, s, sideLateral(e, 1.15, 0.45), route, 1.15, h, centerY, MW_GAP * 0.92, { tunnel: e.tunnel })
      }
    }
  }

  // ---------------------------------------------------------------
  // 近くのものだけ作る
  // ---------------------------------------------------------------
  /**
   * 走行中に常駐した詳細タイル分の青看板・道路名看板・入口案内を足す。
   * 緑看板・路線番号看板は粗グラフ（幹線・首都高）が全域常駐しているため
   * 初期構築で全域分が揃っており、追加は要らない。
   */
  addEdges(added: Edge[], addedGround: Edge[], x: number, z: number, radius: number): void {
    if (this.disposedFlag) return
    const ids = new Set<number>()
    for (const e of added) ids.add(e.id)
    for (const e of addedGround) ids.add(e.id)
    if (!ids.size) return
    // 同期実行せず計画ジョブとして積む。優先度は初期計画の青（20）の後・
    // 道路名（30）の前。初期計画が終わっていれば次のフレームから進む。
    // 同じ中心・半径の重複投入は1件にまとめる（近傍再確認のたびに積まない）
    const dedupeKey = `${Math.round(x)},${Math.round(z)},${radius}`
    if (this.queuedAddEdges.has(dedupeKey)) return
    this.queuedAddEdges.add(dedupeKey)
    const only = { ids, x, z, radius, candidates: added, groundCandidates: addedGround }
    const self = this
    function* job(): Generator<void, void, void> {
      yield* self.buildBlueSignsSteps(only)
      yield* self.buildBlueDestSteps(only)
      yield* self.buildEntranceSteps(only)
      yield* self.buildRoadTextSteps(only.ids)
    }
    this.queue.enqueue('guide-add-edges', 25, job(), () => this.queuedAddEdges.delete(dedupeKey))
    this.schedulePump()
  }

  /** 遠ざかった青看板・道路名看板・入口案内を捨てる（緑・路線番号は粗グラフ分として残す） */
  evictFar(x: number, z: number, keepRadius: number): void {
    if (this.disposedFlag) return
    const before = this.specs.length
    this.specs = this.specs.filter((sp) => {
      // 青・道路名・入口案内・路面文字は近傍分だけ保持（緑・路線番号・分岐路面標示は残す）
      if (sp.kind !== 'blue' && sp.kind !== 'blueDest' && sp.kind !== 'entrance' && !sp.roadText) return true
      return Math.hypot(sp.x - x, sp.z - z) <= keepRadius + 1000
    })
    if (this.specs.length === before) return
    // 空間索引を作り直す（捨てた標識を重複判定・近傍検索に残さない）
    this.specGrid.clear()
    for (const sp of this.specs) {
      const k = GuideSigns.specCellKey(sp.x, sp.z)
      ;(this.specGrid.get(k) ?? this.specGrid.set(k, []).get(k)!).push(sp)
    }
    const kept = new Set(this.specs)
    for (const [spec, live] of [...this.live]) if (!kept.has(spec)) this.remove(live)
    this.blueExitEdges = this.blueExitEdges.filter((e) => Math.hypot(e.cx - x, e.cz - z) <= keepRadius + 1000)
  }

  update(x: number, z: number, detailRadius = 900, front?: { x: number; z: number } | null): void {
    if (this.disposedFlag) return
    this.setFocus(x, z, front)
    this.lastDetailRadius = detailRadius
    // 低画質では表示距離を縮める（ただし青看板は案内として要るので75%まで）
    const scale = Math.min(1, Math.max(0.75, detailRadius / 900))
    const maxNear = NEAR.green * scale
    // 近傍の未生成標識を集める（全標識走査ではなく空間索引）。
    // 生成・保持は全方向（振り向きでテクスチャを作り直さない。破棄は1.3倍のヒステリシス）、
    // 描画だけ前方に絞る
    const candidates: { spec: Spec; d: number; score: number }[] = []
    this.specsNear(x, z, maxNear, (s) => {
      if (this.live.has(s)) return false
      const d = Math.hypot(s.x - x, s.z - z)
      if (d >= NEAR[s.kind] * scale) return false
      // 優先順位: 近い順を基本に、前方にあるものと分岐案内（緑・青）を少し繰り上げる。
      // 距離そのものは変えないので、表示距離・標識数は従来どおり
      const frontDot = front && d > 1 ? ((s.x - x) * front.x + (s.z - z) * front.z) / d : 0
      const kindBonus = s.kind === 'green' ? 60 : s.kind === 'entrance' ? 50 : s.kind === 'blue' ? 40 : s.kind === 'blueDest' ? 20 : 0
      candidates.push({ spec: s, d, score: d - frontDot * 120 - kindBonus })
      return false
    })
    candidates.sort((a, b) => a.score - b.score)
    // メッシュ・テクスチャ生成は予算内で。最低1件は進めるので、
    // 重いテクスチャが1枚あっても生成が永久に止まることはない。
    // 残りは pendingMeshes として残作業に数え、次の update で続きを作る
    const started = this.nowFn()
    let created = 0
    for (const c of candidates) {
      if (created > 0 && this.nowFn() - started >= this.meshBudgetMs) break
      if (this.live.has(c.spec)) continue
      const createStarted = this.nowFn()
      this.create(c.spec)
      const createMs = this.nowFn() - createStarted
      if (createMs > this.maxCreateMs) this.maxCreateMs = createMs
      created++
    }
    this.pendingMeshCount = candidates.length - created
    // 遠ざかったものの破棄と前方表示の更新は保持中だけを見る
    for (const live of [...this.live.values()]) {
      const s = live.spec
      const d = Math.hypot(s.x - x, s.z - z)
      if (d > NEAR[s.kind] * scale * 1.3) {
        this.remove(live)
        continue
      }
      live.mesh.visible = !front || d < 180 || ((s.x - x) * front.x + (s.z - z) * front.z) / (d || 1) > -0.5
    }
  }

  /** 夜は少し光って見える（反射材）。路面標示も再帰反射で少し浮かせる */
  setNight(night: number): void {
    this.glow = 0.12 + 0.45 * night
    this.markingBrightness = guideMarkingBrightness(night)
    // マテリアルはテクスチャキーで共有しているので、共有分だけ更新する
    for (const entry of this.materials.values()) {
      if (entry.kind === 'marking') {
        ;(entry.mat as THREE.MeshBasicMaterial).color.setScalar(this.markingBrightness)
      } else {
        ;(entry.mat as THREE.MeshStandardMaterial).emissiveIntensity = this.glow
      }
    }
  }

  /**
   * 同じ絵（テクスチャキー）のマテリアルを共有する。以前は標識ごとに
   * 新規生成していて、同じ路線番号看板でもマテリアルが増え続けていた。
   * 参照カウントで最後の1枚が消えたときに解放する
   */
  private acquireMaterial(s: Spec, tex: THREE.CanvasTexture): { mat: THREE.Material; key: string } {
    const key = `${s.kind}|${s.key}`
    const hit = this.materials.get(key)
    if (hit) {
      hit.refs++
      return { mat: hit.mat, key }
    }
    const mat: THREE.Material =
      s.kind === 'marking'
        ? new THREE.MeshBasicMaterial({
            map: tex,
            color: new THREE.Color(this.markingBrightness, this.markingBrightness, this.markingBrightness),
            transparent: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -6,
          })
        : new THREE.MeshStandardMaterial({
            map: tex,
            emissiveMap: tex,
            emissive: 0xffffff,
            emissiveIntensity: this.glow,
            roughness: 0.6,
            // 路線番号看板はシールドの形に切り抜く（四隅は透明）
            alphaTest: s.kind === 'route' ? 0.5 : 0,
          })
    this.materials.set(key, { mat, refs: 1, kind: s.kind })
    return { mat, key }
  }

  private releaseMaterial(key: string): void {
    const entry = this.materials.get(key)
    if (!entry) return
    if (--entry.refs <= 0) {
      entry.mat.dispose()
      this.materials.delete(key)
    }
  }

  /**
   * 形が同じ部品（路線番号の板・裏板＋柱、路面標示、同じ寸法の看板の表裏）の
   * ジオメトリを共有する。make は初回だけ呼ばれる
   */
  private acquireGeometry(
    key: string,
    make: () => THREE.BufferGeometry,
  ): THREE.BufferGeometry {
    const hit = this.geometries.get(key)
    if (hit) {
      hit.refs++
      return hit.geo
    }
    const geo = make()
    this.geometries.set(key, { geo, refs: 1 })
    this.sharedGeos.add(geo)
    return geo
  }

  private releaseGeometry(key: string): void {
    const entry = this.geometries.get(key)
    if (!entry) return
    if (--entry.refs <= 0) {
      entry.geo.dispose()
      this.geometries.delete(key)
    }
  }

  private create(s: Spec): void {
    if (s.kind === 'marking') {
      const g = new THREE.Group()
      const tex = this.texture(s)
      const { mat, key: matKey } = this.acquireMaterial(s, tex)
      const geoKey = `marking|${s.h.toFixed(3)}|${s.w.toFixed(3)}`
      const geo = this.acquireGeometry(geoKey, () => new THREE.PlaneGeometry(s.h, s.w))
      const mesh = new THREE.Mesh(geo, mat)
      mesh.rotation.set(-Math.PI / 2, 0, 0)
      g.add(mesh)
      g.position.set(s.x, s.y, s.z)
      g.rotation.set(0, s.yaw, 0)
      this.root.add(g)
      this.live.set(s, { spec: s, mesh: g, matKey, geoKeys: [geoKey] })
      return
    }
    const g = new THREE.Group()
    const tex = this.texture(s)
    const { mat, key: matKey } = this.acquireMaterial(s, tex)
    const geoKeys: string[] = []
    if (s.kind === 'route' && s.route) {
      // 表はシールドの絵、裏はシルバーの金属板、柱は板の後ろ。
      // 板の寸法と柱の長さが同じものはジオメトリを共有する
      const route = s.route
      const boardMesh = new THREE.Group()
      const frontKey = `route-front|${s.w.toFixed(3)}|${s.h.toFixed(3)}`
      const frontGeo = this.acquireGeometry(frontKey, () => new THREE.PlaneGeometry(s.w, s.h))
      geoKeys.push(frontKey)
      const front = new THREE.Mesh(frontGeo, mat)
      front.rotation.y = -Math.PI / 2 // 来る車の方（-x）を向く
      boardMesh.add(front)
      g.add(boardMesh)
      const frameKey = `route-frame|${s.w.toFixed(3)}|${s.h.toFixed(3)}|${route.poleDrop.toFixed(3)}`
      const frame = this.acquireGeometry(frameKey, () => {
        const back = new THREE.PlaneGeometry(s.w, s.h)
        back.rotateY(Math.PI / 2)
        back.translate(0.04, 0, 0)
        const poleH = s.h / 2 + route.poleDrop
        const pole = new THREE.BoxGeometry(0.09, poleH, 0.09)
        pole.translate(0.09, s.h / 2 - poleH / 2, 0)
        const merged = mergeGeometries([back, pole], false)
        back.dispose()
        pole.dispose()
        return merged
      })
      geoKeys.push(frameKey)
      g.add(new THREE.Mesh(frame, this.silverMat))
      g.position.set(s.x, s.y, s.z)
      g.rotation.set(0, s.yaw, 0)
      g.updateMatrixWorld()
      this.root.add(g)
      this.live.set(s, { spec: s, mesh: g, matKey, geoKeys })
      return
    }
    // 看板（表は文字の絵、裏側と側面はシルバーの金属板）。
    // 緑看板は実写どおり板を1枚ずつ分けて掛ける（白い距離パネルは少し背が低い）。
    // 表は絵の平面、裏と側面はその後ろの金属の箱で作る（夜間の発光は表だけ）
    const boardMesh = new THREE.Group()
    const rects: UvRect[] = tex.userData.rects ?? [{ u0: 0, u1: 1, v0: 0, v1: 1 }]
    const buildBoard = (side: 'front' | 'back'): THREE.BufferGeometry => {
      const parts: THREE.BufferGeometry[] = []
      for (const r of rects) {
        const bw = (r.u1 - r.u0) * s.w
        const bh = (r.v1 - r.v0) * s.h
        const cy = ((r.v0 + r.v1) / 2 - 0.5) * s.h
        const cz = ((r.u0 + r.u1) / 2 - 0.5) * s.w
        if (side === 'front') {
          // 表（-x = 来る車の方を向く平面。u は右へ、v は上へ増える）
          const front = new THREE.PlaneGeometry(bw, bh)
          const uv = front.getAttribute('uv') as THREE.BufferAttribute
          for (let i = 0; i < uv.count; i++) {
            uv.setXY(i, r.u0 + uv.getX(i) * (r.u1 - r.u0), r.v0 + uv.getY(i) * (r.v1 - r.v0))
          }
          front.rotateY(-Math.PI / 2)
          front.translate(-0.061, cy, cz)
          parts.push(front)
        } else {
          // 裏側と側面（厚み0.12mの金属板）
          const back = new THREE.BoxGeometry(0.12, bh, bw)
          back.translate(0, cy, cz)
          parts.push(back)
        }
      }
      // 表・裏それぞれまとめて1つのメッシュにする（描画命令を減らす）
      const merged = parts.length > 1 ? mergeGeometries(parts, false) : parts[0]
      if (merged !== parts[0]) for (const b of parts) b.dispose()
      return merged
    }
    // 板の表裏は絵と寸法が同じ看板で共有する（rects はテクスチャ由来でキーに含まれる）
    const boardKey = `${s.kind}|${s.key}|${s.w.toFixed(3)}|${s.h.toFixed(3)}`
    const frontKey = `board-front|${boardKey}`
    const backKey = `board-back|${boardKey}`
    boardMesh.add(new THREE.Mesh(this.acquireGeometry(frontKey, () => buildBoard('front')), mat))
    boardMesh.add(new THREE.Mesh(this.acquireGeometry(backKey, () => buildBoard('back')), this.silverMat))
    geoKeys.push(frontKey, backKey)
    g.add(boardMesh)
    // 柱
    const parts: THREE.BufferGeometry[] = []
    if (s.tunnel && (s.kind === 'green' || s.kind === 'blue' || s.kind === 'blueDest' || s.kind === 'entrance')) {
      // トンネル内小型看板: 門型フレームや支柱は天井・壁に当たるため使わず、
      // 板の裏の梁から天井へ吊り材を伸ばして吊るす（実写のトンネル内看板）
      let bz = 0
      if (s.kind === 'green') {
        const l = s.spanL ?? -s.span
        const r = s.spanR ?? s.span
        const hasL = !Number.isNaN(l), hasR = !Number.isNaN(r)
        bz = hasL && hasR ? (l + r) / 2 : hasL ? l + 0.35 + s.w / 2 : hasR ? r - 0.35 - s.w / 2 : 0
        boardMesh.position.z = bz
      }
      // 天井は板の中心から0.6m上（下端4.4m＋板1.0m、上端は天井の0.1m下）
      const ceilY = TUNNEL_CEILING - (TUNNEL_SIGN_BOTTOM + s.h / 2)
      const beam = new THREE.BoxGeometry(0.14, 0.12, s.w * 0.84)
      beam.translate(0.2, s.h / 2 + 0.02, bz)
      parts.push(beam)
      for (const fz of [-0.32, 0.32]) {
        const hangerH = ceilY + 0.05 + s.h / 2
        const hanger = new THREE.BoxGeometry(0.1, hangerH, 0.1)
        hanger.translate(0.2, (ceilY + 0.05 - s.h / 2) / 2, bz + fz * s.w)
        parts.push(hanger)
      }
      // 板の裏の縦補強材（吊り材と板をつなぐ）
      for (const fz of [-0.32, 0, 0.32]) {
        const rib = new THREE.BoxGeometry(0.08, s.h * 0.92, 0.08)
        rib.translate(0.13, 0, bz + fz * s.w)
        parts.push(rib)
      }
    } else if (s.kind === 'green') {
      // 門型フレーム: 柱は左右の壁（ガードレール）の上から立てる。上下の梁＋斜材（実写のベージュ色のトラス）
      // 壁のない側（分岐・合流で隣の道路とつながっている側）は柱を立てず、反対側からの片持ちにする
      const l = s.spanL ?? -s.span
      const r = s.spanR ?? s.span
      const hasL = !Number.isNaN(l), hasR = !Number.isNaN(r)
      const half = s.w / 2
      // 看板の中心: 両側に柱があれば柱の間の真ん中、片側だけなら柱から自分の道路の側へ張り出す
      const bz = hasL && hasR ? (l + r) / 2 : hasL ? l + 0.35 + half : hasR ? r - 0.35 - half : 0
      boardMesh.position.z = bz
      const zl = hasL ? l : bz - half
      const zr = hasR ? r : bz + half
      const b0 = Math.min(zl, bz - half), b1 = Math.max(zr, bz + half)
      const POLE_BOTTOM = -GREEN_Y + WALL_TOP // 壁の上端（看板の中心からの高さ）
      const poleH = s.h / 2 + 0.4 - POLE_BOTTOM
      for (const [has, z, side] of [[hasL, zl, -1], [hasR, zr, 1]] as const) {
        if (!has) continue
        // 壁の線の真上に立てる（柱の太さの分だけ外へ）
        const pole = new THREE.BoxGeometry(0.45, poleH, 0.45)
        pole.translate(0.35, POLE_BOTTOM + poleH / 2, z + side * 0.12)
        parts.push(pole)
      }
      for (const dy of [s.h / 2 + 0.25, -s.h / 2 - 0.25]) {
        const beam = new THREE.BoxGeometry(0.3, 0.35, b1 - b0 + 0.5)
        beam.translate(0.35, dy, (b0 + b1) / 2)
        parts.push(beam)
      }
      const diagLen = Math.hypot(2.2, s.h + 0.5)
      for (let z = b0 + 1.1; z < b1; z += 2.2) {
        const diag = new THREE.BoxGeometry(0.14, diagLen, 0.14)
        diag.rotateX(Math.atan2(2.2, s.h + 0.5) * (Math.round(z / 2.2) % 2 === 0 ? 1 : -1))
        diag.translate(0.35, 0, z)
        parts.push(diag)
      }
    } else if (s.kind === 'blue' || s.kind === 'blueDest' || s.kind === 'entrance') {
      // 片持ち式: 歩道側の太い支柱から水平アーム2本（上下）を板の裏へ伸ばして支える
      // （実写の案内標識の柱。2車線以上では板が道路中央に来るのでアームが長くなり、
      //   張り出しが長いほど支柱・アームを太くし、斜めの吊り材で支える）
      const poleZ = s.poleZ ?? 0
      const armZ0 = poleZ - 0.25
      const armZ1 = s.w / 2 + 0.12
      const armLen = armZ1 - armZ0
      // 張り出しの長さで部材の太さを決める（基準サイズ・短いアームでは従来どおり）
      const thick = Math.min(2.2, Math.max(1, armLen / 6))
      // 支柱: 路面より少し下から板の上端より少し上まで（坂道・歩道の高さ差で浮かないよう埋める）。
      // 板が大きい分だけ中心が高くなるので、下端は板の高さから逆算する（下端は路面から5.1m）
      const poleTop = s.h / 2 + 0.3
      const poleBottom = -(BLUE_CLEARANCE + s.h / 2) - 0.35
      const pole = new THREE.CylinderGeometry(0.19 * thick, 0.22 * thick, poleTop - poleBottom, 12)
      pole.translate(0.2, (poleTop + poleBottom) / 2, poleZ)
      parts.push(pole)
      // 水平アーム2本と、支柱側の取付金具。アームは板の右端を少し越えて伸ばす
      for (const dy of [s.h * 0.34, -s.h * 0.34]) {
        const arm = new THREE.CylinderGeometry(0.09 * thick, 0.09 * thick, armLen, 10)
        arm.rotateX(Math.PI / 2)
        arm.translate(0.2, dy, (armZ0 + armZ1) / 2)
        parts.push(arm)
        const clamp = new THREE.BoxGeometry(0.36 * thick, 0.34 * thick, 0.42 * thick)
        clamp.translate(0.2, dy, poleZ)
        parts.push(clamp)
      }
      // 張り出しが長いときは、支柱の上部から上アームの先寄りへ斜めの吊り材を入れる
      if (armLen > 6) {
        const y0 = poleTop - 0.1
        const y1 = s.h * 0.34
        const z1 = armZ1 - 0.4
        const len = Math.hypot(z1 - poleZ, y0 - y1)
        const tie = new THREE.CylinderGeometry(0.05 * thick, 0.05 * thick, len, 8)
        tie.rotateX(Math.PI / 2 - Math.atan2(y0 - y1, z1 - poleZ))
        tie.translate(0.2, (y0 + y1) / 2, (poleZ + z1) / 2)
        parts.push(tie)
      }
      // 板の裏の縦補強材（アームと板をつなぐ。板が広いほど本数を増やす）
      const ribs = s.w > 5 ? [-0.42, -0.21, 0, 0.21, 0.42] : [-0.36, 0, 0.36]
      for (const fz of ribs) {
        const rib = new THREE.BoxGeometry(0.1, s.h * 0.92, 0.1)
        rib.translate(0.13, 0, fz * s.w)
        parts.push(rib)
      }
    }
    // 柱・梁・斜材もまとめて1つのメッシュにする
    if (parts.length) {
      const frame = parts.length > 1 ? mergeGeometries(parts, false) : parts[0]
      if (frame !== parts[0]) for (const p of parts) p.dispose()
      g.add(new THREE.Mesh(frame, s.kind === 'green' ? this.frameMat : this.poleMat))
    }
    // トンネル内小型看板は、天井が低い所（Underpass.tunnel）では板も同じだけ下げる（板が上の道路に出ないように。
    // 下端は路面から2.6mより下にはしない）
    let drop = 0
    if (s.tunnel && this.layout && (s.kind === 'green' || s.kind === 'blue' || s.kind === 'blueDest' || s.kind === 'entrance')) {
      const roadY = s.y - (TUNNEL_SIGN_BOTTOM + s.h / 2)
      const ceil = this.layout.underpass.ceilingOver(s.x, s.z, roadY)
      if (ceil !== null) drop = Math.min(TUNNEL_SIGN_BOTTOM - 2.6, Math.max(0, TUNNEL_CEILING - ceil))
    }
    g.position.set(s.x, s.y - drop, s.z)
    g.rotation.set(0, s.yaw, 0)
    g.updateMatrixWorld()
    this.root.add(g)
    this.live.set(s, { spec: s, mesh: g, matKey, geoKeys })
  }

  private remove(l: Live): void {
    this.root.remove(l.mesh)
    // 共有ジオメトリは参照を返し、共有でないもの（柱・フレーム等）だけ直接解放する。
    // マテリアルは共有分を参照返却し、共通材（pole/frame/silver）は残す
    l.mesh.traverse((o) => {
      if (o instanceof THREE.Mesh && !this.sharedGeos.has(o.geometry)) {
        o.geometry.dispose()
      }
    })
    for (const key of l.geoKeys) this.releaseGeometry(key)
    this.releaseMaterial(l.matKey)
    const t = this.textures.get(l.spec.key)
    if (t && --t.refs <= 0) {
      t.tex.dispose()
      this.textures.delete(l.spec.key)
    }
    this.live.delete(l.spec)
  }

  private texture(s: Spec): THREE.CanvasTexture {
    const hit = this.textures.get(s.key)
    if (hit) {
      hit.refs++
      return hit.tex
    }
    if (s.kind === 'marking') {
      // 低画質は半解像度（描画座標は従来の512×128のまま縮小して描く）
      const factor = textureFactor()
      const c = document.createElement('canvas')
      c.width = Math.round(512 * factor)
      c.height = Math.round(128 * factor)
      const ctx = c.getContext('2d')!
      ctx.scale(factor, factor)
      ctx.clearRect(0, 0, 512, 128)
      ctx.fillStyle = 'rgba(235,235,228,0.88)'
      if (s.roadText) {
        // 路面文字: 運転者視点で読めるよう進行方向（右）へ縦長に伸ばす。
        // 文字は進行方向の先から読む向きに並ぶ（実物の路面文字と同じ）
        ctx.save()
        ctx.translate(256, 64)
        ctx.scale(2.6, 1)
        ctx.font = 'bold 72px system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(s.roadText, 0, 2)
        ctx.restore()
        const tex = new THREE.CanvasTexture(c)
        tex.colorSpace = THREE.SRGBColorSpace
        tex.anisotropy = 8
        this.textures.set(s.key, { tex, refs: 1 })
        return tex
      }
      // 矢印（右が進行方向）
      ctx.beginPath()
      ctx.moveTo(500, 64)
      ctx.lineTo(400, 14)
      ctx.lineTo(400, 44)
      ctx.lineTo(300, 44)
      ctx.lineTo(300, 84)
      ctx.lineTo(400, 84)
      ctx.lineTo(400, 114)
      ctx.closePath()
      ctx.fill()
      // 路線番号（進行方向に縦長）
      const ref = s.panels[0].text
      if (ref) {
        ctx.save()
        ctx.translate(150, 64)
        ctx.scale(2.2, 1)
        ctx.font = 'bold 64px system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(ref, 0, 2)
        ctx.restore()
      }
      const tex = new THREE.CanvasTexture(c)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = 8
      this.textures.set(s.key, { tex, refs: 1 })
      return tex
    }
    // 近くで文字が読めるよう、青・緑看板は192px/mで描く（旧128/120px/mでは
    // 動的解像度で内部解像度が下がったスマホでぼやけて読めなかった）。
    // 低画質だけ半分（96px/m・路線番号128px/m）にしてメモリを1/4にする
    // （表示距離も短い。guidePxPerM / textureMemory.ts）
    const pxPerM = guidePxPerM(s.kind === 'route')
    const W = Math.min(2048, Math.round(s.w * pxPerM))
    const H = Math.round(s.h * pxPerM)
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    if (s.kind !== 'route') {
      // いちばん外（箱のほかの面が使う色）。路線番号看板は四隅を透明にする
      ctx.fillStyle = '#5b6068'
      ctx.fillRect(0, 0, W, H)
    }
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'center'
    let rects: PanelRect[] = [{ x0: 0, x1: W, y0: 0, y1: H }]
    if (s.kind === 'green') {
      rects = drawGreen(ctx, s.panels, W, H)
    } else if (s.kind === 'entrance' && s.entrance) {
      rects = drawEntrance(ctx, s.entrance, W, H)
    } else if (s.kind === 'route' && s.route) {
      drawRouteSign(ctx, s.route, W, H)
    } else if (s.kind === 'blue' && s.blue) {
      drawBlue(ctx, s.blue, W, H)
    } else {
      const b = Math.max(3, H * 0.05)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(4, 4, W - 8, H - 8)
      ctx.fillStyle = BLUE
      ctx.fillRect(4 + b, 4 + b, W - 8 - b * 2, H - 8 - b * 2)
      ctx.fillStyle = '#ffffff'
      const p = s.panels[0]
      let px = H * (s.kind === 'blue' ? 0.55 : 0.36)
      const maxW = W - b * 2 - 20 - (s.kind === 'blueDest' ? H * 0.5 : 0)
      ctx.font = font(px)
      while (ctx.measureText(p.text).width > maxW && px > 10) {
        px -= 2
        ctx.font = font(px)
      }
      if (s.kind === 'blueDest') {
        drawArrow(ctx, H * 0.35, H * 0.5, H * 0.4, p.arrow)
        ctx.fillText(p.text, W / 2 + H * 0.2, H * 0.5)
      } else {
        ctx.fillText(p.text, W / 2, H * 0.52)
      }
    }
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    // 板ごとの、テクスチャ上の範囲（0〜1）。create() で板を分けて貼るのに使う
    tex.userData.rects = rects.map(
      (r): UvRect => ({ u0: r.x0 / W, u1: r.x1 / W, v0: 1 - r.y1 / H, v1: 1 - r.y0 / H }),
    )
    this.textures.set(s.key, { tex, refs: 1 })
    return tex
  }
}

/** キャンバス上の板の範囲（px） */
interface PanelRect {
  x0: number
  x1: number
  y0: number
  y1: number
}

/** テクスチャ上の板の範囲（0〜1、v は下が 0） */
interface UvRect {
  u0: number
  u1: number
  v0: number
  v1: number
}

const font = (px: number) => `bold ${px}px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif`
/** 英字（英語表記・路線番号・JCT・距離）。実写の細めの書体に寄せる */
const fontEn = (px: number) => `bold ${px}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif`

/** (x, y) を中心に、横 sx・縦 sy 倍で文字を書く（ctx.font は先に設定しておく） */
function textAt(ctx: CanvasRenderingContext2D, str: string, x: number, y: number, sx: number, sy: number): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(sx, sy)
  ctx.fillText(str, 0, 0)
  ctx.restore()
}

/**
 * 入りきらない文字の縮め方。まず横だけ縮め（長体、0.8 倍まで）、それでも入らなければ全体を小さくする。
 * 下限は作らない（必ず板の中に収める）
 */
function fitScale(natural: number, avail: number): { sx: number; sy: number } {
  const f = natural > 0 ? Math.min(1, avail / natural) : 1
  return { sx: f, sy: f >= 0.8 ? 1 : f / 0.8 }
}

/**
 * 行き先を語に分ける。「羽田・銀座」→ 羽田 / 銀座（実写は語を横に並べ、それぞれの下に英語）。
 * 実写の1枚の板に出る行き先は2つまでなので、3つ目以降は出さない（OSM の車線ごとの「|」区切りの重複も消す）。
 * 路線番号が丸で出るときは「6号向島線」の「6号」を外す
 */
function itemsOf(p: Panel): { ja: string; en: string }[] {
  let text = p.text
  if (p.ref && text.startsWith(`${p.ref}号`) && text.length > p.ref.length + 2) text = text.slice(p.ref.length + 1)
  const parts = [...new Set(text.split(/[・／/|;]/).map((t) => t.trim()).filter(Boolean))].slice(0, 2)
  if (parts.length <= 1) {
    const one = parts[0] ?? text
    return [{ ja: one, en: englishOf(one) || (one === p.text ? (p.en ?? '') : '') }]
  }
  return parts.map((t) => ({ ja: t, en: englishOf(t) }))
}

/** 首都高の路線番号（白い丸囲み。実写の ⑥ C1 など） */
function drawRouteBadge(ctx: CanvasRenderingContext2D, ref: string, x: number, y: number, r: number): void {
  ctx.save()
  ctx.strokeStyle = '#ffffff'
  ctx.fillStyle = '#ffffff'
  ctx.lineWidth = r * 0.14
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.font = fontEn(ref.length > 1 ? r * 1.05 : r * 1.35)
  const w = ctx.measureText(ref).width
  textAt(ctx, ref, x, y + r * 0.06, Math.min(1, (r * 1.5) / w), 1)
  ctx.restore()
}

const jctSignName = (jname: string): { name: string; en?: string } => {
  const n = jctName(jname)
  return { name: n.ja, en: n.en }
}

/**
 * JCT の左右の矢印。直進するのは1本だけで、本線が続く方（片方だけがランプならもう片方、
 * 両方とも本線なら手前と同じ路線名の方、それでも決まらなければ曲がりの小さい方）。
 * 両方ともランプの分岐は、左右に分かれる矢印にする
 */
function jctArrows(
  main: Edge,
  left: Edge,
  right: Edge,
  sideLeft: number,
  sideRight: number,
): [SignArrow, SignArrow] {
  // 両方向とも同じ側へ分かれる分岐は、板の並びで左右に振り分けず実際のずれで出す
  if ((sideLeft < -1.5 && sideRight < -1.5) || (sideLeft > 1.5 && sideRight > 1.5)) {
    return [forkArrow(sideLeft), forkArrow(sideRight)]
  }
  if (left.link && right.link) return ['left', 'right']
  let leftOn: boolean
  if (left.link !== right.link) leftOn = !left.link
  else if ((left.name === main.name) !== (right.name === main.name)) leftOn = left.name === main.name
  else leftOn = Math.abs(sideLeft) < Math.abs(sideRight)
  return leftOn ? ['up', 'right'] : ['left', 'up']
}

/**
 * 緑看板（首都高）。PA の入口など、JCT でも IC の出口でもない分岐のレイアウト:
 *   - 板は行き先ごとに1枚ずつ分かれ、すき間を空けて並ぶ。板の幅は中身の量に合わせて配分
 *   - 上段に行き先（日本語・大）、その下に英語（小）。「羽田・銀座」は語ごとに横に並べる
 *   - 下段に車線を指す下向き矢印（分岐は斜め下）、その左に路線番号の丸
 *   - 白い距離パネル（江戸橋 / JCT / 200m）は細く、緑の板より背が低い
 * 文字は板の幅を超えない（長体 → 縮小の順に、必ず収める）
 */
function drawGreen(ctx: CanvasRenderingContext2D, panels: Panel[], W: number, H: number): PanelRect[] {
  if (panels.some((p) => p.exit)) return drawExitGantry(ctx, panels, W, H)
  const j = panels[0]?.jct
  if (j) {
    return j.dist
      ? drawJctAdvance(ctx, j.left, j.right, j.arrows, j.name, j.dist, W, H)
      : drawJctMain(ctx, j.left, j.right, j.arrows, j.name, j.en, W, H)
  }
  const M = 4 // 外周（箱のほかの面の色を残す）
  const gap = H * 0.08
  const pad = H * 0.12
  const JA = H * 0.27
  const EN = H * 0.1
  const ITEM_GAP = H * 0.16
  const plans = panels.map((p) => {
    if (p.note) {
      // 「芝浦JCT」も「芝浦 / JCT」の段に分ける（実写は 江戸橋 / JCT / 200m の3段）
      const name = p.text.replace(/\s*(JCT|IC)$/, ' $1')
      const lines = [...name.split(' '), ...(p.sub ? [p.sub] : [])].filter(Boolean)
      const k3 = lines.length >= 3 ? 0.82 : 1
      const sizes = lines.map((l, i) => k3 * (i === 0 ? H * 0.2 : /^\d+m$/.test(l) ? H * 0.17 : H * 0.14))
      let top = 0
      lines.forEach((l, i) => {
        ctx.font = (/^[\x20-\x7e]+$/.test(l) ? fontEn : font)(sizes[i])
        top = Math.max(top, ctx.measureText(l).width)
      })
      return { p, lines, sizes, items: [], top, nat: Math.max(H * 0.5, top + H * 0.16) }
    }
    const items = itemsOf(p).map((it) => {
      ctx.font = font(JA)
      const wj = ctx.measureText(it.ja).width
      ctx.font = fontEn(EN)
      const we = it.en ? ctx.measureText(it.en).width : 0
      // 英語が長すぎるときは英語の方を余分に縮める（日本語が小さくなりすぎないように）
      return { ...it, wj, we, w: Math.max(wj, Math.min(we, wj * 1.4 + H * 0.2)) }
    })
    const top = items.reduce((a, it) => a + it.w, 0) + ITEM_GAP * (items.length - 1)
    const bottom = p.ref || p.sub ? H * 0.95 : H * 0.5
    return { p, lines: [] as string[], sizes: [] as number[], items, top, nat: Math.max(top + pad * 2, bottom, H * 0.8) }
  })
  // 板の幅の配分: 距離パネルを先に（看板全体の3割まで）取り、残りを緑の板に中身の量の割合で分ける
  const avail = W - M * 2 - gap * (panels.length - 1)
  let noteSum = 0
  let greenSum = 0
  for (const pl of plans) {
    if (pl.p.note) noteSum += pl.nat
    else greenSum += pl.nat
  }
  let noteK = 1
  let greenK = 1
  if (greenSum === 0) noteK = avail / noteSum
  else {
    if (noteSum > 0) noteK = Math.min(1, (avail * 0.3) / noteSum)
    greenK = (avail - noteSum * noteK) / greenSum
  }
  const rects: PanelRect[] = []
  let x = M
  for (const pl of plans) {
    const p = pl.p
    const pw = pl.nat * (p.note ? noteK : greenK)
    const y0 = M
    const y1 = p.note ? M + (H - M * 2) * 0.7 : H - M
    const hh = y1 - y0
    const cx = x + pw / 2
    rects.push({ x0: x, x1: x + pw, y0, y1 })
    // 板と、内側の縁取り線
    const ins = H * 0.035
    ctx.fillStyle = p.note ? '#f3f3ef' : GREEN
    ctx.beginPath()
    ctx.roundRect(x, y0, pw, hh, H * 0.03)
    ctx.fill()
    ctx.strokeStyle = p.note ? '#1c2024' : '#ffffff'
    ctx.lineWidth = Math.max(3, H * 0.014)
    ctx.beginPath()
    ctx.roundRect(x + ins, y0 + ins, pw - ins * 2, hh - ins * 2, H * 0.04)
    ctx.stroke()
    if (p.note) {
      // 白い距離パネル: 「江戸橋」「JCT」「200m」を縦に3段
      ctx.fillStyle = '#1c2024'
      const n = pl.lines.length
      pl.lines.forEach((l, i) => {
        ctx.font = (/^[\x20-\x7e]+$/.test(l) ? fontEn : font)(pl.sizes[i])
        const w = ctx.measureText(l).width
        const k = Math.min(1, (pw - H * 0.14) / w)
        textAt(ctx, l, cx, y0 + hh * (0.12 + (0.76 * (i + 0.5)) / n), k, k >= 0.8 ? 1 : k / 0.8)
      })
    } else {
      ctx.fillStyle = '#ffffff'
      const { sx, sy } = fitScale(pl.top, pw - pad * 2)
      const hasEn = pl.items.some((it) => it.en)
      let ix = cx - (pl.top * sx) / 2
      for (const it of pl.items) {
        const icx = ix + (it.w * sx) / 2
        ctx.font = font(JA)
        textAt(ctx, it.ja, icx, hasEn ? H * 0.27 : H * 0.33, sx * Math.min(1, it.w / it.wj), sy)
        if (it.en) {
          ctx.font = fontEn(EN)
          const ek = Math.min(1, it.w / it.we)
          textAt(ctx, it.en, icx, H * 0.49, sx * ek, sy)
        }
        ix += (it.w + ITEM_GAP) * sx
      }
      // 下段: 真ん中に矢印、左に路線番号の丸、右に「出口」。板が細いときは下段ごと小さくする
      const ay = H * 0.76
      const need = (p.ref || p.sub ? H * 0.44 : H * 0.2) * 2
      const k = Math.min(1, (pw - H * 0.1) / need)
      const r = H * 0.1 * k
      const off = H * 0.3 * k
      drawDownArrow(ctx, cx, ay, H * 0.3 * k, p.arrow)
      if (p.ref) drawRouteBadge(ctx, p.ref, cx - off, ay, r)
      if (p.sub) {
        ctx.font = font(H * 0.13 * k)
        const w = ctx.measureText(p.sub).width
        ctx.fillStyle = '#ffffff'
        textAt(ctx, p.sub, cx + off + H * 0.04 * k, ay, Math.min(1, (H * 0.3 * k) / w), 1)
      }
    }
    x += pw + gap
  }
  return rects
}

/**
 * IC出口のある門型看板（実写の首都高・飯田橋出口の手前に寄せたレイアウト）。
 * 板は縦横比を保ったまま（引き伸ばさない）、出口側の端から並べる:
 *   左出口 … [出口看板][本線の板]（出口看板が左の車線の上）
 *   右出口 … [本線の板][出口看板]（出口看板が右の車線の上）
 * 余った幅は板を置かない（門型の梁だけが見える）
 */
function drawExitGantry(ctx: CanvasRenderingContext2D, panels: Panel[], W: number, H: number): PanelRect[] {
  const M = 4
  const gap = H * 0.1
  const hh = H - M * 2
  const nat = panels.map((p) => (p.exit ? 1.4 : 1.3) * hh)
  const total = nat.reduce((a, b) => a + b, 0) + gap * (panels.length - 1)
  const k = Math.min(1, (W - M * 2) / total)
  const widths = nat.map((n) => n * k)
  const rightSide = panels[panels.length - 1].exit?.side === 'right'
  // 出口側の端から並べる
  let x = rightSide ? W - M - (widths.reduce((a, b) => a + b, 0) + gap * k * (panels.length - 1)) : M
  const rects: PanelRect[] = []
  panels.forEach((p, i) => {
    const pw = widths[i]
    const y0 = M
    rects.push({ x0: x, x1: x + pw, y0, y1: y0 + hh })
    // 板と内側の白い縁取り
    const ins = H * 0.035
    ctx.fillStyle = GREEN
    ctx.beginPath()
    ctx.roundRect(x, y0, pw, hh, H * 0.03)
    ctx.fill()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = Math.max(3, H * 0.014)
    ctx.beginPath()
    ctx.roundRect(x + ins, y0 + ins, pw - ins * 2, hh - ins * 2, H * 0.04)
    ctx.stroke()
    if (p.exit) drawExitPanel(ctx, p, x, y0, pw, hh)
    else drawMainPanel(ctx, p, x, y0, pw, hh)
    x += pw + gap * k
  })
  return rects
}

/**
 * 入口案内（一般道から高速入口へ）。緑地に、見出し（首都高速入口／高速入口）と
 * 距離、方向ごとに盾型シールド・入口名・路線名／方面・曲がる向きの矢印を出す。
 * 同じ進入方向から2方向の入口へ行ける場合は段を分けて1枚にまとめる
 */
function drawEntrance(ctx: CanvasRenderingContext2D, sign: EntranceSign, W: number, H: number): PanelRect[] {
  const M = 4
  ctx.fillStyle = GREEN
  ctx.beginPath()
  ctx.roundRect(M, M, W - M * 2, H - M * 2, H * 0.035)
  ctx.fill()
  const ins = H * 0.035
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(3, H * 0.014)
  ctx.beginPath()
  ctx.roundRect(M + ins, M + ins, W - (M + ins) * 2, H - (M + ins) * 2, H * 0.04)
  ctx.stroke()
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'middle'

  const leftText = (text: string, x: number, y: number, px: number, maxW: number, en = false) => {
    ctx.font = en ? fontEn(px) : font(px)
    const w = ctx.measureText(text).width
    const { sx, sy } = fitScale(w, maxW)
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(sx, sy)
    ctx.textAlign = 'left'
    ctx.fillText(text, 0, 0)
    ctx.restore()
    ctx.textAlign = 'center'
  }

  // 見出しと距離
  const headerH = H * 0.19
  const headerY = M + headerH / 2
  leftText(sign.header, H * 0.09, headerY, H * 0.105, W * 0.42)
  ctx.font = font(H * 0.105)
  const headerW = Math.min(ctx.measureText(sign.header).width, W * 0.42)
  ctx.font = fontEn(H * 0.07)
  if (H * 0.09 + headerW + H * 0.12 + ctx.measureText('ENTRANCE').width < W * 0.72) {
    ctx.textAlign = 'left'
    ctx.fillText('ENTRANCE', H * 0.09 + headerW + H * 0.12, headerY + H * 0.008)
    ctx.textAlign = 'center'
  }
  if (sign.distLabel) {
    ctx.font = fontEn(H * 0.11)
    const w = ctx.measureText(sign.distLabel).width
    const { sx, sy } = fitScale(w, H * 0.48)
    textAt(ctx, sign.distLabel, W - H * 0.3, headerY, sx, sy)
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.75)'
  ctx.lineWidth = Math.max(2, H * 0.008)
  ctx.beginPath()
  ctx.moveTo(H * 0.07, M + headerH)
  ctx.lineTo(W - H * 0.07, M + headerH)
  ctx.stroke()

  const areaY = M + headerH
  const areaH = H - M - areaY
  const rowH = areaH / Math.max(1, sign.entries.length)
  sign.entries.forEach((entry, i) => {
    const cy = areaY + rowH * (i + 0.5)
    if (i > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.45)'
      ctx.beginPath()
      ctx.moveTo(H * 0.07, areaY + rowH * i)
      ctx.lineTo(W - H * 0.07, areaY + rowH * i)
      ctx.stroke()
    }
    // 盾型シールド（路線名2文字＋路線記号）
    let textX = H * 0.1
    if (entry.ref || entry.label) {
      const sw = Math.min(H * 0.58, rowH * 0.78)
      const sh = rowH * 0.86
      const sx = H * 0.1 + sw / 2
      expresswayPath(ctx, sx, cy, sw, sh)
      ctx.fillStyle = '#007a33'
      ctx.fill()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = Math.max(2.5, sh * 0.04)
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      if (entry.label) {
        ctx.font = font(sh * ([...entry.label].length >= 3 ? 0.19 : 0.24))
        spaced2(ctx, entry.label, sx, cy - sh * (entry.ref ? 0.27 : 0), sh * 0.2)
      }
      if (entry.ref) {
        const px = sh * (entry.ref.length >= 2 ? 0.4 : 0.46)
        ctx.font = fontEn(px)
        const w = ctx.measureText(entry.ref).width
        textAt(ctx, entry.ref, sx, cy + sh * (entry.label ? 0.18 : 0), Math.min(1, (sw * 0.78) / Math.max(1, w)), 1)
      }
      textX += sw + H * 0.09
    }
    const arrowX = W - H * 0.34
    const textW = Math.max(H * 0.8, arrowX - H * 0.34 - textX)
    const title = entranceTitle(entry)
    const subParts = [entry.name ? entry.route : '', entry.dest].filter(Boolean)
    let sub = subParts.join(' ・ ')
    if (entry.en) sub = sub ? `${sub}  ${entry.en}` : entry.en
    const titlePx = Math.min(H * 0.24, rowH * (sub ? 0.42 : 0.52))
    leftText(title, textX, sub ? cy - rowH * 0.17 : cy, titlePx, textW)
    if (sub) leftText(sub, textX, cy + rowH * 0.25, Math.min(H * 0.125, rowH * 0.27), textW)
    drawArrow(ctx, arrowX, cy, rowH * 0.66, entry.arrow)
  })
  return [{ x0: 0, x1: W, y0: 0, y1: H }]
}

/**
 * 出口看板の中身。左の列に 地名（大）/ 英語 / 「出口 502」の白枠 / EXIT、
 * 右の列に分岐の矢印（手前の看板は本線の縦線から斜めに分かれる矢印、分岐の地点では斜めの矢印だけ）と距離。
 * 右出口は左右を入れ替える（矢印は右上、文字の列は左のまま）
 */
function drawExitPanel(ctx: CanvasRenderingContext2D, p: Panel, x: number, y0: number, pw: number, hh: number): void {
  const ex = p.exit!
  const right = ex.side === 'right'
  // 文字の列と矢印の列（左出口は矢印が右、右出口も実写どおり矢印は右の列）
  // 左出口は分岐の矢じりが左上へ伸びるので、文字の列を少し狭くする
  const colW = pw * (right ? 0.58 : 0.54)
  const tx = x + pw * 0.05 + colW / 2
  const ax = x + pw * (right ? 0.7 : 0.86)
  ctx.fillStyle = '#ffffff'
  ctx.strokeStyle = '#ffffff'
  // 地名（分からない出口は地名なしで「出口」の枠だけ）
  let w = 0
  let f = { sx: 1, sy: 1 }
  if (p.text) {
    ctx.font = font(hh * 0.27)
    w = ctx.measureText(p.text).width
    f = fitScale(w, colW)
    textAt(ctx, p.text, tx, y0 + hh * 0.21, f.sx, f.sy)
  }
  // 英語
  if (p.en) {
    ctx.font = fontEn(hh * 0.15)
    w = ctx.measureText(p.en).width
    f = fitScale(w, colW)
    textAt(ctx, p.en, tx, y0 + hh * 0.42, f.sx, f.sy)
  }
  // 出口番号（白い枠の中に「出口 502」）と EXIT
  const boxY = y0 + hh * 0.62
  if (ex.num) {
    ctx.font = font(hh * 0.13)
    const label = '出口'
    const lw = ctx.measureText(label).width
    ctx.font = fontEn(hh * 0.15)
    const nw = ctx.measureText(ex.num).width
    const space = hh * 0.05
    const bw = Math.min(colW, lw + space + nw + hh * 0.1)
    const bh = hh * 0.18
    ctx.lineWidth = Math.max(2, hh * 0.016)
    ctx.beginPath()
    ctx.roundRect(tx - bw / 2, boxY - bh / 2, bw, bh, hh * 0.02)
    ctx.stroke()
    const kk = Math.min(1, (bw - hh * 0.08) / (lw + space + nw))
    const left0 = tx - ((lw + space + nw) * kk) / 2
    ctx.font = font(hh * 0.13)
    textAt(ctx, label, left0 + (lw * kk) / 2, boxY + hh * 0.005, kk, 1)
    ctx.font = fontEn(hh * 0.15)
    textAt(ctx, ex.num, left0 + (lw + space) * kk + (nw * kk) / 2, boxY + hh * 0.01, kk, 1)
  } else {
    ctx.font = font(hh * 0.14)
    textAt(ctx, '出口', tx, boxY, 1, 1)
  }
  ctx.font = fontEn(hh * 0.12)
  textAt(ctx, 'EXIT', tx, y0 + hh * 0.83, 1, 1)
  // 矢印
  const dir = right ? 1 : -1
  if (ex.dist) {
    // 本線（縦の細い線）と、そこから斜め上に分かれる出口の矢印
    const lw = hh * 0.045
    ctx.lineCap = 'butt'
    ctx.lineWidth = lw
    ctx.beginPath()
    ctx.moveTo(ax, y0 + hh * 0.72)
    ctx.lineTo(ax, y0 + hh * 0.2)
    ctx.stroke()
    const bx = ax, by = y0 + hh * 0.56
    const len = hh * 0.3
    const tipX = bx + dir * len * Math.SQRT1_2
    const tipY = by - len * Math.SQRT1_2
    ctx.lineWidth = lw * 1.25
    ctx.beginPath()
    ctx.moveTo(bx, by)
    ctx.lineTo(tipX - dir * hh * 0.05, tipY + hh * 0.05)
    ctx.stroke()
    // 矢じり
    const hs = hh * 0.13
    ctx.beginPath()
    ctx.moveTo(tipX + dir * hs * 0.15, tipY - hs * 0.15)
    ctx.lineTo(tipX - dir * hs * 0.95, tipY - hs * 0.15)
    ctx.lineTo(tipX + dir * hs * 0.15, tipY + hs * 0.95)
    ctx.closePath()
    ctx.fill()
    // 距離
    // 距離（板の右下。右端の縁取りに掛からないよう、列の中心を内側に寄せて幅を詰める）
    ctx.font = fontEn(hh * 0.15)
    w = ctx.measureText(ex.dist).width
    const dx = x + pw * 0.79
    f = fitScale(w, (x + pw - hh * 0.08 - dx) * 2)
    textAt(ctx, ex.dist, dx, y0 + hh * 0.84, f.sx, f.sy)
  } else {
    // 分岐の地点: 斜め上の矢印だけ（大きめ。板からはみ出さない大きさ）
    drawArrow(ctx, x + pw * (right ? 0.76 : 0.78), y0 + hh * 0.5, hh * 0.5, ex.side)
  }
}

/**
 * 出口看板の隣の本線側の板。上に小さく「次は Next」、真ん中に次の JCT 名（大）と英語、
 * 右の列に上向きの矢印と路線番号の丸（実写の「次は Next 竹橋JCT ⑤ ↑」）。
 * 次の JCT が見つからないときは「次は Next」なしで本線の行き先を同じ形で出す
 */
function drawMainPanel(ctx: CanvasRenderingContext2D, p: Panel, x: number, y0: number, pw: number, hh: number): void {
  const colW = pw * 0.58
  const tx = x + pw * 0.06 + colW / 2
  const ax = x + pw * 0.8
  ctx.fillStyle = '#ffffff'
  if (p.next) {
    ctx.font = font(hh * 0.1)
    const jw = ctx.measureText('次は').width
    ctx.font = fontEn(hh * 0.1)
    const ew = ctx.measureText('Next').width
    const hx = x + pw * 0.09
    ctx.textAlign = 'left'
    ctx.font = font(hh * 0.1)
    ctx.fillText('次は', hx, y0 + hh * 0.15)
    ctx.font = fontEn(hh * 0.1)
    ctx.fillText('Next', hx + jw + hh * 0.05, y0 + hh * 0.15)
    ctx.textAlign = 'center'
    void ew
  }
  // 名前（「竹橋JCT」の JCT は英字のフォント）
  const m = p.text.match(/^(.*?)(JCT|IC)?$/)
  const ja = m?.[1] ?? p.text
  const suffix = m?.[2] ?? ''
  const jaPx = hh * 0.27
  ctx.font = font(jaPx)
  const jw = ctx.measureText(ja).width
  ctx.font = fontEn(jaPx * 0.92)
  const sw = suffix ? ctx.measureText(suffix).width : 0
  const { sx, sy } = fitScale(jw + sw, colW)
  const ny = y0 + hh * (p.next ? 0.45 : 0.36)
  const startX = tx - ((jw + sw) * sx) / 2
  ctx.font = font(jaPx)
  textAt(ctx, ja, startX + (jw * sx) / 2, ny, sx, sy)
  if (suffix) {
    ctx.font = fontEn(jaPx * 0.92)
    textAt(ctx, suffix, startX + jw * sx + (sw * sx) / 2, ny + jaPx * 0.03, sx, sy)
  }
  if (p.en) {
    ctx.font = fontEn(hh * 0.14)
    const f = fitScale(ctx.measureText(p.en).width, colW)
    textAt(ctx, p.en, tx, y0 + hh * (p.next ? 0.7 : 0.6), f.sx, f.sy)
  }
  // 上向き矢印と路線番号
  drawArrow(ctx, ax, y0 + hh * (p.ref ? 0.36 : 0.5), hh * (p.ref ? 0.48 : 0.6), 'up')
  if (p.ref) drawRouteBadge(ctx, p.ref, ax, y0 + hh * 0.77, hh * 0.1)
}

/** 白い矢印（上・左上・右上） */
function drawArrow(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, dir: 'up' | 'left' | 'right'): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(dir === 'up' ? 0 : dir === 'left' ? -Math.PI / 4 : Math.PI / 4)
  const s = size
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.moveTo(0, -s * 0.5)
  ctx.lineTo(s * 0.32, -s * 0.12)
  ctx.lineTo(s * 0.11, -s * 0.12)
  ctx.lineTo(s * 0.11, s * 0.5)
  ctx.lineTo(-s * 0.11, s * 0.5)
  ctx.lineTo(-s * 0.11, -s * 0.12)
  ctx.lineTo(-s * 0.32, -s * 0.12)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

/** 下向き矢印（直進は真下、分岐は斜め下） */
function drawDownArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  dir: 'up' | 'left' | 'right',
): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(dir === 'up' ? Math.PI : dir === 'left' ? Math.PI + Math.PI / 4 : Math.PI - Math.PI / 4)
  const s = size
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.moveTo(0, -s * 0.5)
  ctx.lineTo(s * 0.34, -s * 0.1)
  ctx.lineTo(s * 0.13, -s * 0.1)
  ctx.lineTo(s * 0.13, s * 0.5)
  ctx.lineTo(-s * 0.13, s * 0.5)
  ctx.lineTo(-s * 0.13, -s * 0.1)
  ctx.lineTo(-s * 0.34, -s * 0.1)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

/** エッジ終点での進行方向（ラジアン。終点の15m手前から終点へ） */
function headingAtEnd(e: Edge): number {
  const n = e.pointCount - 1
  const i = Math.min(e.segmentAt(Math.max(0, e.length - 15)), n - 1)
  return Math.atan2(e.zs[n] - e.zs[i], e.xs[n] - e.xs[i])
}

/** エッジ始点での進行方向（ラジアン。始点から15m先へ） */
function headingAtStart(e: Edge): number {
  const i = Math.min(e.segmentAt(Math.min(15, e.length)) + 1, e.pointCount - 1)
  return Math.atan2(e.zs[i] - e.zs[0], e.xs[i] - e.xs[0])
}

/** 角度の差（-π〜π。正が右折方向） */
function angleDiff(from: number, to: number): number {
  let d = to - from
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

/** 路線番号として使える数字だけを取り出す（"15"、"420" など） */
function numericRef(ref: string): string {
  const m = ref.split(/[;,\s]/).map((t) => t.trim()).find((t) => /^\d{1,3}$/.test(t))
  return m ?? ''
}

/** 対象範囲内の国道の番号（それ以外は都道・県道として六角形シールド） */
const NATIONAL_REFS = new Set(['1', '4', '6', '14', '15', '17', '20', '122', '130', '246', '254', '357'])
function isNational(name: string, ref: string): boolean {
  if (/国道/.test(name)) return true
  if (/(都道|県道)/.test(name)) return false
  return NATIONAL_REFS.has(ref)
}

/**
 * 首都高速の路線名から、盾型シールドの上の2文字を作る。
 * 「首都高速都心環状線」→「都環」、「首都高速中央環状線」→「中央」、
 * 「首都高速6号向島線」→「向島」、「首都高速湾岸線」→「湾岸」
 */
function expresswayLabel(name: string): string {
  const base = shortRoute(name)
    .replace(/^\d+号/, '')
    .split('・')[0]
    .replace(/線$/, '')
  if (base === '都心環状') return '都環'
  if (base === '小松川') return '小松川'
  return [...base].slice(0, 2).join('')
}

/** 道路名を行き先表示用に整える（「国道15号」だけの名前はシールドに任せて空に） */
function cleanRoadName(name: string): string {
  const cleaned = name
    .replace(/^(国道|都道|県道|市道|区道)\d+号(線)?/, '')
    .replace(/^(国道|都道|県道)/, '')
    .trim()
  return cleaned.length >= 2 ? cleaned : ''
}

/**
 * 路線番号シールド（国道はおにぎり型、都道・県道は六角形）。
 * 青看板の上では実写どおり、青地に白い輪郭線と白い数字で描く
 * （矢印の上に重ねても輪郭で読み分けられる）。
 */
function drawShield(
  ctx: CanvasRenderingContext2D,
  ref: string,
  national: boolean,
  x: number,
  y: number,
  size: number,
): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.beginPath()
  if (national) {
    // おにぎり型（国道標識）: 上辺が緩やかに膨らみ、左右が丸みを
    // 持って下の丸い頂点へ収束する形。中身は数字だけ
    const s = size
    ctx.moveTo(0, -s * 0.5)
    ctx.bezierCurveTo(s * 0.3, -s * 0.52, s * 0.52, -s * 0.44, s * 0.565, -s * 0.22)
    ctx.bezierCurveTo(s * 0.585, -s * 0.02, s * 0.46, s * 0.28, s * 0.24, s * 0.46)
    ctx.bezierCurveTo(s * 0.13, s * 0.55, s * 0.06, s * 0.58, 0, s * 0.58)
    ctx.bezierCurveTo(-s * 0.06, s * 0.58, -s * 0.13, s * 0.55, -s * 0.24, s * 0.46)
    ctx.bezierCurveTo(-s * 0.46, s * 0.28, -s * 0.585, -s * 0.02, -s * 0.565, -s * 0.22)
    ctx.bezierCurveTo(-s * 0.52, -s * 0.44, -s * 0.3, -s * 0.52, 0, -s * 0.5)
  } else {
    // 六角形（上下が平ら、左右が張る）
    const w = size * 0.62
    const h = size * 0.5
    ctx.moveTo(-w * 0.52, -h)
    ctx.lineTo(w * 0.52, -h)
    ctx.lineTo(w, 0)
    ctx.lineTo(w * 0.52, h)
    ctx.lineTo(-w * 0.52, h)
    ctx.lineTo(-w, 0)
  }
  ctx.closePath()
  ctx.fillStyle = BLUE
  ctx.fill()
  ctx.strokeStyle = '#ffffff'
  // おにぎりは実物の国道標識のように白い縁取りを太めにする
  ctx.lineWidth = Math.max(2.5, size * (national ? 0.075 : 0.055))
  ctx.stroke()
  ctx.fillStyle = '#ffffff'
  // おにぎりは下が細る分、数字を少し小さくして縁取りに触れないようにする
  const digitScale = national
    ? ref.length >= 3
      ? 0.44
      : ref.length === 2
        ? 0.58
        : 0.66
    : ref.length >= 3
      ? 0.52
      : 0.64
  ctx.font = fontEn(size * digitScale)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  // おにぎりは下が細るので、数字は少し上寄りが視覚的な中心になる
  ctx.fillText(ref, 0, size * (national ? -0.03 : 0.03))
  ctx.restore()
}

/** 字間を空けて2文字を書く（「国 道」「都 環」）。ctx.font は先に設定しておく */
function spaced2(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, gap: number): void {
  const chars = [...text]
  if (chars.length !== 2) {
    ctx.fillText(text, x, y)
    return
  }
  const w0 = ctx.measureText(chars[0]).width
  const w1 = ctx.measureText(chars[1]).width
  ctx.fillText(chars[0], x - gap / 2 - w0 / 2, y)
  ctx.fillText(chars[1], x + gap / 2 + w1 / 2, y)
}

/** おにぎり型の輪郭（中心 x,y、大きさ size）。drawShield と同じ形 */
function onigiriPath(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  const s = size
  ctx.beginPath()
  ctx.moveTo(x, y - s * 0.5)
  ctx.bezierCurveTo(x + s * 0.3, y - s * 0.52, x + s * 0.52, y - s * 0.44, x + s * 0.565, y - s * 0.22)
  ctx.bezierCurveTo(x + s * 0.585, y - s * 0.02, x + s * 0.46, y + s * 0.28, x + s * 0.24, y + s * 0.46)
  ctx.bezierCurveTo(x + s * 0.13, y + s * 0.55, x + s * 0.06, y + s * 0.58, x, y + s * 0.58)
  ctx.bezierCurveTo(x - s * 0.06, y + s * 0.58, x - s * 0.13, y + s * 0.55, x - s * 0.24, y + s * 0.46)
  ctx.bezierCurveTo(x - s * 0.46, y + s * 0.28, x - s * 0.585, y - s * 0.02, x - s * 0.565, y - s * 0.22)
  ctx.bezierCurveTo(x - s * 0.52, y - s * 0.44, x - s * 0.3, y - s * 0.52, x, y - s * 0.5)
  ctx.closePath()
}

/** 六角形の輪郭（中心 x,y、大きさ size）。drawShield と同じ形 */
function hexagonPath(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  const w = size * 0.62
  const h = size * 0.5
  ctx.beginPath()
  ctx.moveTo(x - w * 0.52, y - h)
  ctx.lineTo(x + w * 0.52, y - h)
  ctx.lineTo(x + w, y)
  ctx.lineTo(x + w * 0.52, y + h)
  ctx.lineTo(x - w * 0.52, y + h)
  ctx.lineTo(x - w, y)
  ctx.closePath()
}

/** 首都高速の盾型の輪郭（中心 x,y、幅 w・高さ h。上辺は平らで角が丸く、下は丸く尖る） */
function expresswayPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const hw = w / 2
  const hh = h / 2
  const r = w * 0.14
  ctx.beginPath()
  ctx.moveTo(x - hw + r, y - hh)
  ctx.lineTo(x + hw - r, y - hh)
  ctx.quadraticCurveTo(x + hw, y - hh, x + hw, y - hh + r)
  ctx.bezierCurveTo(x + hw, y + hh * 0.25, x + hw * 0.62, y + hh * 0.82, x, y + hh)
  ctx.bezierCurveTo(x - hw * 0.62, y + hh * 0.82, x - hw, y + hh * 0.25, x - hw, y - hh + r)
  ctx.quadraticCurveTo(x - hw, y - hh, x - hw + r, y - hh)
  ctx.closePath()
}

/**
 * 路線番号看板（単独で立つ標識）。実写サンプルに寄せた描画:
 *   国道     … おにぎり型、青地に太い白縁取り、上に「国 道」、中央に大きな数字、下に「ROUTE」
 *   都道府県道 … 六角形、青地に白縁取り、上に「県 道」（東京は「都 道」）、中央に数字、下に所在地の都道府県名（「埼 玉」「東 京」など。行政界データで判定）。
 *              下に路線名の補助標識（クリーム色の横長板に紺文字）
 *   首都高速 … 緑の盾型に白縁取り、上に路線名2文字（都環など）、下に大きく路線記号（C1など）
 * 重複区間はシールドを縦に2枚重ねる。四隅は透明（alphaTest で切り抜く）。
 */
function drawRouteSign(ctx: CanvasRenderingContext2D, route: RouteSign, W: number, H: number): void {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const cx = W / 2
  const auxH = route.aux ? H * (0.42 / (route.shields.length > 1 ? 2.32 : 1.42)) : 0
  const shieldAreaH = H - auxH
  const eachH = shieldAreaH / route.shields.length
  route.shields.forEach((sh, i) => {
    const cy = eachH * (i + 0.5)
    if (sh.kind === 'expressway') {
      const w = Math.min(W * 0.94, eachH * 0.88)
      const h = eachH * 0.96
      expresswayPath(ctx, cx, cy, w, h)
      ctx.fillStyle = '#007a33'
      ctx.fill()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = h * 0.045
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      if (sh.label) {
        ctx.font = font(h * ([...sh.label].length >= 3 ? 0.2 : 0.26))
        spaced2(ctx, sh.label, cx, cy - h * 0.27, h * 0.22)
      }
      const px = h * (sh.ref.length >= 2 ? 0.44 : 0.5)
      ctx.font = fontEn(px)
      const tw = ctx.measureText(sh.ref).width
      textAt(ctx, sh.ref, cx, cy + h * (sh.label ? 0.17 : 0), Math.min(1, (w * 0.78) / Math.max(1, tw)), 1)
      return
    }
    const size = Math.min(eachH * 0.94, W * 0.76)
    if (sh.kind === 'national') onigiriPath(ctx, cx, cy - size * 0.04, size)
    else hexagonPath(ctx, cx, cy, size)
    ctx.fillStyle = '#0a5fc0'
    ctx.fill()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = size * 0.055
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = font(size * 0.17)
    spaced2(ctx, sh.kind === 'national' ? '国道' : prefRouteLabel(sh.pref).top, cx, cy - size * 0.31, size * 0.3)
    const px = size * (sh.ref.length >= 3 ? 0.38 : sh.ref.length === 2 ? 0.46 : 0.52)
    ctx.font = fontEn(px)
    const tw = ctx.measureText(sh.ref).width
    textAt(ctx, sh.ref, cx, cy + size * 0.02, Math.min(1, (size * 0.92) / Math.max(1, tw)), 1)
    if (sh.kind === 'national') {
      ctx.font = fontEn(size * 0.105)
      // 「ROUTE」は字間を空ける（下が細るので小さめに）
      const word = 'ROUTE'
      const widths = [...word].map((c) => ctx.measureText(c).width)
      const gap = size * 0.03
      const total = widths.reduce((a, v) => a + v, 0) + gap * (word.length - 1)
      let x = cx - total / 2
      ctx.textAlign = 'left'
      ;[...word].forEach((c, j) => {
        ctx.fillText(c, x, cy + size * 0.30)
        x += widths[j] + gap
      })
      ctx.textAlign = 'center'
    } else {
      const bottom = prefRouteLabel(sh.pref).bottom
      ctx.font = font(size * ([...bottom].length >= 3 ? 0.13 : 0.16))
      spaced2(ctx, bottom, cx, cy + size * 0.33, size * 0.3)
    }
  })
  if (route.aux) {
    // 路線名の補助標識（クリーム色の横長板に紺文字、細い枠）
    const y0 = shieldAreaH + auxH * 0.08
    const hh = auxH * 0.84
    const x0 = W * 0.03
    const ww = W * 0.94
    ctx.fillStyle = '#f2e3b8'
    ctx.fillRect(x0, y0, ww, hh)
    ctx.strokeStyle = '#3a3f46'
    ctx.lineWidth = Math.max(2, hh * 0.045)
    ctx.strokeRect(x0, y0, ww, hh)
    ctx.fillStyle = '#1c2f6e'
    let px = hh * 0.62
    ctx.font = font(px)
    while (ctx.measureText(route.aux).width > ww * 0.9 && px > 10) {
      px -= 2
      ctx.font = font(px)
    }
    ctx.fillText(route.aux, cx, y0 + hh / 2 + px * 0.02)
  }
}

/**
 * 青看板の行き先文字。実写のように字間を空けて配置する
 * （「札 幌」「丸子橋 勝田橋」）。短い地名ほど字間を広げ、
 * 入りきらなければ字間→文字の順に詰める。
 */
function drawDestText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  px0: number,
): number {
  const chars = [...text]
  let px = px0
  for (;;) {
    ctx.font = font(px)
    const widths = chars.map((c) => ctx.measureText(c).width)
    const natural = widths.reduce((a, w) => a + w, 0)
    // 字間: 2文字は広く、3〜4文字は中くらい、5文字以上は少しだけ
    const gapRatio = chars.length <= 2 ? 0.55 : chars.length <= 4 ? 0.28 : 0.1
    let gap = px * gapRatio
    const total = natural + gap * (chars.length - 1)
    if (total > maxW && natural <= maxW) {
      gap = chars.length > 1 ? (maxW - natural) / (chars.length - 1) : 0
    } else if (natural > maxW) {
      if (px > 12) {
        px -= 2
        continue
      }
      gap = 0
    }
    const scaleX = Math.min(1, maxW / Math.max(1, natural + gap * (chars.length - 1)))
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(scaleX, 1)
    let cx = -(natural + gap * (chars.length - 1)) / 2
    ctx.textAlign = 'left'
    chars.forEach((c, i) => {
      ctx.fillText(c, cx, 0)
      cx += widths[i] + gap
    })
    ctx.restore()
    ctx.textAlign = 'center'
    return px
  }
}

/**
 * 青看板（一般道路の案内標識）。実写サンプル
 * （函館駅／函館山279／札幌5、丸子橋・勝田橋45／市ヶ尾12／東神奈川12）に
 * 寄せたレイアウト:
 *   - 濃い青地に白い細枠線。直進地名は上段中央に大きく、英語はその下に小さく
 *   - 左折地名は左中段、右折地名は右中段、それぞれ英語を下に
 *   - 太い白い十字矢印が板の下半分を占める（直進は中央で上向きに大きく、
 *     左右は下段で横に伸びる）
 *   - 路線番号シールドは矢印の上に重なる（左右は横矢印の上、
 *     直進は縦矢印の途中）
 *   - 交差する道路の名前は、横矢印の中央に重なる横長帯
 *     （青地に白枠・白文字、両端が尖った形）に出す
 */
function drawBlue(ctx: CanvasRenderingContext2D, blue: BlueSign, W: number, H: number): void {
  // 予告青看板は下部に「この先300m」の帯を出す分、内容を上側に寄せる
  const CH = blue.advance300 ? H * 0.84 : H
  if (blue.distance?.length) {
    ctx.fillStyle = BLUE
    ctx.fillRect(0, 0, W, H)
    drawBlueDistance(ctx, blue, W, CH)
    if (blue.advance300) drawAdvanceBand(ctx, W, H)
    return
  }
  ctx.fillStyle = BLUE
  ctx.fillRect(0, 0, W, H)
  // 白い細枠線
  const ins = H * 0.022
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(2, H * 0.008)
  ctx.strokeRect(ins, ins, W - ins * 2, H - ins * 2)
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const cx = W / 2

  const enFont = (px: number) =>
    `${px}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif`
  const drawEn = (en: string, x: number, y: number, maxW: number): void => {
    if (!en) return
    const px = CH * 0.07
    ctx.font = enFont(px)
    const w = ctx.measureText(en).width
    textAt(ctx, en, x, y, Math.min(1, maxW / Math.max(1, w)), 1)
  }

  // 十字矢印（文字の下に敷く。シールドと道路名帯はこの上に重ねる）
  const yArrowH = CH * 0.79 // 横矢印の中心
  const shaftH = CH * 0.064 // 横矢印の軸の太さ
  const shaftW = W * 0.042 // 縦矢印の軸の太さ
  ctx.fillStyle = '#ffffff'
  if (blue.left || blue.right) {
    const x0 = blue.left ? W * 0.105 : cx - shaftW / 2
    const x1 = blue.right ? W * 0.895 : cx + shaftW / 2
    ctx.fillRect(x0, yArrowH - shaftH / 2, x1 - x0, shaftH)
    const head = (x: number, dir: 1 | -1) => {
      ctx.beginPath()
      ctx.moveTo(x, yArrowH)
      ctx.lineTo(x - dir * W * 0.05, yArrowH - CH * 0.085)
      ctx.lineTo(x - dir * W * 0.05, yArrowH + CH * 0.085)
      ctx.closePath()
      ctx.fill()
    }
    if (blue.left) head(W * 0.09, -1)
    if (blue.right) head(W * 0.91, 1)
  }
  if (blue.straight) {
    const yTip = CH * 0.37
    const yHeadBase = CH * 0.475
    const yBot = CH * 0.865
    ctx.beginPath()
    ctx.moveTo(cx, yTip)
    ctx.lineTo(cx + W * 0.042, yHeadBase)
    ctx.lineTo(cx + shaftW / 2, yHeadBase)
    ctx.lineTo(cx + shaftW / 2, yBot)
    ctx.lineTo(cx - shaftW / 2, yBot)
    ctx.lineTo(cx - shaftW / 2, yHeadBase)
    ctx.lineTo(cx - W * 0.042, yHeadBase)
    ctx.closePath()
    ctx.fill()
  }

  // 行き先（直進は上段中央、左折・右折は中段の左右）
  if (blue.straight?.text) {
    drawDestText(ctx, blue.straight.text, cx, CH * 0.14, W * 0.78, CH * 0.145)
    drawEn(blue.straight.en ?? '', cx, CH * 0.255, W * 0.68)
  }
  const xLeft = W * 0.25
  const xRight = W * 0.75
  if (blue.left?.text) {
    drawDestText(ctx, blue.left.text, xLeft, CH * 0.475, W * 0.34, CH * 0.128)
    drawEn(blue.left.en ?? '', xLeft, CH * 0.57, W * 0.34)
  }
  if (blue.right?.text) {
    drawDestText(ctx, blue.right.text, xRight, CH * 0.475, W * 0.34, CH * 0.128)
    drawEn(blue.right.en ?? '', xRight, CH * 0.57, W * 0.34)
  }

  // 路線番号シールド（矢印の上に重ねる）
  const shieldSize = CH * 0.19
  if (blue.left?.ref) drawShield(ctx, blue.left.ref, !!blue.left.national, W * 0.26, yArrowH, shieldSize)
  if (blue.right?.ref) drawShield(ctx, blue.right.ref, !!blue.right.national, W * 0.74, yArrowH, shieldSize)
  const straightRef = blue.straight?.ref ?? blue.roadRef
  const straightNational = blue.straight?.ref ? !!blue.straight.national : !!blue.roadNational
  if (blue.straight && straightRef) {
    drawShield(ctx, straightRef, straightNational, cx, CH * 0.605, shieldSize * 0.92)
  }

  // 交差道路名の帯（横矢印の中央に重なる、両端が尖った横長帯）。
  // 左折先と右折先で名前が違う場合は、帯を中央で分けて左右にそれぞれ出す
  const crossLeft = blue.crossNameLeft
  const crossRight = blue.crossNameRight
  if ((crossLeft || crossRight) && (blue.left || blue.right)) {
    const bandH = CH * 0.13
    const names = crossLeft && crossRight && crossLeft !== crossRight
      ? [crossLeft, crossRight]
      : [crossLeft || crossRight!]
    let px = CH * 0.088
    const fit = () => {
      ctx.font = font(px)
      return names.reduce((a, n) => a + ctx.measureText(n).width, 0)
    }
    while (fit() > W * (names.length > 1 ? 0.4 : 0.22) && px > 10) px -= 2
    const tw = fit()
    const bandW = tw + CH * (names.length > 1 ? 0.2 : 0.13)
    const tip = CH * 0.045
    ctx.beginPath()
    ctx.moveTo(cx - bandW / 2, yArrowH)
    ctx.lineTo(cx - bandW / 2 + tip, yArrowH - bandH / 2)
    ctx.lineTo(cx + bandW / 2 - tip, yArrowH - bandH / 2)
    ctx.lineTo(cx + bandW / 2, yArrowH)
    ctx.lineTo(cx + bandW / 2 - tip, yArrowH + bandH / 2)
    ctx.lineTo(cx - bandW / 2 + tip, yArrowH + bandH / 2)
    ctx.closePath()
    ctx.fillStyle = BLUE
    ctx.fill()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = Math.max(2.5, CH * 0.012)
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = font(px)
    if (names.length === 1) {
      ctx.fillText(names[0], cx, yArrowH + px * 0.02)
    } else {
      // 中央に区切り線を入れ、左半分に左折先、右半分に右折先の名前
      ctx.beginPath()
      ctx.moveTo(cx, yArrowH - bandH / 2)
      ctx.lineTo(cx, yArrowH + bandH / 2)
      ctx.stroke()
      const lw = ctx.measureText(names[0]).width
      const rw = ctx.measureText(names[1]).width
      ctx.fillText(names[0], cx - lw / 2 - CH * 0.035, yArrowH + px * 0.02)
      ctx.fillText(names[1], cx + rw / 2 + CH * 0.035, yArrowH + px * 0.02)
    }
  }
  if (blue.advance300) drawAdvanceBand(ctx, W, H)
}

/**
 * 予告青看板の下部の帯（実写サンプルの「この先300m」）。
 * 白枠の横長帯を右寄りに置き、数字を大きく出す
 */
function drawAdvanceBand(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  const bandH = H * 0.135
  const x0 = W * 0.34
  const x1 = W * 0.955
  const y0 = H - H * 0.028 - bandH
  ctx.fillStyle = BLUE
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(2.5, H * 0.011)
  ctx.beginPath()
  ctx.roundRect(x0, y0, x1 - x0, bandH, H * 0.018)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const cy = y0 + bandH / 2
  const parts: { text: string; px: number; en?: boolean }[] = [
    { text: 'この先', px: H * 0.082 },
    { text: '300', px: H * 0.128, en: true },
    { text: 'm', px: H * 0.088, en: true },
  ]
  let total = 0
  for (const part of parts) {
    ctx.font = part.en ? fontEn(part.px) : font(part.px)
    total += ctx.measureText(part.text).width
  }
  let x = (x0 + x1) / 2 - total / 2
  for (const part of parts) {
    ctx.font = part.en ? fontEn(part.px) : font(part.px)
    ctx.fillText(part.text, x, cy + part.px * 0.03)
    x += ctx.measureText(part.text).width
  }
  ctx.textAlign = 'center'
}

/**
 * 直進のみの青看板（距離標識風）。実写サンプル（稚内318Km／紋別101Km／
 * 常呂24Km）に寄せたレイアウト:
 *   - 左側に上向きの太い矢印、その途中に路線番号シールド
 *   - 右側に行き先地名＋距離（Km）＋英語を、遠い順に最大3段
 *   - 地名は字間を空け、距離は右寄せで「Km」を小さく添える
 */
function drawBlueDistance(ctx: CanvasRenderingContext2D, blue: BlueSign, W: number, H: number): void {
  const rows = blue.distance!
  ctx.fillStyle = BLUE
  ctx.fillRect(0, 0, W, H)
  const ins = H * 0.022
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(2, H * 0.008)
  ctx.strokeRect(ins, ins, W - ins * 2, H - ins * 2)
  ctx.fillStyle = '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  // 左側の上向き矢印（シールドはその途中に重ねる）
  const ax = W * 0.145
  const shaftW = W * 0.045
  const yTip = H * 0.09
  const yHeadBase = H * 0.27
  const yBot = H * 0.91
  ctx.beginPath()
  ctx.moveTo(ax, yTip)
  ctx.lineTo(ax + W * 0.062, yHeadBase)
  ctx.lineTo(ax + shaftW / 2, yHeadBase)
  ctx.lineTo(ax + shaftW / 2, yBot)
  ctx.lineTo(ax - shaftW / 2, yBot)
  ctx.lineTo(ax - shaftW / 2, yHeadBase)
  ctx.lineTo(ax - W * 0.062, yHeadBase)
  ctx.closePath()
  ctx.fill()
  const ref = blue.straight?.ref ?? blue.roadRef
  const national = blue.straight?.ref ? !!blue.straight.national : !!blue.roadNational
  if (ref) drawShield(ctx, ref, national, ax, H * 0.56, H * 0.27)

  // 右側の行き先（遠い順）。1段のときは中央に大きく出す
  const x0 = W * 0.27
  const x1 = W * 0.955
  // 1〜2段のときは段の高さを抑えて中央に寄せる（英語が離れすぎないように）
  const rowH = Math.min((H * 0.88) / Math.max(rows.length, 1), H * 0.34)
  const yTop = (H - rowH * rows.length) / 2
  rows.forEach((row, i) => {
    const cy = yTop + rowH * (i + 0.5)
    const hasEn = !!row.en
    const nameY = hasEn ? cy - rowH * 0.17 : cy
    const px = Math.min(H * 0.175, rowH * (hasEn ? 0.5 : 0.62))
    // 距離（右寄せ。「318Km」のように Km は小さく）
    let distW = 0
    if (row.km !== undefined) {
      const num = row.km < 10 ? row.km.toFixed(1) : String(Math.round(row.km))
      ctx.font = fontEn(px)
      const numW = ctx.measureText(num).width
      ctx.font = fontEn(px * 0.62)
      const kmW = ctx.measureText('Km').width
      distW = numW + kmW + px * 0.08
      ctx.textAlign = 'right'
      ctx.font = fontEn(px * 0.62)
      ctx.fillText('Km', x1, nameY + px * 0.14)
      ctx.font = fontEn(px)
      ctx.fillText(num, x1 - kmW - px * 0.08, nameY)
      ctx.textAlign = 'center'
    }
    // 地名（距離の手前までの幅に、字間を空けて）
    const nameMaxW = x1 - distW - px * 0.35 - x0
    drawDestText(ctx, row.text, x0 + nameMaxW / 2, nameY, nameMaxW, px)
    // 英語（地名の下に小さく、左寄せ）
    if (row.en) {
      const enPx = Math.min(H * 0.085, rowH * 0.3)
      ctx.font = `${enPx}px "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif`
      const w = ctx.measureText(row.en).width
      const avail = x1 - x0
      ctx.textAlign = 'left'
      ctx.save()
      ctx.translate(x0 + px * 0.05, cy + rowH * 0.27)
      ctx.scale(Math.min(1, avail / Math.max(1, w)), 1)
      ctx.fillText(row.en, 0, 0)
      ctx.restore()
      ctx.textAlign = 'center'
    }
  })
}
