/**
 * 効果音（クラクション・バック中の警告音・エンジン音・MOBとの衝突音）。Web Audio で音を作る（音声ファイルは使わない）。
 *
 * 日本の乗用車のクラクションは、2つの音（約 415Hz と 495Hz）を重ねた「プー」という音。
 * 音の高さは設定で変えられる（300〜1000Hz の50Hz刻み、1〜3音の重ね合わせ）。
 * 種類は2つ。渦巻きホーンはノコギリ波＋オクターブ上の倍音で厚く鳴らす。
 * 平型ホーン（安物の円盤型）は、本物の鳴り方をまねて波形を作る（flatHornWave）:
 *   電磁石で引かれた振動板が、1周期ごとに鉄心に「カチッ」と当たる。その衝撃で振動板とホーンの円盤が
 *   高い音（約1.3k・2.4k・3.4k・5.2kHz）で短く鳴り、これが基音の周期で繰り返されて「ビーッ」という
 *   ざらついた金属的な音になる。安物は当たり方が毎回少しずつ違う（周期と強さのゆらぎ、ときどき二度当たり）ので、
 *   そのざらつきも入れる。振動板そのものの往復（基音と低い倍音）は弱めに混ぜる
 * ほかの車の音は、その車の場所から聞こえるように立体音響（PannerNode）で鳴らす。聞く位置はカメラ。
 *
 * ブラウザは、画面をクリック・タップするかキーを押すまで音を出させないので、
 * 最初の操作で AudioContext を作る（それまでの音は鳴らさない）。
 */
import type * as THREE from 'three'
import engineWorkletUrl from './vehicles/engineWorklet.ts?worker&url'
import { ENGINES, Gearbox, exhaustSpecOf, type EngineSpec } from './vehicles/engine.ts'
import { reverbInput } from './acoustics.ts'
import type { HornType } from '@shutoko/shared'

let ctx: AudioContext | null = null
let master: GainNode | null = null

/**
 * マスター出力の安全弁（ソフトクリップ）。|x| ≤ 0.8 はそのまま通し、それ以上は
 * tanh でなめらかに頭を抑えて最大でも約0.945に収める。エンジン・走行音・雨・風・
 * クラクション・トンネル残響など全部の合計が destination で硬く割れる（クリッピング）のを
 * 防ぐための最後の段で、通常の音量では音に触れない。
 * DynamicsCompressor はメイクアップゲインで全体を持ち上げてしまうため使わない。
 * oversample は補間のはね返りでピークが曲線の上限を超えることがあるので付けない
 * （実測は docs/r3-muse-tunnel-audio-fix.md）
 */
export function masterSafetyCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1024)
  for (let i = 0; i < curve.length; i++) {
    const x = i / (curve.length / 2 - 0.5) - 1
    const ax = Math.abs(x)
    curve[i] = ax <= 0.8 ? x : Math.sign(x) * (0.8 + 0.18 * Math.tanh((ax - 0.8) / 0.18))
  }
  return curve
}

function unlock(): void {
  try {
    if (!ctx) {
      ctx = new AudioContext()
      master = ctx.createGain()
      master.gain.value = 0.9
      const safety = ctx.createWaveShaper()
      safety.curve = masterSafetyCurve()
      master.connect(safety)
      safety.connect(ctx.destination)
    }
    if (ctx.state === 'suspended') void ctx.resume()
  } catch {
    // 音が使えない環境ではそのまま無音で遊べるようにする
  }
}
if (typeof window !== 'undefined') {
  for (const ev of ['keydown', 'pointerdown', 'touchstart']) window.addEventListener(ev, unlock, { passive: true })
}

/** 音が鳴らせる状態なら AudioContext と出力先（ほかのファイルの音用） */
export function audioOut(): { ctx: AudioContext; master: GainNode } | null {
  return ctx && master && ctx.state === 'running' ? { ctx, master } : null
}

/** 聞く位置（カメラ）を合わせる（毎フレーム） */
export function updateListener(camera: THREE.Camera): void {
  if (!ctx || ctx.state !== 'running') return
  const l = ctx.listener
  const e = camera.matrixWorld.elements
  const t = ctx.currentTime
  // 前 = -z 列、上 = y 列
  if (l.positionX) {
    l.positionX.setValueAtTime(e[12], t)
    l.positionY.setValueAtTime(e[13], t)
    l.positionZ.setValueAtTime(e[14], t)
    l.forwardX.setValueAtTime(-e[8], t)
    l.forwardY.setValueAtTime(-e[9], t)
    l.forwardZ.setValueAtTime(-e[10], t)
    l.upX.setValueAtTime(e[4], t)
    l.upY.setValueAtTime(e[5], t)
    l.upZ.setValueAtTime(e[6], t)
  } else {
    l.setPosition(e[12], e[13], e[14])
    l.setOrientation(-e[8], -e[9], -e[10], e[4], e[5], e[6])
  }
}

/**
 * 平型ホーンの波形（1回分。ループして鳴らす）。f0 = 基音（Hz）。
 * 1周期ごとに振動板が当たる衝撃で、いくつかの高い共振（減衰する正弦波）を鳴らし、
 * 振動板の往復（少し角ばった三角波）を重ねて、最後に少しひずませる。
 * ループのつなぎ目で音が切れないよう、はみ出した余韻は先頭に回して足す
 */
export function flatHornWave(sampleRate: number, f0: number, seconds = 1.2, seed = 1): Float32Array<ArrayBuffer> {
  let r = seed >>> 0 || 1
  const rand = () => {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    return (r >>> 0) / 4294967296
  }
  const n = Math.round(sampleRate * seconds)
  const out = new Float32Array(n)
  // 振動板とホーンの円盤の共振（Hz, 減衰の時定数 s, 強さ）
  const modes: [number, number, number][] = [
    [1300, 0.0032, 0.55],
    [2400, 0.0026, 1.0],
    [3400, 0.0016, 0.7],
    [5200, 0.0009, 0.3],
  ]
  const ringLen = Math.round(sampleRate * 0.012)
  const hit = (at: number, amp: number) => {
    for (const [f, tau, a] of modes) {
      // 当たるたびに共振の位相・周波数が少しずれる
      const ff = f * (1 + (rand() - 0.5) * 0.02)
      const ph = rand() * 0.3
      for (let i = 0; i < ringLen; i++) {
        const t = i / sampleRate
        const v = amp * a * Math.exp(-t / tau) * Math.sin(2 * Math.PI * ff * t + ph)
        out[(at + i) % n] += v
      }
    }
  }
  // 周期ごとの衝撃（ゆらぎつき）
  const period = sampleRate / f0
  let pos = 0
  const marks: number[] = []
  while (pos < n) {
    const at = Math.round(pos)
    marks.push(at)
    const amp = 0.85 + rand() * 0.3
    hit(at, amp)
    // 安物のざらつき: ときどき半周期あとに弱く二度当たり
    if (rand() < 0.18) hit(Math.round(pos + period * (0.45 + rand() * 0.1)), 0.25 + rand() * 0.15)
    pos += period * (1 + (rand() - 0.5) * 0.012)
  }
  // 振動板の往復（衝撃の位置に合わせた、角ばった三角波）。基音と低い倍音を足す
  for (let k = 0; k < marks.length; k++) {
    const a = marks[k], b = k + 1 < marks.length ? marks[k + 1] : n
    const len = b - a
    for (let i = 0; i < len; i++) {
      const u = i / len
      // 0〜0.35 で一気に戻り、残りでゆっくり引かれる
      const tri = u < 0.35 ? 1 - (u / 0.35) * 2 : -1 + ((u - 0.35) / 0.65) * 2
      out[(a + i) % n] += 0.42 * Math.max(-0.8, Math.min(0.8, tri * 1.2))
    }
  }
  // 直流を除き、少しひずませて大きさをそろえる
  let mean = 0
  for (let i = 0; i < n; i++) mean += out[i]
  mean /= n
  let peak = 0
  for (let i = 0; i < n; i++) {
    out[i] = Math.tanh((out[i] - mean) * 1.4)
    peak = Math.max(peak, Math.abs(out[i]))
  }
  for (let i = 0; i < n; i++) out[i] /= peak || 1
  return out
}

