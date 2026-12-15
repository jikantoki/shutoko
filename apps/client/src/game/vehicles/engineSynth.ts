/**
 * エンジン音の物理モデル（AudioWorklet の中で1サンプルずつ計算する。DOM を使わない純粋な計算なので Node でも動く）。
 *
 * 以前の作り方（決まった波形を回転数に合わせて速く再生する）では、排気管やマフラーの響き（共鳴）まで
 * 回転数と一緒に高くなってしまい、おもちゃのような音になっていた。実際のエンジン音は
 *   「回転数で決まる爆発の周期」×「排気管・マフラーの形で決まる、回転数によらない響き」
 * の組み合わせなので、その仕組みをそのまま計算で組み立てる。
 *
 * 1. クランク軸の角度（720° = 2回転で全気筒が1回ずつ爆発）を回転数で進める
 * 2. 各気筒の排気バルブが開く瞬間（爆発の約130°あと）に、燃えたガスが一気に吹き出す圧力の山（ブローダウン）を作る。
 *    山の高さはシリンダー内の圧力＝アクセルの踏み込み（吸気の量）で決まり、幅はクランク角で決まる（高回転ほど短い）。
 *    続いてピストンが残りのガスを押し出すなだらかな山と、ガスが細い所を通るときの乱流の雑音（ザラつき）が乗る。
 *    爆発ごとに強さとタイミングが少しずつばらつく（燃焼のばらつき。アイドリングでは大きい）
 * 3. 圧力の波を、排気管の「管」の中で行き来させる（デジタル導波管。管の長さ ÷ 音速 の遅れ）。
 *    各気筒の排気管（エキマニ） → 集合部（太さの違う管がつながる所で波が分かれて反射する） → 中間パイプ →
 *    マフラー（太い部屋に広がって狭い管に戻る＝膨張室。部屋の中で高い音は吸音材に吸われる） → テールパイプ →
 *    出口（開いた管の端で一部が反射して戻り、残りが外へ出る。外で聞こえる音は出ていく空気の流れの変化＝微分）
 *    V8 は左右のバンクで別々の排気管・マフラー（デュアル）、V6 は左右の集合部を Y 字でまとめて1本にする
 * 4. 吸気: 吸気バルブが開くたびに吸い込む負の圧力の山を、エアボックス（ヘルムホルツ共鳴）と吸気口の管に通す。
 *    アクセルを開けるほど大きい（スロットルが開くほど吸気の音が抜けてくる）
 * 5. メカの音: 爆発の衝撃がエンジンブロックの固有の響き（数か所の共鳴）を叩く音と、バルブの開閉のカチカチ。
 *    ディーゼルは爆発が急なので、この打音（ガラガラ）が大きい
 * 6. ターボ: タービンが排気の山をならすので排気音はこもり、回転と踏み込みに応じてタービンの高い音が乗る
 * 7. レブリミッター（上限回転で燃料を断続的にカット）、スポーツ系のアクセルオフ時のアフターファイア（パンッ）
 *
 * 気筒数・爆発の順番（V8 は左右のバンクで不規則に並ぶので「ドロドロ」になる）・管の長さ・マフラーの大きさを
 * 車種ごとに変えるだけで、軽の3気筒・直6・V8・ディーゼル・バイクの違いが自然に出る。
 */

