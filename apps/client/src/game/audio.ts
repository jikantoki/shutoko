/**
 * 効果音（クラクション）。Web Audio で音を作る（音声ファイルは使わない）。
 *
 * 日本の乗用車のクラクションは、2つの音（約 415Hz と 495Hz）を重ねた「プー」という音。
 * 音の高さは設定で変えられる（300〜1200Hz の100Hz刻み、1〜3音の重ね合わせ）。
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
import type { HornType } from '@shutoko/shared'

let ctx: AudioContext | null = null
let master: GainNode | null = null

function unlock(): void {
  try {
    if (!ctx) {
      ctx = new AudioContext()
      master = ctx.createGain()
      master.gain.value = 0.9
      master.connect(ctx.destination)
    }
    if (ctx.state === 'suspended') void ctx.resume()
  } catch {
    // 音が使えない環境ではそのまま無音で遊べるようにする
  }
}
if (typeof window !== 'undefined') {
  for (const ev of ['keydown', 'pointerdown', 'touchstart']) window.addEventListener(ev, unlock, { passive: true })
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