const flatBuffers = new Map<number, AudioBuffer>()
function flatHornBuffer(c: AudioContext, f0: number): AudioBuffer {
  let b = flatBuffers.get(f0)
  if (!b) {
    const data = flatHornWave(c.sampleRate, f0, 1.2, Math.round(f0 * 7919))
    b = c.createBuffer(1, data.length, c.sampleRate)
    b.copyToChannel(data, 0)
    flatBuffers.set(f0, b)
  }
  return b
}

/**
 * クラクションのエコー（ビルに跳ね返る音）。全部のクラクションで1つを共有する。
 * 0.11秒と0.23秒あとの2つのはね返りに、少しずつ弱くなる繰り返しを足し、高い音を削って遠くの壁っぽくする
 */
let hornEchoIn: GainNode | null = null
function hornEcho(): GainNode | null {
  if (!ctx || !master) return null
  if (hornEchoIn) return hornEchoIn
  const input = ctx.createGain()
  input.gain.value = 1
  const tone = ctx.createBiquadFilter()
  tone.type = 'lowpass'
  tone.frequency.value = 2200
  tone.Q.value = 0.5
  const wet = ctx.createGain()
  wet.gain.value = 0.26
  const d1 = ctx.createDelay(1)
  d1.delayTime.value = 0.11
  const d2 = ctx.createDelay(1)
  d2.delayTime.value = 0.23
  const g2 = ctx.createGain()
  g2.gain.value = 0.6
  const fb = ctx.createGain()
  fb.gain.value = 0.3
  input.connect(tone)
  tone.connect(d1)
  tone.connect(d2)
  d1.connect(wet)
  d2.connect(g2)
  g2.connect(wet)
  // 繰り返し（だんだん弱くなる）
  d2.connect(fb)
  fb.connect(d1)
  wet.connect(master)
  hornEchoIn = input
  return input
}

/** クラクション1つ分（鳴らしている間だけ音の部品を持つ） */
export class Horn {
  private nodes: {
    // base = 何音目の倍音か、ratio = 基音に対する倍率。平型は波形のループ（buf = 作ったときの基音）
    oscs: { osc: OscillatorNode | AudioBufferSourceNode; base: number; ratio: number; buf?: number }[]
    gain: GainNode
    panner: PannerNode | null
  } | null = null

  private freqs: number[]
  private type: HornType

  /** positional: その車の場所から聞こえるようにする（ほかの車）。false なら自分の車（そのまま聞こえる） */
  constructor(private positional: boolean, private volume = 0.32, freqs: number[] = [400, 500], type: HornType = 'spiral') {
    this.freqs = freqs.length ? [...freqs] : [400, 500]
    this.type = type
  }

  /** 音の高さだけを変える（種類はそのまま） */
  setFreqs(freqs: number[]): void {
    this.setSound(freqs, this.type)
  }

  /** 音の高さと種類を変える（鳴らしている最中ならその場で反映。音の数や種類が変わる場合は鳴り直しになる） */
  setSound(freqs: number[], type: HornType): void {
    if (!freqs.length) return
    if (type === this.type && freqs.length === this.freqs.length && freqs.every((f, i) => f === this.freqs[i])) return
    const sameShape = type === this.type && freqs.length === this.freqs.length
    this.freqs = [...freqs]
    this.type = type
    if (this.nodes && ctx) {
      if (sameShape) {
        const t = ctx.currentTime
        for (const v of this.nodes.oscs) {
          if (v.osc instanceof OscillatorNode) v.osc.frequency.setTargetAtTime(this.freqs[v.base] * v.ratio, t, 0.02)
          else v.osc.playbackRate.setTargetAtTime(this.freqs[v.base] / (v.buf ?? this.freqs[v.base]), t, 0.02)
        }
      } else {
        // 音の数や種類が変わったら作り直す（位置は呼び出し側が次フレームで合わせ直す）
        const p = this.nodes.panner
        const x = p?.positionX?.value ?? 0
        const y = (p?.positionY?.value ?? 0.8) - 0.8
        const z = p?.positionZ?.value ?? 0
        this.stop()
        this.start(x, y, z)
      }
    }
  }

  get playing(): boolean {
    return this.nodes !== null
  }

  start(x = 0, y = 0, z = 0): void {
    if (this.nodes || !ctx || !master || ctx.state !== 'running') return
    const t = ctx.currentTime
    const flat = this.type === 'flat'
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, t)
    // 音の数が多いほど1音あたりを小さくして、全体の音量がそろうようにする。
    // 平型は高い音が強く耳につくので少し小さく、立ち上がりは速く（振動板がすぐ当たり始める）
    const level = this.volume * Math.sqrt(2 / this.freqs.length) * (flat ? 0.62 : 1)
    gain.gain.linearRampToValueAtTime(level, t + (flat ? 0.01 : 0.015))
    // 渦巻き: 高い音を削ってこもった厚い音。平型: 波形に音色が入っているので、低すぎる音と高すぎる音だけ削る
    const tone = ctx.createBiquadFilter()
    if (flat) {
      tone.type = 'bandpass'
      tone.frequency.value = 1500
      tone.Q.value = 0.35
    } else {
      tone.type = 'lowpass'
      tone.frequency.value = 2400
      tone.Q.value = 0.8
    }
    const oscs: { osc: OscillatorNode | AudioBufferSourceNode; base: number; ratio: number; buf?: number }[] = []
    const addOsc = (base: number, ratio: number, wave: OscillatorType, amp: number) => {
      const o = ctx!.createOscillator()
      o.type = wave
      const f = this.freqs[base] * ratio
      if (flat) {
        o.frequency.setValueAtTime(f, t)
      } else {
        // 鳴り始めに少しだけ音程が上がる（振動板の立ち上がり）
        o.frequency.setValueAtTime(f * 0.97, t)
        o.frequency.linearRampToValueAtTime(f, t + 0.04)
      }
      const g = ctx!.createGain()
      g.gain.value = amp
      o.connect(g)
      g.connect(tone)
      o.start(t)
      oscs.push({ osc: o, base, ratio })
    }
    this.freqs.forEach((f, i) => {
      if (flat) {
        // 平型: 本物の鳴り方をまねた波形をループで鳴らす（音ごとにループの始まりをずらして重ならないように）
        const src = ctx!.createBufferSource()
        const buf = flatHornBuffer(ctx!, f)
        src.buffer = buf
        src.loop = true
        // 鳴り始めは振動板の振れが小さく、少し高めに速く当たる
        src.playbackRate.setValueAtTime(1.015, t)
        src.playbackRate.linearRampToValueAtTime(1, t + 0.05)
        const g = ctx!.createGain()
        g.gain.value = 0.8
        src.connect(g)
        g.connect(tone)
        src.start(t, (i * 0.37 + Math.random() * 0.5) % buf.duration)
        oscs.push({ osc: src, base: i, ratio: 1, buf: f })
      } else {
        // 渦巻き: ノコギリ波（倍音豊か）＋オクターブ上を弱く重ねて厚くする
        addOsc(i, 1, 'sawtooth', 0.62)
        addOsc(i, 2, 'triangle', 0.18)
      }
    })
    tone.connect(gain)
    let panner: PannerNode | null = null
    if (this.positional) {
      panner = ctx.createPanner()
      panner.panningModel = 'equalpower'
      panner.distanceModel = 'inverse'
      panner.refDistance = 6
      panner.rolloffFactor = 1.2
      panner.maxDistance = 400
      gain.connect(panner)
      panner.connect(master)
    } else {
      gain.connect(master)
    }
    // 少しだけエコーをかける（鳴らしている場所から聞こえる音をそのまま送る）
    const echo = hornEcho()
    if (echo) (panner ?? gain).connect(echo)
    const tunnel = reverbInput()
    if (tunnel) (panner ?? gain).connect(tunnel)
    this.nodes = { oscs, gain, panner }
    this.move(x, y, z)
  }

  /** 鳴らしている車の位置を合わせる */
  move(x: number, y: number, z: number): void {
    const p = this.nodes?.panner
    if (!p || !ctx) return
    if (p.positionX) {
      const t = ctx.currentTime
      p.positionX.setValueAtTime(x, t)
      p.positionY.setValueAtTime(y + 0.8, t)
      p.positionZ.setValueAtTime(z, t)
    } else {
      p.setPosition(x, y + 0.8, z)
    }
  }

  stop(): void {
    const n = this.nodes
    if (!n || !ctx) return
    this.nodes = null
    const t = ctx.currentTime
    n.gain.gain.cancelScheduledValues(t)
    n.gain.gain.setValueAtTime(n.gain.gain.value, t)
    n.gain.gain.linearRampToValueAtTime(0, t + 0.06)
    for (const v of n.oscs) v.osc.stop(t + 0.08)
    setTimeout(() => {
      n.gain.disconnect()
      n.panner?.disconnect()
    }, 200)
  }

  /**
   * 決まった長さで鳴らす（MOB のクラクション）。pattern は [鳴らす秒, 休む秒, 鳴らす秒, ...]
   * 例: [0.18, 0.12, 0.7] = 「プッ、プー」
   */
  beep(pattern: number[], x: number, y: number, z: number): void {
    let at = 0
    pattern.forEach((len, i) => {
      if (i % 2 === 0) {
        setTimeout(() => this.start(x, y, z), at * 1000)
        setTimeout(() => this.stop(), (at + len) * 1000)
      }
      at += len
    })
  }
}

