/**
 * サーバーとクライアントのやり取り（プレイヤー情報はJSON、交通はバイナリ）。
 * 交通のバイナリ形式は traffic.ts の encode / decodeTraffic を参照。
 */
import { mobPlateIsCommercial, type Plate } from './plate.ts'
import type { WindState } from './wind.ts'
import type { WeatherState } from './weather.ts'
import type { SignalUpdate } from './signals.ts'

/**
 * 通信規格（プロトコル）の版数。2026-12-16 に導入。
 * 版数2（2026-12-23）: 一都三県データ投入で道路エッジIDが全て変わるため、
 * 旧データのクライアント（版数1以下）は交通配信のエッジIDを誤解釈する。
 * そのため最低対応版数も2へ上げ、旧クライアントには更新を促して切断する。
 *
 * - クライアントは hello / view で自分の版数を申し出る。サーバーは welcome と
 *   /health で自分の版数と「受け付けるクライアントの最低版数」を返す
 * - 版数を申し出ない古いクライアント、版数を返さない古いサーバーは、
 *   どちらも版数1相当として扱う（版数導入前の規格と版数1は互換のため）
 * - 互換性のない変更を入れるときは PROTOCOL_VERSION と
 *   MIN_SUPPORTED_PROTOCOL を上げ、古いクライアントにはサーバーが
 *   updateRequired を送って切断する。クライアント側は「メンテナンス中」ではなく
 *   更新を促す表示にする（通信自体はできているため）
 * - 逆にサーバーへ届かない・応答がない場合は、クライアント側で
 *   「メンテナンス中」と表示して自動で再接続を続ける
 */
export const PROTOCOL_VERSION = 2
/** サーバーが受け付けるクライアント規格の最低版数。これ未満は更新を促して切断する */
export const MIN_SUPPORTED_PROTOCOL = 2
/** 規格が合わず更新が必要なときの WebSocket 切断コード（4000〜4999 はアプリ定義） */
export const WS_CLOSE_UPDATE_REQUIRED = 4006
/** ログイン必須で参加を拒否したときの切断コード */
export const WS_CLOSE_LOGIN_REQUIRED = 4003
/** 管理者に切断されたときの切断コード */
export const WS_CLOSE_KICKED = 4001

/**
 * 申し出のあった規格版数を、判定に使える整数にそろえる。
 * 版数のない古い相手（undefined 等）は版数1相当として扱う。
 */
export function sanitizeProtocolVersion(v: unknown): number {
  const n = typeof v === 'number' ? Math.floor(v) : NaN
  return Number.isFinite(n) && n >= 1 ? n : 1
}

/** プレイヤーの位置・向き */
export interface PlayerState {
  x: number
  y: number
  z: number
  /** 向き（ラジアン） */
  h: number
  /** 速度（m/s） */
  v: number
  /** ライト（ヘッド・フォグ・テール）が点いているか。L キーの手動切り替えも含む。古いクライアントは省略 */
  lights?: boolean
  /** ブレーキを踏んでいるか。古いクライアントは省略 */
  brake?: boolean
  /** クラクションを鳴らしているか（鳴らしていなければ省略） */
  horn?: boolean
  /** パッシング中か（押している間。していなければ省略。古いクライアントは省略） */
  flash?: boolean
  /** ハザード点灯中か（していなければ省略。古いクライアントは省略） */
  hazard?: boolean
  /** ウィンカー（-1 = 左、1 = 右。なし・ハザード中は省略。古いクライアントは省略） */
  indicator?: -1 | 1
  /** クラクションの音の高さ（Hz。300〜1000 の50刻み、1〜3つ。古いクライアントは省略） */
  hornFreqs?: number[]
  /** クラクションの種類（渦巻き／平型。古いクライアントは省略＝渦巻き扱い） */
  hornType?: HornType
  /** 走っている高速道路のエッジ・先頭の位置・車線（MOB に避けてもらうため。道路外なら省略） */
  e?: number
  s?: number
  l?: number
  /** 自動運転中か（信号優先制御の要求をサーバーが検証するため。古いクライアントは省略） */
  auto?: boolean
}

/** プレイヤーが選べる車種 */
export const CAR_MODELS = ['sedan', 'sedan-round', 'sport-sedan', 'classic-sedan', 'matsuroku', 'compact-sport', 'eco-car', 'compact-car', 'kei', 'kei-round', 'kei-wagon', 'kei-truck', 'kei-van', 'kei-offroad', 'kei-special', 'kei-basic', 'minivan', 'luxury-minivan', 'one-box', 'taxi', 'coupe', 'bike', 'super-bike', 'moped'] as const
export type CarModel = (typeof CAR_MODELS)[number]

export function sanitizeModel(m: unknown): CarModel {
  return (CAR_MODELS as readonly string[]).includes(String(m)) ? (m as CarModel) : 'sedan'
}

/** フォグランプ（なし・黄色・白）とヘッドライトの色（白・ハロゲン・黄色） */
export const FOG_LAMPS = ['off', 'yellow', 'white'] as const
export const HEADLIGHTS = ['white', 'halogen', 'yellow'] as const
export type FogLamp = (typeof FOG_LAMPS)[number]
export type Headlight = (typeof HEADLIGHTS)[number]

