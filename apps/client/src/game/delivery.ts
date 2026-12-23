/**
 * 配達システムの状態と報酬計算。
 *
 * - 約1分ごとに、ランダムな集荷地点→配達地点の依頼が発生する（生成は Game.ts）。
 *   集荷・配達地点は停車できる下道に置くが、移動経路は高速道路を使ってもよい。
 *   配送先は集荷から経路20kmまで（deliveryOffer.ts。配達・タクシー共通）
 * - 基本報酬は経路距離（集荷→配達の経路探索の長さ）1km あたり 1000 コイン
 * - 受注時に法定遵守モード / タイムアタックモードを選ぶ。法定遵守は最大 +300%
 *   （+300% から法律違反1回ごとに 5% ずつ下がり、0% で止まる。基本報酬は必ず出す）、
 *   タイムアタックは最大 +200% のボーナスが基本報酬に上乗せされる
 * - 受注すると集荷地点（タクシーは乗客地点）へ、集荷完了すると配達地点
 *   （目的地）へ、ナビ案内が自動でセットされる（Game.ts。経路は探索済み
 *   のものを再利用し、依頼生成・受注時の探索は分割実行で固まらない）
 * - 自動運転を一定距離以上使うと、ボーナス込みの合計が 70% になる
 * - キャンセルにペナルティはない。受注中は地図ジャンプが使えない（Game.ts / MapDialog）
 * - 高速道路を降りると、入った地点からの直線距離 1km あたり、首都高速は
 *   100 コイン、それ以外の高速道路はその25%の25コインの高速料金が引かれる
 *   （残高はマイナスになってよい。乗り継いだ場合は区間ごとに分けて合算。
 *   highwayToll.ts）。出入りの中央表示は
 *   IC付近の側道で入ってすぐ出たときの0コイン精算表示を避けるため、料金が
 *   50コイン分以上になったときだけ出す（課金自体は従来どおり）。
 *   乗車中は入場地点から
 *   現在地までの直線距離で計算した料金の概算をリアルタイム表示し、降りたら消す。
 *   高速乗車中に下道へ
 *   ジャンプした場合はそこで降りたことにして精算し、下道から高速へジャンプ
 *   した場合はそこから入場したこととする。ジャンプ自体も1回200コインかかる
 * - クラクションは1回押すごとに1コインかかる（押しっぱなしでは1回分だけ。
 *   離して押し直すごとに1コイン。残高はマイナスになってよい）
 * - 全プレイヤー向けテキストチャットは1回5コインで、送信後は60秒送れない
 * - 運転中は1分で1コイン溜まる（時速20kmを超えて走っている間だけカウントし、
 *   停車中・時速20km以下は数えない。自動運転中（追従含む）は付与されない。ベンチマーク中と
 *   他プレイヤー視点中は対象外。毎分の通知は出さず、残高だけが増える）
 * - 管理画面からコインを増減されることがある（サーバー経由で通知され、
 *   クライアントが残高に反映して保存する。残高はサーバーへ表示用に申告する）
 * - 新規アカウント（保存がない場合）の初期コインは 1000。既存の残高は変えない
 * - コインの使い道は車両購入（軽自動車と原付以外は1車種30,000コイン。2026-12-18に1000から変更。残高不足では買えず、
 *   マイナス購入はできない。購入済み車種は settings.ownedCars に保存する）
 * - タクシー仕事は配達とほぼ同じだが、タクシー車種で安全運転（法定遵守）モードでしか
 *   受注できず、基本報酬が配達の3倍（ボーナス・自動運転70%も同じ計算）
 * - クエスト: 配達とタクシーの成功を合算して5回成功するごとに5000コイン追加付与する。
 *   進捗（0〜4）は保存し、画面に「あと何回か」を表示する
 * - コイン残高・完了数・クエスト進捗・配達履歴はサーバー（DB）が正で、
 *   ここは表示用のキャッシュ。localStorage には保存しない
 *   （書き換えても実績を偽装できないように。増減は account.ts の取引APIを通す）
 */
import { reactive } from 'vue'
import { highwayTollFor, type HighwayTollKind } from './highwayToll.ts'