/**
 * バック中の警告音（「ピー、ピー」という断続音）。
 * 実物のバックブザーは約1kHzの純音に近い音を、鳴らす・休むを繰り返す。
 * このゲームには R ギアの状態がなく、止まった状態からブレーキを踏むと後退するので、
 * 呼び出し側が「実際に後退しているか」で鳴らす・止めるを切り替える。
 * 音量はクラクション（0.32）より控えめ。positional ならその車の場所から聞こえる（ほかのプレイヤー）。
 * update を毎フレーム呼ぶ前提で、少し先までの「ピー」を予約しておく。
 */
export class ReverseBeeper {
  private nodes: {
    osc: OscillatorNode
    harm: OscillatorNode
    gate: GainNode
    vol: GainNode
    panner: PannerNode | null
  } | null = null
  /** 次の「ピー」を鳴らし始める時刻（AudioContext の時刻） */
  private nextOn = 0

  constructor(private positional: boolean) {}

  get playing(): boolean {
    return this.nodes !== null
  }

  /**
   * active = 後退しているか。volume = 設定の音量（0〜1。0 で鳴らさない）。
   * x/y/z は車の位置（positional のときだけ使う）
   */
  update(active: boolean, volume: number, x = 0, y = 0, z = 0): void {
    if (!active || volume <= 0) {
      this.stop()
      return
    }
    if (!ctx || !master || ctx.state !== 'running') return
    const t = ctx.currentTime
    if (!this.nodes) {
      const osc = ctx.createOscillator()
      osc.type = 'sine'
      osc.frequency.value = 1050
      // 少しだけ倍音を足して、純音だけの頼りなさをなくす（耳につくほどは足さない）
      const harm = ctx.createOscillator()
      harm.type = 'sine'
      harm.frequency.value = 2100
      const harmGain = ctx.createGain()
      harmGain.gain.value = 0.18
      const gate = ctx.createGain()
      gate.gain.value = 0
      const vol = ctx.createGain()
      vol.gain.value = 0.16 * volume
      osc.connect(gate)
      harm.connect(harmGain)
      harmGain.connect(gate)
      gate.connect(vol)
      let panner: PannerNode | null = null
      if (this.positional) {
        panner = ctx.createPanner()
        panner.panningModel = 'equalpower'
        panner.distanceModel = 'inverse'
        panner.refDistance = 5
        panner.rolloffFactor = 1.2
        panner.maxDistance = 250
        vol.connect(panner)
        panner.connect(master)
      } else {
        vol.connect(master)
      }
      osc.start(t)
      harm.start(t)
      this.nodes = { osc, harm, gate, vol, panner }
      this.nextOn = t + 0.02
    }
    const n = this.nodes
    n.vol.gain.setTargetAtTime(0.16 * volume, t, 0.03)
    if (n.panner) {
      if (n.panner.positionX) {
        n.panner.positionX.setValueAtTime(x, t)
        n.panner.positionY.setValueAtTime(y + 0.8, t)
        n.panner.positionZ.setValueAtTime(z, t)
      } else {
        n.panner.setPosition(x, y + 0.8, z)
      }
    }
    // 0.35秒鳴らして0.35秒休む「ピー、ピー」を、少し先まで予約する
    if (this.nextOn < t) this.nextOn = t + 0.02
    while (this.nextOn < t + 0.25) {
      const on = this.nextOn
      const off = on + 0.35
      const g = n.gate.gain
      g.setValueAtTime(0, on)
      g.linearRampToValueAtTime(1, on + 0.012)
      g.setValueAtTime(1, off - 0.012)
      g.linearRampToValueAtTime(0, off)
      this.nextOn = on + 0.7
    }
  }

  stop(): void {
    const n = this.nodes
    if (!n || !ctx) return
    this.nodes = null
    const t = ctx.currentTime
    // 予約済みの「ピー」も含めてすぐ止める（後退をやめたら鳴り続けない）
    n.gate.gain.cancelScheduledValues(t)
    n.gate.gain.setValueAtTime(n.gate.gain.value, t)
    n.gate.gain.linearRampToValueAtTime(0, t + 0.03)
    n.osc.stop(t + 0.06)
    n.harm.stop(t + 0.06)
    setTimeout(() => {
      n.vol.disconnect()
      n.panner?.disconnect()
    }, 200)
  }
}

/** 設定画面の試聴（選んだ音を0.8秒だけ鳴らす） */
export function previewHorn(freqs: number[], type: HornType = 'spiral'): void {
  unlock()
  if (!ctx) return
  const play = () => {
    const horn = new Horn(false, 0.32, freqs, type)
    horn.start()
    setTimeout(() => horn.stop(), 800)
  }
  if (ctx.state === 'running') play()
  else void ctx.resume().then(play).catch(() => {})
}

// ---------------------------------------------------------------
// MOBとの衝突音（クラッシュ音）
// ---------------------------------------------------------------

/**
 * 衝突音の波形（1回分）。intensity = ぶつかった強さ（0〜1）、light = 自転車・バイク相手の軽い音。
 * 実物の衝突音は、車体の潰れる低い衝撃（数十Hzの減衰振動）に、板金や部品が壊れる
 * 短い雑音のバースト（バリバリ）と金属の共振が重なったもの。強くぶつかるほど
 * 低い衝撃が大きく長くなり、破砕のバーストと共振が増えて、ガラスの割れる高い音も混ざる。
 * 弱い接触は短い「コツン」だけになる。毎回少し違う音になるよう乱数で散らす
 */
