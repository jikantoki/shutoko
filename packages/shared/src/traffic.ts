/**
 * MOB（自動運転の車）の交通シミュレーション。
 *
 * - 車は「どのエッジの、どの車線の、始点から何m地点か」だけで管理する（物理エンジンは使わない）
 * - 前の車との距離で加減速を決める IDM（Intelligent Driver Model）
 * - 車線変更は「得をするなら移る」簡易版 MOBIL。空いていれば左車線に戻る
 * - 合流・車線減少では、合流点に近い車を先に行かせる（ファスナー合流）→ ここで自然に渋滞が起きる
 *
 * 一般道（mode: 'ground'）では、交差点でランダムに曲がり、赤信号と一時停止で止まる。
 * 自転車（mode: 'bicycle'）も別々の TrafficSim で動かす。車のシミュレーションとは
 * 前車追従の対象を共有しないので、車は自転車の後ろで止まらず左端の自転車の右を
 * 追い越せて、自転車が車の進路を塞いで渋滞やデッドロックを起こすことはない。
 * 首都高・一般道・自転車は別々の TrafficSim で動かし、送るときに encodeSims で1つにまとめる。
 *
 * サーバー（Docker）でも、ブラウザのWeb Worker（オフライン時）でも同じコードが動く。
 */
import { MAJOR_KINDS, roadKindWeight, signalState, type Edge, type RoadNetwork } from './network.ts'
import { SIGNAL_PASS_GRACE_M, type SignalControl } from './signals.ts'
import { stopLinesOf } from './junctions.ts'
import { IntList } from './intList.ts'
import { DRIVER, driverIndex } from './drivers.ts'
import {
  DensityField,
  DENSITY_MATERIALIZE_M,
  DENSITY_DEMATERIALIZE_M,
  MOB_TRIP_MEAN_M,
  ROUTE_CONGESTION_HALF_JAM_RATIO,
  type DensityCellView,
  type DensityStatics,
  trafficSliceTable,
} from './density.ts'

export { DENSITY_MATERIALIZE_M, DENSITY_DEMATERIALIZE_M } from './density.ts'

export interface VehicleType {
  name: 'sedan' | 'kei' | 'minivan' | 'truck' | 'bus' | 'bike' | 'kei-wagon' | 'sport-sedan' | 'kei-truck' | 'taxi' | 'classic-sedan' | 'matsuroku' | 'kei-van' | 'kei-offroad' | 'kei-special' | 'kei-basic' | 'luxury-minivan' | 'one-box' | 'compact-sport' | 'eco-car' | 'compact-car' | 'mamachari' | 'sport-bicycle' | 'moped'
  length: number
  width: number
  height: number
  /** 出現する割合 */
  weight: number
}

export const VEHICLE_TYPES: VehicleType[] = [
  { name: 'sedan', length: 4.7, width: 1.8, height: 1.45, weight: 16 },
  { name: 'kei', length: 3.4, width: 1.48, height: 1.75, weight: 4 },
  { name: 'minivan', length: 4.8, width: 1.8, height: 1.85, weight: 10 },
  { name: 'truck', length: 7.6, width: 2.2, height: 3.2, weight: 12 },
  { name: 'bus', length: 10.5, width: 2.5, height: 3.1, weight: 6 },
  // 番号は通信で使うので、新しい車種は必ず最後に足す
  { name: 'bike', length: 2.1, width: 0.8, height: 1.6, weight: 6 },
  { name: 'kei-wagon', length: 3.4, width: 1.48, height: 1.74, weight: 9 },
  { name: 'sport-sedan', length: 4.91, width: 1.8, height: 1.46, weight: 6 },
  { name: 'kei-truck', length: 3.395, width: 1.475, height: 1.78, weight: 7 },
  { name: 'taxi', length: 3.96, width: 1.695, height: 1.75, weight: 8 },
  { name: 'classic-sedan', length: 4.59, width: 1.695, height: 1.525, weight: 5 },
  { name: 'matsuroku', length: 4.865, width: 1.84, height: 1.45, weight: 5 },
  { name: 'kei-van', length: 3.395, width: 1.475, height: 1.915, weight: 8 },
  { name: 'kei-offroad', length: 3.395, width: 1.475, height: 1.725, weight: 5 },
  { name: 'kei-special', length: 3.395, width: 1.475, height: 1.535, weight: 4 },
  { name: 'kei-basic', length: 3.395, width: 1.475, height: 1.53, weight: 4 },
  { name: 'luxury-minivan', length: 4.995, width: 1.85, height: 1.935, weight: 6 },
  { name: 'one-box', length: 4.695, width: 1.695, height: 2.24, weight: 10 },
  { name: 'compact-sport', length: 3.89, width: 1.735, height: 1.5, weight: 5 },
  { name: 'eco-car', length: 4.48, width: 1.745, height: 1.49, weight: 12 },
  { name: 'compact-car', length: 3.79, width: 1.645, height: 1.745, weight: 8 },
  // 自転車（21・22番）。車のシミュレーションでは出ないよう weight は 0 で、
  // mode: 'bicycle' の TrafficSim がママチャリ65%・スポーツ自転車35%で出す。
  // 種類は配信バイトの下位5bit（0〜31）に収まるので配信形式は変えない。
  // 古いクライアントは知らない車種番号を描画時に読み飛ばすため、自転車が見えないだけで壊れない
  { name: 'mamachari', length: 1.85, width: 0.6, height: 1.7, weight: 0 },
  { name: 'sport-bicycle', length: 1.75, width: 0.45, height: 1.5, weight: 0 },
  // 原付（23番。50ccスクーター）。一般道だけに出す（首都高のシミュレーションでは
  // typeTable から外す）。希望速度は最高速度60km/hで頭打ちにする（desiredSpeed）
  { name: 'moped', length: 1.83, width: 0.66, height: 1.55, weight: 5 },
]

/** 自転車の車種番号か（描画側で左端の位置・ナンバーなし等の判定に使う） */
export function isBicycleType(type: number): boolean {
  const name = VEHICLE_TYPES[type]?.name
  return name === 'mamachari' || name === 'sport-bicycle'
}

/**
 * 自転車が走れるエッジか。首都高・橋・トンネル・ランプ（link）は通行もスポーンもしない。
 * 経路選択（chooseNext）でもこの判定を通らない先へは進まない
 */
export function bicycleAllowed(e: Edge): boolean {
  return e.kind !== 'motorway' && e.kind !== 'service' && !e.bridge && !e.tunnel && !e.link
}

/**
 * MOB の希望速度（制限速度に対する倍率）の分布。
 * 30% が制限速度厳守、30% が10%超過、20% が20%超過、15% が30%超過、5% が50%超過。
 * 車種による差は付けず、車ごとに生成時に1回だけ抽選して固定する。
 */
export const MOB_SPEED_DISTRIBUTION: ReadonlyArray<{ desire: number; share: number }> = [
  { desire: 1.0, share: 0.3 },
  { desire: 1.1, share: 0.3 },
  { desire: 1.2, share: 0.2 },
  { desire: 1.3, share: 0.15 },
  { desire: 1.5, share: 0.05 },
]

/** 分布表から希望速度の倍率を1つ抽選する（r は 0 以上 1 未満） */
export function pickMobDesire(r: number): number {
  let acc = 0
  for (const d of MOB_SPEED_DISTRIBUTION) {
    acc += d.share
    if (r < acc) return d.desire
  }
  return MOB_SPEED_DISTRIBUTION[MOB_SPEED_DISTRIBUTION.length - 1].desire
}

export interface Vehicle {
  id: number
  active: boolean
  edge: number
  /** 次に進むエッジ（-1 = 出口で消える） */
  next: number
  /** 走っている車線（整数） */
  lane: number
  /** 見た目の車線位置（車線変更中はなめらかに動く） */
  lanePos: number
  /** エッジ始点からの距離（m） */
  s: number
  /** 速度（m/s） */
  v: number
  type: number
  /** 制限速度に対する希望速度の倍率 */
  desire: number
  /** 自転車の巡航速度（m/s。生成時にママチャリ時速15〜22km・スポーツ時速22〜30kmで抽選して固定） */
  cruise?: number
  /** 次に車線変更を考えるまでの時間 */
  cooldown: number
  braking: boolean
  /** 今回の加速度（計算用） */
  a: number
  /** プレイヤーの車（シミュレーションでは動かさず、MOB が避ける対象としてだけ使う） */
  ghost?: boolean
  /** 赤信号・一時停止・出口の詰まりで止まろうとしている（ほかの車はこの車に譲らない） */
  held?: boolean
  /** 出口（次エッジ）に収まる空きがなく、停止線で待っている */
  heldExit?: boolean
  /** 一時停止を済ませた */
  stopped?: boolean
  /**
   * 詰まり救済の判定窓の経過時間（秒）。窓の起点（stuckOdo）から
   * STUCK_RESCUE_MIN_PROGRESS_M 進むたびに 0 に戻る。信号待ちで held になっても
   * リセットしないので、青で進める車は距離で除外され、循環待ちで進めない車だけが
   * 窓の長さ（STUCK_RESCUE_WINDOW_SEC）まで積み上がる
   */
  stuck?: number
  /** 詰まり救済の判定窓の起点の odo（m） */
  stuckOdo?: number
  /** 駐車中のプレイヤー（ゴースト）を右から避けている最中（通過したら左車線へ戻る） */
  avoiding?: boolean
  /** 駐車中のプレイヤーとみなすか（ゴーストだけ。止まったまま数秒たったもの） */
  parked?: boolean
  /** ウィンカー・ハザード（0 = なし、1 = 左、2 = 右、3 = ハザード。配信にも入れる） */
  indicator?: number
  /** 車線変更の予告中（ウィンカーを出してから3秒後に移る。-1 = なし） */
  pendingLane?: number
  pendingT?: number
  /** 前に車がいないのに止まったままの時間（ハザード判定） */
  stoppedT?: number
  /** 累計走行距離（m。信号通過の猶予の判定に使う） */
  odo?: number
  /**
   * この odo に達したら目的地到達としてトリップを終える（OD-lite。
   * 平均長は MOB_TRIP_MEAN_M の指数分布。密度側のトリップ終了と揃える。
   * 目的地を持たず永久循環すると放射幹線の流れが都心格子に溜まり続けるため）
   */
  tripEndOdo?: number
  /** 青信号を通過した地点から SIGNAL_PASS_GRACE_M 先の odo。この範囲内の信号は無視する */
  signalGraceUntil?: number
  /** 交差点を曲がった直後のウィンカー保持 */
  turnHoldT?: number
  turnHoldDir?: number
  /** 遠方間引きの区分（1 = 毎tick計算、5 = 2Hz、20 = 遠方の一括更新。表示・計測用） */
  lod?: number
  /** 遠方の一括更新で、まだ位置へ反映していない時間（秒）。近づいたらまとめて進める */
  coarseT?: number
  /** 遠方の一括更新で越えてはいけない前車・停止線までの距離と前車の速度（計算時に記録） */
  coarseGap?: number
  coarseLeaderV?: number
  /** 常駐の車線リスト（エッジ・車線が変わるたびに移し替える。毎tick作り直さない） */
  laneList?: Vehicle[]
  laneListKey?: number
  /** 車線リスト内での位置（s の昇順。indexOf を避けるため挿入・削除で付け替える） */
  laneIndex?: number
  /** vehicles 配列での番号（ゴーストは -1） */
  index?: number
  /** 運転者の個性の表の番号（drivers.ts） */
  driver?: number
  /** 右折・一時停止で相手が通り過ぎるのを待っている時間（秒。長いほど小さい隙間でも出る） */
  yieldT?: number
}

/** MOB の更新間引きで「近い」とみなす距離（m、エッジの外接円までの距離）。可視範囲 1500m より広く取る */
export const MOB_LOD_NEAR_M = 1800
/**
 * 一般道・自転車で「近い」とみなす距離（m）。一般道の配信は800m（＋格子の余裕177m）までなので、
 * 首都高と同じ1800mまで毎tick動かしても誰にも見えない。約270mの余裕を残して縮め、
 * その外は中距離（2Hz）にする。台数・見える範囲の動きは変わらない
 */
export const MOB_LOD_NEAR_GROUND_M = 1250
/** 中距離（2Hz で加速度を計算し位置もまとめて進める）の上限（m）。これより遠い MOB は遠方の一括更新 */
export const MOB_LOD_MID_M = 4500
/** 中距離の計算間隔（tick。10Hz tick で 5 = 2Hz） */
export const MOB_LOD_MID_TICKS = 5
/**
 * 遠方（どのプレイヤーの描画範囲にも入っていない MOB）の一括更新間隔（tick。10 = 1秒ごと）。
 * 2秒ごとにすると前車の減速に追いつけず重なりが増えた（実データで19件→263件）ため1秒にした。
 * 加速度も位置もこの間隔でまとめて進め、その間は車線変更・ウィンカー・駐車回避を考えない。
 * 前車・信号・一時停止だけは一括更新のときに見て、停止線と前車を越えないよう進む量を抑える。
 * プレイヤーが近づいて中距離・近距離に戻ったら、溜まっていた分をその場で進めてから通常処理に戻る
 */
export const MOB_LOD_FAR_TICKS = 10
/** 遠方の一括更新を何分割して進めるか（1秒を0.25秒刻み。信号の色の変化と停止線を拾うため） */
const MOB_FAR_SUBSTEPS = 4

/** MOB の更新頻度を決める基準点（プレイヤーの位置） */
export interface FocusPoint {
  x: number
  z: number
}

/** MOB に「ここに車がいる」と知らせるプレイヤーの位置 */
export interface Ghost {
  edge: number
  /** 車線（小数OK。車線をまたいでいるときは両方の車線に入れる） */
  lanePos: number
  /** 車の先頭の位置（エッジ始点からの距離） */
  s: number
  v: number
}

/**
 * 車両1台分の移し替え用状態（オフラインWorkerの常駐ウィンドウ差し替え用）。
 * edge / next は移し替え元・先で共通の番号体系に呼び出し側が揃えること
 * （Worker では全域IDで受け渡し、アダプタが局所IDへ変換する）。
 */
export interface VehicleState {
  id: number
  edge: number
  next: number
  lane: number
  lanePos: number
  s: number
  v: number
  type: number
  desire: number
  cruise?: number
  cooldown: number
  odo?: number
  tripEndOdo?: number
  driver?: number
}

export interface TrafficOptions {
  /** 走らせる台数（見た目台数。entityCap を超えた分は遠方で密度として持つ） */
  count: number
  /**
   * 実体（Vehicle）として持つ上限。count がこれを超えると、超えた分と
   * プレイヤーから遠い実体は密度モデル（density.ts）で持つ。
   * 省略すると count 全部を実体で持つ（従来どおり。自転車も entityCap を
   * 渡せば車と同じく遠方は密度で持つ。2026-12-26）
   */
  entityCap?: number
  seed?: number
  /** motorway = 首都高（既定）、ground = 一般道、bicycle = 自転車（一般道の左端） */
  mode?: 'motorway' | 'ground' | 'bicycle'
  /** 車の番号の始まり（首都高と一般道で番号が重ならないように） */
  idBase?: number
  /** 密度モデルの状態を、別スレッドと共有できる場所に置く（サーバー用） */
  sharedDensity?: boolean
}

// IDM の車間・加速・減速は運転者ごとの表（drivers.ts）。ここは経路判断などの共通値
const IDM_B = 2.5 // 快適な減速度（m/s²）
const IDM_S0 = 2.5 // 停止時の車間（m）
const MAX_DECEL = 9

const NO_GAP = 1e9

/**
 * 詰まり救済（循環待ち＝グリッドロックの輪を少数だけ間引く）の判定窓。
 * 信号周期64秒の約2周期弱（110秒）で7m（車1台＋車間ほど）も進めていない車だけが対象。
 * 赤信号で待って青で進む車・列が少しずつでも吐けている渋滞の車は距離条件で外れる。
 * 以前は「held でなく速度0.3m/s未満が40秒」で数えていたため、赤のたびにリセットされ、
 * 青の長さ（最大約38秒）では40秒に届かず、信号のある交差点の輪は永久に救済されなかった。
 * 一時停止で held が外れない車も、微速クリープで速度条件だけ外れる車も、
 * 距離基準なら同じ窓で判定できる（0.3m/sで進み続ければ110秒で33m進むので対象外）
 */
export const STUCK_RESCUE_WINDOW_SEC = 110
export const STUCK_RESCUE_MIN_PROGRESS_M = 7
/**
 * 救済で車を消す間隔の下限（秒、シミュレーション全体で1台まで）。
 * 輪は1台抜ければ解けるので、対象が何十台いても一斉には消さず、
 * 正当な渋滞で車が次々に消えて見えるのを抑える。解けなければ次の間隔でまた1台抜く
 */
export const STUCK_RESCUE_INTERVAL_SEC = 10
/**
 * 交差点進入時の出口収容チェック: 次エッジ同車線の先頭車がこの速度（m/s）以上で
 * 動いていれば、空きが自車全長＋車間に足りなくても追従して入る（列の吐けを落とさない。
 * 空きはその速度で広がり続ける）。これより遅い／止まっている先頭車の後ろに
 * 収まる空きがないときだけ停止線で待つ。出口が詰まって列が交差点まで伸びている
 * 状態そのものが条件なので、空いている幹線の容量には影響しない
 */
export const EXIT_HOLD_LEAD_MAX_V = 2
/** 出口収容チェックを始める停止線までの距離（m）。これより手前では減速を始めない */
const EXIT_HOLD_APPROACH_M = 60
/**
 * 感応制御の下流判定: 出口の先頭車（下流の列の最後尾）がこの距離（m）以内まで
 * 交差点に迫り、遅く、その先も詰まっている車線を「出口が詰まっている」とみなす。
 * 青延長12秒の吐けは1車線あたり約6台＝約42mぶんなので、空きが25m未満では
 * 延長分を受け止めきれず、送り込んだ車が交差点内に残る
 */
const SIGNAL_EXIT_FREE_M = 25
/**
 * 出口が詰まった車線の割合（直進を重くした移動割合で重み付け）がこれ以上なら、
 * その現示は青を延長しない。直進は経路選択の重みで約5/7を占めるため、
 * 片方向の直進出口が全車線詰まると現示全体の約36%が詰まったことになり、
 * 残りの左折・対向の吐けだけでは交差側から青を借りる理由にならない
 */
const SIGNAL_EXIT_BLOCKED_SHARE = 1 / 3

/**
 * 希望速度を超えているときの減速の上限（加速度に対する倍率）。
 * 素の IDM は超過が大きいほど4乗で強く減速し、制限80→40km/hの境目では最大減速
 * （9m/s²）の急ブレーキになっていた。アクセルを戻して軽く踏む程度（約2m/s²）に留め、
 * 足りない分は手前からの減速（leader の先読み）で受け持つ
 */
const OVERSPEED_FLOOR = -1.3

/** 前車への追従と希望速度への加速（Intelligent Driver Model）。d は運転者の表の番号 */
function idm(d: number, v: number, v0: number, gap: number, dv: number): number {
  const r = v / Math.max(v0, 0.1)
  const free = Math.max(OVERSPEED_FLOOR, 1 - r * r * r * r)
  const accel = DRIVER.accel[d]
  if (gap >= NO_GAP) return accel * free
  const sStar = DRIVER.minGap[d] + Math.max(0, v * DRIVER.headway[d] + v * dv * DRIVER.invBrake[d])
  const inter = sStar / Math.max(gap, 0.1)
  return accel * (free - inter * inter)
}

/**
 * 追従の計算が過剰に反応するのを抑える（Treiber・Kesting の ACC モデルの考え方）。
 *
 * IDM は「車間が望みより狭い」だけで強く踏むため、合流で前に1台入った瞬間や、
 * 停止線の手前で、衝突の危険がないのに9m/s²級の急ブレーキになっていた。
 * 前の車が今の加減速を続けるとして本当に要る減速度（cah）を求め、IDM がそれより
 * 強く踏もうとする分は快適な減速度 b の範囲に収める。危険なときは cah 自体が強くなるので、
 * 必要なブレーキは弱めない
 */