export {
  emptyHighwayTollSegments,
  HIGHWAY_TOLL_OTHER_PER_KM,
  HIGHWAY_TOLL_PER_KM,
  highwayTollFor,
  highwayTollForSegments,
  highwayTollKindOf,
  highwayTollPerKm,
  type HighwayTollKind,
  type HighwayTollSegments,
} from './highwayToll.ts'

export type DeliveryMode = 'legal' | 'time'
/** 仕事の種類（配達／タクシー。タクシーは法定遵守のみ・基本報酬3倍） */
export type JobKind = 'delivery' | 'taxi'
export type DeliveryPhase = 'pickup' | 'dropoff'

export interface DeliveryPoint {
  x: number
  y: number
  z: number
  /** net.edges の番号（経路探索の目的地に使う） */
  edgeId: number
  /** 道路上の位置（始点からの距離） */
  s: number
  /** 表示用の道路名 */
  name: string
  /**
   * 表示用の住所（「東京都○○区○○町」「埼玉県川口市西川口六丁目」等、一都三県。address.ts の最寄り地名点で引くため
   * 町境付近では隣の町名になることがあり、表示は「付近」前提）。
   * 住所データの読み込み前・引けない場合は空文字で、後から埋まることがある
   */
  address?: string
}

export interface DeliveryOffer {
  id: number
  /** 仕事の種類（古い保存・表示互換のため省略時は配達扱い） */
  kind: JobKind
  pickup: DeliveryPoint
  dropoff: DeliveryPoint
  /** 集荷→配達の経路距離（m） */
  routeM: number
  /** 基本報酬（コイン） */
  baseCoins: number
  /** 集荷→配達の法定遵守での見込み時間（秒） */
  estSec: number
}

export interface DeliveryActive extends DeliveryOffer {
  mode: DeliveryMode
  phase: DeliveryPhase
  /** 受注からの経過（秒） */
  elapsedSec: number
  /** 法定遵守での見込み合計時間（現在地→集荷→配達、秒）。タイムアタックの基準 */
  targetSec: number
  /** 受注中の違反件数（事故は別に数える） */
  violations: number
  accidents: number
  /** 自動運転で走った距離（m）。一定以上で報酬 70% */
  autoM: number
  autoUsed: boolean
  /** 今の目的地までの直線距離（m、表示用） */
  distM: number
  /** 目的地で止まっている時間（秒。2秒で集荷・配達完了） */
  stopSec: number
}

export interface DeliveryResult {
  kind: JobKind
  mode: DeliveryMode
  routeKm: number
  baseCoins: number
  /** ボーナス率（0〜3。1 = +100%。法定遵守の上限は3、タイムアタックは2） */
  bonusRate: number
  bonusCoins: number
  autoUsed: boolean
  totalCoins: number
  /** クエスト達成の追加付与（5回成功ごと。なければ0） */
  questBonusCoins: number
  elapsedSec: number
  violations: number
  accidents: number
}

export interface DeliveryHistoryEntry extends DeliveryResult {
  at: number
  pickupName: string
  dropoffName: string
}

const HISTORY_MAX = 100
/** 新規アカウントの初期コイン（サーバー側 player_state の初期値と同じ） */
export const INITIAL_COINS = 1000
/**
 * 高速道路の出入り表示（「入りました」「降りました」＋通行料金）を出す最低料金。
 * IC付近の側道で高速判定に入ってすぐ出ると0コイン精算の表示が頻発するため、
 * 料金がこの額以上になったときだけ表示する（首都高なら直線約0.5km分、
 * それ以外の高速なら直線約2km分）。課金自体は
 * この額未満でも従来どおり行う（0コインのときは引かない）。
 */