export function crashWave(sampleRate: number, intensity: number, light = false, seed = 1): Float32Array<ArrayBuffer> {
  let r = seed >>> 0 || 1
  const rand = () => {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    return (r >>> 0) / 4294967296
  }
  const i = Math.max(0, Math.min(1, intensity))
  const seconds = light ? 0.3 + 0.4 * i : 0.4 + 0.8 * i
  const n = Math.round(sampleRate * seconds)
  const out = new Float32Array(n)
  // 減衰振動を足す（衝突の瞬間に作るので、サンプルごとに sin/exp を呼ばず漸化式で回す）
  const ring = (at: number, f: number, tau: number, amp: number, ph = 0) => {
    const len = Math.min(n - at, Math.round(sampleRate * tau * 4.5))
    if (len <= 0) return
    const a = Math.exp(-1 / (tau * sampleRate))
    const w = (2 * Math.PI * f) / sampleRate
    const cw = a * Math.cos(w), sw = a * Math.sin(w)
    let re = Math.cos(ph), im = Math.sin(ph)
    for (let k = 0; k < len; k++) {
      out[at + k] += amp * im
      const nre = re * cw - im * sw
      im = re * sw + im * cw
      re = nre
    }
  }
  // 車体の潰れる低い衝撃（強いほど低く長く。自転車相手は弱く高め）
  const f0 = light ? 130 - 40 * i : 88 - 34 * i
  const tau0 = (light ? 0.03 : 0.055) + 0.13 * i
  const amp0 = light ? 0.45 : 1
  ring(0, f0, tau0, amp0)
  ring(0, f0 * 2.02, tau0 * 0.7, amp0 * 0.35, 0.4)
  // 板金・部品の破砕（短い雑音のバースト。前半に集中し、強いほど数と広がりが増える）
  const bursts = Math.round((light ? 4 : 7) + (light ? 18 : 42) * i)
  const spread = 0.025 + 0.3 * i
  const decay = Math.exp(-1 / (0.004 * sampleRate))
  for (let b = 0; b < bursts; b++) {
    const at = Math.round(-Math.log(1 - rand() * 0.96) * spread * sampleRate)
    const len = Math.min(n - at, Math.round(sampleRate * (0.003 + rand() * 0.014)))
    if (len <= 0) continue
    let amp = (0.25 + rand() * 0.75) * (light ? 0.5 : 0.8) * Math.exp(-at / sampleRate / (spread * 2.2))
    let prev = 0
    for (let k = 0; k < len; k++) {
      // 差分で低い成分を削って「バリッ」とした質感にする
      const white = rand() * 2 - 1
      out[at + k] += amp * (white - prev * 0.72)
      prev = white
      amp *= decay
    }
  }
  // 金属の共振（部品・パネルの鳴り。強いほど本数が増える）
  const modes = 3 + Math.round(7 * i)
  const logLo = Math.log(light ? 900 : 600)
  for (let m = 0; m < modes; m++) {
    const f = Math.exp(logLo + rand() * (Math.log(3600) - logLo))
    ring(Math.round(rand() * 0.03 * sampleRate), f, 0.02 + rand() * 0.07, (0.1 + rand() * 0.3) * (light ? 0.7 : 1), rand() * 6.28)
  }
  // ガラスの割れる音（強い衝突だけ。高い短い響きを少し遅れて散らす）
  if (!light && i > 0.5) {
    const shards = Math.round(6 + 16 * (i - 0.5) * 2)
    for (let s = 0; s < shards; s++) {
      ring(
        Math.round((0.02 + rand() * 0.28 * i) * sampleRate),
        3800 + rand() * 3400,
        0.008 + rand() * 0.022,
        0.05 + rand() * 0.13,
      )
    }
  }
  // 直流を除き、少しひずませて（tanh の近似）大きさをそろえる
  let mean = 0
  for (let k = 0; k < n; k++) mean += out[k]
  mean /= n
  let peak = 0
  for (let k = 0; k < n; k++) {
    const x = (out[k] - mean) * 1.25
    out[k] = x / (1 + Math.abs(x))
    const av = Math.abs(out[k])
    if (av > peak) peak = av
  }
  const inv = 1 / (peak || 1)
  for (let k = 0; k < n; k++) out[k] *= inv
  return out
}

/**
 * MOBにぶつかったときの音を鳴らす。speed = 近づく速さ（m/s）、light = 自転車・バイク相手。
 * 音量・長さ・音色は強さで変える: 時速約3kmの接触は小さな「コツン」、
 * 時速50km級の衝突は大きく長い「ドン＋バリバリ＋ガラス」になる。
 * 自分の車の衝突なので立体音響にはせず、そのまま聞こえる形にする（クラクションと同じ）。
 * 専用の音量設定は足さず固定（自分のクラクションと同じ扱い）
 */
export function playCrash(speed: number, light = false): void {
  if (!ctx || !master || ctx.state !== 'running') return
  // 近づく速さを対数で強さに直す（0.8m/s で 0、15m/s で 1）
  const i = Math.max(0, Math.min(1, Math.log(Math.max(speed, 0.8) / 0.8) / Math.log(15 / 0.8)))
  const data = crashWave(ctx.sampleRate, i, light, (Math.random() * 0xffffffff) >>> 0)
  const buf = ctx.createBuffer(1, data.length, ctx.sampleRate)
  buf.copyToChannel(data, 0)
  const src = ctx.createBufferSource()
  src.buffer = buf
  // 弱い接触はこもった音、強い衝突ほど高い成分まで出す
  const tone = ctx.createBiquadFilter()
  tone.type = 'lowpass'
  tone.frequency.value = 900 + 5200 * i
  tone.Q.value = 0.5
  const gain = ctx.createGain()
  gain.gain.value = (light ? 0.55 : 1) * (0.1 + 0.75 * Math.pow(i, 1.2))
  src.connect(tone)
  tone.connect(gain)
  gain.connect(master)
  // 街で跳ね返る分も少し足す（クラクションと共有のエコー）
  const echo = hornEcho()
  if (echo) gain.connect(echo)
  src.onended = () => {
    gain.disconnect()
    tone.disconnect()
  }
  src.start()
}

// ---------------------------------------------------------------
// エンジン音
// ---------------------------------------------------------------

/** エンジン音の波形を作るときの回転数（この回転数で再生速度 1） */
const ENGINE_BASE_RPM = 3000

/**
 * エンジン音の元の波形（燃焼の周期の 24 回分。ループして再生速度で回転数に合わせる）。
 * 1サイクル（クランク2回転 = 720°）の間に、気筒の数だけ排気の「ボッ」というパルスを鳴らす。
 *   パルス = 低い減衰振動（排気の塊）＋短い雑音。ディーゼルは高い打音（ガラガラ）も足す
 *   気筒ごとに強さを少し変える（同じエンジンでも気筒ごとの燃え方の差 → 3気筒の不揃いな音・V型の左右の差）。
 *   V8（クロスプレーン）は左右のバンクの順番が不揃い（右左右右左右左左）で、片側の排気が遅れて重なる
 *   サイクルごとに強さとタイミングを少しゆらす
 * 音色を決める共鳴（マフラー・吸気）は、再生側の固定のフィルター（EngineSound）でかける
 */
export function engineWave(sampleRate: number, cyl: number, layout: string, diesel: boolean, seed = 1): Float32Array<ArrayBuffer> {
  let r = seed >>> 0 || 1
  const rand = () => {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    return (r >>> 0) / 4294967296
  }
  const CYCLES = 24
  const cycle = 120 / ENGINE_BASE_RPM // 秒（720°）
  const n = Math.round(sampleRate * cycle * CYCLES)
  const out = new Float32Array(n)
  // 気筒ごとの強さ（燃え方の差）
  const perCyl: number[] = []
  for (let i = 0; i < cyl; i++) perCyl.push(1 - rand() * (cyl === 3 ? 0.22 : 0.1))
  // V8 クロスプレーン: 点火順に並べたときのバンク（R=0 / L=1）
  const v8bank = [0, 1, 0, 0, 1, 0, 1, 1]
  const pulseLen = Math.round(sampleRate * 0.012)
  const pulse = (at: number, amp: number, bright: number) => {
    const f = 140 + rand() * 30
    const ph = rand() * 6.28
    for (let i = 0; i < pulseLen; i++) {
      const t = i / sampleRate
      let v = Math.exp(-t / 0.0035) * Math.sin(2 * Math.PI * f * t + ph) * 1.0
      v += Math.exp(-t / 0.0012) * (rand() * 2 - 1) * 0.55 * bright
      if (diesel) v += Math.exp(-t / 0.0004) * (rand() * 2 - 1) * 0.9 * Math.sin(2 * Math.PI * 4200 * t)
      out[(at + i) % n] += amp * v
    }
  }
  for (let c = 0; c < CYCLES; c++) {
    const cycAmp = 0.92 + rand() * 0.16
    for (let k = 0; k < cyl; k++) {
      let t = (c + k / cyl) * cycle
      t += (rand() - 0.5) * cycle * 0.004
      let amp = cycAmp * perCyl[k] * (0.93 + rand() * 0.14)
      let bright = 1
      if (layout === 'v8cross') {
        // 片側のバンク（左）は排気の管が長く、少し遅れて少しこもる
        if (v8bank[k] === 1) {
          t += 0.0006
          amp *= 0.82
          bright = 0.6
        }
      } else if (layout === 'v' && k % 2 === 1) {
        amp *= 0.9
        t += 0.0003
      }
      pulse(Math.round(t * sampleRate), amp, bright)
    }
  }
  // 直流を除き、大きさをそろえる
  let mean = 0
  for (let i = 0; i < n; i++) mean += out[i]
  mean /= n
  let peak = 0
  for (let i = 0; i < n; i++) {
    out[i] = Math.tanh((out[i] - mean) * 0.9)
    peak = Math.max(peak, Math.abs(out[i]))
  }
  for (let i = 0; i < n; i++) out[i] /= peak || 1
  return out
}