/** 排気系の形と音の性格（EngineSpec から sound で上書きできる） */
export interface ExhaustSpec {
  /** 気筒数 */
  cyl: number
  /** エンジンの形 */
  layout: 'inline' | 'v' | 'v8cross'
  diesel: boolean
  turbo: boolean
  idle: number
  redline: number
  /** 各気筒の排気管（エキマニ）の長さ（m）。気筒ごとに少し違う */
  runner: number
  /** 気筒ごとの排気管の長さのばらつき（割合。不等長ほど音が濁る） */
  runnerSpread: number
  /** 集合部からマフラーまでの中間パイプの長さ（m） */
  pipe: number
  /** マフラーの部屋の長さ（m）と、管に対する太さ（断面積の比。大きいほど静か） */
  muffler: number
  mufflerRatio: number
  /** マフラーの吸音（0〜1。大きいほど高い音を吸う） */
  absorb: number
  /** テールパイプの長さ（m） */
  tail: number
  /** 左右のバンクで別々の排気（デュアルマフラー） */
  dual: boolean
  /** ブローダウンの幅（クランク角。度） */
  pulseDeg: number
  /** ピストンが残りのガスを押し出すなだらかな山の大きさ（ブローダウンの山に対して） */
  push: number
  /** 爆発ごとのばらつきの大きさ（1 が標準。大きいほど高い倍音が崩れて雑音っぽくなる） */
  jitter: number
  /** 乱流のザラつき */
  rasp: number
  /** 吸気音・メカの音の大きさ */
  intake: number
  mech: number
  /** エアボックスの共鳴（Hz） */
  airbox: number
  /** アクセルオフ時のアフターファイアの出やすさ（0 = 出ない） */
  pops: number
  /**
   * 気筒ごとの爆発の強さ・タイミングの決まったずれ（割合）。実際のエンジンは気筒ごとに少しずつ違い、
   * 2回転周期の成分（0.5次・1.5次など）が出る。これが「ドゥルルル」「ドロドロ」の正体の一つ
   */
  imbalance: number
  /**
   * 車体を伝わる低い音（車内で聞こえる「ブーン」「ドゥルル」）の大きさ。爆発のたびにクランク軸を叩く力（ガスのトルク）と、
   * ピストンの往復で揺れる力（直列3気筒は1次の偶力、4気筒は2次の力が釣り合わずに残る）がエンジンマウントから
   * 車体に伝わり、低い音（200Hz 以下）として聞こえる
   */
  body: number
  /** 往復する部品の揺れ（3気筒の1次・4気筒の2次）の強さ（body の中での割合。1 が標準） */
  shake: number
  /** 中間パイプの損失（0〜1。大きいほど管の中の響き（定在波）が弱く、音の山と谷がなだらかになる） */
  lossy: number
  /** ターボのタービンが排気の山をならす強さ（0〜1。大きいほどこもる） */
  turbineSmooth: number
  /**
   * 排気音のこもり（Hz）。車内で聞くと、排気の音は車体・窓を通って高い音ほど弱くなる（1次のローパス）。
   * 0 ならこもらせない。muffleHf はこもらせた音に、こもらせる前の音を混ぜる割合（高い音の残り具合）
   */
  muffle: number
  muffleHf: number
  /**
   * 出口の音の聞こえ方（0〜1）。1 = 車の外で聞く排気音（出ていく流れの変化＝微分。高い音ほど強い）。
   * 0 に近いほど流れそのもの（低い音が強い）で、車内で聞く「こもった」排気音に近い
   */
  radiate: number
  /** 聞こえる音の高い方の上限（Hz。車内で聞く音ほど低い。窓・車体で高い音が減る） */
  tone: number
  /** 全体の大きさ（同じ踏み込みで比べた音の大きさ。1 が標準） */
  level: number
}

/** 気筒ごとの爆発の角度（720°の中。度）と、どちらのバンクか */
function firing(cyl: number, layout: string): { deg: number; bank: number }[] {
  if (layout === 'v8cross') {
    // 点火順序 1-8-4-3-6-5-7-2、奇数番＝左バンク・偶数番＝右バンク → 左右で間隔が不規則（L R R L R L L R）
    const order = [1, 8, 4, 3, 6, 5, 7, 2]
    return order.map((c, i) => ({ deg: i * 90, bank: c % 2 === 1 ? 0 : 1 }))
  }
  const step = 720 / cyl
  return Array.from({ length: cyl }, (_, i) => ({ deg: i * step, bank: layout === 'v' ? i % 2 : 0 }))
}

/** 遅延線（リングバッファ）。read() してから write() すると、長さぶん遅れる */
class Delay {
  private buf: Float32Array
  private i = 0
  constructor(len: number) {
    this.buf = new Float32Array(Math.max(1, len))
  }
  read(): number {
    return this.buf[this.i]
  }
  write(v: number): void {
    this.buf[this.i] = v
    if (++this.i >= this.buf.length) this.i = 0
  }
}

/**
 * 管1本（デジタル導波管）。行き（排気の出口側へ）と帰り（エンジン側へ）の2本の遅延線と、
 * 管の壁での損失（高い音ほど減る＝1次のローパス）を持つ
 */
class Pipe {
  private fwd: Delay
  private bwd: Delay
  private lpF = 0
  private lpB = 0
  /** 出口側の端に届いた波（行き）と、エンジン側の端に届いた波（帰り） */
  outF = 0
  outB = 0
  constructor(
    len: number,
    /** 断面積（相対）。管どうしのつなぎ目での反射の計算に使う */
    readonly area: number,
    private damp: number,
    private gain: number,
  ) {
    this.fwd = new Delay(len)
    this.bwd = new Delay(len)
  }
  /** 端に届く波を読む（step の前に呼ぶ） */
  pull(): void {
    this.lpF += (this.fwd.read() - this.lpF) * this.damp
    this.lpB += (this.bwd.read() - this.lpB) * this.damp
    this.outF = this.lpF * this.gain
    this.outB = this.lpB * this.gain
  }
  /** inF = エンジン側の端から入る波、inB = 出口側の端から入る波 */
  push(inF: number, inB: number): void {
    this.fwd.write(inF)
    this.bwd.write(inB)
  }
}