export const WHEEL_MATERIALS = ['steel', 'aluminum'] as const
export type WheelMaterial = (typeof WHEEL_MATERIALS)[number]
export const WHEEL_COLORS = ['silver', 'black'] as const
export type WheelColor = (typeof WHEEL_COLORS)[number]

/** 車の装備（リアガラススモーク・フォグランプ・ヘッドライトの色・タイヤとホイール） */
export interface CarOptions {
  smoke: boolean
  fog: FogLamp
  head: Headlight
  /** タイヤの扁平率（35〜65。小さいほどタイヤが薄くホイールが大きく見える） */
  wheelAspect: number
  /** ホイールの素材（鉄チン / アルミ） */
  wheelMaterial: WheelMaterial
  /** アルミホイールの色 */
  wheelColor: WheelColor
  /** ブレーキキャリパーの色（'#rrggbb'） */
  caliper: string
  /** 車高の上下（mm。-50〜+50、5刻み。マイナスがローダウン。タイヤはそのままで車体側が上下する） */
  rideHeightMm: number
}

/** ブレーキキャリパーの色の候補（設定画面の色見本と、プレイヤーの初期のランダムな色） */
export const CALIPER_COLORS: [string, string][] = [
  ['#c8102e', 'レッド'], ['#f2b705', 'イエロー'], ['#1f5fbf', 'ブルー'], ['#e8590c', 'オレンジ'],
  ['#2f9e44', 'グリーン'], ['#c9a227', 'ゴールド'], ['#a9adb2', 'シルバー'], ['#1a1b1e', 'ブラック'],
]
/** MOB のキャリパーの色（灰色か黒） */
export const MOB_CALIPER_GRAY = '#6b6e73'
export const MOB_CALIPER_BLACK = '#18191b'

/** '#rrggbb' の形の色か */
export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)
}

/** キャリパーの色をランダムに選ぶ（プレイヤーの初期値） */
export function randomCaliperColor(): string {
  return CALIPER_COLORS[Math.floor(Math.random() * CALIPER_COLORS.length)][0]
}

export const DEFAULT_CAR_OPTIONS: CarOptions = {
  smoke: false,
  fog: 'off',
  head: 'white',
  wheelAspect: 55,
  wheelMaterial: 'aluminum',
  wheelColor: 'silver',
  caliper: MOB_CALIPER_GRAY,
  rideHeightMm: 0,
}
/**
 * 車種で決まっているホイールの素材（null = 自由に選べる）。
 * バス・トラック・軽トラは鉄チン、セダン（丸目を含む）・クーペ・バイクはアルミ
 */
export function fixedWheelMaterial(model: string | undefined): WheelMaterial | null {
  if (model === 'bus' || model === 'truck' || model === 'kei-truck' || model === 'kei-van') return 'steel'
  if (model === 'sedan' || model === 'sedan-round' || model === 'sport-sedan' || model === 'classic-sedan' || model === 'matsuroku' || model === 'compact-sport' || model === 'eco-car' || model === 'compact-car' || model === 'kei-special' || model === 'luxury-minivan' || model === 'taxi' || model === 'coupe' || model === 'bike' || model === 'super-bike' || model === 'moped') return 'aluminum'
  return null
}

/** 送られてきた装備を正しい値にそろえる。車種（model）を渡すと、車種で決まっているホイールの素材に合わせる */
export function sanitizeCarOptions(o: unknown, model?: string): CarOptions {
  const v = (o ?? {}) as Partial<CarOptions>
  const aspect = Number(v.wheelAspect)
  const ride = Number(v.rideHeightMm)
  const fixed = fixedWheelMaterial(model)
  // タクシーはフォグランプなし・ヘッドライトは白で固定。軽バンはフォグランプなし、ヘッドライトは白かハロゲンだけ（黄色は出ない）
  const taxi = model === 'taxi'
  const keiVan = model === 'kei-van'
  return {
    smoke: v.smoke === true,
    fog: taxi || keiVan ? 'off' : (FOG_LAMPS as readonly string[]).includes(String(v.fog)) ? (v.fog as FogLamp) : 'off',
    head: taxi ? 'white' : keiVan ? (v.head === 'halogen' ? 'halogen' : 'white') : (HEADLIGHTS as readonly string[]).includes(String(v.head)) ? (v.head as Headlight) : 'white',
    wheelAspect: Number.isFinite(aspect) ? Math.min(65, Math.max(35, Math.round(aspect / 5) * 5)) : 55,
    wheelMaterial:
      fixed ??
      ((WHEEL_MATERIALS as readonly string[]).includes(String(v.wheelMaterial))
        ? (v.wheelMaterial as WheelMaterial)
        : 'aluminum'),
    wheelColor: (WHEEL_COLORS as readonly string[]).includes(String(v.wheelColor))
      ? (v.wheelColor as WheelColor)
      : 'silver',
    caliper: isHexColor(v.caliper) ? v.caliper.toLowerCase() : DEFAULT_CAR_OPTIONS.caliper,
    // 車高（古いクライアントは省略＝0）。±50mm、5mm刻みにそろえる
    rideHeightMm: Number.isFinite(ride) ? Math.min(50, Math.max(-50, Math.round(ride / 5) * 5)) : 0,
  }
}