function soften(a: number, d: number, v: number, dv: number, gap: number, leadA: number): number {
  if (gap >= NO_GAP) return a
  const g = Math.max(gap, 0.3)
  const vl = v - dv
  const al = Math.min(0, Math.max(-MAX_DECEL, leadA))
  const cah =
    al < 0 && vl * dv <= -2 * g * al
      ? (v * v * al) / Math.max(0.1, vl * vl - 2 * g * al)
      : al - (dv > 0 ? (dv * dv) / (2 * g) : 0)
  if (a >= cah) return a
  const b = DRIVER.decel[d]
  return 0.06 * a + 0.94 * (cah + b * Math.tanh((a - cah) / b))
}

/** 黄信号で止まらずに抜けると決める減速度（m/s²。止まるのにこれ以上要るなら抜ける） */
const YELLOW_GO_DECEL = 3

/** 右左折とみなす向きの変化（rad。ウィンカーと同じ約24度） */
const TURN_MIN = 0.42
/** 首都高のカーブで MOB が許す横加速度（m/s²。約0.33G。流れに乗った快適な速さ） */
const MOB_CURVE_LAT = 3.2
/** 右折待ちの位置（エッジの終わりから手前 m。停止線を越えて交差点の中ほどで待つ） */
const TURN_WAIT_M = 2
/** 右折・一時停止で待っている時間がこれを超えると、小さい隙間でも出るようになる（秒） */
const YIELD_PATIENCE_SEC = 12
/** 先読みで見る道のりの上限（m） */
const LOOKAHEAD_M = 160

/** a から b へ曲がる角度（rad。プラス = 左、マイナス = 右） */
function turnDiff(a: number, b: number): number {
  const d = a - b
  return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d
}

/** 右左折のとき交差点へ入る速さ（m/s）。45度で約35km/h、90度で約22km/h、折り返しで約13km/h */
function turnSpeed(absDiff: number): number {
  return Math.max(3.6, 13.5 - 4.8 * absDiff)
}

/** 再現できる乱数（mulberry32） */
function makeRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 累積重み weights（単調非減少）から、weights[i] >= r になる最初の添字を二分探索で引く。
 * scatter の初期配置と spawn の再配置で使う。線形探索と同じ添字を返す
 * （r = 0 なら先頭、重み0の区間は飛ばす。tools/test-sim-network-compact.ts で検証）
 */
export function weightedPickIndex(weights: ArrayLike<number>, r: number): number {
  let lo = 0, hi = weights.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (weights[mid] < r) lo = mid + 1
    else hi = mid
  }
  return lo
}

const laneKey = (edge: number, lane: number) => edge * 8 + lane
/** 車線リスト（並び替え確認をした tick をリスト自体に覚えさせる） */
type LaneList = Vehicle[] & { sortRound?: number }

/** 車種ごとの全長・原付判定・自転車の加速上限（オブジェクト引きと名前比較を避ける） */
const TYPE_LENGTH = new Float32Array(VEHICLE_TYPES.map((t) => t.length))
const TYPE_IS_MOPED = new Uint8Array(VEHICLE_TYPES.map((t) => (t.name === 'moped' ? 1 : 0)))
const TYPE_BICYCLE_ACCEL = new Float32Array(
  VEHICLE_TYPES.map((t) => (t.name === 'sport-bicycle' ? 1.1 : 0.7)),
)

/**
 * エッジの中心・半径・長さ・種類を型付き配列に写したもの（道路網ごとに1回だけ作る）。
 * 23区全域ではエッジが80万本あり、毎tick車ごとに Edge オブジェクトを引くと
 * ヒープ上に散らばったオブジェクトと箱入りの小数を読みに行くキャッシュミスが主コストになる。
 * 遠方間引きの距離判定・停止線の判定・配信範囲の判定はこの配列だけで済ませる
 */
export interface EdgeGeomCache {
  cx: Float32Array
  cz: Float32Array
  radius: Float32Array
  length: Float64Array
  motorway: Uint8Array
  /** 制限速度（m/s）・シミュレーション車線数・信号の種類（-1 = なし）・一時停止 */
  limitMs: Float32Array
  simLanes: Uint8Array
  signal: Int8Array
  /** 信号交差点グループ（-1 = なし） */
  signalGroup: Int32Array
  stopSign: Uint8Array
  signalOffset: Float32Array
  /** 合流先か（手前の道が2本以上ある、または手前より車線が少ない）。譲り合いはここへ入るときだけ考える */
  merge: Uint8Array
  /** カーブで出してよい速さ（m/s。首都高の本線・ランプだけ計算し、ほかは十分大きい値） */
  curveMs: Float32Array
  /** 始点・終点の向き（rad。経路選択と右左折ウィンカーで atan2 を避ける） */
  startAng: Float32Array
  endAng: Float32Array
}
/**
 * エッジの中で一番きついカーブに合わせた速さ。約25mずつ離れた3点を通る円の半径から出す。
 * 頂点ごとの角度で見ると、折れ線の角や、長い直線とカーブの境目で点が前後する所
 * （中心線の平滑化の副作用）で、実際よりはるかにきついカーブに見えてしまう
 */
function curveSpeedOf(e: Edge): number {
  const n = e.pointCount
  if (n < 3) return 99
  const { xs, zs, cum } = e
  let kappa = 0
  let j = 0
  let k = 0
  for (let i = 0; i < n - 2; i++) {
    while (j < n - 2 && cum[j] - cum[i] < 25) j++
    while (k < n - 1 && cum[k] - cum[j] < 25) k++
    if (j <= i || k <= j) continue
    const ax = xs[j] - xs[i], az = zs[j] - zs[i]
    const bx = xs[k] - xs[j], bz = zs[k] - zs[j]
    const cx = xs[k] - xs[i], cz = zs[k] - zs[i]
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz), lc = Math.hypot(cx, cz)
    if (la < 12 || lb < 12 || lc < 18) continue
    kappa = Math.max(kappa, (2 * Math.abs(ax * bz - az * bx)) / (la * lb * lc))
  }
  return kappa > 1e-4 ? Math.max(7, Math.sqrt(MOB_CURVE_LAT / kappa)) : 99
}

const edgeGeomCache = new WeakMap<RoadNetwork, EdgeGeomCache>()
/** 事前に計算した表を使わせる（サーバーの道路網イメージ simnet/ 用。以後 edgeGeom は計算しない） */
export function primeEdgeGeom(net: RoadNetwork, g: EdgeGeomCache): void {
  edgeGeomCache.set(net, g)
}

/** 出現・初期配置に使う静的な表（道路網と mode だけで決まる） */
export interface TrafficPools {
  /** 走る（出現する）エッジの番号 */
  pool: Int32Array
  /** 首都高の入口（一般道・自転車は pool と同じ） */
  entries: Int32Array
  /** pool の重み（長さ×車線×種別）の累積。二分探索で引く */
  weights: Float64Array
  /** 密度モデルの表（まだ作っていないときは null） */
  density: DensityStatics | null
}
export type TrafficMode = 'motorway' | 'ground' | 'bicycle'
const primedPools = new WeakMap<RoadNetwork, Record<TrafficMode, TrafficPools>>()
/** 事前に計算した出現用の表を使わせる（サーバーの道路網イメージ simnet/ 用） */
export function primeTrafficPools(net: RoadNetwork, pools: Record<TrafficMode, TrafficPools>): void {
  primedPools.set(net, pools)
}

/** 出現・初期配置に使う表を作る（事前に計算した表があればそれを返す） */
export function trafficPools(net: RoadNetwork, mode: TrafficMode): TrafficPools {
  const primed = primedPools.get(net)
  if (primed) return primed[mode]
  const pool: number[] = []
  const entries: number[] = []
  const weights: number[] = []
  let total = 0
  const add = (e: Edge): void => {
    pool.push(e.id)
    weights.push((total += e.length * (mode === 'bicycle' ? 1 : e.simLanes * Math.sqrt(roadKindWeight(e.kind)))))
  }
  if (mode === 'motorway') {
    net.eachSimEdge((e) => {
      add(e)
      // 入口 = 手前につながる道がない高速道路（範囲外から入ってくる本線・一般道からの入口ランプ）
      if (e.prev.length === 0 && e.next.length > 0) entries.push(e.id)
    })
  } else {
    // 自転車は幹線（国道・都道・区道の幹線）のうち、橋・トンネル・ランプでない所から出る。
    // 交差点では生活道路へ曲がることもある（chooseNext）が、スポーンは幹線だけ
    net.eachGroundEdge((e) => {
      if (MAJOR_KINDS.includes(e.kind) && (mode === 'ground' || bicycleAllowed(e))) add(e)
    })
  }
  const ids = Int32Array.from(pool)
  return { pool: ids, entries: entries.length ? Int32Array.from(entries) : ids, weights: Float64Array.from(weights), density: null }
}

export function edgeGeom(net: RoadNetwork): EdgeGeomCache {
  let g = edgeGeomCache.get(net)
  if (!g) {
    const n = net.allEdgeIdCapacity
    g = {
      cx: new Float32Array(n), cz: new Float32Array(n), radius: new Float32Array(n),
      length: new Float64Array(n), motorway: new Uint8Array(n),
      limitMs: new Float32Array(n), simLanes: new Uint8Array(n),
      signal: new Int8Array(n).fill(-1), signalGroup: new Int32Array(n).fill(-1), stopSign: new Uint8Array(n),
      signalOffset: new Float32Array(n), startAng: new Float32Array(n), endAng: new Float32Array(n),
      curveMs: new Float32Array(n).fill(99), merge: new Uint8Array(n),
    }
    const geom = g
    net.eachEdge((e) => {
      const g = geom
      g.cx[e.id] = e.cx
      g.cz[e.id] = e.cz
      g.radius[e.id] = e.radius
      g.length[e.id] = e.length
      g.motorway[e.id] = e.kind === 'motorway' ? 1 : 0
      g.limitMs[e.id] = e.limit / 3.6
      g.simLanes[e.id] = e.simLanes
      g.signal[e.id] = e.signal
      g.signalGroup[e.id] = e.signalGroup
      g.stopSign[e.id] = e.stopSign ? 1 : 0
      g.signalOffset[e.id] = e.signalOffset
      if (e.kind === 'motorway') g.curveMs[e.id] = curveSpeedOf(e)
      const m = e.pointCount - 1
      g.startAng[e.id] = Math.atan2(e.pz(1) - e.pz(0), e.px(1) - e.px(0))
      g.endAng[e.id] = Math.atan2(e.pz(m) - e.pz(m - 1), e.px(m) - e.px(m - 1))
    })
    net.eachEdge((e) => {
      const { merge, simLanes } = geom
      const prev = e.prev
      let widest = 0
      for (let i = 0; i < prev.length; i++) widest = Math.max(widest, simLanes[prev[i]])
      merge[e.id] = prev.length > 1 || widest > simLanes[e.id] ? 1 : 0
    })
    edgeGeomCache.set(net, g)
  }
  return g
}

/**
 * 車のオブジェクトを作る。省略可能なフィールドも含めて全部を同じ順番で初期化する。
 * 途中でフィールドを足すと V8 の隠しクラスが車ごとにばらけ、step の中のプロパティ参照が
 * メガモーフィック（遅い辞書引き）になる。全車を同じ形に揃えるだけで step が大きく速くなる
 */
function makeVehicle(id: number, type: number, desire: number, cruise: number | undefined, cooldown: number, ghost: boolean): Vehicle {
  return {
    id, active: ghost, edge: 0, next: -1, lane: 0, lanePos: 0, s: 0, v: 0, type, desire, cruise, cooldown,
    braking: false, a: 0, ghost, held: false, heldExit: false, stopped: false, stuck: 0, stuckOdo: 0,
    avoiding: false, parked: false,
    indicator: 0, pendingLane: -1, pendingT: 0, stoppedT: 0, odo: 0, signalGraceUntil: undefined,
    turnHoldT: 0, turnHoldDir: 0, lod: undefined, coarseT: 0, coarseGap: undefined, coarseLeaderV: 0,
    laneList: undefined, laneListKey: -1, laneIndex: -1, index: -1,
    driver: driverIndex(id, desire, VEHICLE_TYPES[type].name), yieldT: 0,
  }
}
/** 空の車線リストの掃除で1tickに見る本数（10Hzで1分に約24万本） */
const SWEEP_LANES = 400
/**
 * 道路ごとに覚えておく計算結果の数の上限。道路網から作り直せる値なので、超えたら全部捨てる
 * （車が通った道の分だけ増え続けないように）
 */
const ROAD_CACHE_MAX = 20_000

/** 車線内の並び替え（毎回クロージャを作らない） */
const byS = (a: Vehicle, b: Vehicle) => a.s - b.s

type QueueDemand = [number, number, number, number]
interface SignalExit { edge: number; weight: number }

/** get した交差点だけを数える需要表（TrafficSim.signalQueueDemand のコメント参照） */
class LazyDemandMap extends Map<number, QueueDemand> {
  private seen = new Set<number>()
  private filled = false
  private readonly count: (group: number) => QueueDemand | undefined
  private readonly groups: () => Iterable<number>

  constructor(count: (group: number) => QueueDemand | undefined, groups: () => Iterable<number>) {
    super()
    this.count = count
    this.groups = groups
  }

  override get(group: number): QueueDemand | undefined {
    if (!this.seen.has(group)) {
      this.seen.add(group)
      const q = this.count(group)
      if (q) super.set(group, q)
    }
    return super.get(group)
  }

  private fill(): void {
    if (this.filled) return
    this.filled = true
    for (const g of this.groups()) this.get(g)
  }

  override has(group: number): boolean {
    return this.get(group) !== undefined
  }
  override get size(): number {
    this.fill()
    return super.size
  }
  override forEach(fn: (value: QueueDemand, key: number, map: Map<number, QueueDemand>) => void): void {
    this.fill()
    super.forEach(fn)
  }
  override entries(): MapIterator<[number, QueueDemand]> {
    this.fill()
    return super.entries()
  }
  override keys(): MapIterator<number> {
    this.fill()
    return super.keys()
  }
  override values(): MapIterator<QueueDemand> {
    this.fill()
    return super.values()
  }
  override [Symbol.iterator](): MapIterator<[number, QueueDemand]> {
    return this.entries()
  }
}

export class TrafficSim {
  readonly net: RoadNetwork
  /** 型付き配列化したエッジ情報（WeakMap 引きを毎回しない） */
  private geom: EdgeGeomCache
  /** エッジ（allEdges の番号）の終点の停止線までの距離（一般道だけ。首都高は使わない） */
  private stopLine: Float32Array
  readonly vehicles: Vehicle[] = []
  time = 0
  tick = 0
  private rng: () => number
  /** 出てくるエッジの番号 */
  private entries: Int32Array
  private slow = new Map<number, number>()
  private nextId = 1
  private readonly idBase: number
  /** 常駐の車線リスト（キー = エッジ×8+車線。中身は s の昇順で、車が移るたびに付け替える） */
  private lanesMap = new Map<number, LaneList>()
  private approach = new Map<number, Vehicle[]>()
  /** 前回の buildApproach で使ったリスト（全キーを毎回消さないため） */
  private approachUsed: Vehicle[][] = []
  /**
   * 訪問スケジュール（遠方 MOB は毎tick全車を走査せず、計算する tick にだけ訪れる）。
   * buckets[tick % 16] にその tick に訪れる車の番号を入れる。古い予約は
   * scheduledTick と合わないものとして捨てる（消えた・出し直した車の二重訪問を防ぐ）
   */
  private buckets = Array.from({ length: 16 }, () => new IntList())
  private scheduledTick = new Int32Array(0)
  private lastVisitTick = new Int32Array(0)
  /** 止まっている（active でない）車の番号（スポーン待ち。全車走査で探さない） */
  private inactiveList: number[] = []
  /** 次の step で全車を訪れて予約を作り直す（初回・基準点の跳び・farSaver 切替） */
  private visitAll = true
  private lastFarSaver = true
  /** 合流点へ着く順の並び替え（距離だけで並べると、速い車が直前で遅い車を抜いて順番が入れ替わる） */
  private byRemain = (a: Vehicle, b: Vehicle) =>
    (this.geom.length[a.edge] - a.s) / (a.v + 12) - (this.geom.length[b.edge] - b.s) / (b.v + 12)
  /** 加速度を計算する車の印（遠方間引き） */
  private due = new Uint8Array(0)
  /** この tick に加速度を計算する車の番号（合流判定で全車を走査しないため） */
  private dueList = new IntList()
  /** この tick に位置を進める車の番号（遠方の計算しない車は入れない） */
  private moveList = new IntList()
  /**
   * 遠方 MOB の一括更新（簡略化）を使うか。切ると従来どおり遠方も 1Hz で加速度を計算し
   * 位置は毎tick進める（管理画面の「遠方MOBの簡略化」。サーバーが入れる）
   */
  farSaver = true
  /** 見た目台数（実体＋密度＋スポーン待ち）。targetCount はこれを返す */
  private apparentTarget = 0
  /** 実体の上限（これを超えた見た目台数は密度で持つ） */
  private readonly entityCap: number
  /** 遠方の密度モデル（必要になったときだけ作る） */
  private density: DensityField | null = null
  /** 密度へ戻した実体の空き枠（実体化で使い回す。スポーン待ちとは別） */
  private reserveList: number[] = []
  /** 密度の更新・出し入れの蓄積時間（秒。1秒ごとにまとめて行う） */
  private densityAccum = 0
  /** 基準点が跳んだ直後に密度の出し入れを即時行う印 */
  private densityForce = false
  private densityCandidates: DensityCellView[] = []
  /** 直近の密度の出し入れの計測（負荷画面・ベンチマーク用） */
  readonly densityStats = { reconcileMs: 0, densityStepMs: 0, dematerialized: 0, materialized: 0 }
  /** 詰まり救済で間引いた累計台数（計測用） */
  stuckRescued = 0
  /** 次に詰まり救済を発火してよい時刻（1回に消す台数の制限） */
  private nextStuckRescueAt = -Infinity
  /** 信号グループ → 現示ごとの出口エッジと移動割合の重み（感応制御の下流判定用、初回に作る） */
  private signalExitCache = new Map<number, [SignalExit[], SignalExit[]]>()
  /** 更新頻度の基準点（null = 全車毎tick計算、空 = 全車遠方扱い） */
  private focus: FocusPoint[] | null = null
  private focusGrid: Map<number, FocusPoint[]> | null = null
  /** 格子のマスごとに集めた、近くの基準点（focusNearCell） */
  private readonly focusNear = new Map<number, number[]>()
  /** 前回区分を全車再判定したときの基準点（大きく動いたら再判定する） */
  private focusSnapshot: FocusPoint[] | null = null
  /**
   * 車ごと（vehicles の番号）の、いるエッジの要約。全車を見る処理（配信の範囲判定・渋滞集計）が、
   * 車とエッジの両方を引かずにこの配列だけを順に読んで済むように、車線リストへ入れる・外すときに書く。
   * reach は外接円の半径で、しまった車・ゴーストは -Infinity（どの範囲にも入らない）
   */
  readonly scan = {
    x: new Float32Array(0), z: new Float32Array(0), reach: new Float32Array(0),
    motorway: new Uint8Array(0),
    /** 渋滞集計の分割の番（255 = しまった車） */
    sliceOf: new Uint8Array(0),
  }
  private edgeSlice: Uint8Array
  /** 直近の step での区分ごとの台数（/stats 用） */
  readonly lodCounts = { near: 0, mid: 0, far: 0 }
  // 毎tickのアロケーションを避けるための作業用
  private leaderGap = 0
  private leaderDv = 0
  private leaderA = 0
  private nbAhead: Vehicle | undefined
  private nbBehind: Vehicle | undefined
  private chooseWeights = new Float64Array(16)
  private typeTable: number[] = []
  private ghosts: Vehicle[] = []
  /** ゴーストが止まったままの記録（キー = エッジ×車線。駐車中かどうかの判定用） */
  private ghostStill = new Map<number, { s: number; since: number }>()
  readonly mode: 'motorway' | 'ground' | 'bicycle'
  /** ゲーム内の時刻（時間帯つきの規制に使う。サーバーが毎回入れる） */
  hour = 12
  /** 信号優先制御の実効色（サーバー／オフラインWorkerが入れる。なければ通常周期） */
  signalControl: SignalControl | null = null
  /** 走るエッジの番号と、重みの累積（初期配置・一般道の出し直しで使う） */
  private pool: Int32Array
  private poolWeights: Float64Array
  private poolTotal: number
  private densityStatics: DensityStatics | null
  private readonly sharedDensity: boolean