/**
 * 管どうしのつなぎ目（太さが違う管が何本も集まる所）。圧力の波は断面積に応じて分かれ、一部は反射する。
 * 入ってくる波 in[k] から、出ていく波 out[k] を求める（p_J = 2Σ(A_k in_k) / ΣA_k、out_k = p_J − in_k）
 */
function junction(areas: number[], ins: number[], outs: number[]): void {
  let num = 0
  let den = 0
  for (let k = 0; k < areas.length; k++) {
    num += areas[k] * ins[k]
    den += areas[k]
  }
  const pj = (2 * num) / den
  for (let k = 0; k < areas.length; k++) outs[k] = pj - ins[k]
}

/** 2次の共鳴（バンドパス）。メカの響き・エアボックス用 */
class Reso {
  private a1: number
  private a2: number
  private b0: number
  private y1 = 0
  private y2 = 0
  constructor(fs: number, f: number, q: number) {
    const w = (2 * Math.PI * f) / fs
    const r = Math.exp(-w / (2 * q))
    this.a1 = 2 * r * Math.cos(w)
    this.a2 = -r * r
    this.b0 = 1 - r
  }
  tick(x: number): number {
    const y = this.b0 * x + this.a1 * this.y1 + this.a2 * this.y2
    this.y2 = this.y1
    this.y1 = y
    return y
  }
}

/** 2次のローパス（車体を伝わる音・聞こえ方の上限用） */
class Lowpass {
  private b0: number
  private b1: number
  private a1: number
  private a2: number
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0
  constructor(fs: number, f: number, q = 0.707) {
    const w = (2 * Math.PI * Math.min(f, fs * 0.45)) / fs
    const alpha = Math.sin(w) / (2 * q)
    const cw = Math.cos(w)
    const a0 = 1 + alpha
    this.b0 = (1 - cw) / 2 / a0
    this.b1 = (1 - cw) / a0
    this.a1 = (-2 * cw) / a0
    this.a2 = (1 - alpha) / a0
  }
  tick(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b0 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1
    this.x1 = x
    this.y2 = this.y1
    this.y1 = y
    return y
  }
}

/** バンク1つ分の排気系（気筒の排気管 → 集合部 → 中間パイプ …） */
interface Bank {
  runners: Pipe[]
  cyls: number[]
  collectorIns: number[]
  collectorOuts: number[]
  areas: number[]
  pipe: Pipe
}

/** マフラー＋テールパイプ（出口で音が出る） */
class Muffler {
  private chamber: Pipe
  private tail: Pipe
  private inAreas: number[]
  private outAreas: number[]
  private tmp2 = [0, 0]
  private tmpOut = [0, 0]
  private endLp = 0
  private lastFlow = 0
  /** 出口から外へ出る音 */
  out = 0
  private radiate: number
  constructor(fs: number, c: number, s: ExhaustSpec, pipeArea: number) {
    this.radiate = s.radiate
    const len = (m: number) => Math.max(2, Math.round((m / c) * fs))
    // 部屋の中は吸音材で高い音がよく減る
    this.chamber = new Pipe(len(s.muffler), s.mufflerRatio, 0.12 + (1 - s.absorb) * 0.5, 0.985 - s.absorb * 0.04)
    this.tail = new Pipe(len(s.tail), 1, 0.6, 0.98)
    this.inAreas = [pipeArea, s.mufflerRatio]
    this.outAreas = [s.mufflerRatio, 1]
  }
  pull(): void {
    this.chamber.pull()
    this.tail.pull()
  }
  /** fromPipe = 中間パイプから届いた波。中間パイプへ戻る波を返す */
  step(fromPipe: number): number {
    // 入口のつなぎ目（中間パイプ → 部屋）
    this.tmp2[0] = fromPipe
    this.tmp2[1] = this.chamber.outB
    junction(this.inAreas, this.tmp2, this.tmpOut)
    const backToPipe = this.tmpOut[0]
    const intoChamber = this.tmpOut[1]
    // 出口のつなぎ目（部屋 → テールパイプ）
    this.tmp2[0] = this.chamber.outF
    this.tmp2[1] = this.tail.outB
    junction(this.outAreas, this.tmp2, this.tmpOut)
    const backToChamber = this.tmpOut[0]
    const intoTail = this.tmpOut[1]
    this.chamber.push(intoChamber, backToChamber)
    // 開いた端: 低い音はほぼ全部（符号が逆になって）反射し、高い音ほど外へ抜ける
    const arriving = this.tail.outF
    this.endLp += (arriving - this.endLp) * 0.35
    const reflected = -0.85 * this.endLp
    this.tail.push(intoTail, reflected)
    // 外で聞こえる音 = 出ていく空気の流れ（行き − 帰り）の変化（微分）
    const flow = arriving - reflected
    // radiate = 1: 外で聞く音（流れの変化＝微分。高い音ほど強い）。0 に近いほど流れそのもの（低い音が強い、車内で聞く感じ）
    this.out = (flow - this.lastFlow) * this.radiate + flow * (1 - this.radiate) * 0.06
    this.lastFlow = flow
    return backToPipe
  }
}

