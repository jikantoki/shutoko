/**
 * 横断歩道予告のダイヤマーク（白いひし形）の表示判定（純粋関数。RoadBuilder から使う）。
 *
 * 実物の規則: ダイヤマークは「信号機のない横断歩道があること」の予告で、
 * 信号付き横断歩道の手前には引かない（2026-12-25 ユーザー確認の不具合。
 * 従来は横断歩道がある腕すべてに引いていた）。
 *
 * 判定の材料は、その腕が属する交差点（Junction）と、その腕への進入エッジだけ。
 * 近傍の信号との距離判定や全域走査はしない。交差点の先の別横断歩道や、
 * 隣接交差点の信号では誤判定しない（腕の横断歩道と、その交差点の信号だけを見る）。
 * 灯色・描画距離・画質では判定しない。
 *
 * 現行データの注意: packages/shared/src/junctions.ts は横断歩道を信号ありの
 * 交差点と、道路途中の信号付き横断歩道（押しボタン式を含む midblock）にだけ
 * 引く（信号なし交差点には横断歩道自体を引かない）。そのため現行生成では
 * ダイヤマークは全て消えるのが正しく、無信号横断歩道が将来生成されるように
 * なった場合は、この判定がそのまま予告を残す。
 */

/** その横断歩道の信号有無。unknown は未確定（描かない側に倒す） */
export type CrosswalkSignalState = 'signalized' | 'unsignalized' | 'unknown'

/** 信号有無の証拠。null は「まだ分からない」（タイル未到着・進入エッジ未解決など） */
export interface CrosswalkSignalEvidence {
  /** 腕が属する交差点の信号有無（Junction.signal）。交差点自体が未確定なら null */
  junctionSignal: boolean | null
  /** 道路途中の横断歩道（Junction.midblock）。単独の押しボタン式も信号付きとして扱う */
  midblock?: boolean
  /**
   * 進入エッジ（交差点へ入る向きのエッジ。腕が始点側なら逆向きエッジ）の
   * 終点に信号があるか（Edge.signal >= 0）。進入エッジが解決できなければ null
   */
  approachSignal: boolean | null
  /**
   * 進入エッジが交差点内側の信号（Edge.innerSignal。信号機自体は立たないが、
   * 信号のある交差点の一部）。信号付きとして扱う
   */
  approachInnerSignal?: boolean
}

/**
 * 横断歩道の信号有無を決める。
 * 信号ありの証拠が1つでもあれば signalized。交差点と進入エッジの両方が
 * 「信号なし」と確定したときだけ unsignalized。それ以外は unknown。
 */
export function crosswalkSignalState(evidence: CrosswalkSignalEvidence): CrosswalkSignalState {
  if (
    evidence.junctionSignal === true ||
    evidence.midblock === true ||
    evidence.approachSignal === true ||
    evidence.approachInnerSignal === true
  ) {
    return 'signalized'
  }
  if (evidence.junctionSignal === false && evidence.approachSignal === false) {
    return 'unsignalized'
  }
  return 'unknown'
}

/** ダイヤマーク中心の、停止線からの手前距離（m。従来どおり約35m） */
export const CROSSWALK_DIAMOND_CENTER_M = 35
/** ダイヤマークを引くために停止線の手前に必要な空き（m。従来条件 stop + 38 < length） */
export const CROSSWALK_DIAMOND_CLEARANCE_M = 38

export interface CrosswalkDiamondInput {
  /** 進行方向の前方（この腕）に横断歩道があるか（JunctionArm.cw1 > cw0） */
  hasCrosswalk: boolean
  /** その横断歩道の信号有無（crosswalkSignalState の結果） */
  signalState: CrosswalkSignalState
  /** 停止線の位置（エッジの端から m。無ければ NaN） */
  stopM: number
  /** 腕のエッジ長（m）。手前に別の交差点が近い短い区間では自然に落ちる */
  edgeLengthM: number
  /** 既存の矢印条件（直進矢印を出してよいか。markingRules.ts straightArrowAllowed） */
  arrowAllowed: boolean
}

/**
 * ダイヤマークを描いてよいか。
 * 横断歩道があり、無信号と確定し、既存の距離・矢印条件を満たすときだけ true。
 * 信号付き・横断歩道なし・未確定はすべて false。
 */
export function shouldDrawCrosswalkDiamond(input: CrosswalkDiamondInput): boolean {
  if (!input.hasCrosswalk) return false
  if (input.signalState !== 'unsignalized') return false
  if (!input.arrowAllowed) return false
  if (!Number.isFinite(input.stopM)) return false
  return input.stopM + CROSSWALK_DIAMOND_CLEARANCE_M < input.edgeLengthM
}

/** 流入車線の数だけダイヤマークを描く（描かない場合は0）。車線条件は呼び出し側の既存計算 */
export function crosswalkDiamondCount(input: CrosswalkDiamondInput, laneCount: number): number {
  if (!shouldDrawCrosswalkDiamond(input)) return 0
  return Math.max(0, Math.floor(laneCount))
}