export const HIGHWAY_TOLL_NOTICE_MIN_COINS = 50
/** 地図ジャンプ1回分の料金（コイン）。不足でもマイナスにしてよい（高速料金と同じ扱い） */
export const JUMP_FEE = 200
/** クラクション1回分の料金（コイン）。押しっぱなしでは1回分だけ。不足でもマイナスにしてよい（高速料金と同じ扱い） */
export const HORN_FEE = 1
/** 全プレイヤー向けテキストチャット1回分の料金（コイン）。不足でもマイナスにしてよい（高速料金と同じ扱い） */
export const CHAT_FEE = 5
/** 運転でコインが溜まる間隔（秒）。この時間走るごとに1コイン */
export const DRIVING_COIN_INTERVAL_SEC = 60
/** 運転コインが溜まる最低速度（km/h）。これを超えて走っている間だけカウントする（停車中・以下は除く） */
export const DRIVING_COIN_MIN_SPEED_KMH = 20
/** 車両購入の値段（軽自動車と原付以外は1車種この額。残高不足では買えない。サーバーの CAR_PRICE と合わせる） */
export const CAR_PRICE = 30000
/** タクシー仕事の基本報酬の倍率（配達の3倍） */
export const TAXI_FACTOR = 3
/** クエスト: 配達＋タクシー合算でこの回数成功するごとに */
export const QUEST_GOAL = 5
/** クエスト達成の追加付与コイン */
export const QUEST_BONUS = 5000
/** 法定遵守モードのボーナス上限（率。3 = +300%）。法定遵守走行は難しいためタイムアタックより高くする */
export const LEGAL_BONUS_MAX_RATE = 3
/** 法定遵守モードで法律違反1回ごとに下がるボーナス（%ポイント。事故は2件分） */
export const LEGAL_BONUS_STEP_PERCENT = 5
/** タイムアタックモードのボーナス上限（率。2 = +200%） */
export const TIME_BONUS_MAX_RATE = 2

/** 画面（Vue）とゲーム本体で共有する配達の状態 */
export const delivery = reactive({
  coins: INITIAL_COINS,
  completed: 0,
  /** クエスト進捗（0〜4。5回成功で5000コイン追加付与） */
  questProgress: 0,
  totalEarned: 0,
  history: [] as DeliveryHistoryEntry[],
  /** 提示中の依頼（受注・見送り・期限切れで消える） */
  offer: null as DeliveryOffer | null,
  /** 依頼が消えるまでの残り（秒） */
  offerRemainSec: 0,
  /** 受注中の配達 */
  active: null as DeliveryActive | null,
  /** 直近の完了結果（閉じるまで表示） */
  result: null as DeliveryResult | null,
  /**
   * 高速乗車中の料金の概算（コイン）。入場地点から現在地までの直線距離で
   * 精算時と同じ計算をしたもの。高速にいない・入場地点が分からないときは null
   * （表示しない）。Game.ts が毎フレーム更新する
   */
  highwayTollCoins: null as number | null,
  /** 概算の元になった入場地点からの直線距離（km、0.1km 単位。表示用） */
  highwayTollKm: 0,
})

/**
 * サーバーが確定した仕事の結果を画面へ反映する（報酬・クエスト・残高は
 * サーバー計算の絶対値。クライアントでは計算しない）。
 */
export function recordDelivery(
  result: DeliveryResult,
  pickupName: string,
  dropoffName: string,
  server: { coins: number; questProgress: number; completed: number },
): void {
  delivery.coins = server.coins
  delivery.questProgress = server.questProgress
  delivery.completed = server.completed
  delivery.totalEarned += result.totalCoins + result.questBonusCoins
  delivery.history.unshift({ ...result, at: Date.now(), pickupName, dropoffName })
  if (delivery.history.length > HISTORY_MAX) delivery.history.length = HISTORY_MAX
}

/** サーバーが返した絶対残高で上書きする（取引APIの応答） */
export function setCoins(balance: number): void {
  if (Number.isFinite(balance)) delivery.coins = Math.floor(balance)
}

/**
 * 高速料金を引く（額は highwayTollFor。kind 省略時は首都高速の単価）。
 * 残高はマイナスになってよい。引いたコイン数を返す。
 */
export function chargeHighwayToll(straightM: number, kind: HighwayTollKind = 'shutoko'): number {
  return chargeCoins(highwayTollFor(straightM, kind))
}

/**
 * 乗車中の高速料金の概算表示を更新する。coins は精算時と同じ計算
 * （区間ごとの単価で合算。Game.ts が計算する）、straightM は入場地点から
 * 現在地までの直線距離（m、表示用）。null なら表示を消す
 * （高速を降りた・入場地点が分からない等）。
 * 毎フレーム呼ばれても、値が変わったときだけ画面が更新されるよう
 * 距離は 0.1km 単位に丸めて持つ。
 */