/** 1回分の爆発・吸気・打音の出来事 */
interface Pulse {
  /** 気筒番号 */
  cyl: number
  /** 経過（クランク角。度） */
  age: number
  amp: number
  /** 0 = 排気のブローダウン、1 = 吸気 */
  kind: 0 | 1
}

/** 毎サンプルの入力（エンジンの状態） */
export interface EngineInput {
  rpm: number
  /** 踏み込み（シリンダーに入る空気の量。0〜1） */
  load: number
}

export class EngineSynth {
  private fs: number
  private s: ExhaustSpec
  private fire: { deg: number; bank: number }[]
  private banks: Bank[] = []
  private mufflers: Muffler[] = []
  private ymerge: { pipe: Pipe; areas: number[]; ins: number[]; outs: number[] } | null = null
  private crank = 0
  private pulses: Pulse[] = []
  private inject: Float32Array
  private intakeInject = 0
  // 吸気
  private airbox: Reso
  private snorkel: Pipe
  private intakeLast = 0
  // メカ
  private block: Reso[]
  private valve: Reso
  private mechIn = 0
  private valveIn = 0
  // ターボ
  private turboPhase = 0
  private turboSpool = 0
  private turboLp = [0, 0]
  // 乱数
  private seed = 12345
  // 出力の仕上げ
  private hp = 0
  private hpX = 0
  private lpOut = 0
  private hum1 = 0
  private muffleLp = 0
  private muffleK: number
  private hum2 = 0
  // 車体を伝わる音
  private torque = new Float32Array(16)
  private bodyLp1: Lowpass
  private bodyLp2: Lowpass
  private boom: Reso
  /** 往復する部品の揺れの次数と強さ（[次数, 強さ]） */
  private shake: [number, number][]
  private toneLp: Lowpass
  private norm = 1
  private compress = false
  /** コンプレッサーの効き（大きさの指数。0 = 効かない、-0.76 なら差を約1/4に） */
  private compExp = 0
  /** 大きさの判定用の信号（100Hz 以下を除く） */
  private sc = 0
  private scHp = 0
  private scX = 0
  private env = 0.0144
  private cg = 1
  private atk: number
  private rel: number
  private rpmNow: number
  private loadNow = 0
  private limiterCut = 0
  /** 気筒ごとの決まったずれ（強さの倍率・タイミング（度）） */
  private cylGain: Float32Array
  private cylOffset: Float32Array
  /** アクセルを離した直後ほど大きい（アフターファイアはアクセルオフの直後に出やすい） */
  private popEnergy = 0
  private lastLoad = 0
  /** 左右のバンクの聞こえ方（V8 のデュアルは片側のテールパイプが近い） */
  private bankGain = [1, 1]
  /** バンクごとに、前の爆発からのクランク角（同じ排気管に続けて吹き出すと押し合って弱まる） */
  private bankSince = [720, 720]

