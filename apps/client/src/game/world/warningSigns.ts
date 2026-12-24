/**
 * 警戒標識（黄色菱形）の設置判定。描画や道路ネットワークには触れない純粋関数だけを置き、
 * RegSigns がエッジから集めた事実（向き・車線数・横ずれ等）を渡して判定させる。
 * 誤誘導を避けるため、データで確定できないものは「立てない」側に倒す:
 *   合流   … 一方通行同士が鋭角に合流し、交差交通・信号が無い所だけ（交差点に合流標識を出さない）
 *   車線減少 … 直進継続先で車線が減り、信号交差点・分岐・右折レーン疑い（奇数車線）を除く。
 *              減る側は中心線の横ずれで決め、ずれが無ければ幅員減少に落とす（左右を捏造しない）
 *   急カーブ … 一般道の折れ線の曲率が大きい所だけ（首都高は RoadBuilder の壁面菱形が担当）
 *   信号機あり … 幹線で、信号の手前が屈曲していて見通しが悪いと推定できる所だけ
 * 横断歩道ありは、無信号横断歩道のデータが無い（信号交差点の横断歩道は生成物）ため対象外。
 *
 * 座標の約束: x 東 / z 南。右方向は (-dz, dx)。左へ曲がる角度を正とする
 * （東向き (1,0) → 北向き (0,-1) が +90°。turnType の L/R と一致する）。
 */

export type WarnSide = 'L' | 'R'

export interface Heading {
  dx: number
  dz: number
}

/** a から b へ左に曲がる角度（ラジアン、左が正、-π..π） */
export function leftAngle(a: Heading, b: Heading): number {
  return Math.atan2(a.dz * b.dx - a.dx * b.dz, a.dx * b.dx + a.dz * b.dz)
}

/** 幹線とみなす道路種別（生活道路・施設内道路に警戒標識は立てない） */
export function isMajorKind(kind: string): boolean {
  return kind === 'trunk' || kind === 'primary' || kind === 'secondary' || kind === 'tertiary'
}

/** 道路の格（合流でどちらが本線かを決める材料） */
export function kindRank(kind: string): number {
  switch (kind) {
    case 'trunk': return 4
    case 'primary': return 3
    case 'secondary': return 2
    case 'tertiary': return 1
    case 'residential': return 0
    default: return -1
  }
}

/** 危険箇所の何m手前に立てるか（制限速度が高いほど遠く。40〜85m） */
export function advanceFor(limit: number): number {
  return Math.round(Math.max(40, Math.min(85, limit * 1.1)))
}

// ---------------------------------------------------------------
// 合流交通あり
// ---------------------------------------------------------------

/** 合流で本線らしい度合い（車線が多い・格が高い・直進継続に近いほど大きい） */
export function mergeMainScore(simLanes: number, rank: number, angleToOut: number): number {
  return simLanes * 3 + rank - Math.abs(angleToOut) * 3
}

export interface MergeFacts {
  /** 本線候補の終点での向き */
  mainHeading: Heading
  /** 合流してくる側の終点での向き */
  otherHeading: Heading
  /** 合流側が本線のどちら側にいるか（本線の右が正、m。手前25m付近で測る） */
  otherLateral: number
  /** 本線から直進継続先への角度（左が正） */
  mainToOutAngle: number
  /** 合流側から継続先への角度（左が正） */
  otherToOutAngle: number
  /** 交差する向きの流入がある（= 交差点） */
  crossTraffic: boolean
  /** 交差する向きの流出がある（= 交差点） */
  crossOutgoing: boolean
  /** 信号・一時停止がある（= 交差点として制御されている） */
  controlled: boolean
  /** 本線候補が合流相手より本線らしい（同点はIDの小さい方を本線とする） */
  designatedMain: boolean
}

/** 合流標識を立てるなら合流してくる側（L/R）、立てないなら null */
export function mergeDecision(f: MergeFacts): WarnSide | null {
  if (f.crossTraffic || f.crossOutgoing || f.controlled || !f.designatedMain) return null
  // 本線はほぼ直進して継続し、合流側は鋭角に寄ってくること
  if (Math.abs(f.mainToOutAngle) > 0.5) return null
  if (Math.abs(f.otherToOutAngle) > 1.15) return null
  if (Math.abs(leftAngle(f.mainHeading, f.otherHeading)) > 1.15) return null
  // どちら側から合流するか確定できない（ほぼ重なっている）なら立てない
  if (Math.abs(f.otherLateral) < 3) return null
  return f.otherLateral > 0 ? 'R' : 'L'
}