/**
 * エンジン音の高い成分（吹き上がりの「クォーン」という音）の元の波形。engineWave と同じ長さ・同じ並びの燃焼の周期で、
 * 1回の燃焼ごとに鋭いパルス（燃焼の周期の倍音をたくさん含む）と、排気管・吸気の高い共鳴（2つ）を鳴らす。
 * ゆらしを小さくしてあるので、倍音がそろった音程のある音になり、再生速度（＝回転数）に合わせて音程が上がる。
 * highRes は 3000rpm のときの共鳴の高さ（Hz。気筒数・車種で変える）
 */
export function engineHighWave(sampleRate: number, cyl: number, layout: string, highRes: number, seed = 1): Float32Array<ArrayBuffer> {
  let r = seed >>> 0 || 1
  const rand = () => {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    return (r >>> 0) / 4294967296
  }
  const CYCLES = 24
  const cycle = 120 / ENGINE_BASE_RPM
  const n = Math.round(sampleRate * cycle * CYCLES)
  const out = new Float32Array(n)
  const v8bank = [0, 1, 0, 0, 1, 0, 1, 1]
  const len = Math.round(sampleRate * 0.008)
  const fA = highRes
  const fB = highRes * 2.3
  for (let c = 0; c < CYCLES; c++) {
    for (let k = 0; k < cyl; k++) {
      let t = (c + k / cyl) * cycle + (rand() - 0.5) * cycle * 0.001
      let amp = 0.95 + rand() * 0.1
      if (layout === 'v8cross' && v8bank[k] === 1) {
        t += 0.0006
        amp *= 0.8
      } else if (layout === 'v' && k % 2 === 1) amp *= 0.92
      const at = Math.round(t * sampleRate)
      const phA = rand() * 0.6
      for (let i = 0; i < len; i++) {
        const tt = i / sampleRate
        let v = Math.exp(-tt / 0.00015) * 0.8
        v += Math.exp(-tt / 0.0022) * Math.sin(2 * Math.PI * fA * tt + phA)
        v += Math.exp(-tt / 0.001) * Math.sin(2 * Math.PI * fB * tt) * 0.5
        out[(at + i) % n] += amp * v
      }
    }
  }
  let mean = 0
  for (let i = 0; i < n; i++) mean += out[i]
  mean /= n
  let peak = 0
  for (let i = 0; i < n; i++) {
    out[i] = Math.tanh((out[i] - mean) * 0.8)
    peak = Math.max(peak, Math.abs(out[i]))
  }
  for (let i = 0; i < n; i++) out[i] /= peak || 1
  return out
}

/** エンジン音に使う車の情報 */
export interface EngineSoundSpec {
  cyl: number
  layout: string
  diesel?: boolean
  turbo?: boolean
  redline: number
  /** 高い成分（吹き上がり）の強さ（1 が標準。バイクは強め、ディーゼルは弱め） */
  high?: number
}

/** 高い成分の共鳴の高さ（3000rpm のとき。気筒が少ないほど・回るエンジンほど高い） */
function highResOf(s: EngineSoundSpec): number {
  if (s.redline >= 10000) return 1250
  if (s.layout === 'v8cross') return 680
  if (s.cyl === 1) return 1150
  if (s.cyl === 3) return 1050
  if (s.cyl === 6) return 820
  return 920
}

/**
 * 従来のエンジン音の波形バッファ（車種の形ごとに1つだけ作って使い回す）。
 * 他車の音は最大12台分を同時に出すので、台ごとに波形を作り直すと
 * 車が入れ替わるたびに生成コスト（数十ms級）がかかる。同じ形の車は
 * 同じバッファを、再生位置（offset）だけずらして共有する
 */
const engineBuffers = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>()
function engineBuffer(c: BaseAudioContext, key: string, make: () => Float32Array<ArrayBuffer>): AudioBuffer {
  let perCtx = engineBuffers.get(c)
  if (!perCtx) engineBuffers.set(c, (perCtx = new Map()))
  let buf = perCtx.get(key)
  if (!buf) {
    const wave = make()
    buf = c.createBuffer(1, wave.length, c.sampleRate)
    buf.copyToChannel(wave, 0)
    perCtx.set(key, buf)
  }
  return buf
}