/**
 * MOB の装備（車の番号から決める。いつ見ても同じ車は同じ装備）。
 * ホイールは、バス・トラックは鉄チン、セダン・バイクはアルミ（シルバー6割・黒4割）、
 * それ以外（軽・ミニバン）は鉄チン・アルミシルバー・アルミ黒が 1/3 ずつ。ブレーキキャリパーは灰色か黒が半々。
 * 車高は、事業用ナンバー（緑・黒）以外の車が10%の確率で50mmローダウンする
 */
export function mobCarOptions(id: number, type?: string): CarOptions {
  // 自転車には車の装備（フォグ・スモーク・ローダウン等）は付けない
  if (type === 'mamachari' || type === 'sport-bicycle')
    return { smoke: false, fog: 'off', head: 'white', wheelAspect: 55, wheelMaterial: 'aluminum', wheelColor: 'silver', caliper: MOB_CALIPER_GRAY, rideHeightMm: 0 }
  let h = Math.imul(id ^ 0x5bd1e995, 0x27d4eb2d) >>> 0
  const r = () => {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0
    return (h % 10000) / 10000
  }
  const smoke = r() < 0.45
  const f = r()
  const fog: FogLamp = f < 0.68 ? 'off' : f < 0.82 ? 'yellow' : 'white'
  const k = r()
  const head: Headlight = k < 0.5 ? 'white' : k < 0.88 ? 'halogen' : 'yellow'
  const wheelAspect = [40, 45, 50, 55, 60, 65][Math.floor(r() * 6)]
  const wr = r()
  const fixed = fixedWheelMaterial(type)
  let wheelMaterial: WheelMaterial
  let wheelColor: WheelColor
  if (fixed === 'steel') {
    wheelMaterial = 'steel'
    wheelColor = 'silver'
  } else if (fixed === 'aluminum') {
    wheelMaterial = 'aluminum'
    wheelColor = wr < 0.6 ? 'silver' : 'black'
  } else {
    wheelMaterial = wr < 1 / 3 ? 'steel' : 'aluminum'
    wheelColor = wr < 2 / 3 ? 'silver' : 'black'
  }
  // タクシーはフォグランプなし・白のヘッドライトで確実に出す
  // キャリパーは灰色か黒（半々）
  const caliper = r() < 0.5 ? MOB_CALIPER_GRAY : MOB_CALIPER_BLACK
  // 車高: 事業用ナンバー（緑・黒）以外の車は10%が50mmローダウン。
  // ほかの装備の抽選がずれないよう、r() ではなく車の番号からの別のハッシュで決める
  let rideHash = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0
  rideHash ^= rideHash >>> 13
  rideHash = Math.imul(rideHash, 0xc2b2ae35) >>> 0
  rideHash ^= rideHash >>> 16
  const rideHeightMm = type !== undefined && !mobPlateIsCommercial(id, type) && rideHash % 1000 < 100 ? -50 : 0
  if (type === 'taxi') return { smoke, fog: 'off', head: 'white', wheelAspect, wheelMaterial, wheelColor, caliper, rideHeightMm }
  // 軽バンはフォグランプなし、ヘッドライトはハロゲン70%・白30%（黄色は出ない）
  if (type === 'kei-van') return { smoke, fog: 'off', head: r() < 0.7 ? 'halogen' : 'white', wheelAspect, wheelMaterial, wheelColor, caliper, rideHeightMm }
  // 軽オフロードは太いタイヤ（厚いサイドウォール）で出す
  if (type === 'kei-offroad') return { smoke, fog, head, wheelAspect: r() < 0.5 ? 60 : 65, wheelMaterial, wheelColor, caliper, rideHeightMm }
  return { smoke, fog, head, wheelAspect, wheelMaterial, wheelColor, caliper, rideHeightMm }
}

export interface RemotePlayer extends PlayerState {
  id: number
  /** 車種 */
  model: CarModel
  /** プレイヤー名（車の上に表示） */
  name: string
  /**
   * 表示ID（アカウントの userId。名前の付近に「@xxxxx」と薄く小さく表示する）。
   * サーバーがトークン検証で確定した値だけを入れる（クライアント申告は使わない）。
   * メールアドレスや内部ID（secretId）は含めない。古いサーバーからは届かない。
   */
  userId?: string
  plate: Plate
  color: string
  /** 装備（古いクライアントからは届かないことがある） */
  opts?: CarOptions
}

/**
 * 表示ID（userId）として表示してよい形か確かめる。
 * アカウント登録の規則（英数字と _ . - で3〜64文字）と同じ形だけを通し、
 * それ以外（メールアドレス形式・制御文字・長すぎる値など）は undefined にして表示しない。
 */