  constructor(net: RoadNetwork, opts: TrafficOptions) {
    this.net = net
    this.geom = edgeGeom(net)
    this.edgeSlice = trafficSliceTable(net)
    this.mode = opts.mode ?? 'motorway'
    this.nextId = opts.idBase ?? 1
    this.idBase = this.nextId
    this.rng = makeRng((opts.seed ?? 12345) + (this.mode === 'ground' ? 777 : this.mode === 'bicycle' ? 4242 : 0))
    // 一般道は道が細かいので、出口で消えた車は道路網のどこからでも出し直す（entries = pool）
    const pools = trafficPools(net, this.mode)
    this.pool = pools.pool
    this.entries = pools.entries
    this.poolWeights = pools.weights
    this.poolTotal = pools.weights.length ? pools.weights[pools.weights.length - 1] : 0
    this.densityStatics = pools.density
    this.sharedDensity = opts.sharedDensity === true
    // 首都高は停止線を見ない（全エッジ分の配列を持たない）
    this.stopLine = this.mode === 'motorway' ? new Float32Array(0) : stopLinesOf(net)
    VEHICLE_TYPES.forEach((t, i) => {
      // 原付は高速道路に入れないので、首都高のシミュレーションでは出さない
      if (this.mode === 'motorway' && t.name === 'moped') return
      for (let k = 0; k < t.weight; k++) this.typeTable.push(i)
    })
    this.entityCap = opts.entityCap ?? Infinity
    this.setCount(opts.count)
    this.scatter()
  }

  /**
   * RoadNetwork.compactForSimulation() の後に呼ぶ約束の入口（呼び出し側の手順を変えないために残す）。
   * 以前は pool / entries が Edge を抱えており、詰め替え後の Edge へ差し替えていた。
   * 今はエッジ番号しか持たないので何もしない
   */
  refreshEdgeRefs(): void {}

  /** 稼働中の車両の状態を書き出す（常駐ウィンドウ差し替えで新シミュレーションへ移す用） */
  exportVehicles(): VehicleState[] {
    const out: VehicleState[] = []
    for (const v of this.vehicles) {
      if (!v.active || v.ghost) continue
      out.push({
        id: v.id, edge: v.edge, next: v.next, lane: v.lane, lanePos: v.lanePos,
        s: v.s, v: v.v, type: v.type, desire: v.desire, cruise: v.cruise,
        cooldown: v.cooldown, odo: v.odo, tripEndOdo: v.tripEndOdo, driver: v.driver,
      })
    }
    return out
  }

  /**
   * 書き出した車両状態をこのシミュレーションへ復元する。台数（setCount 済みの
   * 実体枠）は変えず、復元できなかった枠はスポーン待ちになるため、常駐外へ
   * 出た車の分は通常の出現で補充される。edge が常駐していない状態は捨てる。
   * 戻り値は復元できた台数。密度モデルは旧道路網のセルを指すため捨てて、
   * 見た目台数に合わせて配り直す（オフラインの実体のみ構成では密度なし）。
   */
  restoreVehicles(states: readonly VehicleState[]): number {
    for (const v of this.vehicles) {
      if (v.active) this.removeLane(v)
      this.lodDec(v)
      v.active = false
      v.held = false
      v.heldExit = false
    }
    for (const g of this.ghosts) this.removeLane(g)
    this.inactiveList.length = 0
    this.reserveList.length = 0
    for (const b of this.buckets) b.clear()
    this.due.fill(0)
    this.dueList.clear()
    this.moveList.clear()
    this.lodCounts.near = 0
    this.lodCounts.mid = 0
    this.lodCounts.far = 0
    this.density?.clear()
    let restored = 0
    for (const st of states) {
      if (restored >= this.vehicles.length) break
      const e = this.net.allEdgeById(st.edge)
      if (!e || e.length <= 0) continue
      const v = this.vehicles[restored]
      v.id = st.id
      v.edge = st.edge
      v.odo = st.odo ?? 0
      v.tripEndOdo = st.tripEndOdo
      v.next = st.next >= 0 && e.next.includes(st.next) && this.net.allEdgeById(st.next) ? st.next : this.chooseNext(e, v)
      v.lane = Math.min(Math.max(0, Math.floor(st.lane)), Math.max(0, e.simLanes - 1))
      v.lanePos = Math.min(Math.max(0, st.lanePos), Math.max(0, e.simLanes - 1))
      v.s = Math.min(Math.max(0, st.s), e.length)
      v.v = Math.max(0, st.v)
      v.type = st.type
      v.desire = st.desire
      v.cruise = st.cruise
      v.cooldown = st.cooldown
      v.driver = st.driver ?? driverIndex(v.id, v.desire, VEHICLE_TYPES[v.type].name)
      v.braking = false
      v.a = 0
      v.held = false
      v.heldExit = false
      v.stopped = false
      v.stuck = 0
      v.stuckOdo = v.odo
      v.avoiding = false
      v.indicator = 0
      v.pendingLane = -1
      v.pendingT = 0
      v.stoppedT = 0
      v.signalGraceUntil = undefined
      v.turnHoldT = 0
      v.turnHoldDir = 0
      v.coarseT = 0
      v.coarseGap = undefined
      v.coarseLeaderV = 0
      v.yieldT = 0
      v.active = true
      if (v.id >= this.nextId) this.nextId = v.id + 1
      restored++
    }
    for (let i = restored; i < this.vehicles.length; i++) this.inactiveList.push(i)
    for (let i = 0; i < restored; i++) this.insertLane(this.vehicles[i])
    for (const g of this.ghosts) this.insertLane(g)
    // 密度分（実体上限を超える見た目台数）を新しい道路網へ配り直す
    this.setCount(this.apparentTarget)
    this.visitAll = true
    this.densityForce = true
    this.densityAccum = 0
    return restored
  }

  /** 目標台数（見た目台数。実体＋密度。増やした直後はスポーン待ちの分だけ activeCount より多い） */
  get targetCount(): number {
    return this.apparentTarget
  }

  /** 実体として動いている台数 */
  get entityActiveCount(): number {
    let n = 0
    for (const v of this.vehicles) if (v.active) n++
    return n
  }

  /** 密度として持っている台数（小数） */
  get densityCount(): number {
    // 目的地に着いて戻し待ちの分も含める（数秒以内にどこかのセルへ入る台数）
    return this.density ? this.density.total + Math.max(0, this.density.pendingRecycle) : 0
  }

  /** 密度セルの数（台数のあるセル） */
  get densityCells(): number {
    return this.density?.activeCells ?? 0
  }

  /** 見た目の稼働台数（実体＋密度） */
  get activeCount(): number {
    return this.entityActiveCount + Math.round(this.densityCount)
  }

  /** 密度モデル（まだ作っていなければ null。渋滞集計がセル番号で引くため） */
  get densityField(): DensityField | null {
    return this.density
  }

  /**
   * 次の step で行う密度の1歩を、別スレッドで先に始めさせる（DensityField.setRemote を設定したときだけ）。
   * その tick で密度を読む処理（信号の需要・渋滞集計・観覧の配信）が全部終わってから呼ぶこと
   */
  beginDensityStep(): void {
    if (this.density && this.densityActive) this.density.begin(1, this.time, this.tick % 10, 10)
  }

  /** 密度モデルが動いているか（見た目台数が実体上限を超えている、または密度に残りがある） */
  get densityActive(): boolean {
    return this.density !== null && (this.apparentTarget > this.entityCap || this.density.total > 0.5)
  }

  /** 密度モデルを用意する（対象は幹線だけ。自転車は走れる幹線だけにセルがある） */
  private ensureDensity(): DensityField | null {
    if (!this.density) this.density = new DensityField(this.net, this.pool, this.mode, this.densityStatics ?? undefined, this.sharedDensity)
    return this.density
  }

  /**
   * 見た目台数を変える。実体は entityCap までしか作らず、超えた分は密度へ配る。
   * 減らすときは密度から先に減らし、それでも足りなければ実体を減らす
   */
  setCount(count: number): void {
    count = Math.max(0, Math.round(count))
    const poolTarget = Math.min(count, this.entityCap)
    this.apparentTarget = count
    const before = this.vehicles.length
    while (this.vehicles.length < poolTarget) {
      if (this.mode === 'bicycle') {
        // ママチャリ65%（巡航 時速15〜22km）・スポーツ自転車35%（時速22〜30km）
        const sport = this.rng() < 0.35
        const type = VEHICLE_TYPES.findIndex((t) => t.name === (sport ? 'sport-bicycle' : 'mamachari'))
        const cruise = (sport ? 22 + this.rng() * 8 : 15 + this.rng() * 7) / 3.6
        this.vehicles.push(makeVehicle(this.nextId++, type, 1, cruise, this.rng() * 2, false))
        continue
      }
      const type = this.typeTable[Math.floor(this.rng() * this.typeTable.length)]
      const desire = pickMobDesire(this.rng())
      this.vehicles.push(makeVehicle(this.nextId++, type, desire, undefined, this.rng() * 2, false))
    }
    // 増えた車はスポーン待ちに入れる（scatter で全車出す場合はそちらで空にする）
    for (let i = before; i < this.vehicles.length; i++) {
      this.vehicles[i].index = i
      this.inactiveList.push(i)
    }
    if (this.vehicles.length > poolTarget) {
      for (let i = poolTarget; i < this.vehicles.length; i++) {
        const v = this.vehicles[i]
        if (v.active) {
          this.removeLane(v)
          this.lodDec(v)
          v.active = false
        }
      }
      this.vehicles.length = poolTarget
      this.inactiveList = this.inactiveList.filter((i) => i < poolTarget)
      this.reserveList = this.reserveList.filter((i) => i < poolTarget)
      // 予約に残った古い番号を捨てる（台数変更はまれなので全車訪れ直す）
      for (const b of this.buckets) b.clear()
      this.visitAll = true
    }
    if (this.due.length < this.vehicles.length) {
      const grow = <T extends Uint8Array | Int32Array | Float32Array>(a: T, make: (n: number) => T): T => {
        const n = make(this.vehicles.length)
        n.set(a as never)
        return n
      }
      const scan = this.scan
      scan.x = grow(scan.x, (n) => new Float32Array(n))
      scan.z = grow(scan.z, (n) => new Float32Array(n))
      scan.reach = grow(scan.reach, (n) => new Float32Array(n).fill(-Infinity))
      scan.motorway = grow(scan.motorway, (n) => new Uint8Array(n))
      scan.sliceOf = grow(scan.sliceOf, (n) => new Uint8Array(n).fill(255))
      this.due = grow(this.due, (n) => new Uint8Array(n))
      this.scheduledTick = grow(this.scheduledTick, (n) => new Int32Array(n).fill(-1))
      this.lastVisitTick = grow(this.lastVisitTick, (n) => new Int32Array(n))
    }
    // 密度側の増減: 見た目台数から、実体として存在する分（稼働＋スポーン待ち。
    // 密度へ戻した空き枠は台数に数えない）を引いた残りが密度の目標
    const represented = this.entityActiveCount + this.inactiveList.length
    const densityTarget = Math.max(0, count - represented)
    if (densityTarget > 0 || (this.density && this.density.total > 0)) {
      const density = this.ensureDensity()
      if (density) {
        const diff = densityTarget - (density.total + density.pendingRecycle)
        if (diff > 0) density.addDistributed(diff)
        else if (diff < 0) density.removeDistributed(-diff)
      }
    }
    this.densityForce = true
  }

