/**
 * 画面（Vue）とゲーム本体をつなぐ状態。
 *
 * - hud: ゲームが 4回/秒 ぐらいで書き込み、Vue が表示する
 * - settings: Vue の設定画面が書き込み、ゲームが読む（localStorage に保存）
 *
 * Three.js のオブジェクトはここに入れない（Vue が中身を監視して重くなるため）。
 */
import { reactive, watch } from 'vue'
import {
  CAR_MODELS,
  DEFAULT_CAR_OPTIONS,
  randomPlate,
  sanitizeCarOptions,
  isHexColor,
  randomCaliperColor,
  sanitizeHornFreqs,
  sanitizeHornType,
  plateKindForModel,
  plateUse,
  sanitizeModel,
  sanitizePlate,
  OFFLINE_TRAFFIC_MAX,
  sanitizeMobCount,
  type CarModel,
  type CarOptions,
  type HornType,
  type Plate,
} from '@shutoko/shared'
import {
  QUALITY,
  sanitizeQuality,
  sanitizeRenderScale,
  type QualityChoice,
  type QualityLevel,
  type QualityPreset,
  type RenderScale,
} from './quality.ts'
import type { BenchResult } from './benchmark.ts'
import { deviceMemoryGb, initialQualityFor, sanitizeMemoryMode, type MemoryMode } from './memoryGuard.ts'
import { GAUGE_DESIGNS, sanitizeGaugeDesignId } from './gaugeDesigns.ts'
import { isNativeApp, isSmartphone, isTouchDevice } from '../platform.ts'
import {
  generateLicenseNumber,
  isDateString,
  isLicenseNumber,
  sanitizePrefecture,
  toDateString,
  type Prefecture,
} from './profile.ts'
import type { MapLive, WorldMap } from './ui/WorldMap.ts'
import type { DeliveryMode } from './delivery.ts'
import {
  sanitizeDayOfYear,
  sanitizeSeasonMode,
  setSeasonSetting,
  SPRING_FIXED_DAY,
  type SeasonMode,
} from './world/season.ts'

/**
 * 初回プレイヤー名の候補（ユニークな名前＋ナンバーの4桁で初期名にする）。
 * 東京・首都高・夜のドライブにちなんだ言葉を集めた。
 */
export const INITIAL_PLAYER_NAMES = [
  '夜の首都高', '湾岸の風', '環状線の星', 'レインボーブリッジ', '大黒パーキング', '辰巳の月', '箱崎ジャンクション', '有明の灯り',
  '芝浦ふ頭', '台場の夜景', '銀座のネオン', '丸の内の静寂', '神田橋の影', '江戸橋の霧', '汐留の光', '浜崎橋の風',
  'レインボー大橋', '羽田の滑走路', '大井ふ頭', '平和島の朝', '昭和島の夕', '東雲の空', '豊洲の水面', '晴海の波',
  '月島の路地', '勝どきの橋', '築地の朝市', '新橋の灯', '虎ノ門の坂', '赤坂の夜', '六本木ヒルズ', '麻布の丘',
  '白金の森', '目黒川の桜', '恵比寿の坂', '代官山の風', '中目黒の川', '池尻の橋', '三軒茶屋の月', '下北沢の路地',
  '渋谷スクランブル', '原宿の森', '表参道の欅', '青山の灯り', '外苑の銀杏', '信濃町の坂', '四谷の土手', '市ヶ谷の堀',
  '飯田橋の橋', '神楽坂の石畳', '早稲田の杜', '高田馬場の星', '目白の庭', '池袋の灯', '大塚の薔薇', '巣鴨の地蔵',
  '駒込の桜', '田端の坂', '日暮里の夕', '上野の山', '御徒町の灯', '秋葉原の光', '神田の川', '日本橋の麒麟',
  '京橋の明かり', '八重洲の風', '有楽町の星', '日比谷の森', '霞が関の朝', '永田町の丘', '半蔵門の堀', '九段の坂',
  '竹橋の水面', '大手町の灯', '神保町の本', '御茶ノ水の橋', '湯島の梅', '本郷の坂', '根津の路地', '千駄木の夕',
  '浅草の雷門', '蔵前の橋', '両国の川', '錦糸町の灯', '亀戸の藤', '平井の川面', '小岩の風', '新小岩の星',
  '葛西の海風', '西葛西の月', '船堀の塔', '一之江の朝', '瑞江の夕', '篠崎の川', '金町の灯', '亀有の路地',
  '北千住の橋', '南千住の風', '三ノ輪の夕', '入谷の朝顔', '鶯谷の坂', '根岸の里', '谷中の猫', '西日暮里の空',
  '王子飛鳥山', '赤羽の川面', '板橋の宿', '大山の商店街', '成増の丘', '練馬の畑', '石神井の池', '大泉の森',
  '吉祥寺の池', '三鷹の森', '武蔵境の星', '国分寺の崖', '立川の空', '八王子の山', '町田の丘', '多摩の川',
  '調布の飛行場', '府中の森', '小金井の桜', '小平の畑', '東村山の夕', '清瀬の森', '東久留米の川', '西東京の空',
  '夜明けの環状', '真夜中の湾岸', '朝焼けの首都高', '夕凪のレインボー', '星空のジャンクション', '月明かりの本線', '霧の浜崎橋', '雨上がりの銀座',
  '風の吹く大黒', '潮の香る有明', '光の粒の台場', '静かな辰巳', '眠らない箱崎', '走り屋の影', '流星のドライバー', '彗星のステアリング',
  '蒼い夜の旅人', '銀色の車線', 'オレンジの街灯', '青い案内標識', '緑の緑看板', '白い車線の夢', '赤いテールランプ', '黄色いフォグランプ',
]