  constructor(sampleRate: number, spec: ExhaustSpec, seed = 1, calibrate = true) {
    this.fs = sampleRate
    this.s = spec
    this.seed = (seed * 2654435761) >>> 0 || 1
    this.rpmNow = spec.idle
    this.fire = firing(spec.cyl, spec.layout)
    this.inject = new Float32Array(spec.cyl)
    this.cylGain = new Float32Array(spec.cyl)
    this.cylOffset = new Float32Array(spec.cyl)
    for (let i = 0; i < spec.cyl; i++) {
      this.cylGain[i] = 1 + spec.imbalance * Math.sin(i * 2.17 + 0.6)
      this.cylOffset[i] = spec.imbalance * 25 * Math.sin(i * 1.31 + 2.1)
    }
    // 排気の中の音速（高温のガスなので空気より速い。約500m/s）
    const c = spec.diesel ? 470 : 510
    const len = (m: number) => Math.max(2, Math.round((m / c) * sampleRate))
    const nb = spec.layout === 'inline' ? 1 : 2
    for (let b = 0; b < nb; b++) {
      const cyls = this.fire.map((f, i) => (f.bank === b ? i : -1)).filter((i) => i >= 0)
      const runners = cyls.map((ci, k) => {
        // 不等長: 気筒ごとに長さを少し変える（決まった値なので毎回同じ音）
        const spread = 1 + spec.runnerSpread * Math.sin(ci * 2.4 + k * 1.3)
        return new Pipe(len(spec.runner * spread), 1, 0.5, 0.97)
      })
      const pipeArea = Math.max(1.4, cyls.length * 0.55)
      // 左右のバンクの管は長さが違う（V6 の Y 字は片側が長く、V8 のデュアルも左右で取り回しが違う）。
      // 左右が同じだと、バンクごとの不規則な爆発の並びが合計で打ち消し合って V8 らしい「ドロドロ」が消える
      const asym = 1 + b * (spec.dual ? 0.18 : 0.35)
      const pipe = new Pipe(len(spec.pipe * (nb === 2 && !spec.dual ? 0.35 : 1) * asym), pipeArea, 0.5, 0.975 - spec.lossy * 0.15)
      this.banks.push({
        runners,
        cyls,
        collectorIns: new Array(runners.length + 1).fill(0),
        collectorOuts: new Array(runners.length + 1).fill(0),
        areas: [...runners.map((r) => r.area), pipeArea],
        pipe,
      })
    }
    if (nb === 2 && spec.dual) this.bankGain = [1, 0.75]
    if (nb === 2 && !spec.dual) {
      // V6: 左右の集合部からの管を Y 字でまとめて1本に
      const area = 2
      this.ymerge = { pipe: new Pipe(len(spec.pipe), area, 0.5, 0.975 - spec.lossy * 0.15), areas: [this.banks[0].pipe.area, this.banks[1].pipe.area, area], ins: [0, 0, 0], outs: [0, 0, 0] }
      this.mufflers.push(new Muffler(sampleRate, c, spec, area))
    } else {
      for (const b of this.banks) this.mufflers.push(new Muffler(sampleRate, c, spec, b.pipe.area))
    }
    this.airbox = new Reso(sampleRate, spec.airbox, 2.5)
    this.snorkel = new Pipe(len(0.35), 1, 0.6, 0.98)
    // エンジンブロックの響き（数か所）とバルブの音
    this.block = [new Reso(sampleRate, 1150, 9), new Reso(sampleRate, 1900, 10), new Reso(sampleRate, 3100, 12)]
    this.valve = new Reso(sampleRate, 5200, 14)
    this.bodyLp1 = new Lowpass(sampleRate, 180, 0.8)
    this.bodyLp2 = new Lowpass(sampleRate, 220, 0.6)
    this.boom = new Reso(sampleRate, 55, 1.6)
    this.toneLp = new Lowpass(sampleRate, spec.tone, 0.6)
    this.muffleK = 1 - Math.exp((-2 * Math.PI * Math.max(1, spec.muffle)) / sampleRate)
    // 直列3気筒: 1次の偶力（クランクの回転と同じ周期の揺れ）が残る。2次も少し。
    // 4気筒（直列）: 2次の力（回転の2倍の周期）が残る。V6: 1次の偶力が少し。直6・V8（クロスプレーン）は釣り合う
    this.shake =
      spec.cyl === 1
        ? [[0.5, 1], [1, 0.5]] // 単気筒: 爆発は2回転に1回（0.5次）。1次の揺れも残る
        : spec.cyl === 3
          ? [[1, 1], [2, 0.3]]
          : spec.cyl === 4
            ? [[2, 1]]
            : spec.layout === 'v'
              ? [[1, 0.25]]
              : []
    this.atk = 1 / (0.04 * sampleRate)
    this.rel = 1 / (0.35 * sampleRate)
    if (calibrate) {
      // 音の大きさをそろえる: 全開で回転の低い所・中ほど・高い所の音の大きさを、同じ形の別の計算で測り、
      // その平均が同じ大きさになるようにする（測った後の管の中の響きを残さないよう別のものを使う）
      const cal = new EngineSynth(sampleRate, spec, seed, false)
      const rms = (cal.measure(spec.redline * 0.35, 1, 0.07) + cal.measure(spec.redline * 0.6, 1, 0.07) + cal.measure(spec.redline * 0.85, 1, 0.07)) / 3
      this.norm = rms > 1e-9 ? 0.12 / rms : 1
      // アイドリング（踏み込みなし）の大きさも測り、コンプレッサーの効き方を決める。全開との差がそのままだと
      // 外で聞く排気音では 40dB 近く（アイドリングがほとんど聞こえない）、車内寄りの音では差が小さい。
      // どちらでも、仕上がりのアイドリングが全開より約14dB小さくなるようにする（差が14dB未満ならそのまま）
      const idleRms = cal.measure(spec.idle, 0, 0.12) * this.norm
      const rangeDb = 20 * Math.log10(0.12 / Math.max(1e-9, idleRms))
      this.compExp = rangeDb > 14 ? Math.max(-0.85, 14 / rangeDb - 1) : 0
      this.compress = true
      // アイドリングくらいの大きさから始める
      this.env = idleRms * idleRms
      this.cg = Math.min(60, Math.max(0.6, Math.pow(Math.max(1e-9, idleRms) / 0.12, this.compExp)))
    }
  }

  private rand(): number {
    let x = this.seed
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    this.seed = x >>> 0
    return this.seed / 4294967296
  }