  /**
   * MOB を全削除して新規に出現させ直す（管理画面の「MOBの全削除」用）。
   * 実体も遠方の密度も一度すべて消し、台数設定（見た目台数）はそのままに、
   * 車種・希望速度・番号を振り直して全体へばらまき直す。番号を変えることで、
   * プレイヤーが観測中の車も補間で滑って移動せず、消えて新規出現として見える。
   * プレイヤー（ゴースト）と重なる位置に湧いた車はスポーン待ちへ回す。
   * 戻り値は削除・再出現の内訳（管理画面の完了表示用）
   */
  resetAll(): { removedEntities: number; removedDensity: number; spawnedEntities: number; waiting: number; density: number } {
    const removedEntities = this.entityActiveCount
    const removedDensity = Math.round(this.densityCount)
    this.density?.clear()
    // 番号は前回と重ならない続きから振る（区分ごとの100万幅からはみ出したら先頭へ戻す。
    // 戻した先は前回の番号帯と離れているため、観測中の車と重なることはない）
    let idStart = this.nextId
    if (idStart + this.vehicles.length > this.idBase + 900_000) idStart = this.idBase
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i]
      if (v.active) this.removeLane(v)
      v.active = false
      v.id = idStart + i
      // 車種・希望速度も新規に抽選し直す（自転車はママチャリ／スポーツの割合も同じ）
      if (this.mode === 'bicycle') {
        const sport = this.rng() < 0.35
        v.type = VEHICLE_TYPES.findIndex((t) => t.name === (sport ? 'sport-bicycle' : 'mamachari'))
        v.cruise = (sport ? 22 + this.rng() * 8 : 15 + this.rng() * 7) / 3.6
        v.desire = 1
      } else {
        v.type = this.typeTable[Math.floor(this.rng() * this.typeTable.length)]
        v.desire = pickMobDesire(this.rng())
        v.cruise = undefined
      }
      v.driver = driverIndex(v.id, v.desire, VEHICLE_TYPES[v.type].name)
      v.cooldown = this.rng() * 2
      v.braking = false
      v.a = 0
      v.held = false
      v.heldExit = false
      v.stopped = false
      v.stuck = 0
      v.stuckOdo = 0
      v.avoiding = false
      v.indicator = 0
      v.pendingLane = -1
      v.pendingT = 0
      v.stoppedT = 0
      v.turnHoldT = 0
      v.turnHoldDir = 0
      v.lod = undefined
      v.coarseT = 0
      v.coarseGap = undefined
      v.coarseLeaderV = 0
    }
    this.nextId = idStart + this.vehicles.length
    // ゴーストは車線リストから一時的に外す（scatter の重なり判定で
    // ゴースト自体をスポーン待ちへ回してしまわないため。終わったら戻す）
    for (const g of this.ghosts) this.removeLane(g)
    this.inactiveList.length = 0
    this.reserveList.length = 0
    for (const b of this.buckets) b.clear()
    this.due.fill(0)
    this.dueList.clear()
    this.moveList.clear()
    this.lodCounts.near = 0
    this.lodCounts.mid = 0
    this.lodCounts.far = 0
    this.scatter()
    // プレイヤーと重なって湧いた車はしまう（目の前で重なって出現させない）
    for (const g of this.ghosts) {
      const list = this.lanesMap.get(laneKey(g.edge, g.lane))
      if (list) {
        for (let i = list.length - 1; i >= 0; i--) {
          const v = list[i]
          if (!v.ghost && Math.abs(v.s - g.s) < TYPE_LENGTH[v.type] + 6) this.deactivate(v, v.index ?? -1)
        }
      }
      this.insertLane(g)
    }
    // 実体上限を超えた見た目台数ぶんは密度へ配り直す（setCount と同じ計算）
    const represented = this.entityActiveCount + this.inactiveList.length
    const densityTarget = Math.max(0, this.apparentTarget - represented)
    if (densityTarget > 0) this.ensureDensity()?.addDistributed(densityTarget)
    this.visitAll = true
    this.densityForce = true
    this.densityAccum = 0
    return {
      removedEntities,
      removedDensity,
      spawnedEntities: this.entityActiveCount,
      waiting: this.inactiveList.length,
      density: Math.round(this.densityCount),
    }
  }

  /** 基準点から半径の外か（エッジの外接円で判定。遠方間引きと同じ考え方） */
  private beyondFocus(edge: number, radius: number): boolean {
    const focus = this.focus
    if (!focus) return false
    const r = radius + this.geom.radius[edge]
    return this.nearestFocusD2(this.geom.cx[edge], this.geom.cz[edge], r) === Infinity
  }

  /**
   * 密度と実体の出し入れ＋密度の進行（1秒ごと。基準点が跳んだときは即時）。
   * - どのプレイヤーからも DENSITY_DEMATERIALIZE_M より遠い実体は密度へ戻す
   *   （生活道路など密度セルのない道の車、ゴースト、プレイヤーに押された直後の車は戻さない）
   * - DENSITY_MATERIALIZE_M 以内のセルの台数は、車間が空く範囲で実体へ戻す
   *   （実体の空き枠が足りない場合は近いセルから優先し、残りは密度のまま。
   *    同時接続が多いときは近傍の密度が全部実体にならないことがあるが、
   *    渋滞表示と全体の台数は密度側で保たれる）
   * - farSaver が切れている間は出し入れを止める（遠方も実体のまま進める従来動作。
   *   ただし見た目台数が実体上限を超えた分は密度に残る）
   */
  private reconcileDensity(dtSec: number): void {
    const t0 = performance.now()
    let dematerialized = 0
    let materialized = 0
    const density = this.density
    if (!density) return
    if (!this.densityActive && density.total <= 0.5) return
    const focus = this.focus
    // 出口・詰まりでしまった実体は、ランダムな場所へ出し直さず密度へ戻す
    // （出し直しは密度の出口→入口の流れと実体化が受け持つ）
    if (this.inactiveList.length > 0) {
      density.giveBack(this.inactiveList.length)
      for (const i of this.inactiveList) this.reserveList.push(i)
      this.inactiveList.length = 0
    }
    // 1) 遠い実体を密度へ戻す（farSaver を切っている間は戻さない）
    if (focus && this.farSaver) {
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i]
        if (!v.active || v.ghost) continue
        if (v.lod === 1) continue // 近距離（1800m以内）は戻し半径2400mの内側なので判定不要
        if (!density.hasEdge(v.edge)) continue
        if (!this.beyondFocus(v.edge, DENSITY_DEMATERIALIZE_M)) continue
        if (!density.addVehicle(v.edge, v.s)) continue
        this.removeLane(v)
        this.lodDec(v)
        v.active = false
        v.coarseT = 0
        v.coarseGap = undefined
        this.reserveList.push(i)
        dematerialized++
      }
    }
    // 2) 密度の進行は step 側で毎tick分割して行う（ここでは出し入れだけ）
    // 3) 近いセルを実体へ戻す
    if (!focus || focus.length === 0) return
    if (this.reserveList.length === 0) return
    const cells = density.cellsNear(focus, DENSITY_MATERIALIZE_M, this.densityCandidates)
    if (cells.length === 0) return
    // 近いセルから優先する（実体の空き枠が足りないときの劣化を遠い側に寄せる）。
    // 距離は先に1回だけ計算する（基準点が多いときに比較のたびに全基準点を回さない）
    const dists = cells.map((c) => this.nearestFocusD2(c.cx, c.cz, DENSITY_MATERIALIZE_M + 500))
    const order = cells.map((_, i) => i).sort((a, b) => dists[a] - dists[b])
    const sorted = order.map((i) => cells[i])
    cells.length = 0
    for (const c of sorted) cells.push(c) // push(...配列) は引数上限で落ちるためループ
    // 1回の出し入れで作る実体の上限（ジャンプ直後のスパイクを抑える。残りは次の1秒で）
    let budget = this.densityForce ? 6000 : 2500
    for (const cell of cells) {
      if (budget <= 0) break
      let want = Math.floor(cell.count)
      if (want <= 0) continue
      const edge = this.net.allEdgeById(cell.edge)!
      // 車線ごとに置ける台数（車は車間9m以上、自転車は左端1列で詰まり車間4.5m以上を空ける）
      const spacing = this.mode === 'bicycle' ? 4.5 : 9
      const perLane = Math.max(1, Math.floor((cell.s1 - cell.s0) / spacing))
      want = Math.min(want, perLane * cell.lanes, budget)
      let placed = 0
      for (let k = 0; k < want; k++) {
        const lane = k % cell.lanes
        const slot = Math.floor(k / cell.lanes)
        // セル内へ等間隔に置く（車列の間隔は密度から決まる。少しずらして等間隔感を消す）
        const frac = (slot + 0.5) / perLane
        const s = cell.s0 + (cell.s1 - cell.s0) * Math.min(0.97, Math.max(0.03, frac + (this.rng() - 0.5) * 0.04))
        const list = this.lanesMap.get(laneKey(cell.edge, lane))
        let blocked = false
        if (list) {
          for (const o of list) {
            // 自転車は停止時車間（IDM_S0）ぶん空けば置ける。車は従来どおり8m＋車長
            const need = this.mode === 'bicycle' ? IDM_S0 + TYPE_LENGTH[o.type] : 8 + TYPE_LENGTH[o.type]
            if (Math.abs(o.s - s) < need) {
              blocked = true
              break
            }
          }
        }
        if (blocked) continue
        const idx = this.reserveList.pop()
        if (idx === undefined) break
        const v = this.vehicles[idx]
        if (!v || v.active) continue
        v.edge = cell.edge
        v.lane = lane
        v.lanePos = lane
        v.s = s
        v.v = Math.min(cell.speed, this.desiredSpeed(v, edge))
        v.stopped = false
        v.held = false
        v.heldExit = false
        v.stuck = 0
        v.stuckOdo = 0
        v.odo = 0
        v.tripEndOdo = this.sampleTripEndOdo()
        v.next = this.chooseNext(edge, v)
        v.signalGraceUntil = undefined
        v.pendingLane = -1
        v.indicator = 0
        v.stoppedT = 0
        v.avoiding = false
        v.coarseT = 0
        v.coarseGap = undefined
        v.lod = undefined
        v.a = 0
        v.cooldown = 1 + this.rng() * 2
        v.active = true
        this.insertLane(v)
        this.settleSpeed(v, edge)
        this.lastVisitTick[idx] = this.tick
        this.schedule(idx, this.tick + 1)
        placed++
        budget--
      }
      if (placed > 0) {
        density.take(cell.cell, placed)
        materialized += placed
      }
      if (this.reserveList.length === 0) break
    }
    this.densityStats.reconcileMs = performance.now() - t0
    this.densityStats.dematerialized = dematerialized
    this.densityStats.materialized = materialized
  }

  /**
   * 実体化した車の速さを、前の車・停止線に間に合う範囲へ抑える（後ろの車も同じく）。
   * セルの平均の速さのまま、狭い間隔や赤信号の直前に置くと、止まりきれずに重なってしまう。
   * 実体化は配信範囲の外で行うので、速さを合わせる所は見えない
   */
  private settleSpeed(v: Vehicle, e: Edge): void {
    const list = v.laneList!
    const i = v.laneIndex ?? 0
    const fit = (back: Vehicle, lead: Vehicle) => {
      const room = Math.max(0, lead.s - TYPE_LENGTH[lead.type] - back.s - IDM_S0)
      back.v = Math.min(back.v, Math.sqrt(lead.v * lead.v + 2 * IDM_B * room))
    }
    if (this.mode !== 'motorway' && (e.signal >= 0 || e.stopSign)) {
      const toLine = this.geom.length[v.edge] - v.s - this.stopLine[v.edge]
      if (toLine > 0 && (e.signal < 0 || this.signalColor(e) !== 0)) v.v = Math.min(v.v, Math.sqrt(2 * IDM_B * toLine))
    }
    if (list[i + 1]) fit(v, list[i + 1])
    // 後ろに並ぶ車も、前が遅くなった分だけ順に合わせる
    for (let k = i - 1; k >= 0 && !list[k].ghost; k--) {
      const before = list[k].v
      fit(list[k], list[k + 1])
      if (list[k].v === before) break
    }
  }

  /** 密度セルを見る（渋滞集計・観覧配信・計測用） */
  forEachDensityCell(fn: (v: DensityCellView) => void): void {
    this.density?.forEachCell(fn)
  }

  /** 密度セルをオブジェクトなしで見る（渋滞集計用） */
  forEachDensityCellRaw(
    minCount: number,
    fn: (edge: number, bin: number, count: number, speed: number, cell: number) => void,
    slice = 0,
    slices = 1,
  ): void {
    this.density?.forEachCellRaw(minCount, fn, slice, slices)
  }

  /** 信号グループ → 現示ごとの進入エッジ（交差点ごとの需要を必要なときだけ数えるため） */
  private signalEntries: Map<number, [number[], number[]]> | null = null
  private queueDemandCache: { at: number; map: Map<number, QueueDemand> } | null = null

  private entriesOfGroup(group: number): [number[], number[]] | undefined {
    if (!this.signalEntries) {
      const m = (this.signalEntries = new Map())
      const { signal, signalGroup } = this.geom
      for (let id = 0; id < signal.length; id++) {
        if (signal[id] < 0 || signalGroup[id] < 0) continue
        let per = m.get(signalGroup[id])
        if (!per) m.set(signalGroup[id], (per = [[], []]))
        per[signal[id]].push(id)
      }
    }
    return this.signalEntries.get(group)
  }

  /**
   * 交差点1つの出口エッジ一覧（移動割合で重み付け）。
   * 進入エッジごとに、直進（経路選択で重み5）と右左折（重み1）の割合で
   * 進入車線数を出口へ配る。感応制御で「その現示の出口がどれだけ詰まっているか」を
   * 割合で見るために使う。道路網は変わらないので交差点ごとに初回だけ作る
   */
  private signalExitsOf(group: number): [SignalExit[], SignalExit[]] {
    const cached = this.signalExitCache.get(group)
    if (cached) return cached
    const entries = this.entriesOfGroup(group) ?? [[], []]
    const build = (ids: number[]): SignalExit[] => {
      const weights = new Map<number, number>()
      for (const from of ids) {
        const next = this.net.allEdgeById(from)?.next
        if (!next || next.length === 0) continue
        const w = (id: number) => (Math.cos(this.geom.startAng[id] - this.geom.endAng[from]) > 0.85 ? 5 : 1)
        let total = 0
        for (const id of next) total += w(id)
        for (const id of next) weights.set(id, (weights.get(id) ?? 0) + (this.geom.simLanes[from] * w(id)) / total)
      }
      return [...weights].map(([edge, weight]) => ({ edge, weight }))
    }
    const out: [SignalExit[], SignalExit[]] = [build(entries[0]), build(entries[1])]
    if (this.signalExitCache.size >= ROAD_CACHE_MAX) this.signalExitCache.clear()
    this.signalExitCache.set(group, out)
    return out
  }

  /** 交差点1つの需要を数える（待ち行列がなければ undefined） */
  private queueDemandOf(group: number): QueueDemand | undefined {
    const entries = this.entriesOfGroup(group)
    if (!entries) return undefined
    const q: QueueDemand = [0, 0, 0, 0]
    for (const phase of [0, 1] as const) {
      for (const edge of entries[phase]) {
        const length = this.geom.length[edge]
        for (let lane = 0; lane < this.geom.simLanes[edge]; lane++) {
          const list = this.lanesMap.get(laneKey(edge, lane))
          if (!list) continue
          for (const v of list) if (!v.ghost && v.v < 2.5 && length - v.s <= 180) q[phase]++
        }
        q[phase] += this.density?.tailQueue(edge, 2.5) ?? 0
      }
    }
    if (q[0] + q[1] <= 0) return undefined
    const exits = this.signalExitsOf(group)
    for (const phase of [0, 1] as const) {
      let totalWeight = 0
      let blockedWeight = 0
      for (const { edge, weight } of exits[phase]) {
        totalWeight += weight
        const lanes = this.geom.simLanes[edge]
        // 密度セルの最初の区間が遅くて濃いエッジは、出口として詰まっているとみなす
        // （1車線あたり車間約19m以下の密度。入口近くまで列が伸びている）
        const dense = this.density?.headBlocked(edge, 2.5, (lanes * Math.min(150, this.geom.length[edge])) / 19)
        let blockedLanes = dense ? lanes : 0
        if (blockedLanes < lanes) {
          for (let lane = 0; lane < lanes; lane++) {
            const list = this.lanesMap.get(laneKey(edge, lane))
            if (!list || list.length === 0) continue
            this.ensureSorted(list)
            const tail = list[0]
            if (tail.v >= EXIT_HOLD_LEAD_MAX_V) continue
            const free = tail.s - TYPE_LENGTH[tail.type]
            if (free >= SIGNAL_EXIT_FREE_M) continue
            // 単独でゆっくり曲がっている車を詰まりと誤らないよう、
            // 空きがほぼ無いか、その先にも車が詰まっている場合だけ数える
            const ahead = list[1]
            const packedAhead = ahead !== undefined && ahead.s - TYPE_LENGTH[ahead.type] - tail.s < 12
            if (free < 8 || packedAhead) blockedLanes++
          }
        }
        blockedWeight += (weight * Math.min(blockedLanes, lanes)) / lanes
      }
      if (totalWeight > 0 && blockedWeight / totalWeight >= SIGNAL_EXIT_BLOCKED_SHARE) q[2 + phase] = 1
    }
    return q
  }

  /**
   * 信号の渋滞方向優先（感応制御）用の需要: 交差点グループ →
   * [現示0の待ち行列（台）, 現示1の待ち行列, 現示0の出口詰まり（0/1）, 現示1の出口詰まり]。
   * 待ち行列は信号の手前180m以内で遅い（時速9km未満）実体と、最後の区間で遅い密度セルを数える。
   * 出口詰まりは、下流出口の列の最後尾が交差点近くまで迫って遅い車線の割合
   * （直進を重くした移動割合で重み付け）が SIGNAL_EXIT_BLOCKED_SHARE 以上の現示に立てる。
   * 出口が詰まった方向へ青を延ばしても車は交差点内に残るだけなので、延長判定側で外す。
   *
   * 返す Map は get した交差点だけをその場で数える。感応制御が1回に見る交差点は数十で、
   * 全交差点（約3万）と全密度セルを2秒ごとに数え直すと100ms級のスパイクになるため。
   * 反復・size など全体を見る操作をしたときだけ全交差点を数える。結果は2秒使い回す
   */
  signalQueueDemand(): Map<number, QueueDemand> {
    if (this.queueDemandCache && this.time - this.queueDemandCache.at < 2) return this.queueDemandCache.map
    this.entriesOfGroup(-1)
    const map =
      this.mode === 'ground'
        ? new LazyDemandMap((g) => this.queueDemandOf(g), () => this.signalEntries!.keys())
        : new Map<number, QueueDemand>()
    this.queueDemandCache = { at: this.time, map }
    return map
  }

  /** 区分ごとの台数の増減（lodCounts を毎tick数え直さない） */
  private lodDec(v: Vehicle): void {
    if (v.lod === 1) this.lodCounts.near--
    else if (v.lod === MOB_LOD_MID_TICKS) this.lodCounts.mid--
    else if (v.lod !== undefined) this.lodCounts.far--
    v.lod = undefined
  }

  private laneListFor(edge: number, lane: number): LaneList {
    const k = laneKey(edge, lane)
    let list = this.lanesMap.get(k)
    if (!list) this.lanesMap.set(k, (list = []))
    return list
  }

  private laneSweep: IterableIterator<number> | null = null
  /**
   * 空になった車線リストを少しずつ捨てる（1tickに SWEEP_LANES 本だけ見る）。
   * 車が通った車線の分だけ残り続けると、長時間の運転で最大100万本近くまで増える
   */
  private sweepLanes(): void {
    this.laneSweep ??= this.lanesMap.keys()
    for (let i = 0; i < SWEEP_LANES; i++) {
      const r = this.laneSweep.next()
      if (r.done) {
        this.laneSweep = null
        return
      }
      if (this.lanesMap.get(r.value)!.length === 0) this.lanesMap.delete(r.value)
    }
  }

  /** 車を今のエッジ・車線のリストへ s の昇順で入れる */
  private insertLane(v: Vehicle): void {
    const list = this.laneListFor(v.edge, v.lane)
    let lo = 0, hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].s < v.s) lo = mid + 1
      else hi = mid
    }
    list.splice(lo, 0, v)
    for (let i = lo; i < list.length; i++) list[i].laneIndex = i
    v.laneList = list
    v.laneListKey = laneKey(v.edge, v.lane)
    const i = v.index ?? -1
    if (i >= 0) {
      const { scan, geom } = this
      const e = v.edge
      scan.x[i] = geom.cx[e]
      scan.z[i] = geom.cz[e]
      scan.reach[i] = geom.radius[e]
      scan.motorway[i] = geom.motorway[e]
      scan.sliceOf[i] = this.edgeSlice[e]
    }
  }

  /** 車を車線リストから外す */
  private removeLane(v: Vehicle): void {
    const list = v.laneList as LaneList | undefined
    if (!list) return
    let i = v.laneIndex ?? -1
    if (list[i] !== v) i = list.indexOf(v)
    if (i >= 0) {
      list.splice(i, 1)
      for (let j = i; j < list.length; j++) list[j].laneIndex = j
    }
    v.laneList = undefined
    v.laneListKey = -1
    v.laneIndex = -1
    const at = v.index ?? -1
    if (at >= 0) {
      this.scan.reach[at] = -Infinity
      this.scan.sliceOf[at] = 255
    }
  }

  /**
   * 車線リストの並びが崩れていないか確認する（同じ tick に同じリストは1回だけ）。
   * 同じ車線では追い越しが起きないため通常は崩れないが、間引き中の車や
   * プレイヤーに押された車が前車に食い込む場合に備える
   */
  private ensureSorted(list: LaneList | undefined): void {
    if (!list || list.length < 2 || list.sortRound === this.tick) return
    list.sortRound = this.tick
    for (let i = 1; i < list.length; i++) {
      if (list[i].s < list[i - 1].s) {
        list.sort(byS)
        for (let j = 0; j < list.length; j++) list[j].laneIndex = j
        break
      }
    }
  }

  /** 車をしまう（車線リストから外し、スポーン待ちへ入れる） */
  private deactivate(v: Vehicle, i: number): void {
    this.removeLane(v)
    this.lodDec(v)
    v.active = false
    v.held = false
    v.heldExit = false
    this.inactiveList.push(i)
  }

  /** 車を tick に訪れるよう予約する */
  private schedule(i: number, tick: number): void {
    this.scheduledTick[i] = tick
    this.buckets[tick % 16].push(i)
  }

  /**
   * 更新頻度の基準点（プレイヤーの位置）を入れる。
   * 近い MOB は毎tick、中距離は加速度だけ間引き、遠方（4500m超）は加速度も位置も
   * 1秒ごとにまとめて進める簡略更新にする（farSaver が有効なとき）。
   * null を入れると全車毎tick計算（従来どおり）、空配列だと全車が遠方扱いになる。
   */
  setFocus(points: FocusPoint[] | null): void {
    this.focus = points
    this.focusNear.clear()
    // 基準点が多いときは格子で引く。全基準点の走査を車ごとにやらない
    if (points && points.length > 8) {
      const grid = new Map<number, FocusPoint[]>()
      for (const f of points) {
        const key = (Math.floor(f.x / 2500) + 32768) * 65536 + (Math.floor(f.z / 2500) + 32768)
        const list = grid.get(key)
        if (list) list.push(f)
        else grid.set(key, [f])
      }
      this.focusGrid = grid
    } else this.focusGrid = null
  }

  /**
   * 前回の判定時の基準点（snap）のどれからも300mより離れた基準点があるか。
   * 人数や並びが変わっただけ（近くの人の離脱・格子での重複除去の揺れ）では true にしない。
   * 近くに誰もいなくなった snap は捨てる（人が去って遠方扱いに戻った場所へ、
   * 後から誰かが来たときに判定し直すため）
   */
  private focusJumped(focus: FocusPoint[], snap: FocusPoint[]): boolean {
    const near = (a: FocusPoint, b: FocusPoint) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2 <= 300 * 300
    const used = new Uint8Array(snap.length)
    // 並びがずれただけなら同じずれが続くので、前の人と同じずれの相手から見る
    let shift = 0
    for (let i = 0; i < focus.length; i++) {
      let k = i + shift
      if (!(k >= 0 && k < snap.length && near(focus[i], snap[k]))) {
        k = snap.findIndex((s) => near(focus[i], s))
        if (k < 0) return true
        shift = k - i
      }
      used[k] = 1
    }
    let w = 0
    for (let k = 0; k < snap.length; k++) if (used[k] || focus.some((f) => near(f, snap[k]))) snap[w++] = snap[k]
    snap.length = w
    return false
  }

  /** マス (gx, gz) の周り range マスにある基準点（x, z の並び）。setFocus のたびに捨てる */
  private focusNearCell(gx: number, gz: number, range: number): number[] {
    const key = ((gx + 32768) * 65536 + (gz + 32768)) * 64 + range
    let near = this.focusNear.get(key)
    if (near) return near
    near = []
    for (let ix = gx - range; ix <= gx + range; ix++)
      for (let iz = gz - range; iz <= gz + range; iz++) {
        const list = this.focusGrid!.get((ix + 32768) * 65536 + (iz + 32768))
        if (list) for (const f of list) near.push(f.x, f.z)
      }
    this.focusNear.set(key, near)
    return near
  }

  /** 半径 cap 以内にある基準点までの距離の2乗（無ければ Infinity） */
  private nearestFocusD2(x: number, z: number, cap: number): number {
    const focus = this.focus
    if (!focus) return Infinity
    let best = Infinity
    const cap2 = cap * cap
    if (this.focusGrid) {
      // 同じマスの車は周りのマスから集めた候補を使い回す（車ごとに25マス以上を引かない）。
      // 候補は cap 以内の基準点をすべて含むので、結果は総当たりと同じになる
      const near = this.focusNearCell(Math.floor(x / 2500), Math.floor(z / 2500), Math.ceil(cap / 2500))
      for (let i = 0; i < near.length; i += 2) {
        const dx = x - near[i]
        const dz = z - near[i + 1]
        const d = dx * dx + dz * dz
        if (d < best) best = d
      }
      return best <= cap2 ? best : Infinity
    }
    for (const f of focus) {
      const dx = x - f.x
      const dz = z - f.z
      const d = dx * dx + dz * dz
      if (d < best) best = d
    }
    return best <= cap2 ? best : Infinity
  }

  /** 指定エッジの希望速度を下げる（意図的に渋滞を起こす場所）。factor=1 で解除 */
  setSlowZone(edgeId: number, factor: number): void {
    if (factor >= 1) this.slow.delete(edgeId)
    else this.slow.set(edgeId, factor)
  }

  /**
   * プレイヤーの車の位置を伝える（MOB はプレイヤーの後ろで止まる。
   * 2車線以上の道の一番左の車線に駐車している場合は、右から避けて通行を試みる）
   */
  setGhosts(list: Ghost[]): void {
    let gi = 0
    const stillKeys = new Set<number>()
    for (const g of list) {
      const e = this.net.allEdgeById(g.edge)!
      if (!e || !e.sim || !Number.isFinite(g.s)) continue
      // 自分の受け持ち（首都高・一般道）のエッジだけ
      if ((e.kind === 'motorway') !== (this.mode === 'motorway')) continue
      const lp = Math.max(0, Math.min(e.simLanes - 1, g.lanePos))
      const frac = lp - Math.floor(lp)
      const laneA = frac > 0.25 && frac < 0.75 ? Math.floor(lp) : Math.round(lp)
      const laneB = frac > 0.25 && frac < 0.75 ? Math.min(e.simLanes - 1, Math.ceil(lp)) : laneA
      for (let li = 0; li < (laneB === laneA ? 1 : 2); li++) {
        const lane = li === 0 ? laneA : laneB
        let gv = this.ghosts[gi]
        if (!gv) {
          gv = makeVehicle(0, 0, 1, undefined, 1e9, true)
          this.ghosts.push(gv)
        }
        gv.edge = e.id
        gv.lane = lane
        gv.lanePos = lane
        gv.s = g.s
        gv.v = Math.max(0, g.v)
        // 駐車中かどうか: 止まったまま数秒たったら駐車とみなす。
        // ただし赤・黄信号や一時停止の手前で止まっているのは信号待ちなので駐車にしない
        const key = laneKey(e.id, lane)
        stillKeys.add(key)
        let still = this.ghostStill.get(key)
        if (gv.v > 0.5 || !still || Math.abs(still.s - g.s) > 2) {
          still = { s: g.s, since: this.time }
          this.ghostStill.set(key, still)
        }
        let waiting = false
        if (this.mode !== 'motorway') {
          const toLine = e.length - g.s - this.stopLine[e.id]
          if (toLine > -2 && toLine < 45) {
            if (e.signal >= 0) {
              const st = this.signalControl ? this.signalControl.state(e, this.time) : signalState(e, this.time)
              waiting = st !== 0
            } else if (e.stopSign) waiting = true
          }
        }
        gv.parked = !waiting && this.time - still.since > 2.5
        gi++
      }
    }
    for (let k = gi; k < this.ghosts.length; k++) this.removeLane(this.ghosts[k])
    this.ghosts.length = gi
    for (const key of this.ghostStill.keys()) if (!stillKeys.has(key)) this.ghostStill.delete(key)
  }

  /**
   * プレイヤーの車に押された車を動かす（ぶつかった勢いで、進む向きに dv だけ速く・ds だけ前へ。後ろ向きはマイナス）。
   * MOB は道路に沿ってしか動かないので、横向きの押し出しはプレイヤーの車の側で受け持つ。見つかれば true
   */
  push(id: number, dv: number, ds: number): boolean {
    for (const v of this.vehicles) {
      if (v.id !== id || !v.active) continue
      // 自転車は押されても時速30kmを超えない（巡航速度の上限に合わせる）
      v.v = Math.max(0, Math.min(v.v + dv, this.mode === 'bicycle' ? 30 / 3.6 : 45))
      v.s = Math.max(0, v.s + ds)
      v.stuck = 0
      v.stuckOdo = v.odo ?? 0
      // 位置が跳んだので車線リストの並びを直す
      if (v.laneList) {
        this.removeLane(v)
        this.insertLane(v)
      }
      return true
    }
    return false
  }

  /** トリップ終了までの距離（指数分布。密度側の漏れ率と平均を揃える） */
  private sampleTripEndOdo(): number {
    return -Math.log(1 - this.rng()) * MOB_TRIP_MEAN_M[this.mode]
  }

  /** 最初に全体へばらまく */
  private scatter(): void {
    const edges = this.pool
    if (edges.length === 0) return
    const weights = this.poolWeights
    const total = this.poolTotal
    for (const v of this.vehicles) {
      const r = this.rng() * total
      // 累積重みへの二分探索（線形探索だと台数×プール本数で、一都三県の
      // 一般道プールでは初期配置が秒級に伸びる）。選ばれる添字は従来と同一
      const e = this.net.allEdgeById(edges[weightedPickIndex(weights, r)])!
      v.edge = e.id
      // 自転車は必ず一番左（lane 0。描画側で道路の左端から0.5mの位置に置く）
      v.lane = this.mode === 'bicycle' ? 0 : Math.floor(this.rng() * e.simLanes)
      v.lanePos = v.lane
      v.s = this.rng() * e.length
      v.v = this.mode === 'bicycle' ? (v.cruise ?? 5) : this.mode === 'ground' ? 0 : (e.limit / 3.6) * 0.8
      v.held = false
      v.heldExit = false
      v.stopped = false
      v.stuck = 0
      v.stuckOdo = 0
      v.odo = 0
      v.tripEndOdo = this.sampleTripEndOdo()
      v.next = this.chooseNext(e, v)
      v.signalGraceUntil = undefined
      v.active = true
    }
    this.inactiveList.length = 0
    for (const v of this.vehicles) this.insertLane(v)
    // 重なっている車は一旦しまう（あとで入口から出てくる）
    for (const list of this.lanesMap.values()) {
      for (let i = list.length - 1; i >= 1; i--) {
        const a = list[i - 1], b = list[i]
        if (b.s - TYPE_LENGTH[b.type] - a.s < 4) this.deactivate(b, b.index ?? -1)
      }
    }
  }

  /**
   * 候補エッジの混雑による経路選択の減衰（1 = 空いている）。
   * 実体台数と密度分の jam 比を合わせて見て、詰まった先ほど選ばれにくくする。
   * 以前は直進・種別だけの静的重みで、詰まった幹線へも同じ割合で流れ込み続け、
   * 並行する空いた道へ逃げなかった（密度側の配分も同じ減衰を使う）
   */
  private congestionFactor(id: number): number {
    const c = this.net.allEdgeById(id)
    if (!c) return 0
    let entities = 0
    for (let lane = 0; lane < c.simLanes; lane++) entities += this.lanesMap.get(laneKey(id, lane))?.length ?? 0
    // 自転車は左端1列・詰まり車間4.5mで数える（密度側と同じ）
    const jam = this.mode === 'bicycle' ? c.length / 4.5 : (c.length * c.simLanes) / 8
    const ratio = (jam > 0 ? entities / jam : 0) + (this.density?.edgeJamRatio(id) ?? 0)
    const q = ratio / ROUTE_CONGESTION_HALF_JAM_RATIO
    return 1 / (1 + q * q)
  }

  private chooseNext(e: Edge, v?: Vehicle): number {
    const n = e.next
    if (n.length === 0) return -1
    if (this.mode === 'bicycle') {
      // トリップ終了後、生活道路の終わりでは目的地到達として消える
      // （密度側のトリップ終了・生活道路への出口と平均長を揃える。2026-12-26）
      const tripDone = v !== undefined && v.tripEndOdo !== undefined && (v.odo ?? 0) >= v.tripEndOdo
      if (tripDone && !MAJOR_KINDS.includes(e.kind)) return -1
      // 自転車は首都高・橋・トンネル・ランプ・施設内の道へは進まない。
      // 進める先がなければ出口で消えて、別の場所から出し直す
      const ok = n.filter((id) => {
        const c = this.net.allEdgeById(id)
        return !!c && bicycleAllowed(c)
      })
      if (ok.length === 0) return -1
      if (ok.length === 1) return ok[0]
      const a0 = this.geom.endAng[e.id]
      let total = 0
      if (this.chooseWeights.length < ok.length) this.chooseWeights = new Float64Array(ok.length)
      const w = this.chooseWeights
      for (let i = 0; i < ok.length; i++) {
        const id = ok[i]
        const c = this.net.allEdgeById(id)
        if (!c || e.banned(id, this.hour)) { w[i] = total; continue }
        const a1 = this.geom.startAng[id]
        const straight = Math.cos(a1 - a0) > 0.85
        // 幹線を主に走り、生活道路へはときどき曲がる（ママチャリらしい寄り道）。
        // トリップ終了後は生活道路へ曲がって目的地に着く（一般道の車と同じ考え方）
        const major = MAJOR_KINDS.includes(c.kind)
        const kindW = tripDone ? (major ? 0.02 : 5) : major ? (c.kind === 'tertiary' && e.kind !== 'tertiary' ? 0.4 : 1) : 0.25
        w[i] = total += (straight ? 5 : 1) * kindW
      }
      if (total <= 0) return -1
      const r = this.rng() * total
      for (let i = 0; i < ok.length; i++) if (w[i] >= r && (i === 0 ? w[i] > 0 : w[i] > w[i - 1])) return ok[i]
      return -1
    }
    const tripDone = v !== undefined && v.tripEndOdo !== undefined && (v.odo ?? 0) >= v.tripEndOdo
    // 生活道路・施設内の道へ入った後のトリップ終了は、そのエッジの終わりで目的地到達
    if (tripDone && this.mode === 'ground' && !MAJOR_KINDS.includes(e.kind)) return -1
    if (n.length === 1) {
      // トリップ終了後、生活道路・施設内の道やランプの先では目的地到達として消える
      if (tripDone && !MAJOR_KINDS.includes(e.kind)) return -1
      return this.net.allEdgeById(n[0]) ? n[0] : -1
    }
    if (this.mode === 'ground') {
      // 一般道: まっすぐ行く車が多く、ときどき曲がる。幹線から細い道へはあまり曲がらない。
      // 指定方向外進行禁止・右左折禁止の先へは行かない。
      // トリップ終了後は生活道路・施設内の道へ曲がって目的地に着く（側道がなければ
      // 次の交差点まで進む。幹線の真ん中で消えたりはしない）。
      // 候補先の混雑でも重みを落とし、詰まった幹線から空いた並行路へ逃がす
      const a0 = this.geom.endAng[e.id]
      let total = 0
      if (this.chooseWeights.length < n.length) this.chooseWeights = new Float64Array(n.length)
      const w = this.chooseWeights
      for (let i = 0; i < n.length; i++) {
        const id = n[i]
        const c = this.net.allEdgeById(id)
        if (!c || e.banned(id, this.hour)) { w[i] = total; continue }
        const a1 = this.geom.startAng[id]
        const straight = Math.cos(a1 - a0) > 0.85
        // 幹線同士でも格の高い道（国道＞都道＞区道幹線）を優先する。
        // 生活道路・施設内の道へは従来どおりほぼ曲がらない（トリップ終了後を除く）
        const major = MAJOR_KINDS.includes(c.kind)
        const kindW = tripDone ? (major ? 0.02 : 5) : major ? Math.sqrt(roadKindWeight(c.kind)) : 0.02
        w[i] = total += (straight ? 5 : 1) * kindW * this.congestionFactor(id)
      }
      if (total <= 0) return -1
      const r = this.rng() * total
      for (let i = 0; i < n.length; i++) if (w[i] >= r && (i === 0 ? w[i] > 0 : w[i] > w[i - 1])) return n[i]
      return -1
    }
    // 首都高: 本線を優先、ランプ（出口・JCT）は少なめ。トリップ終了後は出口を優先し、
    // 候補先の混雑でも重みを落とす
    let total = 0
    if (this.chooseWeights.length < n.length) this.chooseWeights = new Float64Array(n.length)
    const w = this.chooseWeights
    for (let i = 0; i < n.length; i++) {
      const c = this.net.allEdgeById(n[i])
      const base = c?.link && !e.link ? (tripDone ? 6 : 1) : tripDone ? 1 : 3
      w[i] = total += base * this.congestionFactor(n[i])
    }
    const r = this.rng() * total
    for (let i = 0; i < n.length; i++) if (w[i] >= r) return n[i]
    return n[n.length - 1]
  }

  /** ゴースト（プレイヤーの車）を今の位置の車線リストへ入れ直す（毎tick・数台だけ） */
  private syncGhosts(): void {
    for (const g of this.ghosts) {
      this.removeLane(g)
      this.insertLane(g)
    }
  }

  /** 合流点に向かっている車を、合流先の車線ごとに集める */
  private buildApproach(): void {
    const merge = this.geom.merge
    for (const list of this.approachUsed) list.length = 0
    this.approachUsed.length = 0
    if (this.approach.size > ROAD_CACHE_MAX) this.approach.clear()
    // 加速度を計算する車だけ見る（遠方の大半はこの tick では計算しないので全車走査は無駄）
    for (let di = 0; di < this.dueList.count; di++) {
      const i = this.dueList.items[di]
      const v = this.vehicles[i]
      if (!v.active || v.next < 0 || v.held || !merge[v.next]) continue
      // 遠方の一括更新では合流の譲り合いを考えない（誰の描画範囲にも入っていないため。
      // 近づいたら通常の譲り合いに戻り、重なりは IDM で解ける）
      if (this.farSaver && (v.lod ?? 1) >= MOB_LOD_FAR_TICKS) continue
      // 首都高は速いので遠くから譲り合う（100m では80km/hで4.5秒しかない）
      if (this.geom.length[v.edge] - v.s > (this.mode === 'motorway' ? 180 : 100)) continue
      const k = laneKey(v.next, Math.min(v.lane, this.geom.simLanes[v.next] - 1))
      let list = this.approach.get(k)
      if (!list) this.approach.set(k, (list = []))
      if (list.length === 0) this.approachUsed.push(list)
      list.push(v)
    }
    for (const list of this.approachUsed) {
      if (list.length > 1) list.sort(this.byRemain)
    }
  }

  private desiredSpeed(v: Vehicle, e: Edge): number {
    // 自転車は制限速度によらず、生成時に抽選した巡航速度（時速15〜30km）で走る
    if (this.mode === 'bicycle') return v.cruise ?? 5
    // 希望速度は車ごとの抽選値（MOB_SPEED_DISTRIBUTION）。首都高・一般道とも同じ分布。
    // 原付だけは最高速度60km/hで頭打ち（制限60km/hの道で希望速度の倍率が効いても超えない）
    const want = Math.min(this.geom.limitMs[e.id] * v.desire, this.geom.curveMs[e.id]) * (this.slow.size ? (this.slow.get(e.id) ?? 1) : 1)
    return TYPE_IS_MOPED[v.type] ? Math.min(want, 60 / 3.6) : want
  }

  /** 信号の色（信号優先制御があれば実効色。at は遠方の一括更新で先の時刻を見るため） */
  private signalColor(e: Edge, at: number = this.time): number {
    return this.signalControl ? this.signalControl.state(e, at) : signalState(e, at)
  }

  /**
   * 青信号を通過した直後で、停止線が猶予距離（SIGNAL_PASS_GRACE_M）以内にある信号か。
   * 中央分離帯のある道路の右折で、交差点に入った先の信号で交差点内に止まらないため
   */
  private signalInGrace(v: Vehicle, toLine: number): boolean {
    return v.signalGraceUntil !== undefined && (v.odo ?? 0) + toLine <= v.signalGraceUntil + 0.01
  }

  /**
   * 次エッジ同車線に自車が収まる空きがないか（交差点進入時の出口収容チェック）。
   * 空きは次エッジ入口から先頭車の後端まで。次エッジが短くて空きが足りない場合は、
   * その先（直進方向を優先。経路はまだ決まっていないので最も進みやすい先で代表する）を
   * 辿って収容余地を見る。先頭車が EXIT_HOLD_LEAD_MAX_V 以上で動いていれば
   * 空きが広がり続けるので収容不足とはみなさない（列の吐けを落とさないため）。
   * 密度モデルの車は実体ではないのでここでは見えない（近傍は実体化されている前提）
   */
  private exitSpaceBlocked(v: Vehicle): boolean {
    if (v.next < 0 || v.next === v.edge) return false
    const need = TYPE_LENGTH[v.type] + IDM_S0
    let edgeId = v.next
    let lane = Math.min(v.lane, this.geom.simLanes[edgeId] - 1)
    let offset = 0
    // 短いつなぎが何本続いても、辿るのは自車が収まる長さまでで十分
    for (let depth = 0; depth < 16; depth++) {
      const list = this.lanesMap.get(laneKey(edgeId, lane))
      this.ensureSorted(list)
      const lead = list?.[0]
      if (lead && lead !== v) {
        const free = offset + lead.s - TYPE_LENGTH[lead.type]
        if (free >= need) return false
        return lead.v < EXIT_HOLD_LEAD_MAX_V
      }
      offset += this.geom.length[edgeId]
      if (offset >= need) return false
      const edge = this.net.allEdgeById(edgeId)!
      if (edge.next.length === 0) return false // 出口で消える先は収容不足にならない
      let best = -1
      let bestCos = -Infinity
      for (const id of edge.next) {
        if (edge.next.length > 1 && edge.banned(id, this.hour)) continue
        const cos = Math.cos(this.geom.startAng[id] - this.geom.endAng[edgeId])
        if (cos > bestCos) {
          bestCos = cos
          best = id
        }
      }
      if (best < 0) return false
      edgeId = best
      lane = Math.min(lane, this.geom.simLanes[edgeId] - 1)
    }
    return false
  }

  /**
   * 停止線で出口の空きを待つべきか。一般道だけ（自転車は別シミュレーションで
   * 車の列が見えず、左端を進む性質も違うため対象外）。
   * - 信号なし・一時停止済みでも効く（信号の有無によらず交差点内に残らないため）
   * - 青で入った交差点の内側の信号（猶予中）では待たない（既に交差点内なので抜ける）
   * - 前車が既に停止線を越えて交差点内で遅い場合は、その後ろへ入らず停止線で待つ
   *   （右折待ちの車の後ろに並んで交差点を塞がないため）。前車が停止線より手前なら
   *   前車自身がこの判定を受けるので、後続は通常の追従でよい
   * - 停止線を少し越えた位置（-3mまで）でも判定する。IDM の停止位置は停止線ちょうどで、
   *   判定を切ると微速で線を越えた途端に交差点内へ吸い込まれてしまうため
   */
  private exitHold(v: Vehicle, e: Edge, toLine: number, ahead: Vehicle | undefined): boolean {
    if (this.mode !== 'ground' || v.next < 0) return false
    if (toLine <= -3 || toLine > EXIT_HOLD_APPROACH_M) return false
    if (this.signalInGrace(v, toLine)) return false
    if (ahead) {
      return ahead.s > e.length - this.stopLine[e.id] && ahead.v < EXIT_HOLD_LEAD_MAX_V
    }
    return this.exitSpaceBlocked(v)
  }

  /** 進む先ごとの「譲る相手の道路」の一覧（0 = 対向、1 = 交差する道路。初めて必要になったときに作る） */
  private conflictCache = new Map<number, Int32Array>()

  /**
   * エッジ e から next へ進むときに譲る相手の道路。[エッジ番号, 種類(0 = 対向・1 = 交差), ...]。
   * 相手は「同じ先へ進める道路」（next の手前につながる道路）から拾う。交差点を渡る道路は
   * ほぼすべて左右どちらかへ曲がって next へ入れるので、これで対向と左右の道路がそろう
   */
  private conflictsOf(e: Edge, next: number): Int32Array {
    const slot = Math.max(0, Array.prototype.indexOf.call(e.next, next))
    const key = e.id * 16 + Math.min(15, slot)
    let out = this.conflictCache.get(key)
    if (out) return out
    const list: number[] = []
    const ne = this.net.allEdgeById(next)
    if (ne) {
      const a0 = this.geom.endAng[e.id]
      for (const id of ne.prev) {
        if (id === e.id || id === ne.reverseId) continue
        const cos = Math.cos(this.geom.endAng[id] - a0)
        if (cos > 0.7) continue // 同じ向き（並んだ車線・合流）は合流の譲り合いで扱う
        const opposite = cos < -0.7
        if (e.signal >= 0) {
          // 信号のある交差点では、同じ現示で動く対向だけが相手になる
          if (!opposite || (this.geom.signal[id] >= 0 && this.geom.signal[id] !== e.signal)) continue
        } else if (this.geom.stopSign[id]) continue // 相手も一時停止なら先に止まった方が先
        list.push(id, opposite ? 0 : 1)
      }
    }
    out = Int32Array.from(list)
    if (this.conflictCache.size >= ROAD_CACHE_MAX) this.conflictCache.clear()
    this.conflictCache.set(key, out)
    return out
  }

  /**
   * 譲る相手が来ているか。相手が交差点に着くまでの時間が、運転者の必要とする隙間より短ければ true。
   * 待っている時間が長いほど小さい隙間でも出る（いつまでも出られず列が伸びるのを防ぐ）
   */
  private mustYield(v: Vehicle, e: Edge, onlyOpposite: boolean): boolean {
    const list = this.conflictsOf(e, v.next)
    if (list.length === 0) return false
    const waited = v.yieldT ?? 0
    const patience = waited < YIELD_PATIENCE_SEC ? 1 : Math.max(0.3, 1 - (waited - YIELD_PATIENCE_SEC) * 0.035)
    const need = DRIVER.gapTime[v.driver ?? 0] * patience
    for (let k = 0; k < list.length; k += 2) {
      if (onlyOpposite && list[k + 1] !== 0) continue
      const id = list[k]
      const length = this.geom.length[id]
      for (let lane = 0; lane < this.geom.simLanes[id]; lane++) {
        const cars = this.lanesMap.get(laneKey(id, lane))
        if (!cars) continue
        for (let i = cars.length - 1; i >= 0; i--) {
          const o = cars[i]
          const dist = length - o.s
          if (dist > 75) break
          // 赤信号・出口待ち・右折待ちで止まる車と、止まっている車は来ない
          if (o.held || o.v < 1) continue
          // 対向の右折車とは互いに前を通り過ぎられる
          if (list[k + 1] === 0 && o.next >= 0 && turnDiff(this.geom.endAng[id], this.geom.startAng[o.next]) < -TURN_MIN) continue
          if (dist / o.v < need) return true
        }
      }
    }
    return false
  }

  /**
   * 前方のエッジをたどって、最初の車・赤信号の停止線までの距離を見る。
   * 実データのエッジは数十mと短いものが多く、次のエッジの先頭車しか見ないと、
   * 2つ先の列の最後尾や赤信号に目の前まで気付かず急ブレーキになる。
   * 分かれ道の先は、まだ行き先が決まっていないのでまっすぐ進む先で代表する。
   * 見つけた距離は leaderGap、相手の速度との差は leaderDv に入る（なければ NO_GAP）
   */
  private lookAhead(v: Vehicle, remain: number): void {
    this.leaderGap = NO_GAP
    this.leaderDv = 0
    this.leaderA = 0
    const range = Math.min(LOOKAHEAD_M, (v.v * v.v) / 4 + v.v * 1.5 + 15)
    let edgeId = v.next
    let lane = Math.min(v.lane, this.geom.simLanes[edgeId] - 1)
    let dist = remain
    for (let hop = 0; hop < 8 && dist < range; hop++) {
      const list = this.lanesMap.get(laneKey(edgeId, lane))
      if (list && list.length > 0) {
        this.ensureSorted(list)
        const lead = list[0]
        if (lead === v) return // 小さい輪を1周して自分に戻った
        this.leaderGap = dist + lead.s - TYPE_LENGTH[lead.type]
        this.leaderDv = v.v - lead.v
        this.leaderA = lead.a
        return
      }
      const length = this.geom.length[edgeId]
      if (this.mode === 'ground') {
        const signal = this.geom.signal[edgeId]
        if (signal >= 0 || this.geom.stopSign[edgeId]) {
          const edge = this.net.allEdgeById(edgeId)!
          const line = dist + length - this.stopLine[edgeId]
          const passed = (v.odo ?? 0) + line <= (v.odo ?? 0) + remain + SIGNAL_PASS_GRACE_M
          if (line > 0 && (signal < 0 || (!passed && this.signalColor(edge) !== 0))) {
            this.leaderGap = line + DRIVER.minGap[v.driver ?? 0]
            this.leaderDv = v.v
            return
          }
        }
      }
      dist += length
      if (dist >= range) return
      const edge = this.net.allEdgeById(edgeId)
      if (!edge) return
      const next = edge.next
      let best = -1
      let bestCos = 0.5
      for (let i = 0; i < next.length; i++) {
        const cos = next.length === 1 ? 1 : Math.cos(this.geom.startAng[next[i]] - this.geom.endAng[edgeId])
        if (cos > bestCos) {
          bestCos = cos
          best = next[i]
        }
      }
      if (best < 0 || !this.net.allEdgeById(best)) return
      edgeId = best
      lane = Math.min(lane, this.geom.simLanes[edgeId] - 1)
    }
  }

  /**
   * 先の制限速度・右左折・カーブに間に合うよう、手前から落とす減速度（m/s²。マイナス。要らなければ Infinity）。
   * 境目に着いてから落とすと急ブレーキになるので、必要な減速度が快適な範囲に達した所から始める
   */
  private approachDecel(v: Vehicle, e: Edge): number {
    if (v.next < 0) return Infinity
    const remain = e.length - v.s
    const brake = DRIVER.decel[v.driver ?? 0]
    if (remain > (v.v * v.v) / (2 * 0.6 * brake) + 5) return Infinity
    let target = Math.min(this.geom.limitMs[v.next] * v.desire, this.geom.curveMs[v.next])
    if (this.mode === 'ground') {
      const diff = Math.abs(turnDiff(this.geom.endAng[e.id], this.geom.startAng[v.next]))
      if (diff > TURN_MIN) target = Math.min(target, turnSpeed(diff))
    }
    if (v.v <= target + 0.3) return Infinity
    const need = (v.v * v.v - target * target) / (2 * Math.max(remain, 1.5))
    return need < 0.6 * brake ? Infinity : -Math.min(need, 3.5)
  }

  /** 合流で譲るために必要な減速度（m/s²。マイナス。譲る相手がいなければ Infinity）。前の車までの距離と速度差は leaderGap / leaderDv に入る */
  private mergeDecel = Infinity

  /** 前の車までの距離と速度差（結果は leaderGap / leaderDv に入る） */
  private leader(v: Vehicle, list: Vehicle[], idx: number, e: Edge): void {
    let gap = NO_GAP
    let dv = 0
    let leadA = 0
    this.leaderA = 0
    this.mergeDecel = Infinity
    // 一般道: 赤信号・黄信号（止まれるとき）・一時停止は、停止線に止まっている車があるとみなす
    v.held = false
    v.heldExit = false
    const minGap = DRIVER.minGap[v.driver ?? 0]
    // 遠方の一括更新では、描画に出ない譲り合い・先読みを省く
    const detailed = !(this.farSaver && (v.lod ?? 1) >= MOB_LOD_FAR_TICKS)
    const ahead = list[idx + 1]
    if (this.mode !== 'motorway') {
      const signal = this.geom.signal[v.edge]
      const stopSign = this.geom.stopSign[v.edge] === 1
      const remain = this.geom.length[v.edge] - v.s
      // 停止線（交差点の手前。横断歩道の手前に引いた線。junctions.ts で決める）
      const toLine = remain - this.stopLine[v.edge]
      let hold = false
      // 黄で止まれない距離まで来ている車は交差点へ入ることが確定しているので、
      // 出口チェックでも急に止めない
      let committed = false
      if (toLine > -1 && toLine < 80) {
        if (signal >= 0) {
          const st = this.signalColor(e)
          committed = st === 1 && toLine <= (v.v * v.v) / (2 * YELLOW_GO_DECEL)
          hold = !this.signalInGrace(v, toLine) && (st === 2 || (st === 1 && !committed))
          // 抜けると決めたら、停止線を越える前に赤へ変わっても止まらない（交差点の直前での急ブレーキを防ぐ）
          if (committed && toLine > 0) v.signalGraceUntil = Math.max(v.signalGraceUntil ?? 0, (v.odo ?? 0) + toLine + 0.5)
        } else if (stopSign && !v.stopped) {
          hold = true
          if (toLine < 3 && v.v < 0.4) v.stopped = true
        }
      }
      // 出口収容チェック: 信号・一時停止で止まる車はそちらが優先。
      // 青・信号なし・一時停止済みでも、出口に収まる空きがなければ停止線で待つ
      if (!hold && !committed && this.exitHold(v, e, toLine, ahead)) {
        hold = true
        v.heldExit = true
      }
      if (hold) {
        v.held = true
        // 下限を付けない: toLine に下限を付けると停止線を越えた分だけ gap が
        // 固定され、IDM が微速クリープの平衡になって線を越え続けてしまう
        gap = toLine + minGap
        dv = v.v
      } else if (detailed && !ahead && this.mode === 'ground' && v.next >= 0 && v.next !== e.reverseId) {
        // 譲り合い: 一時停止を済ませた車は交差する道路と対向に、右折車は対向の直進・左折に譲る
        const stopWait = stopSign && signal < 0 && v.stopped && toLine > -1.5 && toLine < 3
        const turnRight =
          remain < Math.max(30, v.v * 4) && turnDiff(this.geom.endAng[v.edge], this.geom.startAng[v.next]) < -TURN_MIN
        const room = remain - TURN_WAIT_M
        // もう止まれない所まで来ていたら、そのまま曲がりきる（動き出した車も途中でやめない）
        const past = turnRight && v.v > 0.8 && room < (v.v * v.v) / (2 * YELLOW_GO_DECEL)
        if ((stopWait || (turnRight && !past)) && this.mustYield(v, e, !stopWait)) {
          v.held = true
          v.yieldT = (v.yieldT ?? 0) + 0.1 * (v.lod ?? 1)
          // 右折は停止線を越えて交差点の中ほどまで進んで待つ（青が終われば対向が止まるので必ず抜けられる）
          gap = (stopWait ? toLine : room) + minGap
          dv = v.v
        }
      }
    }
    if (ahead) {
      const g = ahead.s - TYPE_LENGTH[ahead.type] - v.s
      if (g < gap) {
        gap = g
        dv = v.v - ahead.v
        this.leaderA = ahead.a
      }
      this.leaderGap = gap
      this.leaderDv = dv
      return
    }
    if (v.held) {
      this.leaderGap = gap
      this.leaderDv = dv
      return
    }
    const remain = this.geom.length[v.edge] - v.s
    if (v.next >= 0) {
      const nl = Math.min(v.lane, this.geom.simLanes[v.next] - 1)
      if (detailed) {
        this.lookAhead(v, remain)
        gap = this.leaderGap
        dv = this.leaderDv
        leadA = this.leaderA
      } else {
        const nlist = this.lanesMap.get(laneKey(v.next, nl))
        this.ensureSorted(nlist)
        if (nlist && nlist.length > 0) {
          const lead = nlist[0]
          gap = remain + lead.s - TYPE_LENGTH[lead.type]
          dv = v.v - lead.v
        }
      }
      // 合流：合流点に自分より近い、別の道（別の車線）から来る車に譲る
      // （遠方の一括更新では考えない。buildApproach 側でも遠方は集めていない）
      const alist = detailed && this.geom.merge[v.next] ? this.approach.get(laneKey(v.next, nl)) : undefined
      if (alist) {
        const i = alist.indexOf(v)
        if (i > 0) {
          const p = alist[i - 1]
          if (p.edge !== v.edge || p.lane !== v.lane) {
            const g = remain - (this.geom.length[p.edge] - p.s) - TYPE_LENGTH[p.type]
            // 相手はまだ別の車線にいるので、並んでいても（g が負でも）急ブレーキは踏まない。
            // 合流点に着くまでに相手の後ろへ収まる車間ができればよいので、
            // 「残りの時間で足りない車間を作る」のに要る一定の減速度だけをかける
            const d = v.driver ?? 0
            const want = minGap + v.v * DRIVER.headway[d] * 0.6
            const closing = Math.max(0, v.v - p.v)
            const lack = want - g
            if (lack > 0) {
              const t = Math.max(remain / Math.max(v.v, 1.5), 0.8)
              this.mergeDecel = -Math.min(remain < 12 || closing > 4 ? 6 : 3.5, (2 * lack) / (t * t) + closing / t)
            }
            // 相手がもう前にいるなら、合流点を待たずに速度差も詰める。遅い車がランプから入ってくるとき、
            // 位置だけ見て「間は空いている」と判断すると、合流してから追突する勢いになる
            if (g > 1 && closing > 0.5) {
              const follow = soften(idm(d, v.v, Math.max(v.v, 1), g, closing), d, v.v, closing, g, p.a)
              if (follow < this.mergeDecel) this.mergeDecel = follow
            }
          }
        }
      }
    }
    this.leaderGap = gap
    this.leaderDv = dv
    this.leaderA = leadA
  }

  /**
   * 進路のために寄っておく車線（-1 = どこでもよい）。
   * - 一般道: 右折するなら一番右、左折するなら一番左へ、交差点の手前250mから
   * - 首都高・一般道とも、先で車線が減るなら残る車線へ
   * 以前は曲がる向きと車線が無関係で、左車線から右折したり、車線がなくなる所で
   * 隣の車に重なって移ったりしていた
   */
  private courseLane(v: Vehicle, e: Edge): number {
    if (v.next < 0 || this.geom.length[e.id] - v.s > 250) return -1
    const lanes = this.geom.simLanes[v.next]
    if (this.mode === 'motorway') return v.lane >= lanes ? lanes - 1 : -1
    const diff = turnDiff(this.geom.endAng[e.id], this.geom.startAng[v.next])
    if (diff > TURN_MIN) return 0
    if (diff < -TURN_MIN) return e.simLanes - 1
    return v.lane >= lanes ? lanes - 1 : -1
  }

  /** 隣の車線での前後の車（結果は nbAhead / nbBehind に入る） */
  private neighbors(list: Vehicle[] | undefined, s: number): void {
    this.ensureSorted(list as LaneList | undefined)
    if (!list || list.length === 0) {
      this.nbAhead = undefined
      this.nbBehind = undefined
      return
    }
    let lo = 0, hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].s < s) lo = mid + 1
      else hi = mid
    }
    this.nbAhead = list[lo]
    this.nbBehind = list[lo - 1]
  }

  /**
   * 隣の車線へ移れるか（前後の車との間隔と、後ろの車に急ブレーキを踏ませないか）。
   * 移れる場合は移った先の前車までの距離、移れない場合は -1。前後の車は nbAhead / nbBehind に残る
   */
  private laneChangeGap(v: Vehicle, e: Edge, nl: number): number {
    this.neighbors(this.lanesMap.get(laneKey(e.id, nl)), v.s)
    const ahead = this.nbAhead
    const behind = this.nbBehind
    const gapAhead = ahead ? ahead.s - TYPE_LENGTH[ahead.type] - v.s : NO_GAP
    const gapBehind = behind ? v.s - TYPE_LENGTH[v.type] - behind.s : NO_GAP
    // 前は近づいている分、後ろは相手が速い分だけ余計に空いていること（せっかちな人ほど詰めて入る）
    const tight = DRIVER.headway[v.driver ?? 0] / 1.2
    if (gapAhead < 4 + v.v * 0.4 * tight + Math.max(0, v.v - (ahead?.v ?? v.v)) * 1.2) return -1
    if (gapBehind < 3.5 + (behind ? behind.v * 0.55 * tight + Math.max(0, behind.v - v.v) * 1.5 : 0)) return -1
    if (behind && idm(behind.driver ?? 0, behind.v, behind.v + 5, gapBehind, behind.v - v.v) < -3) return -1
    return gapAhead
  }

  private spawn(v: Vehicle): boolean {
    let id = this.entries[Math.floor(this.rng() * this.entries.length)]
    let s0 = 0
    if (this.mode !== 'motorway') {
      const r = this.rng() * this.poolTotal
      id = this.pool[weightedPickIndex(this.poolWeights, r)]
      s0 = this.rng() * this.geom.length[id] * 0.5
    }
    const e = this.net.allEdgeById(id)!
    const lane = this.mode === 'bicycle' ? 0 : Math.floor(this.rng() * e.simLanes)
    const list = this.lanesMap.get(laneKey(e.id, lane))
    if (list) {
      for (const o of list) {
        if (Math.abs(o.s - s0) < 14 + TYPE_LENGTH[o.type]) return false
      }
    }
    v.edge = e.id
    v.lane = lane
    v.lanePos = lane
    v.s = s0
    v.stopped = false
    v.held = false
    v.heldExit = false
    v.stuck = 0
    v.stuckOdo = 0
    v.odo = 0
    v.tripEndOdo = this.sampleTripEndOdo()
    v.signalGraceUntil = undefined
    v.pendingLane = -1
    v.indicator = 0
    v.stoppedT = 0
    v.avoiding = false
    v.coarseT = 0
    v.coarseGap = undefined
    v.lod = undefined
    v.v = this.mode === 'bicycle' ? (v.cruise ?? 5) * 0.8 : this.mode === 'ground' ? 0 : (e.limit / 3.6) * 0.7
    v.next = this.chooseNext(e, v)
    v.active = true
    v.a = 0
    v.cooldown = 2
    this.insertLane(v)
    return true
  }

  step(dt: number): void {
    // エッジは全域IDで引く（部分構築では allEdges の添字とIDが一致しない。
    // 全域構築では allEdgeById の直接引きで従来と同速。v.edge は常駐分のみ、
    // v.next は chooseNext が常駐外を -1 にするため、引けない場合は境界で止める）
    const net = this.net
    // 遠方間引き: 基準点（プレイヤー）から遠い車ほど計算を間引く。
    // 近距離（描画範囲＋余裕）は毎tick、中距離は加速度だけ2Hz（位置は毎tick）、
    // 遠方（どのプレイヤーの描画範囲にも入っていない）は加速度も位置も1秒ごとに
    // まとめて進める簡略更新にする（farSaver を切ると遠方も従来どおり1Hz＋位置毎tick）
    const focus = this.focus
    const nearM = this.mode === 'motorway' ? MOB_LOD_NEAR_M : MOB_LOD_NEAR_GROUND_M
    const farTicks = this.farSaver ? MOB_LOD_FAR_TICKS : 10
    // 基準点が新しい場所に現れた（ジャンプ・離れた場所への参加・300mの移動）ら区分を全車再判定する。
    // 遠方だった車が描画範囲に入ったのに固まって見えるのを防ぐ
    let forceTier = false
    if (focus && this.focusSnapshot) forceTier = this.focusJumped(focus, this.focusSnapshot)
    else if (focus) forceTier = true
    if (forceTier && focus) this.focusSnapshot = focus.map((f) => ({ x: f.x, z: f.z }))
    if (!focus) this.focusSnapshot = null
    if (this.farSaver !== this.lastFarSaver) {
      this.lastFarSaver = this.farSaver
      forceTier = true
    }
    // 密度と実体の出し入れ＋密度の進行は1秒ごと（基準点が跳んだときは即時。
    // 跳んだ先で車列が途切れて見えないよう、実体化をこの tick の前に済ませる）
    this.densityAccum += dt
    if (this.density && this.densityActive) {
      // 密度はセルを10分割して毎tick進める（各セル1秒に1回。全セル一括のスパイク回避）
      this.density.step(1, this.time, this.tick % 10, 10)
      this.densityStats.densityStepMs = this.density.lastStepMs
    }
    if (forceTier) this.densityForce = true
    if (this.density && (this.densityForce || this.densityAccum >= 1)) {
      this.reconcileDensity(Math.min(this.densityAccum, 2))
      this.densityAccum = 0
      this.densityForce = false
    }
    this.dueList.clear()
    this.moveList.clear()
    const geom = this.geom
    const gcx = geom.cx, gcz = geom.cz, grad = geom.radius
    const tick = this.tick
    // この tick に訪れる車だけを処理する。近・中距離は毎tick、遠方（farSaver 有効時）は
    // 計算する tick（1秒ごと）にだけ訪れるので、5万台でも全車走査にならない。
    // 区分の再判定は近・中距離は5tickに1回（車ごとにずらす）、遠方は訪れたときに毎回行う。
    // 遠方から中・近距離へ戻る判定が最大1秒遅れるが、近距離の余裕は描画範囲より
    // 300m広く、基準点の跳びでは全車再判定するので固まって見えることはない
    const visit = (i: number): void => {
      const v = this.vehicles[i]
      if (!v.active) {
        this.due[i] = 0
        return
      }
      const elapsed = Math.max(1, tick - this.lastVisitTick[i])
      this.lastVisitTick[i] = tick
      let k = v.lod ?? 1
      if (!focus) k = 1
      else if (forceTier || v.lod === undefined || k >= farTicks || (tick + i) % 5 === 0) {
        const ei = v.edge
        const nearR = nearM + grad[ei]
        const midR = MOB_LOD_MID_M + grad[ei]
        const ecx = gcx[ei], ecz = gcz[ei]
        const d2 = this.nearestFocusD2(ecx, ecz, midR)
        k = d2 <= nearR * nearR ? 1 : d2 <= midR * midR ? MOB_LOD_MID_TICKS : farTicks
      }
      if (v.lod !== k) {
        this.lodDec(v)
        v.lod = k
        if (k === 1) this.lodCounts.near++
        else if (k === MOB_LOD_MID_TICKS) this.lodCounts.mid++
        else this.lodCounts.far++
      }
      const far = this.farSaver && k >= farTicks
      // 中距離も farSaver 有効時は加速度を計算する tick（2Hz）にだけ訪れ、位置は
      // 0.5秒分をまとめて進める。中距離はどのプレイヤーの配信範囲（首都高1500m・
      // 一般道800m）にも入っていないため、毎tick位置を進めても見えるものは変わらない
      const mid = this.farSaver && k === MOB_LOD_MID_TICKS
      // 遠方・中距離は訪れた tick が計算 tick。溜まっていた移動は coarseT に入れて
      // まとめて進める。車ごとに位相をずらして、同じtickに計算が集中しないようにする。
      // 遠方から中・近距離へ戻った車は、溜まっていた移動をこの tick で進めるため必ず計算する
      if (far || mid) v.coarseT = dt * (elapsed - 1)
      else if (elapsed > 1 && (v.coarseT ?? 0) === 0) v.coarseT = dt * (elapsed - 1)
      const due = far || mid || (tick + i) % k === 0 || (k < farTicks && (v.coarseT ?? 0) > 0)
      this.due[i] = due ? 1 : 0
      if (due) this.dueList.push(i)
      this.moveList.push(i)
      // 次の訪問を予約する。遠方は位相（(tick+i) % 10 === 0）に合わせて1秒ごと、
      // 中距離は位相に合わせて0.5秒ごと、それ以外は次の tick
      if (far || mid) {
        const delta = (k - ((tick + i) % k)) % k
        this.schedule(i, tick + (delta === 0 ? k : delta))
      } else this.schedule(i, tick + 1)
    }
    if (forceTier || this.visitAll) {
      this.visitAll = false
      for (const b of this.buckets) b.clear()
      for (let i = 0; i < this.vehicles.length; i++) {
        if (this.vehicles[i].active) visit(i)
        else this.due[i] = 0
      }
    } else {
      const bucket = this.buckets[tick % 16]
      for (let bi = 0; bi < bucket.count; bi++) {
        const i = bucket.items[bi]
        if (this.scheduledTick[i] !== tick) continue
        visit(i)
      }
      bucket.clear()
    }
    this.syncGhosts()
    // 出口から出た車を入口から出し直す（1回の更新で多すぎないように）
    let spawned = 0
    let attempts = 0
    const retry: number[] = []
    while (this.inactiveList.length > 0 && spawned <= 15 && attempts < 64) {
      const i = this.inactiveList.pop() as number
      const v = this.vehicles[i]
      if (!v || v.active) continue
      attempts++
      if (this.spawn(v)) {
        spawned++
        this.lastVisitTick[i] = tick
        this.schedule(i, tick + 1)
        if (!this.due[i]) {
          this.due[i] = 1
          this.dueList.push(i)
        }
        this.moveList.push(i)
      } else retry.push(i)
    }
    for (const i of retry) this.inactiveList.push(i)
    this.buildApproach()

    // 1) 加速度を計算（この tick に計算する車だけ。間引き中の車は前回の加速度のまま進む）
    for (let di = 0; di < this.dueList.count; di++) {
        const vi = this.dueList.items[di]
        const v = this.vehicles[vi]
        if (!v.active || v.ghost) continue
        const list = v.laneList as LaneList | undefined
        if (!list) continue
        this.ensureSorted(list)
        const i = v.laneIndex ?? -1
        if (i < 0 || list[i] !== v) continue
        const e = net.allEdgeById(v.edge)!
        // Edge は詰め替え後は読むたびに配列を引くので、よく使う値は先に写す
        const length = geom.length[v.edge]
        const lanes = geom.simLanes[v.edge]
        this.leader(v, list, i, e)
        // 車線変更で自分のリストが付け替わる前に、前車を覚えておく
        const aheadVeh0 = list[i + 1]
        const gap = this.leaderGap
        const dv = this.leaderDv
        v.cooldown -= dt * (v.lod ?? 1)
        // 遠方から戻って溜まった移動を進める車も、前車・停止線を越えないよう上限を記録する
        if ((v.coarseT ?? 0) > 0) {
          v.coarseGap = gap
          v.coarseLeaderV = Math.max(0, v.v - dv)
        }
        const drv = v.driver ?? 0
        let a = idm(drv, v.v, this.desiredSpeed(v, e), gap, dv)
        if (!this.farSaver || (v.lod ?? 1) < MOB_LOD_FAR_TICKS) {
          // 停止線・右折待ちの位置は「あと何mで止まるか」が正確に分かるので、停止時の車間は除いて見る
          a = soften(a, drv, v.v, dv, v.held ? gap - DRIVER.minGap[drv] * 0.6 : gap, this.leaderA)
          if (this.mergeDecel < a) a = this.mergeDecel
        }
        if (this.mode === 'bicycle') {
          // 自転車は車線変更もウィンカーもハザードもしない（常に左端）。
          // 前の自転車・赤信号・一時停止・プレイヤーの車には IDM で止まる。
          // 加速はママチャリ 0.7m/s²・スポーツ 1.1m/s² までに抑える（車の 1.5 より緩やか）
          const accelCap = TYPE_BICYCLE_ACCEL[v.type]
          if (a > accelCap) a = accelCap
          v.indicator = 0
          v.pendingLane = -1
          v.a = a
          if (this.farSaver && (v.lod ?? 1) >= MOB_LOD_FAR_TICKS) {
            v.coarseGap = gap
            v.coarseLeaderV = Math.max(0, v.v - dv)
          }
          continue
        }
        if (this.farSaver && (v.lod ?? 1) >= MOB_LOD_FAR_TICKS) {
          // 遠方の一括更新: 前車・信号・一時停止への IDM だけ計算し、車線変更・
          // ウィンカー・駐車回避・ハザードは考えない（誰の描画範囲にも入っていないため。
          // 車線はそのままなので交通量・渋滞の統計は保たれる）。進む量の上限は位置側で使う
          v.indicator = 0
          v.pendingLane = -1
          v.avoiding = false
          v.a = a
          v.coarseGap = gap
          v.coarseLeaderV = Math.max(0, v.v - dv)
          continue
        }

        // 先の制限速度・右左折・カーブに向けて手前から緩める
        const ease = this.approachDecel(v, e)
        if (ease < a) a = ease

        // 2) ウィンカーと車線変更。車線変更は決めてから3秒間ウィンカーを出してから移る
        //    （アクション3秒前から完了まで。移る直前に安全を再確認し、危なければ待つ）
        const stepT = dt * (v.lod ?? 1)
        let indicator = 0
        if (v.pendingLane !== undefined && v.pendingLane >= 0 && v.pendingLane !== v.lane) {
          indicator = v.pendingLane > v.lane ? 2 : 1
          v.pendingT = (v.pendingT ?? 0) - stepT
          if (length - v.s < 25) {
            // 交差点の直前では車線変更をやめる
            v.pendingLane = -1
            indicator = 0
          } else if (v.pendingT <= 0) {
            const gapAhead = this.laneChangeGap(v, e, v.pendingLane)
            const ahead = this.nbAhead
            // 左へ戻る場合は、左の前方に駐車中のプレイヤーがいないことも確認する
            const parkedAhead =
              v.pendingLane < v.lane &&
              ahead?.ghost &&
              ahead.parked &&
              ahead.s - TYPE_LENGTH[ahead.type] - v.s < 60
            if (gapAhead >= 0 && !parkedAhead && (v.pendingLane > v.lane || gapAhead > 12)) {
              this.removeLane(v)
              v.lane = v.pendingLane
              this.insertLane(v)
              v.pendingLane = -1
              v.cooldown = 3 + this.rng() * 2
              a = Math.min(ease, idm(drv, v.v, this.desiredSpeed(v, e), gapAhead, ahead ? v.v - ahead.v : 0))
            } else if (v.pendingT < -6) {
              // 6秒待っても入れなければ諦める（その間は従来どおり止まる／走る）
              v.pendingLane = -1
              v.cooldown = 2
              indicator = 0
            }
          }
        } else {
          v.pendingLane = -1
        }
        const laneChangePending = v.pendingLane !== undefined && v.pendingLane >= 0

        // 2a) 駐車中のプレイヤーを右から避ける（2車線以上の道の一番左の車線に駐車している場合だけ。
        //     1車線の道や左端以外の車線で止まっている場合は避けず、従来どおり後ろで止まる→クラクション）
        const aheadVeh = aheadVeh0
        // 駐車中のプレイヤーが交差点の先（次のエッジ）の一番左にいる場合も対象にする
        let parkedGap = aheadVeh?.ghost && aheadVeh.parked ? aheadVeh.s - TYPE_LENGTH[aheadVeh.type] - v.s : -1
        let parkedS = aheadVeh?.ghost && aheadVeh.parked ? aheadVeh.s : -1
        if (parkedGap < 0 && !aheadVeh && v.next >= 0) {
          if (geom.simLanes[v.next] >= 2) {
            const firstList = this.lanesMap.get(laneKey(v.next, 0))
            this.ensureSorted(firstList)
            const first = firstList?.[0]
            if (first?.ghost && first.parked) {
              parkedGap = length - v.s + first.s - TYPE_LENGTH[first.type]
              parkedS = length + first.s
            }
          }
        }
        if (
          v.lane === 0 &&
          lanes >= 2 &&
          parkedGap >= 0 &&
          parkedGap < Math.max(95, v.v * 6) &&
          length - v.s > 30 &&
          !laneChangePending
        ) {
          // 右車線が駐車車両の先まで詰まっている場合は、入っても進めないので避けにいかない
          const rightList = this.lanesMap.get(laneKey(e.id, 1)) ?? []
          const rightBlocked = rightList.some((o) => o.s > v.s - 5 && o.s < parkedS + 15 && o.v < 2)
          const gapAhead = rightBlocked ? -1 : this.laneChangeGap(v, e, 1)
          if (gapAhead >= 0) {
            // 右ウィンカーを3秒出してから移る（pending の処理で実行される）
            v.pendingLane = 1
            v.pendingT = 3
            v.avoiding = true
            indicator = 2
          } else if (v.cooldown > 0.4) {
            // 右車線が詰まっていて避けられない間は、短い間隔で入り直せるか試し続ける
            // （無理に突っ込まず、その間は従来どおり後ろで止まる）
            v.cooldown = 0.4
          }
        } else if (v.avoiding && v.lane > 0 && v.cooldown <= 0 && length - v.s > 40 && !laneChangePending) {
          // 2b) 駐車車両を通過したら左車線へ戻る（左が十分空いていて、駐車中のプレイヤーが
          //     まだ左の前方にいない場合だけ）
          const gapAhead = this.laneChangeGap(v, e, v.lane - 1)
          const leftAhead = this.nbAhead
          const parkedAhead =
            leftAhead?.ghost && leftAhead.parked && leftAhead.s - TYPE_LENGTH[leftAhead.type] - v.s < 60
          if (gapAhead > 25 && !parkedAhead) {
            // 左ウィンカーを3秒出してから戻る
            v.pendingLane = v.lane - 1
            v.pendingT = 3
            indicator = 1
          }
        }
        if (v.lane === 0 && !(v.pendingLane !== undefined && v.pendingLane > 0)) v.avoiding = false

        // 2c) 車線変更（MOBIL: 自分の得と、後ろに付かれる車の迷惑を比べる）
        if (v.cooldown <= 0 && lanes > 1 && length - v.s > 60 && !laneChangePending) {
          v.cooldown = 0.6 + this.rng() * 0.6
          const v0 = this.desiredSpeed(v, e)
          const course = this.courseLane(v, e)
          const polite = DRIVER.politeness[drv]
          // 進路のために寄る必要があるときは、少しの損・迷惑では諦めない
          const threshold = course >= 0 && course !== v.lane ? 0.05 : DRIVER.changeGain[drv]
          let best = threshold
          let bestLane = -1
          const myLen = TYPE_LENGTH[v.type]
          for (let nl = v.lane - 1; nl <= v.lane + 1; nl += 2) {
            if (nl < 0 || nl >= lanes) continue
            const gapAhead = this.laneChangeGap(v, e, nl)
            if (gapAhead < 0) continue
            const ahead = this.nbAhead
            const behind = this.nbBehind
            const newAcc = idm(drv, v.v, v0, gapAhead, ahead ? v.v - ahead.v : 0)
            // 左車線（番号が小さい）に戻りたがる。左からの追い越しは割に合わないように
            let gain = newAcc - a + (nl < v.lane ? 0.25 : -0.25)
            if (nl < v.lane && ahead && ahead.v < v0 - 2 && gapAhead < v.v * 3) gain -= 0.4
            if (behind) {
              // 後ろの車が、割り込まれなかった場合より余計に減速する分
              const bd = behind.driver ?? 0
              const bv0 = Math.max(behind.v, v0)
              const before = ahead
                ? idm(bd, behind.v, bv0, ahead.s - TYPE_LENGTH[ahead.type] - behind.s, behind.v - ahead.v)
                : idm(bd, behind.v, bv0, NO_GAP, 0)
              const after = idm(bd, behind.v, bv0, v.s - myLen - behind.s, behind.v - v.v)
              gain -= polite * Math.max(0, before - after)
            }
            if (course >= 0) gain += Math.abs(nl - course) < Math.abs(v.lane - course) ? 1.6 : -2.5
            if (gain > best) {
              best = gain
              bestLane = nl
            }
          }
          if (bestLane >= 0) {
            // ウィンカーを3秒出してから移る
            v.pendingLane = bestLane
            v.pendingT = 3
            if (bestLane > v.lane && parkedGap >= 0) v.avoiding = true
            indicator = bestLane > v.lane ? 2 : 1
          }
        }
        // 右左折のウィンカー（曲がる3秒前から、曲がり終わるまで）
        if (v.turnHoldT !== undefined && v.turnHoldT > 0) {
          v.turnHoldT -= stepT
          if (!indicator) indicator = v.turnHoldDir ?? 0
        }
        if (!indicator && v.next >= 0) {
          const remain = length - v.s
          if (remain < Math.max(25, v.v * 3.5)) {
            const diff = turnDiff(this.geom.endAng[e.id], this.geom.startAng[v.next])
            if (diff > TURN_MIN) indicator = 1
            else if (diff < -TURN_MIN) indicator = 2
          }
        }
        // 車線変更中（見た目の車線位置が移っている間）も出し続ける
        if (!indicator && Math.abs(v.lane - v.lanePos) > 0.05) indicator = v.lane > v.lanePos ? 2 : 1
        // ハザード: 信号待ちでも前車の列でもないのに止まったままの車（動けない・駐車状態）。
        // 信号待ちと渋滞の列では出さない
        if (v.v < 0.3 && !v.held && gap > 15) v.stoppedT = (v.stoppedT ?? 0) + stepT
        else v.stoppedT = 0
        if ((v.stoppedT ?? 0) > 5) indicator = 3
        v.indicator = indicator
        // ペダルの踏み替えの速さ。加速は約0.4秒、軽い減速は約0.2秒かけて変える
        // （前車の細かい速度の揺れでブレーキランプがちらつかない）。強い減速はすぐに効かせる
        const last = v.a
        if (a > last) a = Math.min(a, Math.max(last, -1) + 4 * stepT)
        else if (a > -3.5) a = Math.max(a, last - 10 * stepT)
        v.a = a
    }

    // 3) 位置を進める。近・中距離は毎tick（中距離の間引き中は前回の加速度で進む）。
    //    遠方は計算する tick まで位置も止めておき、溜まった分を分割してまとめて進める。
    //    遠方から近づいて戻った車も、溜まった分をこの tick で進めてから通常処理に戻る
    for (let mi = 0; mi < this.moveList.count; mi++) {
      const i = this.moveList.items[mi]
      const v = this.vehicles[i]
      if (!v.active) continue
      const advanceT = dt + (v.coarseT ?? 0)
      v.coarseT = 0
      const bulk = advanceT > dt + 1e-9
      const a = Math.max(-MAX_DECEL, v.a)
      v.braking = a < -1.2
      // 一括で進める量の上限: 計算時点の前車・停止線までの距離＋前車がその間に進む分。
      // これで一括更新でも前車に重なったり停止線を越えたりしない
      let travelCap = Infinity
      const coarseGap0 = bulk ? v.coarseGap : undefined
      if (coarseGap0 !== undefined && coarseGap0 < NO_GAP / 2) {
        travelCap = Math.max(
          0,
          coarseGap0 - (v.held ? DRIVER.minGap[v.driver ?? 0] : 6) + (v.coarseLeaderV ?? 0) * advanceT * 0.7,
        )
      }
      v.coarseGap = undefined
      // 一括更新の分割ごとに前車との距離で加速度を計算し直すための希望速度
      const bulkV0 = bulk ? this.desiredSpeed(v, net.allEdgeById(v.edge)!) : 0
      let aCur = a
      const substeps = bulk ? MOB_FAR_SUBSTEPS : 1
      const h = advanceT / substeps
      let traveled = 0
      for (let sub = 0; sub < substeps && v.active; sub++) {
        if (bulk && coarseGap0 !== undefined && coarseGap0 < NO_GAP / 2 && !v.held) {
          // 前車が途中で止まっても追いつきすぎないよう、残りの車間で IDM を計算し直す
          const gapNow = coarseGap0 - traveled + (v.coarseLeaderV ?? 0) * sub * h
          aCur = idm(v.driver ?? 0, v.v, bulkV0, Math.max(gapNow, 0.1), v.v - (v.coarseLeaderV ?? 0))
          if (this.mode === 'bicycle') {
            const cap = TYPE_BICYCLE_ACCEL[v.type]
            if (aCur > cap) aCur = cap
          }
          aCur = Math.max(-MAX_DECEL, aCur)
        }
        v.v = Math.max(0, v.v + aCur * h)
        // 自転車は押されても時速30kmを超えない
        if (this.mode === 'bicycle' && v.v > 30 / 3.6) v.v = 30 / 3.6
        if ((!this.due[i] || bulk) && aCur > 0 && !this.slow.size) {
          // 間引き・一括更新中は希望速度を超えて加速し続けないようにする
          // （desiredSpeed の呼び出しを避けるため中身を直接書く。自転車は巡航速度が上限）
          const v0 =
            this.mode === 'bicycle'
              ? (v.cruise ?? 5)
              : Math.min(geom.limitMs[v.edge] * v.desire, geom.curveMs[v.edge], TYPE_IS_MOPED[v.type] ? 60 / 3.6 : Infinity)
          if (v.v > v0) v.v = Math.max(v0, v.v - IDM_B * h)
        }
        if (this.mode !== 'motorway' && (!this.due[i] || bulk)) {
          // 間引き・一括更新中でも赤信号・一時停止の停止線は越えない。
          // 一括更新では分割した先の時刻の色を見るので、途中で青になれば進み出せる。
          // 停止線から遠い大半の車は型付き配列だけで判定し、Edge オブジェクトは引かない
          const toLine = geom.length[v.edge] - v.s - this.stopLine[v.edge]
          if (toLine > -0.5 && toLine < v.v * h + 0.5) {
            const e = net.allEdgeById(v.edge)!
            let hold = false
            let exitBlocked = false
            // 黄で止まれない距離まで来ている車は出口チェックでも急に止めない
            let committed = false
            if (e.signal >= 0) {
              const st = this.signalColor(e, this.time + sub * h)
              committed = st === 1 && toLine <= (v.v * v.v) / (2 * YELLOW_GO_DECEL)
              hold = !this.signalInGrace(v, toLine) && (st === 2 || (st === 1 && !committed))
            } else if (e.stopSign && !v.stopped) hold = true
            if (!hold && !committed) {
              // 一括更新でも停止線を越える前に出口の空きを見る
              // （leader の判定時点では空いていても、まとめて進める間に詰まる場合がある。
              // 青になっても出口が詰まっていれば、ここで待たせ続ける）
              const list = v.laneList as LaneList | undefined
              const idx = v.laneIndex ?? -1
              const ahead = list && list[idx] === v ? list[idx + 1] : undefined
              exitBlocked = this.exitHold(v, e, toLine, ahead)
              hold = exitBlocked
            }
            if (hold) {
              const move = Math.max(0, Math.min(toLine, travelCap - traveled))
              v.s += move
              v.odo = (v.odo ?? 0) + move
              traveled += move
              v.v = 0
              v.held = true
              v.heldExit = exitBlocked
              // 一括更新の残りの分割で青に変われば、その場で動き出せるよう待つ
              if (bulk && sub + 1 < substeps) continue
              break
            }
            if (bulk && v.held && toLine < 1 && v.v < 0.1) {
              // 停止線で待っている間に青になった（または一時停止を済ませた／出口が空いた）
              v.held = false
              v.heldExit = false
              v.stopped = true
              aCur = Math.max(aCur, 0.8)
              v.v = Math.max(v.v, aCur * h)
            }
          }
        }
        let move = v.v * h
        if (traveled + move > travelCap) {
          move = Math.max(0, travelCap - traveled)
          // 前車に追いついたら前車の速度に合わせる（重ならず、列として進む）
          v.v = Math.min(v.v, v.coarseLeaderV ?? 0)
        }
        v.s += move
        v.odo = (v.odo ?? 0) + move
        traveled += move
        // 見た目の車線位置を少しずつ寄せる
        const d = v.lane - v.lanePos
        const step = 0.8 * h
        v.lanePos += Math.abs(d) < step ? d : Math.sign(d) * step

        // エッジの終わりを越えたときだけ Edge オブジェクトを引く（大半の車は越えない）
        let e = v.s > geom.length[v.edge] ? (net.allEdgeById(v.edge) ?? null) : null
        if (e && v.s > e.length) this.removeLane(v)
        while (e && v.s > e.length) {
          if (v.next < 0) {
            this.deactivate(v, i)
            break
          }
          v.s -= e.length
          // 青信号（止まれずに入った黄も）を通過したら、そこから SIGNAL_PASS_GRACE_M 以内の信号は無視する。
          // odo にはエッジ終点からの行き過ぎ分（v.s）も入っているので、その分を引いて数える。
          // 赤で通過した場合は猶予を付けない（既存の猶予はそのまま残す）
          if (e.signal >= 0 && this.signalColor(e, this.time + sub * h) !== 2) {
            v.signalGraceUntil = (v.odo ?? 0) - v.s + SIGNAL_PASS_GRACE_M
          }
          // 曲がり終わるまでウィンカーを保持する
          if (v.indicator === 1 || v.indicator === 2) {
            v.turnHoldDir = v.indicator
            v.turnHoldT = 1.2
          }
          v.pendingLane = -1
          const ne = net.allEdgeById(v.next)
          if (!ne) {
            // 常駐外へ出る境界（部分構築）。ここで消してスポーン待ちへ戻す
            this.deactivate(v, i)
            e = null
            break
          }
          e = ne
          v.edge = e.id
          v.lane = Math.min(v.lane, e.simLanes - 1)
          v.lanePos = Math.min(v.lanePos, e.simLanes - 1)
          v.next = this.chooseNext(e, v)
          v.stopped = false
          v.heldExit = false
          v.yieldT = 0
        }
        if (e && v.active && !v.laneList) this.insertLane(v)
        if (traveled >= travelCap) break
      }
      // 詰まり救済: 判定窓（STUCK_RESCUE_WINDOW_SEC）で進んだ距離が
      // STUCK_RESCUE_MIN_PROGRESS_M 未満の車を、循環待ちの輪から間引く。
      // held（信号待ち）ではリセットしない。青で進める車は距離で窓が戻る。
      // advanceT は遠方・中距離の一括更新で溜まっていた時間も含むので、
      // 間引き中でも窓の進み方は実時間どおりになる。
      // 間引いた車は、密度が動いている場合は密度へ戻し（実体の空き枠は
      // reserveList へ。reconcileDensity のスポーン待ち変換は1秒ごとなので、
      // その前にスポーン処理が実体として出し直してしまわないようここで移す）、
      // そうでなければスポーン待ちから入口へ出し直される（台数はどちらでも保存される）
      if (this.mode !== 'motorway' && v.active) {
        const progress = (v.odo ?? 0) - (v.stuckOdo ?? 0)
        if (progress < 0 || progress >= STUCK_RESCUE_MIN_PROGRESS_M) {
          v.stuck = 0
          v.stuckOdo = v.odo ?? 0
        } else {
          v.stuck = (v.stuck ?? 0) + advanceT
          if (v.stuck >= STUCK_RESCUE_WINDOW_SEC && this.time >= this.nextStuckRescueAt) {
            this.nextStuckRescueAt = this.time + STUCK_RESCUE_INTERVAL_SEC
            this.stuckRescued++
            v.stuck = 0
            v.stuckOdo = v.odo ?? 0
            this.deactivate(v, i)
            if (this.densityActive && this.density) {
              // 戻し待ちへ預ける（1台のために全セルへ配り直す走査をしない）
              const at = this.inactiveList.lastIndexOf(i)
              if (at >= 0) this.inactiveList.splice(at, 1)
              this.reserveList.push(i)
              this.density.giveBack(1)
            }
          }
        }
      }
    }
    this.sweepLanes()
    this.time += dt
    this.tick++
  }

  /**
   * 送信用のバイナリにまとめる。visible を渡すと、そのエッジ上の車だけを入れる。
   */
  encode(visible?: Uint8Array): ArrayBuffer {
    return encodeSims([this], visible)
  }
}