export function sanitizeUserId(userId: unknown): string | undefined {
  return typeof userId === 'string' && /^[A-Za-z0-9_.-]{3,64}$/.test(userId) ? userId : undefined
}

/** プレイヤー名を整える（長さ・空白・制御文字） */
export function sanitizeName(name: unknown): string {
  const s = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 16)
  return s || 'ゲスト'
}

/**
 * MOB 台数（見た目台数）の上限（2026-12-16「遠方は密度、近傍だけ実体」導入）。
 * 台数は実体＋遠方の密度の合計で、実体として持つのは MOB_ENTITY_CAP まで。
 * それを超えた分と、どのプレイヤーからも遠い実体は密度モデル（density.ts）で持つため、
 * 見た目台数は車合計100万台まで上げられる（首都高15万・一般道85万。首都高は詰まった状態でも約17.6万台が容量のため）。
 * ただし道路容量の面では、首都高の詰まった状態が約17.6万台、一般道の幹線が
 * 約138万台（車間8m換算）で、上限まで上げると全線が重い渋滞になる。
 * 現実の密度感（幹線20〜40台/km/車線、首都高10〜25台/km/車線）は
 * 一般道22万〜44万台＋首都高1.4万〜3.5万台が目安。
 * 自転車の上限は3万台（2026-12-26に既定30,000台へ合わせ20,000→30,000へ引き上げ。
 * 同日に車と同じく遠方は密度・近傍だけ実体にしたため、これは見た目台数の上限で、
 * 実体上限は別に MOB_ENTITY_CAP.bicycle）。
 * 管理画面・サーバー検証・環境変数の初期値はすべてこの定数を使う。
 */
export const MOB_COUNT_MAX = { express: 150_000, ground: 850_000, bicycle: 30_000 } as const
/**
 * MOB 台数の既定値（見た目台数）。2026-12-18に都区内（23区）の実画面の密度感で
 * 首都高12,000・一般道55,000・自転車5,000（全体72,000台）とし、
 * 2026-12-24に一都三県（metro-expanded）へのエリア拡張に合わせて
 * 首都高36,000・一般道210,000・自転車10,000（全体256,000台）へ変更した。
 * 根拠: 面積は23区約627km²→約4,300km²級で約6.9倍だが、山間・低密度部を
 * 含むため面積比をそのまま掛けると過大になる。道路規模（エッジ数）は
 * 464,247本→1,799,929本で約3.88倍のため、台数は道路延長に比例させた
 * （一般道55,000×約3.88倍≒210,000、首都高は密度が約1/3に薄まる見積もりから
 * 12,000×約3倍）。自転車は密度化せず全て実体のため、実体負荷を抑えて2倍に留めた。
 * 同日、密度感を上げるため車・自転車とも1.5倍の
 * 首都高54,000・一般道315,000・自転車15,000（全体384,000台）へ変更した。
 * 実体上限・見た目上限・オフライン既定（端末負荷のため）は据え置きで、
 * 増えるのは主に遠方の密度分と自転車の実体（15,000台、全て実体）。
 * 2026-12-26に本人の指示で首都高50,000・一般道200,000・自転車30,000
 * （全体280,000台）へ変更した。一般道・首都高は主に密度分を減らし、
 * 自転車は全て実体のまま2倍になるため上限も20,000→30,000へ引き上げた
 * （実体上限も連動）。オフライン既定は据え置き。
 * 同日、自転車も車と同じく遠方は密度・プレイヤー近傍だけ実体にし、
 * 実体上限を8,000台に分けた（既定30,000台は不変。density.ts）。
 * サーバーtickは256,000台時点で平均約177〜196msと予算100ms/tickを
 * 超過しており（主因は一般道全域走査 L6）、台数増でさらに悪化しうる。
 * 首都高・一般道は実体上限（8,000・16,000台）を超えるため、既定でも
 * 遠方は密度モデルで持ち、プレイヤー近傍だけが実体になる。
 * 環境変数（TRAFFIC_COUNT・GROUND_TRAFFIC・BICYCLE_TRAFFIC）が設定されていればそちらが優先され、
 * 管理画面で変えた値は永続化されないため再起動でこの既定（または環境変数）に戻る。
 */
export const MOB_COUNT_DEFAULT = { express: 50_000, ground: 200_000, bicycle: 30_000 } as const
/** 車（首都高＋一般道）の合計上限（見た目台数） */
export const MOB_CAR_COUNT_MAX = MOB_COUNT_MAX.express + MOB_COUNT_MAX.ground
/** 自転車込みの全体上限（見た目台数） */
export const MOB_TOTAL_COUNT_MAX = MOB_CAR_COUNT_MAX + MOB_COUNT_MAX.bicycle
/**
 * 実体（1台ずつシミュレーションする MOB）の上限。プレイヤー近傍だけを実体にし、
 * 遠方は密度で持つため、同時接続が増えて近傍が重なっても実体はこの台数で頭打ちになる
 * （足りない分は近い順に実体化し、残りは密度のまま渋滞表示にだけ出る）。
 * 根拠は軽量化後の計測で、実体約5.6万台で平均約30ms/tick、予算100ms/tick。
 * 自転車は2026-12-26に密度化し、実体上限は8,000台（首都高と同じ・一般道の半分）。
 * 配信は一般道と同じ800mまでで近距離判定も1,250mと首都高より狭く、速度も
 * 時速15〜30kmと遅いため、近傍実体化（1,800m以内）に必要な枠は一般道より少なくて済む。
 * 枠が足りないときは近いセルから実体化し、遠い側が密度のままになる劣化仕様は車と同じ。
 */
