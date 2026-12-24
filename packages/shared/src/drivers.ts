/**
 * MOB の運転者ごとの個性。
 *
 * 以前は希望速度の倍率（MOB_SPEED_DISTRIBUTION）だけが車ごとに違い、車間・加速・
 * 割り込みの判断は全車が同じだったため、列が等間隔に並んで機械的に見えていた。
 * ここでは希望速度の高い人ほどせっかち（車間が短く、加速が強く、車線変更に積極的で、
 * 右折の隙間も小さくてよい）とし、残りを車の番号から決まる個人差でばらつかせる。
 *
 * - 番号と車種だけから決まるので、乱数の列を変えず（既存の配置・経路は同じ種で同じ）、
 *   通信形式にもセーブデータにも影響しない
 * - 値は表に入れておき、車は表の番号だけを持つ（1台ごとにオブジェクトを持たない）
 * - 平均は従来の全車共通値（車間時間1.2秒・加速1.5m/s²・減速2.5m/s²・停止時2.5m）に
 *   合わせてあり、道路全体の流量は変えない
 */

/** せっかちさの段階（0 = のんびり、LEVELS-1 = せっかち） */
const LEVELS = 16
/** 車の種類: 0 = 普通車、1 = 大型車（トラック・バス）、2 = 二輪 */
const CLASSES = 3
const N = LEVELS * CLASSES

export const DRIVER = {
  /** 車間時間（秒） */
  headway: new Float32Array(N),
  /** 加速度（m/s²） */
  accel: new Float32Array(N),
  /** 快適な減速度（m/s²） */
  decel: new Float32Array(N),
  /** 停止時の車間（m） */
  minGap: new Float32Array(N),
  /** 2√(加速×減速) の逆数（追従計算で毎回平方根を取らないため） */
  invBrake: new Float32Array(N),
  /** 車線変更で周りの車の迷惑を気にする度合い（MOBIL の politeness） */
  politeness: new Float32Array(N),
  /** 車線変更に踏み切る得の大きさ（m/s²） */
  changeGain: new Float32Array(N),
  /** 右折・一時停止からの発進で待つ、相手が来るまでの時間（秒） */
  gapTime: new Float32Array(N),
}

for (let c = 0; c < CLASSES; c++) {
  for (let l = 0; l < LEVELS; l++) {
    const i = c * LEVELS + l
    const k = l / (LEVELS - 1)
    const heavy = c === 1
    const two = c === 2
    DRIVER.headway[i] = (1.5 - 0.8 * k) * (heavy ? 1.15 : two ? 0.85 : 1)
    DRIVER.accel[i] = (1.2 + 0.8 * k) * (heavy ? 0.72 : two ? 1.25 : 1)
    DRIVER.decel[i] = 2.2 + 0.8 * k
    DRIVER.minGap[i] = (3 - 1.3 * k) * (two ? 0.8 : 1)
    DRIVER.invBrake[i] = 1 / (2 * Math.sqrt(DRIVER.accel[i] * DRIVER.decel[i]))
    DRIVER.politeness[i] = 0.5 - 0.42 * k
    DRIVER.changeGain[i] = (0.55 - 0.35 * k) * (heavy ? 1.6 : 1)
    DRIVER.gapTime[i] = (4.4 - 1.4 * k) * (heavy ? 1.25 : two ? 0.9 : 1)
  }
}

/** 番号から決まる 0〜1 の個人差（番号が続いていてもばらける） */
function personality(id: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** 運転者の表の番号。desire は希望速度の倍率（1.0〜1.5） */
export function driverIndex(id: number, desire: number, typeName: string): number {
  const c = typeName === 'truck' || typeName === 'bus' ? 1 : typeName === 'bike' || typeName === 'moped' ? 2 : 0
  const k = Math.max(0, Math.min(1, (desire - 1) * 1.1 + personality(id) * 0.45))
  return c * LEVELS + Math.round(k * (LEVELS - 1))
}

/** せっかちさ（0〜1。検証・表示用） */
export function driverHaste(index: number): number {
  return (index % LEVELS) / (LEVELS - 1)
}