/** 首都高と一般道など、複数のシミュレーションの車を1つのバイナリにまとめる */
export function encodeSims(sims: TrafficSim[], visible?: Uint8Array, compact = false, net?: RoadNetwork): ArrayBuffer {
  const list: Vehicle[] = []
  for (const sim of sims)
    for (const v of sim.vehicles) if (v.active && (!visible || visible[v.edge]) && list.length < 65535) list.push(v)
  return writeSnapshot(sims, list, list.length, compact, net)
}

/**
 * encodeSims(sims, visibleEdges(net, x, z, radius, …, groundRadius)) と同じ結果を、
 * 全エッジ（80万本）を回さずに車（2万台）ごとの判定だけで作る。
 * 可視判定用にエッジ本数ぶんの配列を持つ必要もない（サーバーは格子ごとに約0.8MBを最大256個保持していた）
 */
const nearScratch: { lists: Vehicle[][]; ns: number[] } = { lists: [], ns: [] }

function writeSnapshot(sims: TrafficSim[], list: Vehicle[], n: number, compact = false, net?: RoadNetwork): ArrayBuffer {
  if (compact && net && net.allEdgeCount < 0x400000) {
    // 版3（圧縮形式・1台12バイト）: hello で compact を申し出たクライアントだけ。
    // ビット詰め（番号24bit・エッジ22bit（約419万本まで）・次のエッジは接続先一覧の
    // 何番目か4bit（15=なし。復元には道路網が要る）・位置はdm単位20bit（約104kmまで）・
    // 速度0.25m/s単位8bit（最大63.75m/s＝時速229km）・車線8bit・種類/フラグ8bit）。
    // 量子化の誤差は位置10cm・速度0.25m/sで、補間描画では見分けがつかない。
    // エッジが22bitを超える範囲（一都三県の上限見積もり付近）では従来形式に落とす
    const buf = new ArrayBuffer(SNAPSHOT_HEADER + n * SNAPSHOT_RECORD_V3)
    const u8 = new Uint8Array(buf)
    const dv = new DataView(buf)
    const u32 = new Uint32Array(buf)
    u8[0] = MSG_TRAFFIC
    u8[1] = 3
    dv.setUint16(2, n, true)
    dv.setUint32(4, sims[0]?.tick ?? 0, true)
    dv.setFloat32(8, sims[0]?.time ?? 0, true)
    let w = SNAPSHOT_HEADER >> 2
    for (let k = 0; k < n; k++) {
      const v = list[k]
      let nextIdx = 15
      if (v.next >= 0) {
        const idx = net.allEdgeById(v.edge)?.next.indexOf(v.next) ?? -1
        if (idx >= 0 && idx < 15) nextIdx = idx
      }
      const s = Math.min(0xfffff, Math.max(0, Math.round(v.s * 10)))
      const speed = Math.min(255, Math.max(0, Math.round(v.v * 4)))
      const lane = Math.min(255, Math.round(v.lanePos * 32))
      const type = (v.type & 0x1f) | ((v.indicator ?? 0) << 5) | (v.braking ? 0x80 : 0)
      u32[w] = (v.id & 0xffffff) | ((v.edge & 0xff) << 24)
      u32[w + 1] = (v.edge >> 8) | (nextIdx << 14) | ((s & 0x3fff) << 18)
      u32[w + 2] = (s >> 14) | (speed << 6) | (lane << 14) | (type << 22)
      w += 3
    }
    return buf
  }
  const buf = new ArrayBuffer(SNAPSHOT_HEADER + n * SNAPSHOT_RECORD)
  const u8 = new Uint8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  const f32 = new Float32Array(buf)
  u8[0] = MSG_TRAFFIC
  u8[1] = SNAPSHOT_VERSION
  u16[1] = n
  u32[1] = sims[0]?.tick ?? 0
  f32[2] = sims[0]?.time ?? 0
  let o = SNAPSHOT_HEADER
  for (let k = 0; k < n; k++) {
    const v = list[k]
    const w = o >> 2
    u32[w] = v.id
    u32[w + 1] = v.edge
    u32[w + 2] = v.next < 0 ? 0xffffffff : v.next
    f32[w + 3] = v.s
    u16[(o >> 1) + 8] = Math.min(65535, Math.round(v.v * 100))
    u8[o + 18] = Math.min(255, Math.round(v.lanePos * 32))
    u8[o + 19] = (v.type & 0x1f) | ((v.indicator ?? 0) << 5) | (v.braking ? 0x80 : 0)
    o += SNAPSHOT_RECORD
  }
  return buf
}