/** エンジン音の音の部品をつなぐ（AudioContext でも OfflineAudioContext でも使える） */
export function createEngineGraph(c: BaseAudioContext, dest: AudioNode, s: EngineSoundSpec, offset = 0) {
  const seed = s.cyl * 131 + (s.diesel ? 7 : 0)
  const makeSrc = (buf: AudioBuffer) => {
    const src = c.createBufferSource()
    src.buffer = buf
    src.loop = true
    return src
  }
  // 低い成分（排気の「ボボボ」）
  const src = makeSrc(
    engineBuffer(c, `low:${s.cyl}:${s.layout}:${s.diesel ? 1 : 0}`, () =>
      engineWave(c.sampleRate, s.cyl, s.layout, !!s.diesel, seed),
    ),
  )
  // 高い成分（吹き上がりの「クォーン」）。低い成分と同じ長さなので、同じ位置から同じ速さで回せば燃焼の周期がそろう
  const hiSrc = makeSrc(
    engineBuffer(c, `high:${s.cyl}:${s.layout}:${highResOf(s)}`, () =>
      engineHighWave(c.sampleRate, s.cyl, s.layout, highResOf(s), seed + 1),
    ),
  )
  const out = c.createGain()
  out.gain.value = 0
  // 排気: マフラーのこもり（低い山）と、踏み込みで動く高域のカット
  const low = c.createBiquadFilter()
  low.type = 'peaking'
  low.frequency.value = s.cyl >= 6 ? 150 : s.cyl === 1 ? 90 : s.cyl === 3 ? 110 : 130
  low.Q.value = 1.1
  low.gain.value = 7
  const exhaustLp = c.createBiquadFilter()
  exhaustLp.type = 'lowpass'
  exhaustLp.Q.value = 0.9
  exhaustLp.frequency.value = 800
  const hp = c.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 35
  src.connect(hp)
  hp.connect(low)
  low.connect(exhaustLp)
  exhaustLp.connect(out)
  // 吸気・メカの音（中高域）
  const bp = c.createBiquadFilter()
  bp.type = 'bandpass'
  bp.frequency.value = s.diesel ? 1800 : 1200
  bp.Q.value = 0.8
  const intake = c.createGain()
  intake.gain.value = 0.1
  hp.connect(bp)
  bp.connect(intake)
  intake.connect(out)
  // 高い成分: 低い所を切り、2〜3kHz を少し持ち上げ、回転と踏み込みで上の方を開く
  const hiHp = c.createBiquadFilter()
  hiHp.type = 'highpass'
  hiHp.frequency.value = 450
  hiHp.Q.value = 0.7
  const hiPeak = c.createBiquadFilter()
  hiPeak.type = 'peaking'
  hiPeak.frequency.value = 1900
  hiPeak.Q.value = 0.8
  hiPeak.gain.value = 4
  const hiLp = c.createBiquadFilter()
  hiLp.type = 'lowpass'
  hiLp.Q.value = 0.7
  hiLp.frequency.value = 2000
  const hiGain = c.createGain()
  hiGain.gain.value = 0
  hiSrc.connect(hiHp)
  hiHp.connect(hiPeak)
  hiPeak.connect(hiLp)
  hiLp.connect(hiGain)
  hiGain.connect(out)
  // ターボの音
  let turbo: OscillatorNode | null = null
  let turboGain: GainNode | null = null
  if (s.turbo) {
    turbo = c.createOscillator()
    turbo.type = 'sine'
    turbo.frequency.value = 3000
    turboGain = c.createGain()
    turboGain.gain.value = 0
    turbo.connect(turboGain)
    turboGain.connect(out)
    turbo.start()
  }
  out.connect(dest)
  const at = offset * (src.buffer!.duration)
  src.start(0, at)
  hiSrc.start(0, at)
  const high = s.high ?? 1
  return {
    out,
    /** rpm = 回転数、throttle = アクセル（0〜1）、dip = 変速ショック（0〜1）、volume = 音量、t = 時刻 */
    set(rpm: number, throttle: number, dip: number, volume: number, t: number) {
      const load = Math.max(0, Math.min(1, throttle))
      const rev = Math.min(1, rpm / s.redline)
      const rate = rpm / ENGINE_BASE_RPM
      src.playbackRate.setTargetAtTime(rate, t, 0.02)
      hiSrc.playbackRate.setTargetAtTime(rate, t, 0.02)
      // 踏むほど大きく、回るほど少し大きく。変速の瞬間は小さく
      const level = volume * (0.3 + 0.47 * load) * (0.55 + 0.45 * rev) * dip
      out.gain.setTargetAtTime(level, t, 0.04)
      // 踏むと排気の音が明るく（マフラーのこもりが抜ける）
      exhaustLp.frequency.setTargetAtTime(500 + 2200 * load * (0.4 + 0.6 * rev), t, 0.05)
      intake.gain.setTargetAtTime(0.08 + 0.5 * load * rev, t, 0.05)
      // 吹き上がり: 回転が上がるほど急に強く（回転の1.6乗）、踏むとさらに強く。離しても高回転なら少し残る
      const hi = high * Math.pow(rev, 1.6) * (0.25 + 0.75 * load) * 1.0
      hiGain.gain.setTargetAtTime(hi, t, 0.05)
      hiLp.frequency.setTargetAtTime(1500 + 7000 * rev * (0.35 + 0.65 * load), t, 0.05)
      if (turbo && turboGain) {
        const boost = Math.max(0, Math.min(1, (rpm - 2200) / 2500)) * load
        turbo.frequency.setTargetAtTime(2400 + rpm * 0.55, t, 0.15)
        turboGain.gain.setTargetAtTime(0.05 * boost, t, 0.25)
      }
    },
    stop(t: number) {
      out.gain.cancelScheduledValues(t)
      out.gain.setTargetAtTime(0, t, 0.05)
      src.stop(t + 0.3)
      hiSrc.stop(t + 0.3)
      turbo?.stop(t + 0.3)
    },
  }
}

/**
 * エンジン音の物理モデル（AudioWorklet）を読み込んだか。読めない環境
 * （http の LAN 接続など、安全な接続でない所）は従来の音になる。
 * 黙って古い音に落ちると気づけないので、落ちた理由はコンソールに出す
 * （Electron の app:// は secure: true を付け忘れるとここに落ちる）
 */
let engineWorklet: Promise<boolean> | null = null
function loadEngineWorklet(c: AudioContext): Promise<boolean> {
  if (!engineWorklet) {
    if (!c.audioWorklet || globalThis.isSecureContext === false) {
      console.warn(
        '[エンジン音] AudioWorklet が使えないため従来の音で鳴らします' +
          `（isSecureContext=${globalThis.isSecureContext}、audioWorklet=${c.audioWorklet ? 'あり' : 'なし'}）`,
      )
      engineWorklet = Promise.resolve(false)
    } else {
      engineWorklet = c.audioWorklet.addModule(engineWorkletUrl).then(
        () => true,
        (e) => {
          console.warn('[エンジン音] 物理モデルの読み込みに失敗したため従来の音で鳴らします', e)
          return false
        },
      )
    }
  }
  return engineWorklet
}

/** ターボの圧力が抜ける音（約0.25秒。高めの雑音がすぐ下がって消える） */
function blowOff(c: AudioContext, dest: AudioNode, volume: number): void {
  const n = Math.round(c.sampleRate * 0.28)
  const buf = c.createBuffer(1, n, c.sampleRate)
  const d = buf.getChannelData(0)
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1
  const t = c.currentTime
  const src = c.createBufferSource()
  src.buffer = buf
  const band = c.createBiquadFilter()
  band.type = 'bandpass'
  band.Q.value = 1.1
  band.frequency.setValueAtTime(4200, t)
  band.frequency.exponentialRampToValueAtTime(1300, t + 0.25)
  const g = c.createGain()
  g.gain.setValueAtTime(0, t)
  g.gain.linearRampToValueAtTime(volume, t + 0.012)
  g.gain.exponentialRampToValueAtTime(0.0008, t + 0.27)
  src.connect(band)
  band.connect(g)
  g.connect(dest)
  src.onended = () => g.disconnect()
  src.start(t)
}

/**
 * 自分の車のエンジン音（そのまま聞こえる。毎フレーム update で回転数・踏み込みを渡す）。
 * 基本は物理モデル（vehicles/engineSynth.ts を AudioWorklet で動かす）で、爆発の圧力の山を排気管・マフラーの中で
 * 行き来させて音を作る。AudioWorklet が使えない環境では、従来の作り方（波形のループの再生速度を回転数に比例させ、
 * 固定のフィルターで音色を付ける createEngineGraph）で鳴らす
 */
export class EngineSound {
  private graph: ReturnType<typeof createEngineGraph> | null = null
  private node: AudioWorkletNode | null = null
  private out: GainNode | null = null
  private limiter: DynamicsCompressorNode | null = null
  /** つないであるトンネルの残響（入ったときに1回だけつなぐ） */
  private reverb: AudioNode | null = null
  private lastLoad = 0
  private lastBlowAt = -10
  private spec: EngineSpec | null = null
  private key = ''
  /** none = まだ決めていない、loading = 物理モデルを読み込み中、worklet = 物理モデル、legacy = 従来の音 */
  private mode: 'none' | 'loading' | 'worklet' | 'legacy' = 'none'

  /** 車種が変わったら作り直す */
  setSpec(spec: EngineSpec): void {
    const key = JSON.stringify(exhaustSpecOf(spec)) + (spec.high ?? 1)
    this.spec = spec
    if (key === this.key) return
    this.key = key
    this.stop()
  }