/** 初期名を作る（候補から1つ＋ナンバープレートの一連番号を4桁にそろえたもの） */
function initialPlayerName(plateNumber: string): string {
  const base = INITIAL_PLAYER_NAMES[Math.floor(Math.random() * INITIAL_PLAYER_NAMES.length)]
  const digits = plateNumber.replace(/\D/g, '').padStart(4, '0').slice(-4)
  return `${base}${digits}`
}

export const hud = reactive({
  loading: '準備中…',
  /** 初回読み込みの進捗（0〜1）。-1 のときはバーを出さない（エラー表示など） */
  loadingProgress: 0,
  /** 読み込み中の補足（省メモリで起動している理由・失敗理由など）。空なら出さない */
  loadingDetail: '',
  /** プレイ画面が出たあとの最終処理（遅延読み込み・周囲タイル生成）中か */
  finalLoading: false,
  /** 最終処理の進捗（0〜1）。遅延読み込みの完了割合が主で、最後は安定確認で進む */
  finalLoadingProgress: 0,
  /** 最終処理中の作業名（例: 店・施設の看板を読み込み中…） */
  finalLoadingDetail: '',
  speedKmh: 0,
  gear: 'D',
  /** エンジンの回転数（rpm） */
  rpm: 0,
  /** 二眼メーター用: タコメーターのレッドライン（rpm）とスピードメーターの上限（km/h） */
  redline: 6800,
  speedMax: 260,
  /** ヘッドライトが点いているか（インジケーター用） */
  lightsOn: false,
  /** 架空の燃料（0〜1） */
  fuel: 0.82,
  /** オドメーター（総走行距離 km） */
  odometerKm: 0,
  /** 風（「南西 5.2m/s」など。弱いときは「なし」） */
  wind: '',
  limit: 0,
  roadName: '',
  overSpeed: false,
  violations: 0,
  /** 今回の走行の交通事故（車どうしの衝突）の数 */
  accidents: 0,
  /** 直前の違反の内容（数秒だけ表示） */
  violationText: '',
  fps: 0,
  /** 1% Low（直近10秒の遅い側1%のフレーム平均から換算したfps。0 = 計測中） */
  fpsLow1: 0,
  drawCalls: 0,
  triangles: 0,
  /** フレーム時間（ms）の平均と内訳。性能表示用 */
  frameMs: 0,
  cpuMs: 0,
  renderMs: 0,
  /** GPU 実時間（ms）の平均。0 = 計測なし（タイマクエリが使えない環境） */
  gpuMs: 0,
  /** 現在の解像度倍率（動的解像度で変わる） */
  pixelRatio: 1,
  mobVisible: 0,
  mobTotal: 0,
  buildings: 0,
  /** そのうち LOD2 で表示している棟数 */
  lod2: 0,
  /** JS ヒープ使用量（MB）。-1 = performance.memory が取れない環境 */
  heapMb: -1,
  /** JS ヒープ上限（MB）。-1 = 取れない環境 */
  heapLimitMb: -1,
  /** 端末メモリ（navigator.deviceMemory、GB）。-1 = 取れない環境 */
  deviceMemoryGb: -1,
  /** GPU 側に保持しているジオメトリ数・テクスチャ数（renderer.info.memory） */
  geometries: 0,
  textures: 0,
  /** テクスチャ配列のチャンク数（シーン内にある分。memoryGuard.ts・docs/graphics.md 参照） */
  textureArrayChunks: 0,
  /** 名前アトラスの枚数（駐車場・バス停の分。店・建物名は担当外のため含まない） */
  nameAtlases: 0,
  /** 系統別の保持タイル数（性能表示用の文字列。空なら出さない） */
  retainedTiles: '',
  /** メモリ予算制の劣化段階（0 = 通常、1〜4 = 劣化中。memoryGuard.ts） */
  memoryStage: 0,
  /** メモリ逼迫で省メモリ再読み込みを提案中か（段階4。ボタン表示用） */
  memoryReloadSuggested: false,
  /** 性能詳細（解像度の内訳・最長フレーム。性能表示ONのときだけ更新） */
  perfDetail: '',
  /** メモリ判定の詳細（予算・逼迫内訳・主因。性能表示ONのときだけ更新） */
  memoryDetail: '',
  mode: 'offline' as
    | 'online'
    | 'offline'
    | 'connecting'
    | 'maintenance'
    | 'update-required'
    | 'login-required'
    | 'kicked',
  /** 接続状態の表示文（メンテナンス中・更新案内など。空なら出さない） */
  connectionDetail: '',
  players: 0,
  camera: 'chase' as 'chase' | 'far' | 'hood',
  /** 表示の問題（建物が出ないときなど）。性能表示に出す */
  problem: '',
  /** 全体地図のダイアログを開いているか */
  mapOpen: false,
  /** 自動運転中の表示（目的地までの距離など）。自動運転していないときは空 */
  autopilot: '',
  /** ナビ案内の矢印（← → ↑ ↩）。案内していないときは空 */
  navArrow: '',
  /** ナビ案内の文言（例: 「300m先 右折」） */
  navText: '',
  /** ナビ案内の補足（曲がった先の道路名・残り距離など） */
  navSub: '',
  /** 他プレイヤー視点中の表示（空なら通常視点） */
  spectate: '',
  /** 他プレイヤー視点中の相手の名前と表示ID（名前の付近に @xxxxx と薄く小さく出す） */
  spectateName: '',
  spectateUserId: '',
  /** 数秒だけ出すお知らせ（自動運転の開始など） */
  notice: '',
  /** 道路タイル先読み・ジャンプ先準備中の小さな表示（初回読み込み画面とは別） */
  streamNotice: '',
  /** 道路タイル常駐・先読みの性能表示用文字列 */
  streamStats: '',
  /** WebSocket アップロード量（バイト/秒、1秒ごとに更新。HTTP取得は含まない） */
  netUpBytesPerSec: 0,
  /** WebSocket ダウンロード量（バイト/秒、1秒ごとに更新。HTTP取得は含まない） */
  netDownBytesPerSec: 0,
  /** 自動運転の解除・終了を知らせる画面の見出し（空なら出さない） */
  autopilotEnd: '',
  /** 自動運転の解除・終了の理由（見出しの下に出す） */
  autopilotEndSub: '',
  /** 画面中央に大きく出すお知らせ（高速道路への出入りなど） */
  centerNotice: '',
  /** 中央お知らせの補足行（高速料金の金額・イベントの住所など） */
  centerNoticeSub: '',
  /** 中央お知らせの補足2行目（注記。スマホで補足行が折れないよう住所行と分ける） */
  centerNoticeSub2: '',
  /** ゲーム内の時刻（例: 17:30） */
  clock: '--:--',
})