// ---------------------------------------------------------------
// 車線数減少・幅員減少
// ---------------------------------------------------------------

export interface LaneFacts {
  /** 進む向きの車線数（手前 / 先） */
  fromSimLanes: number
  toSimLanes: number
  /** 進む向き側の幅（手前 / 先、m。対面通行は全幅の半分） */
  fromDirWidth: number
  toDirWidth: number
  /**
   * 先の中心線が手前の中心線の延長から右へずれた量（m、右が正）。
   * 左車線が無くなれば中心は右へ寄る。カーブ等で測れないときは null
   */
  centerShift: number | null
  /** 手前から先への角度（左が正。直進継続でなければ車線減少ではない） */
  straightAngle: number
  /** 先が信号交差点（右折レーンの終わり等と区別できない） */
  signalized: boolean
  /** 一方通行かどうかが前後で同じ（分離帯の開始・終了と区別する） */
  sameOneway: boolean
  /** 同じ道路の続きとみなせる（種類が同じ、または名前・路線番号が同じ） */
  sameRoad: boolean
  /** 対面通行で車線数が奇数（右折レーンを含む疑い） */
  oddLanes: boolean
  /** ほかに直進に近い流出がある（= 分岐。車線が分かれるだけで減っていない） */
  fork: boolean
  fromLength: number
  toLength: number
}

export type LaneDecision = { type: 'lane'; side: WarnSide } | { type: 'narrow' } | null

export function laneDecision(f: LaneFacts): LaneDecision {
  if (f.signalized || !f.sameOneway || !f.sameRoad || f.oddLanes || f.fork) return null
  if (Math.abs(f.straightAngle) > 0.35) return null
  // 短い区間の車線数・幅のちらつきでは立てない（先は40m以上続くこと）
  if (f.fromLength < 40 || f.toLength < 40) return null
  const widthDrop = f.fromDirWidth - f.toDirWidth
  if (f.fromSimLanes >= 2 && f.toSimLanes >= 1 && f.toSimLanes < f.fromSimLanes) {
    // 中心線のずれで、無くなる側を決める。ずれが小さい／測れないときは
    // 左右を決めつけず、実際に狭くなっている場合だけ幅員減少にする
    if (f.centerShift !== null && f.centerShift > 0.8) return { type: 'lane', side: 'L' }
    if (f.centerShift !== null && f.centerShift < -0.8) return { type: 'lane', side: 'R' }
    return widthDrop >= 1.5 ? { type: 'narrow' } : null
  }
  // 車線数は同じでも幅だけ大きく狭くなる所（幅員減少）
  if (f.fromDirWidth >= 7 && widthDrop >= 2.5 && f.toDirWidth >= 3.5) return { type: 'narrow' }
  return null
}

// ---------------------------------------------------------------
// 急カーブ
// ---------------------------------------------------------------

/**
 * 急カーブとみなす向きの変化（前後15mの向きの差、ラジアン）。
 * 制限速度が高い道路ほど、緩い半径でも急カーブとして扱う
 * （目安の半径: 60km/h以上で約88m、50km/hで約75m、それ未満で約62m）
 */
export function curveThreshold(limit: number): number {
  if (limit >= 60) return 0.34
  if (limit >= 50) return 0.4
  return 0.48
}

export interface CurveEvent {
  /** カーブが始まる付近の距離（m） */
  sStart: number
  /** 向きの変化が最大の距離（m） */
  sCenter: number
  /** 曲がる向き */
  dir: WarnSide
  /** 向きの変化（左が正、ラジアン） */
  dh: number
}

/** 距離 s での折れ線の向き（区間の向き） */
function headingAtInto(xs: ArrayLike<number>, zs: ArrayLike<number>, cum: ArrayLike<number>, s: number, out: Heading): Heading {
  const n = cum.length
  let lo = 0
  let hi = n - 2
  if (s <= 0) lo = 0
  else if (s >= cum[n - 1]) lo = hi
  else {
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (cum[mid] <= s) lo = mid
      else hi = mid - 1
    }
  }
  const dx = xs[lo + 1] - xs[lo]
  const dz = zs[lo + 1] - zs[lo]
  const l = Math.hypot(dx, dz) || 1
  out.dx = dx / l
  out.dz = dz / l
  return out
}