  /** rpm = 回転数、load = 踏み込み（0〜1）、dip = 変速ショック（0〜1）、volume = 音量（0 で止める） */
  update(rpm: number, load: number, dip: number, volume: number): void {
    if (!ctx || !master || ctx.state !== 'running' || !this.spec) return
    if (volume <= 0) {
      this.stop()
      return
    }
    if (this.mode === 'none') {
      this.mode = 'loading'
      void loadEngineWorklet(ctx).then((ok) => {
        this.mode = ok ? 'worklet' : 'legacy'
      })
    }
    if (this.mode === 'loading') return
    const t = ctx.currentTime
    if (this.mode === 'legacy') {
      if (!this.graph) this.graph = createEngineGraph(ctx, master, this.spec, Math.random())
      // 従来の音でもトンネルの残響へ送る（物理モデル側と同じ。入ったときに1回だけつなぐ）
      const tunnel = reverbInput()
      if (tunnel && this.reverb !== tunnel) {
        this.graph.out.connect(tunnel)
        this.reverb = tunnel
      }
      this.graph.set(rpm, load, dip, volume, t)
      return
    }
    if (!this.node) {
      try {
        const spec = exhaustSpecOf(this.spec)
        this.node = new AudioWorkletNode(ctx, 'engine-synth', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          processorOptions: { spec, seed: Math.floor(Math.random() * 1e9) },
        })
        this.out = ctx.createGain()
        this.out.gain.value = 0
        this.node.connect(this.out)
        // 走行中は大きめ（200%）にするので、音割れしないよう最後に頭を抑える（リミッター）
        this.limiter = ctx.createDynamicsCompressor()
        this.limiter.threshold.value = -6
        this.limiter.knee.value = 4
        this.limiter.ratio.value = 20
        this.limiter.attack.value = 0.003
        this.limiter.release.value = 0.15
        this.out.connect(this.limiter)
        this.limiter.connect(master)
      } catch {
        this.node = null
        this.mode = 'legacy'
        return
      }
    }
    const tunnel = reverbInput()
    if (tunnel && this.limiter && this.reverb !== tunnel) {
      this.limiter.connect(tunnel)
      this.reverb = tunnel
    }
    // ターボ車: 高い回転で踏んでいた足を離す・変速すると、余った圧力が抜ける「プシュッ」
    if (this.spec.turbo && !this.spec.diesel && this.lastLoad > 0.6 && load < 0.25 && rpm > this.spec.redline * 0.5 && t - this.lastBlowAt > 0.5) {
      this.lastBlowAt = t
      blowOff(ctx, master, Math.min(1, volume) * 0.09)
    }
    // 踏んでいた量は少し覚えておく（足を離すのに数フレームかかっても気付けるように）
    this.lastLoad = Math.max(load, this.lastLoad - 0.04)
    if (load < 0.25) this.lastLoad = load
    const p = this.node.parameters
    p.get('rpm')?.setTargetAtTime(rpm, t, 0.02)
    p.get('load')?.setTargetAtTime(Math.max(0, Math.min(1, load)), t, 0.03)
    // 変速の瞬間は一瞬小さく（力が抜ける）。物理モデルの音は踏み込みで大きさが変わるので、ここは音量だけ
    this.out?.gain.setTargetAtTime(volume * dip * 2.6, t, 0.04)
  }

  stop(): void {
    if (!ctx) return
    const g = this.graph
    if (g) {
      this.graph = null
      this.reverb = null
      g.stop(ctx.currentTime)
      setTimeout(() => g.out.disconnect(), 500)
    }
    const n = this.node
    const o = this.out
    const l = this.limiter
    if (n && o) {
      this.node = null
      this.out = null
      this.limiter = null
      this.reverb = null
      o.gain.cancelScheduledValues(ctx.currentTime)
      o.gain.setTargetAtTime(0, ctx.currentTime, 0.05)
      setTimeout(() => {
        n.disconnect()
        o.disconnect()
        l?.disconnect()
      }, 400)
    }
  }
}

// ---------------------------------------------------------------
// ほかの車（MOB・他プレイヤー）のエンジン音
// ---------------------------------------------------------------

/** ほかの車のエンジン音が届く距離（m）。これより遠い車は鳴らさない */
export const OTHER_ENGINE_RANGE_M = 500
/**
 * 同時に鳴らす他車の上限（台）。500m以内には渋滞時で数百台いることもあるが、
 * 距離で減衰する音は近い数台が支配的で、遠い車を全部鳴らしても
 * ぼやけたうなりになるだけなので、近い順にこの台数だけ鳴らす。
 * 1台分は従来の波形グラフ（部品約14個）＋距離用フィルター・パン・音量で、
 * 12台でも部品は約200個。物理モデル（AudioWorklet）を12台分回すと
 * 音のスレッドが重くなるため、他車は従来の波形ループで鳴らす
 */
export const OTHER_ENGINE_MAX_VOICES = 12
/** 鳴らす車の選び直しの間隔（秒）。毎フレーム選び直すと入れ替わりが頻発して音が途切れる */
const OTHER_ENGINE_SELECT_SEC = 0.25
/** 音速（m/s。ドップラー効果用） */
const SOUND_SPEED = 343

/** 距離による音量（0〜1。500mで0になる直前まで小さく残る） */
export function otherEngineDistanceGain(distanceM: number): number {
  if (!(distanceM < OTHER_ENGINE_RANGE_M)) return 0
  const d = Math.max(0, distanceM)
  // 近くでは逆二乗に近い減衰、遠くでは500mの境目で急に切れないよう少しだけ絞る
  return Math.pow(10 / (10 + d), 0.9) * (1 - 0.55 * Math.pow(d / OTHER_ENGINE_RANGE_M, 4))
}

/** 距離によるこもり（ローパスの上限 Hz。遠いほど高い音が消える） */
export function otherEngineLowpassHz(distanceM: number): number {
  return 450 + 6500 * Math.exp(-Math.max(0, distanceM) / 180)
}

/**
 * 左右のパンの量（-1 = 左いっぱい、1 = 右いっぱい）。
 * dx/dz = 聞く位置から車への向き、fx/fz = 聞く向き（カメラの前方。水平成分、正規化済み）
 */
export function otherEnginePan(dx: number, dz: number, fx: number, fz: number): number {
  const len = Math.hypot(dx, dz)
  if (len < 1e-6) return 0
  // 前方の右 = (-fz, fx)。車への向きの右成分がそのまま左右の偏りになる
  const right = (dx * -fz + dz * fx) / len
  return Math.max(-1, Math.min(1, right)) * 0.85
}

/** ドップラー効果の音程の倍率（近づく車は高く、遠ざかる車は低く） */
export function otherEngineDoppler(
  dx: number,
  dz: number,
  sourceVx: number,
  sourceVz: number,
  listenerVx: number,
  listenerVz: number,
): number {
  const len = Math.hypot(dx, dz)
  if (len < 1e-6) return 1
  const ux = dx / len
  const uz = dz / len
  const sourceToward = -(sourceVx * ux + sourceVz * uz) // 車が聞く位置へ近づく速さ
  const listenerToward = listenerVx * ux + listenerVz * uz // 聞く位置が車へ近づく速さ
  const f = (SOUND_SPEED + listenerToward) / Math.max(SOUND_SPEED - sourceToward, 50)
  return Math.max(0.85, Math.min(1.18, f))
}

/** 他車エンジン音の候補1台分（MOB・他プレイヤー共通の形） */
export interface OtherEngineSource {
  /** 車の識別子（MOB は 'mob:番号'、他プレイヤーは 'player:番号'） */
  key: string
  /** 車種名（ENGINES のキー。truck / bus は専用の仕様で鳴らす） */
  model: string
  x: number
  y: number
  z: number
  /** 速度（m/s。向きつき） */
  vx: number
  vz: number
  /** ブレーキ中か（分かれば。踏み込みの推定に使う） */
  braking?: boolean
}

/** 聞く位置（カメラ）とその動き */
export interface OtherEngineListener {
  x: number
  y: number
  z: number
  /** 前方（水平成分、正規化済み） */
  fx: number
  fz: number
  vx: number
  vz: number
}

/** トラック・バス（プレイヤー車種にない）のエンジン。ディーゼルの低い回転で鳴らす */
const TRUCK_ENGINE: EngineSpec = {
  cyl: 6, layout: 'inline', idle: 650, redline: 2600, gears: [15, 30, 50, 75, 105, 135],
  diesel: true, turbo: true, high: 0.3, name: '大型ディーゼル',
}
const BUS_ENGINE: EngineSpec = {
  cyl: 6, layout: 'inline', idle: 650, redline: 2400, gears: [20, 40, 65, 95, 125],
  diesel: true, turbo: true, high: 0.25, name: 'バス用ディーゼル',
}