/** Vue の画面部品が用意する描画先（Vue に監視させないので reactive にしない） */
export const ui = {
  minimap: null as HTMLCanvasElement | null,
  /** 全体地図（ゲームが用意する） */
  worldMap: null as WorldMap | null,
  /** 全体地図に描く、今の自分・MOB・ほかのプレイヤーの位置 */
  mapLive: null as (() => MapLive) | null,
  /** 地図でクリックした場所の近くの道路を探す（ジャンプ先の候補） */
  findJump: null as ((x: number, z: number) => JumpTarget | null) | null,
  /** 候補の道路へ車を移す */
  jumpTo: null as ((t: JumpTarget) => void) | null,
  /** 遠方のクリック地点まわりの道路タイルを裏で用意してから候補を探す */
  prepareJumpTarget: null as ((x: number, z: number) => Promise<JumpTarget | null>) | null,
  /** 候補の道路まで自動運転で行く。始められないときは理由を返す（始められたら null） */
  startAutopilot: null as ((t: JumpTarget) => string | null) | null,
  /** 候補の道路までナビ案内する（手動運転）。始められないときは理由を返す（始められたら null） */
  startNavigation: null as ((t: JumpTarget) => string | null) | null,
  /** 設定中の目的地（地図画面の表示・クリア用）。なければ null */
  navigationDest: null as (() => { name: string; remaining: number; autopilot: boolean } | null) | null,
  /** 目的地・案内をクリアする */
  clearNavigation: null as (() => void) | null,
  /** ほかのプレイヤーの一覧（地図の追従・視点の対象選び用） */
  otherPlayers: null as (() => { id: number; name: string; userId?: string; dist: number; x: number; z: number }[]) | null,
  /** 対象プレイヤーを自動追従する。始められないときは理由を返す */
  followPlayer: null as ((id: number) => string | null) | null,
  /** 対象プレイヤーの視点で見る。始められないときは理由を返す */
  spectatePlayer: null as ((id: number) => string | null) | null,
  /** 他プレイヤー視点をやめて通常視点に戻る */
  stopSpectate: null as (() => void) | null,
  /** グラフィックの自動設定ベンチマークを始める。始められないときは理由を返す */
  startBenchmark: null as (() => string | null) | null,
  /** ベンチマークを中断する（元の設定・位置に戻る） */
  cancelBenchmark: null as (() => void) | null,
  /** 提示中の配達依頼を受注する（モード選択つき） */
  acceptDelivery: null as ((mode: DeliveryMode) => void) | null,
  /** 提示中の配達依頼を見送る */
  declineDelivery: null as (() => void) | null,
  /** 受注中の配達をキャンセルする（ペナルティなし） */
  cancelDelivery: null as (() => void) | null,
  /** 全プレイヤー向けチャットを送信する。送れなかったら理由を返す（送れたら null） */
  sendChat: null as ((text: string) => string | null) | null,
}

