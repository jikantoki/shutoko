/**
 * タイヤと路面の音（自分の車で聞こえる音。Web Audio で雑音から作る）。
 *
 * - 走行音: 「ゴー」という低い響き（車体を伝わる）と「シャー」というタイヤの溝の音。
 *   速いほど大きく・高い。車種で遮音と車体の響きが違う（高級ミニバンは静か、軽トラ・軽バンはこもって大きい）。
 *   濡れた路面では水を切る音（rainSound.ts）に置き換わるので少し下げる。トンネルでは壁から返って大きくなる
 * - スキール音: タイヤが滑り出すと鳴る「キーッ」。滑りが大きいほど低くざらつく。濡れていると鳴らない
 */
import type { CarModel } from '@shutoko/shared'
import { audioOut } from './audio.ts'
import { reverbInput, tunnelAcoustics } from './acoustics.ts'

export interface RoadProfile {
  /** 全体の大きさ（標準のセダン = 1） */
  gain: number
  /** 低い響きの中心（Hz）。箱型の車ほど低くこもる */
  body: number
  /** 溝の音の強さ */
  tread: number
}
const SEDAN: RoadProfile = { gain: 1, body: 150, tread: 0.5 }
const PROFILES: Partial<Record<CarModel, RoadProfile>> = {
  'sport-sedan': { gain: 1, body: 165, tread: 0.62 },
  matsuroku: { gain: 0.95, body: 160, tread: 0.55 },
  coupe: { gain: 1.2, body: 175, tread: 0.8 },
  'compact-sport': { gain: 1.2, body: 170, tread: 0.75 },
  'eco-car': { gain: 1.05, body: 150, tread: 0.5 },
  'compact-car': { gain: 1.15, body: 135, tread: 0.55 },
  kei: { gain: 1.3, body: 140, tread: 0.6 },
  'kei-round': { gain: 1.3, body: 140, tread: 0.6 },
  'kei-wagon': { gain: 1.35, body: 118, tread: 0.55 },
  'kei-truck': { gain: 1.6, body: 125, tread: 0.7 },
  'kei-van': { gain: 1.7, body: 105, tread: 0.6 },
  'kei-offroad': { gain: 1.6, body: 120, tread: 1.1 },
  'kei-special': { gain: 1.25, body: 145, tread: 0.65 },
  'kei-basic': { gain: 1.4, body: 140, tread: 0.6 },
  minivan: { gain: 1.05, body: 115, tread: 0.45 },
  'luxury-minivan': { gain: 0.65, body: 105, tread: 0.3 },
  'one-box': { gain: 1.45, body: 98, tread: 0.55 },
  bike: { gain: 0.45, body: 190, tread: 0.7 },
  'super-bike': { gain: 0.45, body: 190, tread: 0.7 },
  moped: { gain: 0.35, body: 200, tread: 0.5 },
}
export const roadProfile = (model: CarModel): RoadProfile => PROFILES[model] ?? SEDAN

/** 走行音の大きさと高さ。kmh = 速さ、wet = 濡れ（0〜1）、tunnel = トンネルの度合い（0〜1） */
export function roadLevels(kmh: number, p: RoadProfile, wet: number, tunnel: number) {
  const v = Math.min(1.8, Math.max(0, Math.abs(kmh) - 4) / 100)
  const echo = 1 + tunnel * 0.4
  return {
    body: Math.pow(v, 1.25) * p.gain * 0.5 * echo,
    bodyHz: p.body * (0.8 + 0.35 * v),
    tread: Math.pow(v, 1.7) * p.gain * p.tread * 0.2 * (1 - 0.6 * wet) * echo,
    treadHz: 620 + 560 * v,
  }
}

/** スキール音の大きさと高さ。slip = PlayerCar.slip（1 を越えると滑っている）、speed = m/s */
export function squealLevels(slip: number, speed: number, wet: number) {
  const over = Math.max(0, Math.min(1, (slip - 0.92) / 1.3))
  const moving = Math.max(0, Math.min(1, (speed - 4) / 8))
  return { gain: Math.sqrt(over) * moving * (1 - 0.92 * wet) * 0.2, hz: 1040 - 330 * over, rough: 0.2 + 0.8 * over }
}

function noiseSource(c: BaseAudioContext, seconds: number, seed: number): AudioBufferSourceNode {
  const n = Math.round(c.sampleRate * seconds)
  const buf = c.createBuffer(1, n, c.sampleRate)
  const d = buf.getChannelData(0)
  let r = seed >>> 0
  for (let i = 0; i < n; i++) {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    d[i] = ((r >>> 0) / 4294967296) * 2 - 1
  }
  const src = c.createBufferSource()
  src.buffer = buf
  src.loop = true
  return src
}