export function encodeSimsNear(
  net: RoadNetwork,
  sims: TrafficSim[],
  x: number,
  z: number,
  radius: number,
  groundRadius = 800,
): ArrayBuffer {
  return encodeSimsNearMulti(net, sims, [{ x, z }], radius, groundRadius)[0]
}

const CENTER_CELL = 500
const centerHead = new Int32Array(65536)

/** 中心を、配信半径＋CENTER_CELL が届くマスすべてに登録した格子（マスごとの連結リスト） */
function centerGrid(xs: Float64Array, zs: Float64Array, radii: Float64Array, groundRadii: Float64Array): { head: Int32Array; next: number[]; center: number[] } {
  const next: number[] = [], center: number[] = []
  centerHead.fill(-1)
  for (let c = 0; c < xs.length; c++) {
    const reach = Math.max(radii[c], groundRadii[c]) + CENTER_CELL
    // 折り返しで同じマスへ2度登録しない（256マス＝128km を超える半径は全マス）
    const span = Math.min(256, Math.ceil((2 * reach) / CENTER_CELL) + 1)
    const x0 = Math.floor((xs[c] - reach) / CENTER_CELL) | 0, z0 = Math.floor((zs[c] - reach) / CENTER_CELL) | 0
    for (let j = 0; j < span; j++)
      for (let i = 0; i < span; i++) {
        const cell = (((z0 + j) & 255) << 8) | ((x0 + i) & 255)
        next.push(centerHead[cell])
        center.push(c)
        centerHead[cell] = center.length - 1
      }
  }
  return { head: centerHead, next, center }
}

