/**
 * 中央分離帯の先端に立てる二灯式警告灯の、設置箇所と点滅の判定。
 *
 * 実物の警告灯（黄色い筐体の縦型二灯）は、交差点で切れた中央分離帯が
 * 再開する先端（鼻先）に、近づく車へ向けて立つ。分離帯の植え込みは
 * 交差点の口から 9m 切ってある（Roadside.ts の medianProfile）ので、
 * その切れ目が終わって植え込みが始まる所が先端になる。
 *
 * ただしデータのちらつき（1区切りだけ幅が消える）や、短い分離帯の島の
 * 先端にまで立てると、交差点の中や右折の進路に警告灯が出てしまう。
 * そのため、切れ目が 6m 以上続いたあとに 20m 以上続く分離帯が始まる所
 * だけを先端とし、半分の幅が 0.5m 未満（全体で 1m 未満）の細い分離帯
 * には立てない（筐体が車線にはみ出すため）。
 */

/** 点滅の切り替え間隔（秒）。歩行者信号の青点滅（PED_BLINK_INTERVAL）と同じ速さ */
export const MEDIAN_WARNING_BLINK_INTERVAL = 0.5
/** 先端とみなす分離帯の最小の長さ（m） */
export const MEDIAN_WARNING_MIN_RUN_M = 20
/** 先端の前に必要な切れ目の最小の長さ（m。交差点の切れ目は通常 9m 以上） */
export const MEDIAN_WARNING_MIN_GAP_M = 6
/** 立てられる分離帯の半分の幅の下限（m） */
export const MEDIAN_WARNING_MIN_HALF_M = 0.5
/** 分離帯とみなす半分の幅の下限（m。RoadBuilder の植え込みと同じ） */
const MEDIAN_MIN_HALF_M = 0.3

export interface MedianNose {
  /** 先端の位置（エッジの始点からの距離 m） */
  s: number
  /** その場所の分離帯の半分の幅（m） */
  half: number
}

/**
 * 分離帯の半分の幅の区切り列（cut = 交差点の近くで切った幅、full = 切る前）から
 * 先端の位置を取り出す。区切り k は距離 k×長さ/n 〜 (k+1)×長さ/n に対応する。
 * エッジの始点から分離帯が続いている場合（前のエッジからの続き）は先端ではない
 */
export function findMedianNoses(cut: ArrayLike<number>, full: ArrayLike<number>, length: number): MedianNose[] {
  const n = cut.length
  if (!n || length <= 0) return []
  const seg = length / n
  const out: MedianNose[] = []
  let i = 0
  while (i < n) {
    if (cut[i] < MEDIAN_MIN_HALF_M) {
      i++
      continue
    }
    let j = i
    while (j < n && cut[j] >= MEDIAN_MIN_HALF_M) j++
    if (i > 0 && (j - i) * seg >= MEDIAN_WARNING_MIN_RUN_M && full[i] >= MEDIAN_WARNING_MIN_HALF_M) {
      let gap = 0
      for (let k = i - 1; k >= 0 && cut[k] < MEDIAN_MIN_HALF_M; k--) gap += seg
      if (gap >= MEDIAN_WARNING_MIN_GAP_M) out.push({ s: i * seg, half: full[i] })
    }
    i = j
  }
  return out
}

/** その時刻に上段が点いているか（下段と交互に、歩行者信号の点滅と同じ速さで切り替わる） */
export function medianWarningUpperLit(time: number): boolean {
  return Math.floor(time / MEDIAN_WARNING_BLINK_INTERVAL) % 2 === 0
}