export function createRoadGraph(c: BaseAudioContext, dest: AudioNode) {
  const src = noiseSource(c, 3.1, 0x51ed270b)
  const node = (type: BiquadFilterType, f: number, q: number) => {
    const b = c.createBiquadFilter()
    b.type = type
    b.frequency.value = f
    b.Q.value = q
    return b
  }
  const zero = () => {
    const g = c.createGain()
    g.gain.value = 0
    return g
  }
  const out = zero()
  out.connect(dest)
  const body = node('bandpass', 150, 0.7)
  const bodyLp = node('lowpass', 420, 0.5)
  const bodyG = zero()
  src.connect(body)
  body.connect(bodyLp)
  bodyLp.connect(bodyG)
  bodyG.connect(out)
  const tread = node('bandpass', 800, 0.9)
  const treadG = zero()
  src.connect(tread)
  tread.connect(treadG)
  treadG.connect(out)
  src.start(0, Math.random() * 3)
  return {
    out,
    set(kmh: number, p: RoadProfile, wet: number, tunnel: number, volume: number, t: number) {
      const l = roadLevels(kmh, p, wet, tunnel)
      bodyG.gain.setTargetAtTime(l.body, t, 0.08)
      body.frequency.setTargetAtTime(l.bodyHz, t, 0.15)
      treadG.gain.setTargetAtTime(l.tread, t, 0.08)
      tread.frequency.setTargetAtTime(l.treadHz, t, 0.15)
      out.gain.setTargetAtTime(volume, t, 0.1)
    },
    stop(t: number) {
      out.gain.setTargetAtTime(0, t, 0.05)
      src.stop(t + 0.3)
    },
  }
}

/** 走行音（WindSound が風切り音と一緒に鳴らす） */
export class RoadSound {
  private graph: ReturnType<typeof createRoadGraph> | null = null
  private reverb: AudioNode | null = null

  update(kmh: number, model: CarModel, wet: number, volume: number): void {
    const a = audioOut()
    if (!a) return
    if (volume <= 0) {
      this.stop()
      return
    }
    if (!this.graph) this.graph = createRoadGraph(a.ctx, a.master)
    this.graph.set(kmh, roadProfile(model), wet, tunnelAcoustics(), volume, a.ctx.currentTime)
    const r = reverbInput()
    if (r && r !== this.reverb) {
      this.graph.out.connect(r)
      this.reverb = r
    }
  }

  stop(): void {
    const g = this.graph
    const a = audioOut()
    if (!g) return
    this.graph = null
    this.reverb = null
    if (a) g.stop(a.ctx.currentTime)
    setTimeout(() => g.out.disconnect(), 500)
  }
}

/** タイヤのスキール音。Game から毎フレーム update を呼ぶ（つなぎ方は docs/driving-simulation.md） */
export class SquealSound {
  private nodes: { a: OscillatorNode; b: OscillatorNode; noise: AudioBufferSourceNode; band: BiquadFilterNode; tone: GainNode; hiss: GainNode; out: GainNode } | null = null
  private idle = 0

  update(slip: number, speed: number, wet: number, volume: number): void {
    const o = audioOut()
    if (!o) return
    const l = squealLevels(slip, Math.abs(speed), wet)
    const gain = l.gain * volume
    const t = o.ctx.currentTime
    if (gain < 0.002) {
      if (!this.nodes) return
      this.nodes.out.gain.setTargetAtTime(0, t, 0.05)
      // しばらく鳴らなければ部品を片付ける
      if (this.idle === 0) this.idle = t
      else if (t - this.idle > 2) this.stop()
      return
    }
    this.idle = 0
    if (!this.nodes) {
      const c = o.ctx
      const a = c.createOscillator()
      const b = c.createOscillator()
      a.type = 'sawtooth'
      b.type = 'triangle'
      const noise = noiseSource(c, 1.3, 0x3c6ef372)
      const band = c.createBiquadFilter()
      band.type = 'bandpass'
      band.Q.value = 5
      const tone = c.createGain()
      const hiss = c.createGain()
      const out = c.createGain()
      out.gain.value = 0
      a.connect(tone)
      b.connect(tone)
      tone.connect(band)
      noise.connect(hiss)
      hiss.connect(band)
      band.connect(out)
      out.connect(o.master)
      const r = reverbInput()
      if (r) out.connect(r)
      a.start()
      b.start()
      noise.start()
      this.nodes = { a, b, noise, band, tone, hiss, out }
    }
    const n = this.nodes
    n.a.frequency.setTargetAtTime(l.hz, t, 0.04)
    n.b.frequency.setTargetAtTime(l.hz * 1.043, t, 0.06)
    n.band.frequency.setTargetAtTime(l.hz * 1.1, t, 0.05)
    n.tone.gain.setTargetAtTime(0.5, t, 0.05)
    n.hiss.gain.setTargetAtTime(l.rough * 2.2, t, 0.05)
    n.out.gain.setTargetAtTime(gain, t, 0.04)
  }

  stop(): void {
    const n = this.nodes
    if (!n) return
    this.nodes = null
    this.idle = 0
    n.a.stop()
    n.b.stop()
    n.noise.stop()
    n.out.disconnect()
  }
}