/**
 * 複数の中心（プレイヤーごとの格子中心）のスナップショットを、全車を1回だけ走査して作る。
 * 中心ごとに encodeSimsNear を呼ぶと、プレイヤーが5人いれば全車走査も5回になるため。
 * 結果は中心ごとに個別に呼んだ場合と同じバイト列。
 * 中心ごとに radius / groundRadius を指定すると、その中心だけ配信半径を変えられる
 * （画質の表示距離に合わせて遠くを送らない。同時接続1000人前提の通信量削減）。
 * 指定がない中心は引数の radius / groundRadius を使う
 */
export function encodeSimsNearMulti(
  net: RoadNetwork,
  sims: TrafficSim[],
  centers: { x: number; z: number; radius?: number; groundRadius?: number; compact?: boolean }[],
  radius: number,
  groundRadius = 800,
): ArrayBuffer[] {
  const lists = nearScratch.lists
  const ns = nearScratch.ns
  while (lists.length < centers.length) {
    lists.push([])
    ns.push(0)
  }
  for (let c = 0; c < centers.length; c++) ns[c] = 0
  // 中心ごとの半径は走査前に配列へ写す（車×中心の内側でプロパティを引かない）
  const radii = new Float64Array(centers.length)
  const groundRadii = new Float64Array(centers.length)
  for (let c = 0; c < centers.length; c++) {
    radii[c] = centers[c].radius ?? radius
    groundRadii[c] = centers[c].groundRadius ?? groundRadius
  }
  const xs = new Float64Array(centers.length), zs = new Float64Array(centers.length)
  for (let c = 0; c < centers.length; c++) {
    xs[c] = centers[c].x
    zs[c] = centers[c].z
  }
  // 車ごとの要約（TrafficSim.scan）を順に読み、範囲に入った車だけオブジェクトを引く。
  // 中心が多いときは、中心の側を500mの格子に登録しておき、車のいるマスに届く中心だけを
  // 調べる（車×中心の総当たりにしない）。格子は256マスで折り返す。折り返しで余分な候補が
  // 混ざっても距離の判定で落ちるので、結果は総当たりと同じ（並びも車の順で同じ）
  const grid = centers.length > 8 ? centerGrid(xs, zs, radii, groundRadii) : null
  for (const sim of sims) {
    const { x: vx, z: vz, reach, motorway } = sim.scan
    const vehicles = sim.vehicles
    for (let i = 0; i < vehicles.length; i++) {
      const er = reach[i]
      if (er === -Infinity) continue
      const x0 = vx[i], z0 = vz[i]
      const base = motorway[i] ? radii : groundRadii
      // 外接円が大きい長いエッジの車は、格子の余裕を超えるので全中心を調べる（少数）
      const near = grid !== null && er <= CENTER_CELL
      let k = near ? grid!.head[((Math.floor(z0 / CENTER_CELL) & 255) << 8) | (Math.floor(x0 / CENTER_CELL) & 255)] : 0
      while (near ? k >= 0 : k < xs.length) {
        const c = near ? grid!.center[k] : k
        k = near ? grid!.next[k] : k + 1
        const r = base[c] + er
        const dx = x0 - xs[c]
        if (dx > r || dx < -r) continue
        const dz = z0 - zs[c]
        if (dx * dx + dz * dz >= r * r) continue
        if (ns[c] < 65535) lists[c][ns[c]++] = vehicles[i]
      }
    }
  }
  const out: ArrayBuffer[] = []
  for (let c = 0; c < centers.length; c++) {
    out.push(writeSnapshot(sims, lists[c], ns[c], centers[c].compact === true, net))
    // 参照を残さない（止まった車を GC から守らないため）
    for (let k = 0; k < ns[c]; k++) lists[c][k] = undefined as unknown as Vehicle
  }
  return out
}