  /** ゆるい正規分布 */
  private gauss(): number {
    return (this.rand() + this.rand() + this.rand() - 1.5) * 1.15
  }

  /** 大きさを測る（判定用の信号＝100Hz 以下を除いた音の RMS） */
  private measure(rpm: number, load: number, seconds: number): number {
    const n = Math.round(this.fs * seconds)
    const buf = new Float32Array(1)
    let e = 0
    let cnt = 0
    for (let k = 0; k < n; k++) {
      this.render(buf, { rpm, load }, { rpm, load })
      if (k > n / 3) {
        e += this.sc * this.sc
        cnt++
      }
    }
    return Math.sqrt(e / Math.max(1, cnt))
  }


  /** 1ブロック分の音を作る（from → to へ回転数と踏み込みを直線で動かす） */
  render(out: Float32Array, from: EngineInput, to: EngineInput): void {
    const s = this.s
    const fs = this.fs
    const n = out.length
    const ncyl = s.cyl
    const pulseDeg = s.pulseDeg
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / n
      const rpm = from.rpm + (to.rpm - from.rpm) * t
      const load = from.load + (to.load - from.load) * t
      this.rpmNow = rpm
      this.loadNow = load
      // アクセルを離した瞬間に「アフターファイアが出やすい状態」にして、約2秒で収める
      if (this.lastLoad > 0.4 && load < 0.05) this.popEnergy = 1
      this.lastLoad = load
      this.popEnergy *= 0.99999
      const degPerSample = (rpm * 6) / fs
      const prev = this.crank
      this.crank += degPerSample
      if (this.crank >= 720) this.crank -= 720
      const rev = Math.min(1, rpm / s.redline)
      this.bankSince[0] += degPerSample
      this.bankSince[1] += degPerSample
      // ---- 爆発（とバルブ）の出来事を起こす ----
      for (let ci = 0; ci < ncyl; ci++) {
        const evo = (this.fire[ci].deg + 130) % 720
        const ivo = (this.fire[ci].deg + 350) % 720
        if (crossed(prev, this.crank, evo)) this.onExhaust(ci, load, rev)
        if (crossed(prev, this.crank, ivo)) this.pulses.push({ cyl: ci, age: 0, amp: (0.15 + 0.85 * load) * (0.6 + 0.6 * rev), kind: 1 })
        if (crossed(prev, this.crank, this.fire[ci].deg)) {
          // 爆発でクランク軸を叩く力（ガスのトルク）。気筒ごとのずれも乗る
          this.torque[ci] = (0.3 + 0.7 * load) * this.cylGain[ci] * (0.9 + 0.2 * this.rand()) + 1e-6
          // 爆発の衝撃（メカの響き）。ディーゼルは急に燃えるので強い
          const k = s.diesel ? 3.2 : 1
          this.mechIn += k * (0.25 + 0.75 * load) * (0.85 + 0.3 * this.rand())
          this.valveIn += 0.4 + 0.6 * rev
        }
      }
      // ---- 進行中の山を、各気筒の排気管・吸気へ注ぎ込む ----
      this.inject.fill(0)
      this.intakeInject = 0
      for (let k = this.pulses.length - 1; k >= 0; k--) {
        const p = this.pulses[k]
        p.age += degPerSample
        if (p.kind === 0) {
          // ブローダウン（鋭く立ち上がって減る）＋ 押し出し（なだらか）＋ 乱流の雑音
          const u = p.age / pulseDeg
          let v = 0
          if (u > 0 && u < 1) v += (1 - Math.exp(-u / 0.05)) * Math.exp(-u / 0.3) * (1 - u)
          const w = (p.age - pulseDeg * 0.4) / 180
          if (w > 0 && w < 1) v += s.push * Math.sin(Math.PI * w)
          const noise = (this.rand() * 2 - 1) * s.rasp * (0.3 + 0.9 * rev) * Math.min(1, v * 3)
          this.inject[p.cyl] += p.amp * (v + noise * 0.35)
          if (p.age > pulseDeg * 0.4 + 180) this.pulses.splice(k, 1)
        } else {
          // 吸気（吸い込む＝負の圧力、180°かけて）
          const w = p.age / 180
          if (w >= 1) {
            this.pulses.splice(k, 1)
            continue
          }
          this.intakeInject -= p.amp * Math.sin(Math.PI * w) * (1 + (this.rand() - 0.5) * 0.3)
        }
      }
      // ---- 排気管の中の波 ----
      for (const b of this.banks) {
        for (const r of b.runners) r.pull()
        b.pipe.pull()
      }
      if (this.ymerge) this.ymerge.pipe.pull()
      for (const m of this.mufflers) m.pull()
      let exhaust = 0
      // 集合部（各気筒の排気管と中間パイプのつなぎ目）。気筒側の端は、バルブが閉じている間ほぼ全部はね返る
      for (const b of this.banks) {
        for (let k = 0; k < b.runners.length; k++) b.collectorIns[k] = b.runners[k].outF
        b.collectorIns[b.runners.length] = b.pipe.outB
        junction(b.areas, b.collectorIns, b.collectorOuts)
        for (let k = 0; k < b.runners.length; k++) {
          const r = b.runners[k]
          r.push(this.inject[b.cyls[k]] + 0.72 * r.outB, b.collectorOuts[k])
        }
      }
      if (this.ymerge) {
        // V6: 左右の管を Y 字で合流させて1本に
        const y = this.ymerge
        y.ins[0] = this.banks[0].pipe.outF
        y.ins[1] = this.banks[1].pipe.outF
        y.ins[2] = y.pipe.outB
        junction(y.areas, y.ins, y.outs)
        this.banks[0].pipe.push(this.banks[0].collectorOuts[this.banks[0].runners.length], y.outs[0])
        this.banks[1].pipe.push(this.banks[1].collectorOuts[this.banks[1].runners.length], y.outs[1])
        const back = this.mufflers[0].step(this.turbine(0, y.pipe.outF))
        y.pipe.push(y.outs[2], back)
        exhaust += this.mufflers[0].out
      } else {
        for (let bi = 0; bi < this.banks.length; bi++) {
          const b = this.banks[bi]
          const back = this.mufflers[bi].step(this.turbine(bi, b.pipe.outF))
          b.pipe.push(b.collectorOuts[b.runners.length], back)
          exhaust += this.mufflers[bi].out * this.bankGain[bi]
        }
      }
      // ---- 吸気 ----
      this.snorkel.pull()
      const box = this.airbox.tick(this.intakeInject)
      const snIn = box + 0.8 * this.snorkel.outB
      const arriving = this.snorkel.outF
      this.snorkel.push(snIn, -0.85 * arriving)
      const flow = arriving * 1.85
      let intake = (flow - this.intakeLast) * s.intake * (0.2 + 0.8 * load)
      this.intakeLast = flow
      // スロットルの風切り（踏み込み途中で空気が狭い所を通る「シュー」）
      intake += (this.rand() * 2 - 1) * 0.004 * s.intake * rev * (load > 0.05 && load < 0.7 ? 1 : 0.3)
      // ---- メカの音 ----
      let mech = 0
      for (const r of this.block) mech += r.tick(this.mechIn)
      mech += this.valve.tick(this.valveIn * (this.rand() - 0.5)) * 0.6
      this.mechIn = 0
      this.valveIn = 0
      // エンジン全体のざわめき（ピストン・チェーン・補機の細かい雑音。回転と踏み込みで大きくなる、600〜2500Hz）
      this.hum1 += ((this.rand() * 2 - 1) - this.hum1) * 0.25
      this.hum2 += (this.hum1 - this.hum2) * 0.25
      mech += (this.hum1 - this.hum2) * rev * (0.3 + 0.7 * load) * 0.6
      mech *= s.mech * 0.05
      // ---- ターボの音 ----
      let turbo = 0
      if (s.turbo) {
        const boost = Math.max(0, Math.min(1, (rpm - s.redline * 0.3) / (s.redline * 0.35))) * load
        this.turboSpool += (boost - this.turboSpool) * (boost > this.turboSpool ? 0.00006 : 0.00012)
        this.turboPhase += (2 * Math.PI * (1800 + 9000 * this.turboSpool)) / fs
        if (this.turboPhase > 2 * Math.PI) this.turboPhase -= 2 * Math.PI
        turbo = Math.sin(this.turboPhase) * 0.012 * this.turboSpool + (this.rand() - 0.5) * 0.004 * this.turboSpool
      }
      // ---- 車体を伝わる低い音 ----
      let body = 0
      if (s.body > 0) {
        // ガスのトルク: 爆発から約70°（クランク角）かけて押す山
        let tq = 0
        for (let ci = 0; ci < ncyl; ci++) {
          const a = this.torque[ci]
          if (a <= 0) continue
          let ang = this.crank - this.fire[ci].deg
          if (ang < 0) ang += 720
          if (ang < 70) tq += a * Math.sin((Math.PI * ang) / 70)
          else this.torque[ci] = 0
        }
        // 往復する部品の揺れ（回転数の2乗に比例）
        const th = (this.crank / 360) * 2 * Math.PI
        const r2 = rev * rev
        let sh = 0
        for (const [o, a] of this.shake) sh += a * Math.sin(o * th + 0.7 * o)
        const v = this.bodyLp2.tick(this.bodyLp1.tick(tq * 0.6 + sh * r2 * 0.8 * s.shake))
        // アイドリング・低負荷では弱く（爆発の力が小さく、マウントが揺れを吸う）、踏んで回すほど強く伝わる
        body = (v + this.boom.tick(v) * 0.15) * s.body * 0.12 * (0.15 + 0.85 * load) * (0.3 + 0.7 * rev)
      }
      // ---- 仕上げ（低すぎる音を切り、聞こえ方の上限で高い音を丸めて、なめらかに頭打ち） ----
      if (s.muffle > 0) {
        this.muffleLp += (exhaust - this.muffleLp) * this.muffleK
        exhaust = this.muffleLp + exhaust * s.muffleHf
      }
      const x = this.toneLp.tick(exhaust * 0.9 + intake + mech + turbo) + body
      this.hp = 0.997 * (this.hp + x - this.hpX)
      this.hpX = x
      this.lpOut += (this.hp - this.lpOut) * 0.62
      let y = this.lpOut * this.norm * s.level
      // 音の大きさの幅を縮める（コンプレッサー）。実際のエンジンはアイドリングと全開の高回転で 40dB 近く違い
      // （回転数の 3〜5 乗で大きくなる）、そのままだとアイドリングや巡航がほとんど聞こえないため、
      // 車内で聞こえる感じに近づけるよう、仕上がりのアイドリングが全開より約14dB小さくなる程度に幅を縮める（速く上がり、ゆっくり下がる）
      // 大きさの判定用（低すぎて耳にはあまり聞こえない 100Hz 以下を除いた音で測る）
      this.scHp = 0.987 * (this.scHp + y - this.scX)
      this.scX = y
      this.sc = this.scHp
      if (this.compress) {
        const pw = this.sc * this.sc
        this.env += (pw - this.env) * (pw > this.env ? this.atk : this.rel)
        const lvl = Math.sqrt(this.env) + 1e-6
        const g = Math.min(60, Math.max(0.6, Math.pow(lvl / 0.12, this.compExp)))
        this.cg += (g - this.cg) * (g < this.cg ? this.atk : this.rel)
        y *= this.cg
      }
      out[i] = Math.tanh(y * 2.2) / 2.2
    }
  }

  /** ターボ: タービンが排気の山をならす（高い音がこもる）。ターボでなければそのまま */
  private turbine(k: number, v: number): number {
    if (!this.s.turbo) return v
    this.turboLp[k] += (v - this.turboLp[k]) * (1 - 0.85 * this.s.turbineSmooth)
    return this.turboLp[k] * (1 - 0.25 * this.s.turbineSmooth)
  }

  /** 排気バルブが開いた: ブローダウンの山を作る */
  private onExhaust(ci: number, load: number, rev: number): void {
    const s = this.s
    // シリンダー内の圧力 ≒ 吸い込んだ空気の量（踏み込み）。高回転ほど燃え残りの圧力が高い
    // アイドリング（スロットル全閉）でも、シリンダーには大気圧の3割ほどの空気が入って燃える
    let amp = (0.3 + 0.7 * load) * (0.75 + 0.5 * rev)
    // 燃焼のばらつき（アイドリング・低負荷ほど大きい）
    amp *= 1 + this.gauss() * (0.05 + 0.1 * (1 - rev) * (1 - load)) * s.jitter
    // レブリミッター: 上限回転で全開なら、1回おきに燃料をカット（「ババババ」）
    if (this.rpmNow >= s.redline * 0.985 && load > 0.5) {
      this.limiterCut ^= 1
      if (this.limiterCut) amp *= 0.12
    }
    // アフターファイア: アクセルオフ・高回転で、たまに未燃ガスが排気管で燃える（「パンッ」）
    if (s.pops > 0 && load < 0.05 && rev > 0.35 && this.rand() < s.pops * 0.05 * this.popEnergy) {
      amp = 1.6 + this.rand()
      // 1回出ると次は出にくくなる（だんだん収まる）
      this.popEnergy *= 0.6
    }
    amp *= this.cylGain[ci]
    // 同じバンクの前の爆発から間がない（V8 のクロスプレーンで同じ側が 90° で続く）と、排気管にまだ前のガスが
    // 詰まっていて押し合うので弱くなる。左右のバンクで山の強さが不揃いになり、V8 の「ドロドロ」の元になる
    const bank = this.fire[ci].bank
    const close = Math.max(0, 1 - this.bankSince[bank] / 180)
    amp *= 1 - 0.55 * close * (0.4 + 0.6 * load)
    this.bankSince[bank] = 0
    this.pulses.push({ cyl: ci, age: -this.cylOffset[ci] - this.gauss() * 1.2 * s.jitter, amp, kind: 0 })
  }
}

/** 角度 a → b（720°で一周）の間に target を通ったか */
function crossed(a: number, b: number, target: number): boolean {
  return a <= b ? a < target && target <= b : target > a || target <= b
}