export const MOB_ENTITY_CAP = { express: 8_000, ground: 16_000, bicycle: 8_000 } as const
/**
 * オフライン（1人用・Web Worker）で設定できる首都高 MOB 台数の上限（従来5,000）。
 * 一般道はこの0.8倍・自転車は5/3倍で連動するため、上限では全体約34,667台になる。
 * サーバーと違い描画と同じ端末で計算するため、サーバーの上限より低く置く。既定1,500台は不変。
 * オフラインの自転車も実体上限8,000台（MOB_ENTITY_CAP.bicycle）を超えた分は密度で持つ
 * （既定2,500台では従来どおり全部実体）。
 */
export const OFFLINE_TRAFFIC_MAX = 10_000

/** MOB 台数の入力を 0〜上限の整数に整える。数値でない・有限でない場合は null（変更しない） */
export function sanitizeMobCount(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.min(max, Math.max(0, value)))
    : null
}

/** 全プレイヤー向けテキストチャットの最大文字数 */
export const CHAT_MAX_LENGTH = 80
/** チャットの送信間隔（秒。サーバー側でも同じ間隔で制限する） */
export const CHAT_COOLDOWN_SEC = 60

/**
 * チャット本文を整える（制御文字の除去・空白の圧縮・長さ制限）。
 * 空になったら空文字を返す（送らない）。内容のフィルタは最小限で、
 * 禁止語の判定はしない（送信間隔と文字数で荒らしを抑える）。
 */
export function sanitizeChatText(text: unknown): string {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CHAT_MAX_LENGTH)
}

/**
 * クライアント → サーバー（hello の congestion は渋滞情報のバイナリを受け取れる印。古いクライアントは省略し、サーバーは送らない）。
 * hello の token はアカウントのアクセストークン。サーバーがアカウントAPIで検証し、
 * ログインしていない接続はプレイヤーとして参加できない（観覧 view は未ログイン可）。
 * view は観覧画面（/view）の申し出。プレイヤーとしては参加せず、全 MOB の間引き位置（viewer.ts）・
 * 全プレイヤーの位置・渋滞情報だけを1秒ごとに受け取る。古いサーバーは知らないメッセージとして無視する
 * （その場合は従来どおり全車の交通スナップショットとプレイヤー一覧が届くので、観覧画面側で読み替える）。
 */
export type ClientMessage =
  /** protocol はクライアントの通信規格の版数（古いクライアントは省略＝版数1相当）。compact は圧縮形式を受け取れる印 */
  | { t: 'view'; protocol?: number; compact?: boolean }
  /**
   * hello の playersTier は近傍／遠方の2段配信を受け取れる印（同時接続1000人前提。
   * 省略した古いクライアントには従来どおり全員分を毎tick送る）。
   * mobRadius は画質の MOB 表示距離（m）。サーバーは段（500/700/1100/1500）に切り上げて、
   * 表示しない範囲の MOB を送らない。省略時は1500
   * compact は圧縮形式（交通版3・プレイヤー近傍/遠方版2・渋滞差分）を受け取れる印。
   * 省略した古いクライアントには従来形式で送る（自宅サーバーの回線を守るため、
   * 同時接続1000人でサーバー送信800Mbps程度に収める前提の形式）
   */
  | { t: 'hello'; name: string; model: CarModel; plate: Plate; color: string; opts?: CarOptions; congestion?: boolean; signals?: boolean; chat?: boolean; event?: boolean; playersTier?: boolean; mobRadius?: number; compact?: boolean; token?: string; protocol?: number }
  /** 追従・視点の対象（距離によらず近傍扱いで毎tick受け取る。解除は id: null。古いサーバーは無視する） */
  | { t: 'watch'; id: number | null }
  /** 地図ジャンプをした（抜き打ちイベント開催中は対象外になる。古いサーバーは無視する） */
  | { t: 'jumped' }
  /** 全プレイヤー向けテキストチャット（本文だけ送り、送信者名はサーバーが付ける。古いサーバーは無視する） */
  | { t: 'chat'; text: string }
  | { t: 'plate'; name: string; model: CarModel; plate: Plate; color: string; opts?: CarOptions; mobRadius?: number }
  | { t: 'state'; s: PlayerState }
  /** MOB の車を押した（車の番号、進む向きの速度の変化 m/s・位置の変化 m） */
  | { t: 'push'; id: number; dv: number; ds: number }
  /** 自動運転の信号優先要求（進入エッジ・停止線までの距離m・到着予測秒。1秒ごとに更新して送る） */
  | { t: 'sigReq'; edge: number; dist: number; eta: number }
  /** 信号優先の解放（通過・自動運転解除・設定オフ） */
  | { t: 'sigRel' }