// ---- 通信フォーマット（交通） ----

export const MSG_TRAFFIC = 1
const SNAPSHOT_HEADER = 12
/**
 * 版 2: 1台 20バイト（番号 u32・エッジ u32・次のエッジ u32・位置 f32・速度 u16・車線 u8・種類 u8）。
 * 範囲を豊島区〜目黒区まで広げてエッジが 65,535 本を超えたので、エッジの番号を 32bit にした。
 * 版 1（エッジ u16、16バイト）も読める
 */
const SNAPSHOT_VERSION = 2
const SNAPSHOT_RECORD = 20
const SNAPSHOT_RECORD_V1 = 16
/** 版3（圧縮形式）: 1台12バイト。hello で compact を申し出たクライアントだけに送る */
const SNAPSHOT_RECORD_V3 = 12

export interface TrafficSnapshot {
  tick: number
  time: number
  count: number
  id: Uint32Array
  edge: Uint32Array
  next: Int32Array
  s: Float32Array
  v: Float32Array
  lanePos: Float32Array
  type: Uint8Array
  braking: Uint8Array
  /** ウィンカー・ハザード（0 = なし、1 = 左、2 = 右、3 = ハザード） */
  indicator: Uint8Array
}

/** net は版3の「次のエッジ（接続先一覧の何番目か）」の復元に使う。渡さなければ next は -1 になる */
export function decodeTraffic(buf: ArrayBuffer, net?: RoadNetwork): TrafficSnapshot {
  const dv = new DataView(buf)
  const n = dv.getUint16(2, true)
  const snap: TrafficSnapshot = {
    tick: dv.getUint32(4, true),
    time: dv.getFloat32(8, true),
    count: n,
    id: new Uint32Array(n),
    edge: new Uint32Array(n),
    next: new Int32Array(n),
    s: new Float32Array(n),
    v: new Float32Array(n),
    lanePos: new Float32Array(n),
    type: new Uint8Array(n),
    braking: new Uint8Array(n),
    indicator: new Uint8Array(n),
  }
  let o = SNAPSHOT_HEADER
  const version = dv.getUint8(1)
  const v1 = version === 1
  if (version === 3) {
    const u32 = new Uint32Array(buf)
    let w = SNAPSHOT_HEADER >> 2
    for (let i = 0; i < n; i++) {
      const w0 = u32[w]
      const w1 = u32[w + 1]
      const w2 = u32[w + 2]
      snap.id[i] = w0 & 0xffffff
      const edge = (w0 >>> 24) | ((w1 & 0x3fff) << 8)
      snap.edge[i] = edge
      const nextIdx = (w1 >> 14) & 0x0f
      snap.next[i] = nextIdx < 15 && net ? (net.allEdgeById(edge)?.next[nextIdx] ?? -1) : -1
      snap.s[i] = (((w1 >>> 18) | ((w2 & 0x3f) << 14)) >>> 0) / 10
      snap.v[i] = ((w2 >> 6) & 0xff) / 4
      snap.lanePos[i] = ((w2 >> 14) & 0xff) / 32
      const t = (w2 >>> 22) & 0xff
      snap.type[i] = t & 0x1f
      snap.indicator[i] = (t >> 5) & 3
      snap.braking[i] = t >> 7
      w += 3
    }
    return snap
  }
  for (let i = 0; i < n; i++) {
    snap.id[i] = dv.getUint32(o, true)
    let p: number
    if (v1) {
      snap.edge[i] = dv.getUint16(o + 4, true)
      const nx = dv.getUint16(o + 6, true)
      snap.next[i] = nx === 0xffff ? -1 : nx
      p = o + 8
    } else {
      snap.edge[i] = dv.getUint32(o + 4, true)
      const nx = dv.getUint32(o + 8, true)
      snap.next[i] = nx === 0xffffffff ? -1 : nx
      p = o + 12
    }
    snap.s[i] = dv.getFloat32(p, true)
    snap.v[i] = dv.getUint16(p + 4, true) / 100
    snap.lanePos[i] = dv.getUint8(p + 6) / 32
    const t = dv.getUint8(p + 7)
    snap.type[i] = t & 0x1f
    snap.indicator[i] = (t >> 5) & 3
    snap.braking[i] = t >> 7
    o += v1 ? SNAPSHOT_RECORD_V1 : SNAPSHOT_RECORD
  }
  return snap
}

/**
 * 指定位置から半径 radius に入るエッジに 1 を立てる。
 * 一般道は車が多いので、groundRadius（既定 800m）までにして送る量を減らす。
 * エッジは80万本あるので、中心・半径・種類を型付き配列に写してから回す
 * （オブジェクトのプロパティ参照と Math.hypot を避ける）。
 * 配信用には全エッジを回さない encodeSimsNear の方が軽い。
 */
export function visibleEdges(
  net: RoadNetwork,
  x: number,
  z: number,
  radius: number,
  out?: Uint8Array,
  groundRadius = 800,
): Uint8Array {
  const vis = out ?? new Uint8Array(net.allEdgeIdCapacity)
  const { cx, cz, radius: er, motorway } = edgeGeom(net)
  for (let i = 0; i < cx.length; i++) {
    const r = (motorway[i] ? radius : groundRadius) + er[i]
    const dx = cx[i] - x
    if (dx > r || dx < -r) {
      vis[i] = 0
      continue
    }
    const dz = cz[i] - z
    vis[i] = dx * dx + dz * dz < r * r ? 1 : 0
  }
  return vis
}