/**
 * 折れ線の中の急カーブを取り出す。前後15mの向きの差がしきい値を超える区間を
 * 1つのカーブとし、中心が160m以内に近接するものは最初の1つだけ残す
 * （同じ向きの連続カーブは1枚で足り、逆向きが近接するS字は
 *   背向屈曲標識が無いため2枚目を出して混乱させない）。
 */
export function curveEvents(
  xs: ArrayLike<number>, zs: ArrayLike<number>, cum: ArrayLike<number>, length: number, threshold: number,
): CurveEvent[] {
  const events: CurveEvent[] = []
  if (length < 70 || cum.length < 3) return events
  const STEP = 4
  const WIN = 15
  let runStart = -1
  let peakS = 0
  let peakDh = 0
  const flush = () => {
    if (runStart < 0) return
    if (Math.abs(peakDh) >= threshold) {
      const ev: CurveEvent = {
        sStart: Math.max(0, runStart - WIN),
        sCenter: peakS,
        dir: peakDh > 0 ? 'L' : 'R',
        dh: peakDh,
      }
      const prev = events[events.length - 1]
      if (!prev || ev.sCenter - prev.sCenter >= 160) events.push(ev)
    }
    runStart = -1
    peakDh = 0
  }
  const hA: Heading = { dx: 1, dz: 0 }
  const hB: Heading = { dx: 1, dz: 0 }
  for (let s = WIN; s <= length - WIN; s += STEP) {
    const dh = leftAngle(headingAtInto(xs, zs, cum, s - WIN, hA), headingAtInto(xs, zs, cum, s + WIN, hB))
    if (Math.abs(dh) >= threshold * 0.65) {
      if (runStart < 0) runStart = s
      if (Math.abs(dh) > Math.abs(peakDh)) {
        peakDh = dh
        peakS = s
      }
    } else if (runStart >= 0 && s - peakS > 30) {
      // しきい値を下回って30m離れたら区間を閉じる（短い緩みでは割らない）
      flush()
    }
  }
  flush()
  return events
}

// ---------------------------------------------------------------
// 信号機あり
// ---------------------------------------------------------------

export interface ApproachBend {
  /** 手前の屈曲の大きさ（ラジアン。向きの総変化と区間の最大変化の大きい方） */
  angle: number
  /** 屈曲が最も強い位置（距離m） */
  sPeak: number
}

/** 終点（信号）手前 lookback m の屈曲を測る */
export function approachBend(
  xs: ArrayLike<number>, zs: ArrayLike<number>, cum: ArrayLike<number>, length: number, lookback = 130,
): ApproachBend {
  const from = Math.max(0, length - lookback)
  const hA: Heading = { dx: 1, dz: 0 }
  const hB: Heading = { dx: 1, dz: 0 }
  let angle = Math.abs(leftAngle(
    headingAtInto(xs, zs, cum, from, hA), headingAtInto(xs, zs, cum, Math.max(from, length - 5), hB)))
  let sPeak = length - 65
  for (let s = from + 15; s <= length - 15; s += 4) {
    const dh = Math.abs(leftAngle(headingAtInto(xs, zs, cum, s - 15, hA), headingAtInto(xs, zs, cum, s + 15, hB)))
    if (dh > angle) {
      angle = dh
      sPeak = s
    }
  }
  return { angle, sPeak }
}

export interface SignalFacts {
  kind: string
  limit: number
  length: number
  /** 手前の屈曲（ラジアン） */
  bendAngle: number
  /** 屈曲のピークから信号までの距離（m） */
  bendFromEnd: number
}

/**
 * 信号機あり標識を立てるか。実物は見通しの悪い信号の手前に立つもので、
 * 全信号に立てると嘘になる。幹線で、信号のすぐ手前（95m以内）が
 * 屈曲している所だけに限る（建物による見通しはデータが無いため見ない）。
 */
export function signalDecision(f: SignalFacts): boolean {
  if (!isMajorKind(f.kind) || f.limit < 40 || f.length < 110) return false
  return f.bendAngle >= 0.3 && f.bendFromEnd <= 95
}

// ---------------------------------------------------------------
// 重複抑制（種類を問わず、同じ向きで近くに警戒標識があれば重ねない）
// ---------------------------------------------------------------

export interface PlacedWarning {
  x: number
  z: number
  fx: number
  fz: number
}

export function warningSuppressed(
  placed: readonly PlacedWarning[], x: number, z: number, fx: number, fz: number, minDist = 25,
): boolean {
  for (const p of placed) {
    if (p.fx * fx + p.fz * fz > 0.6 && Math.hypot(p.x - x, p.z - z) < minDist) return true
  }
  return false
}