/**
 * ゲーム内の時刻
 *   hour: 0〜24（小数。12.5 = 12時30分）
 *   rate: 現実の1秒で進むゲーム内の時間（時間単位）。0 なら時刻が止まっている
 */
export interface GameTime {
  hour: number
  rate: number
}

/** 1日の長さ（現実の分）から rate を求める。0 以下なら時間を止める */
export function rateFromDayMinutes(dayMinutes: number): number {
  return dayMinutes > 0 ? 24 / (dayMinutes * 60) : 0
}

/** 観覧画面に出すプレイヤーの位置（ナンバー・装備は含めない軽い形） */
export interface ViewerPlayer {
  id: number
  name: string
  /** 表示ID（名前の付近に「@xxxxx」と表示。古いサーバーからは届かない） */
  userId?: string
  x: number
  z: number
  /** 向き（ラジアン。前方 = (cos h, -sin h)） */
  h: number
  /** 速度（m/s） */
  v: number
  color: string
}

/** サーバー抜き打ちイベント（30分に1回、10分以内に半径100mへ入れば報酬。期間中のジャンプは対象外） */
export interface ServerEvent {
  id: number
  x: number
  /** 道路面の高さ（3Dビーコンの設置用） */
  y: number
  z: number
  /** 場所の表示名（道路名など） */
  name: string
  radius: number
  /** 報酬コイン（1000〜5000、500刻み） */
  reward: number
  /** 終了までの残り秒（送信時点） */
  remainSec: number
}

/** プレイヤーの静的情報（変わったときだけ playersMeta で差分送信する） */
export interface PlayerMeta {
  id: number
  name: string
  userId?: string
  model: CarModel
  color: string
  /** ナンバー（遠方用の軽い差分では省略し、近傍に入ったときに送る） */
  plate?: Plate
  opts?: CarOptions
}

/** 遠方のプレイヤー位置（バイナリ MSG_PLAYERS_FAR の1人分。名前等は PlayerMeta 側） */
export interface FarPlayer {
  id: number
  x: number
  z: number
  h: number
  v: number
}

/** 近傍プレイヤーの動的情報バイナリの種別（交通=1・渋滞=2と見分ける） */
export const MSG_PLAYERS_NEAR = 3
/** 遠方プレイヤー位置バイナリの種別 */
export const MSG_PLAYERS_FAR = 4

/**
 * 近傍バイナリを RemotePlayer の動的部分へ戻す。静的情報は meta から補う。
 * 版1は1人32バイト、版2（圧縮形式・hello で compact を申し出たクライアントだけ）は
 * 1人16バイト（番号24bit・フラグ類8bit・x/zはcm単位24bit（±83km）・
 * yはdm単位16bit・向き16bit・速度cm/s単位16bit）。
 * クラクションの音の高さは版2では送らない（既定の2音で鳴る）
 */
export function decodePlayersNear(buf: ArrayBuffer, meta: Map<number, PlayerMeta>): { list: RemotePlayer[]; total: number } {
  const u8 = new Uint8Array(buf)
  if (u8[1] === 2) {
    const dv = new DataView(buf)
    const u32 = new Uint32Array(buf)
    const n = Math.min(dv.getUint16(2, true), Math.floor((buf.byteLength - 12) / 16))
    const list: RemotePlayer[] = []
    const sext24 = (v: number) => (v & 0x800000 ? v - 0x1000000 : v)
    let w = 12 >> 2
    for (let k = 0; k < n; k++) {
      const w0 = u32[w]
      const w1 = u32[w + 1]
      const w2 = u32[w + 2]
      const w3 = u32[w + 3]
      const id = w0 & 0xffffff
      const m = meta.get(id)
      const flags = w0 >>> 24
      const p: RemotePlayer = {
        id,
        x: sext24(w1 & 0xffffff) / 100,
        z: sext24((w1 >>> 24) | ((w2 & 0xffff) << 8)) / 100,
        y: ((w2 >> 16) << 16 >> 16) / 10,
        h: ((w3 & 0xffff) / 65535) * Math.PI * 2,
        v: ((w3 >> 16) << 16 >> 16) / 100,
        name: m?.name ?? '…',
        model: m?.model ?? 'sedan',
        color: m?.color ?? '#cccccc',
        plate: m?.plate ?? ({ region: '品川', classNo: '300', kana: 'あ', number: '00-00', kind: 'private' } as Plate),
      }
      if (m?.userId !== undefined) p.userId = m.userId
      if (m?.opts !== undefined) p.opts = m.opts
      if (flags & 1) p.lights = true
      if (flags & 2) p.brake = true
      if (flags & 4) p.horn = true
      if (flags & 8) p.flash = true
      if (flags & 16) p.hazard = true
      const indicator = ((flags >> 5) & 3) - 1
      if (indicator !== 0) p.indicator = indicator as -1 | 1
      if (flags & 0x80) p.hornType = 'flat'
      list.push(p)
      w += 4
    }
    return { list, total: dv.getUint16(4, true) }
  }
  const i8 = new Int8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  const f32 = new Float32Array(buf)
  const n = Math.min(u16[1], Math.floor((buf.byteLength - 12) / 32))
  const list: RemotePlayer[] = []
  let o = 12
  for (let k = 0; k < n; k++) {
    const w = o >> 2
    const id = u32[w]
    const m = meta.get(id)
    const flags = u8[o + 24]
    const freqs = [u8[o + 27], u8[o + 28], u8[o + 29]].filter((f) => f > 0).map((f) => f * 50)
    const p: RemotePlayer = {
      id,
      x: f32[w + 1],
      y: f32[w + 2],
      z: f32[w + 3],
      h: f32[w + 4],
      v: f32[w + 5],
      name: m?.name ?? '…',
      model: m?.model ?? 'sedan',
      color: m?.color ?? '#cccccc',
      plate: m?.plate ?? ({ region: '品川', classNo: '300', kana: 'あ', number: '00-00', kind: 'private' } as Plate),
    }
    if (m?.userId !== undefined) p.userId = m.userId
    if (m?.opts !== undefined) p.opts = m.opts
    if (flags & 1) p.lights = true
    if (flags & 2) p.brake = true
    if (flags & 4) p.horn = true
    if (flags & 8) p.flash = true
    if (flags & 16) p.hazard = true
    if (i8[o + 25] !== 0) p.indicator = i8[o + 25] as -1 | 1
    if (freqs.length) p.hornFreqs = freqs
    if (u8[o + 26] === 1) p.hornType = 'flat'
    list.push(p)
    o += 32
  }
  return { list, total: u16[2] }
}