/** ベンチマークの進行・結果表示（プレイ画面のオーバーレイと設定画面が読む） */
export const benchmark = reactive({
  running: false,
  /** 進捗表示の文言（例: 「高画質を計測中」） */
  label: '',
  /** 全体の進捗 0〜1 */
  progress: 0,
  /** 計測済みプリセットの結果 */
  results: [] as BenchResult[],
  /** 採用したプリセット（完了後） */
  adopted: null as QualityLevel | null,
  /** 結果表示を閉じられる状態か（完了・中断後） */
  finished: false,
  /** 完了・中断の説明 */
  message: '',
})

/** ジャンプ先（地図でクリックした場所の近くの道路） */
export interface JumpTarget {
  edgeId: number
  /** 道路上の位置（始点からの距離） */
  s: number
  x: number
  z: number
  /** 表示用の道路名 */
  name: string
  /** クリックした場所からの距離（m） */
  distance: number
}

/** 最初から解放されている車種（軽系全車種＋原付）。それ以外は30,000コインで購入して解放する */
export const FREE_MODELS: CarModel[] = CAR_MODELS.filter((m) => m.startsWith('kei') || m === 'moped') as CarModel[]

export interface Settings {
  quality: QualityChoice
  /** カスタム画質の各項目（プリセット選択時はその値が入る） */
  customQuality: QualityPreset
  /**
   * レンダリング解像度（0.5 / 0.75 / 1 / 1.5 / 2）。画質プリセットとは独立で、
   * 3D描画だけを表示解像度のこの割合で描いて拡大表示する（UIは表示解像度のまま）。
   * 動的解像度はこの上限の範囲内でさらに下げる。既定1（従来どおり）
   */
  renderScale: RenderScale
  /** 道路タイル先読みのメモリ方針（auto = 端末・画質から自動、low = 省メモリ、high = 多く使う） */
  memoryMode: MemoryMode
  /** スマホ・タブレットでプレイ開始時にフルスクリーン＋横向き固定を試みる（既定オン） */
  fullscreenOnPlay: boolean
  /** 例: ws://192.168.1.10:8787 。空ならオフライン（1人用） */
  serverUrl: string
  /** オフライン時の MOB 台数 */
  offlineTraffic: number
  /** プレイヤー名（ほかのプレイヤーの画面で、車の上に表示される） */
  playerName: string
  /** 車種（初回は軽自動車。軽以外は購入して解放する） */
  carModel: CarModel
  /** 購入済み・解放済みの車種（軽自動車と原付は最初から解放。既存プレイヤーは使っていた車種も解放済みにする） */
  ownedCars: CarModel[]
  plate: Plate
  carColor: string
  /** 装備（リアガラススモーク・フォグランプ・ヘッドライトの色） */
  carOptions: CarOptions
  showStats: boolean
  /** プレイ画面右下のショートカットキー一覧を表示するか（タッチ端末では出ない。K キーで切替） */
  showShortcuts: boolean
  /** アナログメーター（二眼メーター）を表示するか（ボタンと G キーで切替） */
  gaugeVisible: boolean
  /** アナログメーターのデザイン（gaugeDesigns.ts の id） */
  gaugeDesign: string
  /** アナログメーターの不透明度（0.15〜1。1 で従来どおり不透明） */
  gaugeOpacity: number
  /** アナログメーターの大きさ倍率（画面比例サイズに掛ける。0.5/0.75/1/1.25） */
  gaugeScale: number
  /** オフライン時の時刻（0〜24） */
  offlineHour: number
  /** オフライン時の1日の長さ（分）。0 で時刻を止める */
  offlineDayMinutes: number
  /** ミニマップの表示範囲（半径 m） */
  minimapRange: number
  /** サーバーの時間に関わらず昼にする（自分の画面だけ） */
  alwaysDay: boolean
  /** サーバーの天気に関わらず晴れにする（自分の画面だけ） */
  alwaysClear: boolean
  /** 季節（日付）の決め方。real=現実の日付に同期（既定）/ spring=春・満開に固定 / manual=通日を指定 */
  seasonMode: SeasonMode
  /** seasonMode='manual' のときの通日（1〜365） */
  seasonDay: number
  /** クラクションの種類（渦巻き／平型） */
  hornType: HornType
  /** クラクションの重ね合わせの数（1〜3） */
  hornCount: number
  /** クラクションの音の高さ（Hz。300〜1000 の50刻み。3つ分を持ち、hornCount の数だけ使う） */
  hornFreqs: number[]
  /** エンジン音の大きさ（0〜1。0 で鳴らさない） */
  engineVolume: number
  /** ほかの車（MOB・他プレイヤー）のエンジン音の大きさ（0〜1。0 で鳴らさない） */
  otherEngineVolume: number
  /** 風の音・風切り音の大きさ（0〜1。0 で消す） */
  windVolume: number
  /** 雨の音の大きさ（0〜1。0 で消す） */
  rainVolume: number
  /** バック中の警告音（ピー、ピー）の大きさ（0〜1。0 で消す。ほかのプレイヤーの分も含む） */
  reverseVolume: number
  /** 自動運転で速度制限を無視する（既定オフ。通常は制限+15km/h程度で巡航し、無視して一般道+30km/h・高速+40km/h以上出せば速度超過として記録される） */
  autopilotIgnoreSpeedLimit: boolean
  /** 自動運転で信号を無視する（既定オフ。無視して走れば信号無視として記録される） */
  autopilotIgnoreSignals: boolean
  /** 自動運転で信号優先制御を使う（既定オン。近づいた信号をサーバーが青に寄せる） */
  autopilotSignalPriority: boolean
  /** 配達の依頼を受け付ける（既定オン。オフにすると依頼が発生しない） */
  deliveryEnabled: boolean
  /** 初回プレイ日（YYYY-MM-DD）。プロフィールカードの交付日に当たる欄に表示する */
  firstPlayDate: string
  /** プロフィールカードの番号（16桁。生成したら変わらない） */
  licenseNumber: string
  /** プロフィールカードの公安委員会の都道府県（プレイヤーが選べる） */
  prefecture: Prefecture
  /** コインのチュートリアルを閉じたか（アカウントに保存し、端末を変えても再表示しない） */
  tutorialDone: boolean
  /** ベンチマークの前回結果（採用した画質は quality にも入る。手動変更はいつでも可能） */
  benchmarkResult: {
    level: QualityLevel
    /** 実施日時（ISO文字列） */
    at: string
    /** 計測時のレンダリング解像度（旧データにはない。その場合は100%で測ったもの） */
    renderScale?: RenderScale
    results: BenchResult[]
  } | null
}