export function setHighwayTollEstimate(estimate: { coins: number; straightM: number } | null): void {
  if (estimate === null) {
    delivery.highwayTollCoins = null
    delivery.highwayTollKm = 0
    return
  }
  delivery.highwayTollCoins = estimate.coins
  delivery.highwayTollKm = Math.round(estimate.straightM / 100) / 10
}

/** コインを楽観的に加算する（運転コイン等。直後にサーバーの絶対残高で上書きされる） */
export function earnCoins(amount: number): number {
  const n = Math.max(0, Math.round(amount))
  if (n <= 0) return 0
  delivery.coins += n
  delivery.totalEarned += n
  return n
}

/** コインを引く（高速料金・ジャンプ料金・クラクション料金。残高はマイナスになってよい）。引いた数を返す */
export function chargeCoins(amount: number): number {
  const n = Math.max(0, Math.round(amount))
  if (n <= 0) return 0
  delivery.coins -= n
  return n
}

/** 残高が足りるときだけコインを引く（車両購入用。マイナス購入はできない）。引けたら true */
export function trySpendCoins(amount: number): boolean {
  const n = Math.max(0, Math.round(amount))
  if (delivery.coins < n) return false
  delivery.coins -= n
  return true
}

/** 管理画面・イベントのコイン増減（サーバーで確定済み）を残高に反映する。反映後の残高を返す */
export function adjustCoins(delta: number): number {
  const n = Math.round(delta)
  if (!Number.isFinite(n) || n === 0) return delivery.coins
  delivery.coins += n
  return delivery.coins
}

/** 基本報酬: 経路距離 1km あたり 1000 コイン（10コイン単位に丸める） */
export function baseCoinsFor(routeM: number): number {
  return Math.max(100, Math.round(routeM / 10) * 10)
}

/**
 * 法定遵守モードのボーナス率（0〜3）。+300% から法律違反1回ごとに 5% ずつ下がり、
 * 0% で止まる（事故は2件分として -10%）。基本報酬はボーナスと無関係に必ず出す。
 * 上限を +200% から +300% に上げても、違反1回ごとの -5% は据え置き
 * （法定遵守走行が難しい分、減り方まで厳しくしない）。
 */
export function legalBonusRate(violations: number, accidents: number): number {
  const maxPercent = LEGAL_BONUS_MAX_RATE * 100
  return Math.max(0, maxPercent - LEGAL_BONUS_STEP_PERCENT * (violations + accidents * 2)) / 100
}

/**
 * ボーナス率（法定遵守 0〜3、タイムアタック 0〜2）。
 * - 法定遵守: legalBonusRate（+300% から違反1回ごとに -5%、下限 0%）
 * - タイムアタック: 見込み時間（法定遵守ペース）の 55% 以内 +200%、70% +150%、85% +100%、100% +50%
 */
export function bonusRateFor(mode: DeliveryMode, violations: number, accidents: number, elapsedSec: number, targetSec: number): number {
  if (mode === 'legal') return legalBonusRate(violations, accidents)
  if (targetSec <= 0) return 0
  const ratio = elapsedSec / targetSec
  return ratio <= 0.55 ? TIME_BONUS_MAX_RATE : ratio <= 0.7 ? 1.5 : ratio <= 0.85 ? 1 : ratio <= 1 ? 0.5 : 0
}

/** 自動運転使用時の倍率（ボーナス込みの合計にかける） */
export const AUTO_FACTOR = 0.7

export function rewardFor(offer: DeliveryOffer, mode: DeliveryMode, violations: number, accidents: number, elapsedSec: number, targetSec: number, autoUsed: boolean): DeliveryResult {
  const bonusRate = bonusRateFor(mode, violations, accidents, elapsedSec, targetSec)
  const bonusCoins = Math.round(offer.baseCoins * bonusRate)
  const totalCoins = Math.round((offer.baseCoins + bonusCoins) * (autoUsed ? AUTO_FACTOR : 1))
  return {
    kind: offer.kind ?? 'delivery',
    mode,
    routeKm: offer.routeM / 1000,
    baseCoins: offer.baseCoins,
    bonusRate,
    bonusCoins,
    autoUsed,
    totalCoins,
    questBonusCoins: 0,
    elapsedSec,
    violations,
    accidents,
  }
}