/**
 * 遠方バイナリを戻す。版1は1人16バイト、版2（圧縮形式）は1人11バイト
 * （番号24bit・x/zはcm単位24bit・向き8bit・速度0.5m/s単位8bit）
 */
export function decodePlayersFar(buf: ArrayBuffer): { list: FarPlayer[]; total: number } {
  const u8 = new Uint8Array(buf)
  if (u8[1] === 2) {
    const dv = new DataView(buf)
    const i8 = new Int8Array(buf)
    const n = Math.min(dv.getUint16(2, true), Math.floor((buf.byteLength - 12) / 11))
    const list: FarPlayer[] = []
    const i24 = (o: number) => {
      const v = u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16)
      return v & 0x800000 ? v - 0x1000000 : v
    }
    let o = 12
    for (let k = 0; k < n; k++) {
      list.push({
        id: u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16),
        x: i24(o + 3) / 100,
        z: i24(o + 6) / 100,
        h: (u8[o + 9] / 255) * Math.PI * 2,
        v: i8[o + 10] / 2,
      })
      o += 11
    }
    return { list, total: dv.getUint16(4, true) }
  }
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  const f32 = new Float32Array(buf)
  const n = Math.min(u16[1], Math.floor((buf.byteLength - 12) / 16))
  const list: FarPlayer[] = []
  let o = 12
  for (let k = 0; k < n; k++) {
    const w = o >> 2
    list.push({
      id: u32[w],
      x: f32[w + 1],
      z: f32[w + 2],
      h: (u16[(o >> 1) + 6] / 65535) * Math.PI * 2,
      v: new Int8Array(buf)[o + 14] / 2,
    })
    o += 16
  }
  return { list, total: u16[2] }
}

/** サーバー → クライアント（JSON） */
export type ServerMessage =
  /** protocol / minProtocol はサーバーの通信規格の版数と受け付ける最低版数（古いサーバーは省略＝版数1相当） */
  | { t: 'welcome'; id: number; vehicles: number; protocol?: number; minProtocol?: number }
  /**
   * 通信規格が合わず、このクライアントでは参加できない（更新が必要）。
   * サーバーはこの直後に WS_CLOSE_UPDATE_REQUIRED で切断する。
   * 古いクライアントは知らないメッセージとして無視するが、切断自体は受ける
   */
  | { t: 'updateRequired'; protocol: number; minProtocol: number }
  /**
   * 近傍のプレイヤー（フル情報・毎tick）。playersTier を申し出たクライアントには
   * 半径2500m以内＋追従・視点の対象だけが入る。total は接続中の全プレイヤー数
   * （古いサーバーからは届かない）
   */
  | { t: 'players'; list: RemotePlayer[]; total?: number }
  /** プレイヤーの静的情報の差分（playersTier を申し出たクライアントだけ。近傍・遠方の位置はバイナリ） */
  | { t: 'playersMeta'; list: PlayerMeta[] }
  /** 全プレイヤー向けテキストチャット（hello で chat を申し出たクライアントにだけ配る。admin は管理者発言の印で、サーバーだけが付ける） */
  | { t: 'chat'; id: number; name: string; userId?: string; text: string; admin?: boolean }
  /** コイン増減（管理画面・イベント報酬。DBへ反映済みで、balance は取引後の絶対残高） */
  | { t: 'coinAdjust'; delta: number; balance?: number; reason?: 'admin' | 'event' }
  /** 抜き打ちイベントの開催・途中参加時の通知（hello で event を申し出たクライアントだけ。achieved/jumped は本人分） */
  | { t: 'event'; event: ServerEvent; achieved?: boolean; jumped?: boolean }
  /** 抜き打ちイベントの終了（達成者数つき） */
  | { t: 'eventEnd'; id: number; reward: number; achievedCount: number }
  /** 観覧画面向けの全プレイヤーの位置（1秒ごと。観覧を申し出たクライアントにだけ送る） */
  | { t: 'viewPlayers'; list: ViewerPlayer[] }
  | ({ t: 'time' } & GameTime)
  /** 風（1秒ごと。wind.ts） */
  | ({ t: 'wind' } & WindState)
  /** 天気（1秒ごと。weather.ts） */
  | ({ t: 'weather' } & WeatherState)
  /** 信号優先制御で変化した交差点の実効信号（変化した分だけ。hello で signals を申し出たクライアントにだけ送る） */
  | { t: 'signals'; list: SignalUpdate[] }