function otherEngineSpec(model: string): EngineSpec {
  if (model === 'truck') return TRUCK_ENGINE
  if (model === 'bus') return BUS_ENGINE
  return (ENGINES as Record<string, EngineSpec>)[model] ?? ENGINES.sedan
}

/** 車種ごとの大きさの倍率（バイク・トラック・バスは大きめ、軽は控えめ） */
function otherEngineLevel(model: string): number {
  if (model === 'bike' || model === 'super-bike') return 1.25
  if (model === 'truck') return 1.3
  if (model === 'bus') return 1.25
  if (model.startsWith('kei')) return 0.85
  return 1
}

interface OtherVoice {
  key: string
  model: string
  graph: ReturnType<typeof createEngineGraph>
  gain: GainNode
  tone: BiquadFilterNode
  panner: StereoPannerNode
  gearbox: Gearbox
  /** 出し始めのフェード（0〜1） */
  fade: number
  prevSpeed: number
  accel: number
}

/**
 * ほかの車（MOB・他プレイヤー）のエンジン音。
 * 500m以内の車から近い順に最大12台を選び、従来の波形ループ（createEngineGraph）で
 * 鳴らす。距離で音量とこもり（ローパス）、左右の位置でパン（StereoPannerNode）、
 * 近づく・遠ざかる速さで音程（ドップラー）を変える。
 * 回転数は車種ごとの疑似AT（Gearbox）に速度を入れて推定し、踏み込みは
 * 加速度から推定する（MOB・他プレイヤーのアクセルは同期されていないため）。
 * 選び直しは0.25秒ごとで、今鳴っている車は少し優遇して入れ替わりの途切れを防ぐ
 */
export class OtherEngineSounds {
  private voices = new Map<string, OtherVoice>()
  private selectIn = 0
  private active = new Map<string, OtherEngineSource>()

  /** 今鳴らしている台数（確認用） */
  get voiceCount(): number {
    return this.voices.size
  }

  update(
    dt: number,
    listener: OtherEngineListener,
    sources: readonly OtherEngineSource[],
    volume: number,
  ): void {
    if (!ctx || !master || ctx.state !== 'running' || volume <= 0) {
      if (this.voices.size) this.stop()
      return
    }
    this.selectIn -= dt
    if (this.selectIn <= 0) {
      this.selectIn = OTHER_ENGINE_SELECT_SEC
      this.select(listener, sources)
    }
    // 今鳴らしている車の最新の位置・速度を引く（候補は毎フレーム作り直される）
    this.active.clear()
    for (const s of sources) if (this.voices.has(s.key)) this.active.set(s.key, s)
    const t = ctx.currentTime
    for (const [key, v] of this.voices) {
      const s = this.active.get(key)
      if (!s || s.model !== v.model) {
        // 候補から消えた（500mの外・切断等）、または車種が変わったら止める
        // （車種が変わった場合は次の選び直しで新しい音で始まる）
        this.release(key, v)
        continue
      }
      const dx = s.x - listener.x
      const dy = s.y - listener.y
      const dz = s.z - listener.z
      const dist = Math.hypot(dx, dy, dz)
      if (dist >= OTHER_ENGINE_RANGE_M + 20) {
        this.release(key, v)
        continue
      }
      // 回転数・踏み込みの推定（速度と加速度から）
      const speed = Math.hypot(s.vx, s.vz)
      if (dt > 0) {
        const accel = (speed - v.prevSpeed) / dt
        v.accel += (Math.max(-4, Math.min(4, accel)) - v.accel) * Math.min(1, dt * 3)
      }
      v.prevSpeed = speed
      const throttle = s.braking
        ? 0
        : speed < 0.5
          ? 0.12
          : Math.max(0.08, Math.min(1, 0.22 + v.accel * 0.28))
      v.gearbox.update(dt, speed, throttle)
      const doppler = otherEngineDoppler(dx, dz, s.vx, s.vz, listener.vx, listener.vz)
      v.fade = Math.min(1, v.fade + dt / 0.35)
      // 後ろの車は少し小さく（ステレオでは前後が分からないぶんの手がかり）
      const len = Math.hypot(dx, dz)
      const forwardDot = len > 1e-6 ? (dx * listener.fx + dz * listener.fz) / len : 1
      const behind = forwardDot < 0 ? 1 + 0.25 * forwardDot : 1
      const gain =
        volume * otherEngineLevel(v.model) * otherEngineDistanceGain(dist) * behind * v.fade
      v.graph.set(v.gearbox.rpm * doppler, v.gearbox.load, v.gearbox.shiftDip, 0.9, t)
      v.gain.gain.setTargetAtTime(gain, t, 0.06)
      v.tone.frequency.setTargetAtTime(otherEngineLowpassHz(dist), t, 0.08)
      v.panner.pan.setTargetAtTime(otherEnginePan(dx, dz, listener.fx, listener.fz), t, 0.05)
    }
  }

  /** 鳴らす車を選び直す（近い順に最大12台。今鳴っている車は少し優遇） */
  private select(listener: OtherEngineListener, sources: readonly OtherEngineSource[]): void {
    const scored: { s: OtherEngineSource; score: number }[] = []
    for (const s of sources) {
      const dist = Math.hypot(s.x - listener.x, s.y - listener.y, s.z - listener.z)
      if (dist >= OTHER_ENGINE_RANGE_M) continue
      // 今鳴っている車は距離を少し短く見積もって、僅差での入れ替わりを防ぐ
      scored.push({ s, score: dist * (this.voices.has(s.key) ? 0.82 : 1) })
    }
    scored.sort((a, b) => a.score - b.score)
    const want = new Set(scored.slice(0, OTHER_ENGINE_MAX_VOICES).map((o) => o.s.key))
    for (const [key, v] of this.voices) {
      if (!want.has(key)) this.release(key, v)
    }
    for (const { s } of scored.slice(0, OTHER_ENGINE_MAX_VOICES)) {
      if (!this.voices.has(s.key)) this.startVoice(s)
    }
  }

  private startVoice(s: OtherEngineSource): void {
    if (!ctx || !master) return
    const spec = otherEngineSpec(s.model)
    const gain = ctx.createGain()
    gain.gain.value = 0
    const tone = ctx.createBiquadFilter()
    tone.type = 'lowpass'
    tone.Q.value = 0.5
    tone.frequency.value = otherEngineLowpassHz(100)
    const panner = ctx.createStereoPanner()
    tone.connect(gain)
    gain.connect(panner)
    panner.connect(master)
    const graph = createEngineGraph(ctx, tone, spec, Math.random())
    const gearbox = new Gearbox(spec)
    // 速度に合った段・回転数から始める（出始めに回転が跳ねないように）
    const kmh = Math.hypot(s.vx, s.vz) * 3.6
    let gear = spec.gears.findIndex((g) => kmh <= g)
    if (gear < 0) gear = spec.gears.length - 1
    gearbox.gear = gear + 1
    gearbox.rpm = Math.max(spec.idle, Math.min(spec.redline, (spec.redline * kmh) / spec.gears[gear]))
    this.voices.set(s.key, {
      key: s.key,
      model: s.model,
      graph,
      gain,
      tone,
      panner,
      gearbox,
      fade: 0,
      prevSpeed: Math.hypot(s.vx, s.vz),
      accel: 0,
    })
  }

  private release(key: string, v: OtherVoice): void {
    this.voices.delete(key)
    if (!ctx) return
    const t = ctx.currentTime
    v.gain.gain.cancelScheduledValues(t)
    v.gain.gain.setTargetAtTime(0, t, 0.05)
    v.graph.stop(t)
    setTimeout(() => {
      v.graph.out.disconnect()
      v.tone.disconnect()
      v.gain.disconnect()
      v.panner.disconnect()
    }, 500)
  }

  stop(): void {
    for (const [key, v] of [...this.voices]) this.release(key, v)
    this.selectIn = 0
  }
}