const KEY = 'shutoko.settings.v1'

function defaultServerUrl(): string {
  // アプリ（Android・Windows）は最初はオフライン。設定画面でサーバーを入れる
  if (isNativeApp()) return ''
  // サーバーから配信されている（http/https で開いている）なら、同じサーバーにつなぐ
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    if (location.port === '5173') return '' // vite の開発サーバー
    return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`
  }
  return ''
}

/** 初回プレイ日の推定。保存済み設定がある既存プレイヤーは、違反履歴の最古の日付があればそれを使い、なければ今日にする */
function estimateFirstPlayDate(): string {
  try {
    const saved = JSON.parse(localStorage.getItem('shutoko.violations.v1') ?? 'null')
    const times = (Array.isArray(saved?.history) ? saved.history : [])
      .map((e: { at?: unknown }) => e?.at)
      .filter((at: unknown): at is number => typeof at === 'number' && at > 0)
    if (times.length > 0) return toDateString(new Date(Math.min(...times)))
  } catch {
    // 壊れた保存は無視
  }
  return toDateString(new Date())
}

/** 保存済みベンチマーク結果の検証（壊れていたら null） */
function sanitizeBenchmarkResult(v: unknown): Settings['benchmarkResult'] {
  const o = v as { level?: unknown; at?: unknown; renderScale?: unknown; results?: unknown } | null
  if (!o || typeof o !== 'object') return null
  if (!['low', 'mid', 'high', 'ultra'].includes(o.level as string)) return null
  if (typeof o.at !== 'string' || !Array.isArray(o.results)) return null
  const results: BenchResult[] = []
  for (const r of o.results as Record<string, unknown>[]) {
    if (!r || !['low', 'mid', 'high', 'ultra'].includes(r.level as string)) return null
    const num = (k: string) => (typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : NaN)
    const [fps, low1Fps, p95Ms, scale, targetFps] = [num('fps'), num('low1Fps'), num('p95Ms'), num('scale'), num('targetFps')]
    if ([fps, low1Fps, p95Ms, scale, targetFps].some(Number.isNaN)) return null
    results.push({ level: r.level as QualityLevel, fps, low1Fps, p95Ms, scale, targetFps, pass: r.pass === true })
  }
  return { level: o.level as QualityLevel, at: o.at, renderScale: sanitizeRenderScale(o.renderScale), results }
}

function load(): Settings {
  const today = toDateString(new Date())
  const initialPlate = randomPlate()
  // スマホは初期設定を自動で「低」にする（スマホアプリ版・スマホブラウザとも）。
  // タブレット等のタッチ端末もメモリと描画負荷の都合で「低」から始める
  // （iPhone 11 では「中」の読み込みピークでタブが落ちた。ベンチマークや手動で上げられる）。
  // deviceMemory が2GB以下の端末も「低」から始める（常駐データが1GB級のため。
  // memoryGuard.ts の initialQualityFor）。これは保存済み設定が無い初回だけの
  // 既定で、保存済みの画質は下でそのまま使う
  const initialQuality = initialQualityFor({
    smartphone: isSmartphone(),
    touch: isTouchDevice(),
    deviceMemoryGb: deviceMemoryGb(),
  })
  const base: Settings = {
    quality: initialQuality,
    customQuality: { ...QUALITY[initialQuality] },
    renderScale: 1,
    memoryMode: 'auto',
    fullscreenOnPlay: true,
    serverUrl: defaultServerUrl(),
    offlineTraffic: 1500,
    playerName: initialPlayerName(initialPlate.number),
    carModel: 'kei',
    ownedCars: [...FREE_MODELS],
    plate: initialPlate, // 初回はランダムに割り振る（保存済み設定があればそちらを使う。初期名の4桁もこの番号）
    carColor: '#c8102e',
    // ブレーキキャリパーの色は初めて起動したときにランダムに決める
    carOptions: { ...DEFAULT_CAR_OPTIONS, caliper: randomCaliperColor() },
    showStats: true,
    showShortcuts: true,
    gaugeVisible: true,
    gaugeDesign: GAUGE_DESIGNS[0].id,
    gaugeOpacity: 1,
    gaugeScale: 1,
    offlineHour: 17,
    offlineDayMinutes: 20,
    minimapRange: 400,
    alwaysDay: false,
    alwaysClear: false,
    seasonMode: 'real',
    seasonDay: SPRING_FIXED_DAY,
    hornType: 'spiral',
    hornCount: 2,
    hornFreqs: [400, 500, 600],
    engineVolume: 0.6,
    otherEngineVolume: 0.6,
    windVolume: 0.6,
    rainVolume: 0.6,
    reverseVolume: 0.6,
    autopilotIgnoreSpeedLimit: false,
    autopilotIgnoreSignals: false,
    autopilotSignalPriority: true,
    deliveryEnabled: true,
    firstPlayDate: today,
    licenseNumber: generateLicenseNumber(today),
    prefecture: '東京都',
    tutorialDone: false,
    benchmarkResult: null,
  }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (saved) {
      const { weather: _oldWeather, ...rest } = saved
      // 初回プレイ日・番号・都道府県は後から足した項目。記録がなければ推定・生成して保存し直す
      const firstPlayDate = isDateString(saved.firstPlayDate) ? saved.firstPlayDate : estimateFirstPlayDate()
      const licenseNumber = isLicenseNumber(saved.licenseNumber, firstPlayDate)
        ? saved.licenseNumber
        : generateLicenseNumber(firstPlayDate)
      const savedModel = saved.carModel ? sanitizeModel(saved.carModel) : base.carModel
      // 購入済み車種は後から足した項目。記録がなければ既存プレイヤーとして、
      // 軽自動車に加えて今使っている車種も解放済みにする（使えなくならないように）
      const ownedCars: CarModel[] = Array.isArray(saved.ownedCars)
        ? [...new Set([...FREE_MODELS, ...saved.ownedCars.filter((m: unknown): m is CarModel => (CAR_MODELS as readonly string[]).includes(String(m)))])]
        : [...new Set([...FREE_MODELS, savedModel])]
      const carModel = ownedCars.includes(savedModel) ? savedModel : 'kei'
      return {
        ...base,
        ...rest,
        ownedCars,
        firstPlayDate,
        licenseNumber,
        prefecture: sanitizePrefecture(saved.prefecture),
        gaugeVisible: saved.gaugeVisible !== false,
        showShortcuts: saved.showShortcuts !== false,
        gaugeDesign: sanitizeGaugeDesignId(saved.gaugeDesign),
        gaugeOpacity:
          typeof saved.gaugeOpacity === 'number' && Number.isFinite(saved.gaugeOpacity)
            ? Math.min(1, Math.max(0.15, saved.gaugeOpacity))
            : base.gaugeOpacity,
        gaugeScale: [0.5, 0.75, 1, 1.25].includes(saved.gaugeScale)
          ? saved.gaugeScale
          : base.gaugeScale,
        alwaysDay: saved.alwaysDay === true,
        autopilotIgnoreSpeedLimit: saved.autopilotIgnoreSpeedLimit === true,
        autopilotIgnoreSignals: saved.autopilotIgnoreSignals === true,
        autopilotSignalPriority: saved.autopilotSignalPriority !== false,
        deliveryEnabled: saved.deliveryEnabled !== false,
        tutorialDone: saved.tutorialDone === true,
        alwaysClear: saved.alwaysClear === true,
        seasonMode: sanitizeSeasonMode(saved.seasonMode),
        seasonDay: sanitizeDayOfYear(saved.seasonDay),
        carModel,
        // ナンバーの色は用途（自家用／事業用）と車種から決め直す（旧データの色選択を移行）
        plate: sanitizePlate(saved.plate ?? base.plate, carModel),
        carOptions: {
          ...sanitizeCarOptions(saved.carOptions),
          // キャリパーの色がまだ保存されていない（追加前の設定）ならランダムに決める
          caliper: isHexColor(saved.carOptions?.caliper) ? saved.carOptions.caliper.toLowerCase() : base.carOptions.caliper,
        },
        // 保存済みの画質は上書きしない（スマホでも手動・ベンチマークで上げた設定を保つ）。
        // 保存が無い・壊れている項目だけ初回既定（スマホは「低」）に寄せる
        quality: ['low', 'mid', 'high', 'ultra', 'custom'].includes(saved.quality) ? saved.quality : base.quality,
        customQuality: sanitizeQuality(saved.customQuality, base.customQuality),
        renderScale: sanitizeRenderScale(saved.renderScale),
        memoryMode: sanitizeMemoryMode(saved.memoryMode),
        // オフライン MOB 台数は上限緩和後の範囲に丸める（壊れた保存・上限超えは既定に戻す）
        offlineTraffic: sanitizeMobCount(saved.offlineTraffic, OFFLINE_TRAFFIC_MAX) ?? base.offlineTraffic,
        fullscreenOnPlay: saved.fullscreenOnPlay !== false,
        benchmarkResult: sanitizeBenchmarkResult(saved.benchmarkResult),
        hornType: sanitizeHornType(saved.hornType) ?? base.hornType,
        hornCount: [1, 2, 3].includes(saved.hornCount) ? saved.hornCount : base.hornCount,
        hornFreqs: (() => {
          const f = sanitizeHornFreqs(saved.hornFreqs) ?? []
          return [f[0] ?? 400, f[1] ?? 500, f[2] ?? 600]
        })(),
        engineVolume:
          typeof saved.engineVolume === 'number' && saved.engineVolume >= 0 && saved.engineVolume <= 1 ? saved.engineVolume : base.engineVolume,
        otherEngineVolume:
          typeof saved.otherEngineVolume === 'number' && saved.otherEngineVolume >= 0 && saved.otherEngineVolume <= 1
            ? saved.otherEngineVolume
            : base.otherEngineVolume,
        rainVolume: typeof saved.rainVolume === 'number' && saved.rainVolume >= 0 && saved.rainVolume <= 1 ? saved.rainVolume : base.rainVolume,
        windVolume: typeof saved.windVolume === 'number' && saved.windVolume >= 0 && saved.windVolume <= 1 ? saved.windVolume : base.windVolume,
        reverseVolume:
          typeof saved.reverseVolume === 'number' && saved.reverseVolume >= 0 && saved.reverseVolume <= 1 ? saved.reverseVolume : base.reverseVolume,
      }
    }
  } catch {
    // localStorage が使えない環境でもそのまま動かす
  }
  return base
}

export const settings = reactive<Settings>(load())

// 季節設定を season.ts へ同期する（太陽・開花・街路樹抽選が同じ日付を見る）。
// 起動時の同期は配置計画（Props）より前に済む。変更時は太陽と花びらが即時、
// 樹種抽選と花色は走り直しで反映される
setSeasonSetting(settings.seasonMode, settings.seasonDay)
watch(
  () => [settings.seasonMode, settings.seasonDay] as const,
  ([mode, day]) => setSeasonSetting(mode, day),
)

// ナンバーの色は用途（自家用／事業用）と車種から自動で決める。
// 車種変更・アカウント同期で車種やナンバーが差し替わっても色が合うようにする
watch(
  () => [settings.carModel, settings.plate.kind] as const,
  ([model, kind]) => {
    const next = plateKindForModel(plateUse(kind), model)
    if (next !== kind) settings.plate.kind = next
    // 字光式は普通車の自家用（白）だけ
    if (next !== 'private' && settings.plate.illuminated) settings.plate.illuminated = false
  },
)

// 初回プレイ日と番号は生成した時点で保存しておく（設定を何も変えずに閉じても次回変わらないように）
try {
  localStorage.setItem(KEY, JSON.stringify(settings))
} catch {
  // 保存できなくても遊べるようにする
}

watch(
  settings,
  (s) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(s))
    } catch {
      // 保存できなくても遊べるようにする
    }
  },
  { deep: true },
)