/** クラクションの種類。spiral=渦巻き（倍音豊かで厚い音）、flat=平型（安物。薄くチープな音） */
export const HORN_TYPES = ['spiral', 'flat'] as const
export type HornType = (typeof HORN_TYPES)[number]

export function sanitizeHornType(v: unknown): HornType | undefined {
  return v === 'flat' || v === 'spiral' ? v : undefined
}

/** クラクションの音の高さの既定値（約 415Hz と 495Hz の2音を丸めたもの） */
export const DEFAULT_HORN_FREQS = [400, 500]

/**
 * クラクションの周波数配列を正しい値にそろえる（300〜1000Hz、50Hz刻み、最大3つ）。
 * 配列でない・使える値がない場合は undefined（省略扱い）。
 */
export function sanitizeHornFreqs(v: unknown): number[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: number[] = []
  for (const raw of v) {
    const f = Number(raw)
    if (!Number.isFinite(f)) continue
    out.push(Math.min(1000, Math.max(300, Math.round(f / 50) * 50)))
    if (out.length >= 3) break
  }
  return out.length ? out : undefined
}

/**
 * MOB のクラクションの音（車の番号から決める。いつ見ても同じ車は同じ音）。
 * 400〜700Hz の50Hz刻みで、必ず違う高さの2つを重ねる（ダブルホーン）。
 */
export function mobHornFreqs(id: number): number[] {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0
  const r = () => {
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
    return (h % 10000) / 10000
  }
  const first = 400 + Math.floor(r() * 7) * 50
  let second = 400 + Math.floor(r() * 7) * 50
  if (second === first) second = first >= 700 ? first - 50 : first + 50
  return [Math.min(first, second), Math.max(first, second)]
}

/** MOB のクラクション（種類と音の高さ） */
export interface MobHorn {
  type: HornType
  freqs: number[]
}

/**
 * MOB のクラクションの種類と音を車種（と5ナンバーかどうか）から決める。
 * - セダン系・クーペ・バス・トラック: ナンバー区分によらず確実に渦巻きホーンで確実にダブル（400〜700Hzの違う高さの2音）
 * - 軽自動車・ミニバン・バイク・それ以外の5ナンバーの車: 平型ホーンで確実にシングル（400〜700Hzの1音）
 * fiveNumber はナンバープレートの分類番号が5ナンバー（500番台）かどうか。
 * 音の高さは車の番号から決定的に決まる（同じ車はいつも同じ音）。
 */
export function mobHorn(id: number, vehicleType: string, fiveNumber = false): MobHorn {
  const spiral =
    vehicleType === 'sedan' ||
    vehicleType === 'sedan-round' ||
    vehicleType === 'sport-sedan' ||
    vehicleType === 'classic-sedan' ||
    vehicleType === 'matsuroku' ||
    vehicleType === 'eco-car' ||
    vehicleType === 'coupe' ||
    vehicleType === 'bus' ||
    vehicleType === 'truck'
  const flat =
    !spiral &&
    (fiveNumber ||
      vehicleType === 'kei' ||
      vehicleType === 'kei-round' ||
      vehicleType === 'kei-wagon' ||
      vehicleType === 'kei-truck' ||
      vehicleType === 'kei-van' ||
      vehicleType === 'kei-offroad' ||
      vehicleType === 'compact-sport' ||
      vehicleType === 'compact-car' ||
      vehicleType === 'kei-special' ||
      vehicleType === 'kei-basic' ||
      vehicleType === 'minivan' ||
      vehicleType === 'luxury-minivan' ||
      vehicleType === 'one-box' ||
      vehicleType === 'bike' ||
      vehicleType === 'moped')
  if (!flat) return { type: 'spiral', freqs: mobHornFreqs(id) }
  // 平型はシングルホーンのみ。音は400〜700Hzの50Hz刻みで車ごとに決まる
  const h = Math.imul(id ^ 0x27d4eb2f, 0x85ebca6b) >>> 0
  return { type: 'flat', freqs: [400 + (h % 7) * 50] }
}
