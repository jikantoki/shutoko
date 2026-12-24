/**
 * 雨の音（自分の車の中・まわりで聞こえる音。Web Audio で雑音と雨粒の波形から作る）。
 *
 * - 「ザー」: 街に降る雨の雑音（高めの帯域）と、遠くの低いうなり
 * - 屋根・ガラスに当たる雨粒: 「パラパラ」という細かい粒（2〜5.5kHz の短い響き）と、
 *   ときどき「ボツッ」という大粒（0.7〜1.6kHz）。波形をあらかじめ作ってループで鳴らす
 * - 濡れた路面をタイヤが跳ね上げる「シャー」: 路面が濡れている間（雨が止んでもしばらく）、速いほど大きく高い
 * - 強い風（突風）で雨の音が少し強まる。トンネルの中ではほぼ聞こえない。バイクは屋根がないので粒の音が弱い
 * 雨の降り方（0〜1）・路面の濡れ（0〜1）は Game の rainBlend・wetBlend をそのまま使う
 */
import type { CarModel } from '@shutoko/shared'
import { audioOut } from './audio.ts'
import { setTunnelAcoustics } from './acoustics.ts'

/** 雨粒が当たる音の波形（seconds 秒、1秒あたり rate 粒、響きの高さ fLo〜fHi、減衰 tau 秒） */
function dropsWave(sampleRate: number, seconds: number, rate: number, fLo: number, fHi: number, tau: number, seed: number): Float32Array<ArrayBuffer> {
  let r = seed >>> 0 || 1
  const rand = () => {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    return (r >>> 0) / 4294967296
  }
  const n = Math.round(sampleRate * seconds)
  const out = new Float32Array(n)
  const count = Math.round(rate * seconds)
  for (let k = 0; k < count; k++) {
    const at = Math.floor(rand() * n)
    // 粒の大きさはばらばら（小さい粒が多い）
    const amp = Math.pow(rand(), 2.2) * 0.9 + 0.1
    const f = fLo + (fHi - fLo) * rand()
    const tt = tau * (0.6 + rand() * 0.8)
    const len = Math.round(sampleRate * tt * 6)
    const ph = rand() * 6.28
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate
      // 当たった瞬間のカチッ（ごく短い雑音）＋響き
      const v = Math.exp(-t / (tt * 0.25)) * (rand() * 2 - 1) * 0.6 + Math.exp(-t / tt) * Math.sin(2 * Math.PI * f * t + ph)
      out[(at + i) % n] += amp * v
    }
  }
  let peak = 0
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]))
  for (let i = 0; i < n; i++) out[i] /= peak || 1
  return out
}

/** 雨の音の部品をつなぐ（AudioContext でも OfflineAudioContext でも使える） */
export function createRainGraph(c: BaseAudioContext, dest: AudioNode) {
  const loop = (data: Float32Array<ArrayBuffer>) => {
    const buf = c.createBuffer(1, data.length, c.sampleRate)
    buf.copyToChannel(data, 0)
    const s = c.createBufferSource()
    s.buffer = buf
    s.loop = true
    return s
  }
  // 白い雑音（3.7秒）
  const nlen = Math.round(c.sampleRate * 3.7)
  const noiseData = new Float32Array(nlen)
  let r = 0x9e3779b9
  for (let i = 0; i < nlen; i++) {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    noiseData[i] = ((r >>> 0) / 4294967296) * 2 - 1
  }
  const noise = loop(noiseData)
  // 細かい粒（長さを変えて繰り返しを目立たなくする）と大粒
  const fine = loop(dropsWave(c.sampleRate, 4.3, 260, 2000, 5500, 0.0012, 11))
  const heavy = loop(dropsWave(c.sampleRate, 3.1, 14, 700, 1600, 0.004, 23))
  const filter = (type: BiquadFilterType, f: number, q: number, g = 0) => {
    const b = c.createBiquadFilter()
    b.type = type
    b.frequency.value = f
    b.Q.value = q
    b.gain.value = g
    return b
  }
  const gain = () => {
    const g = c.createGain()
    g.gain.value = 0
    return g
  }
  const out = gain()
  out.connect(dest)
  // ザー
  const hissHp = filter('highpass', 500, 0.7)
  const hissPk = filter('peaking', 3500, 0.8, 4)
  const hissLp = filter('lowpass', 9000, 0.6)
  const hiss = gain()
  noise.connect(hissHp)
  hissHp.connect(hissPk)
  hissPk.connect(hissLp)
  hissLp.connect(hiss)
  hiss.connect(out)
  // 遠くの低いうなり
  const roarLp = filter('lowpass', 380, 0.6)
  const roar = gain()
  noise.connect(roarLp)
  roarLp.connect(roar)
  roar.connect(out)
  // 屋根・ガラスの粒
  const fineHp = filter('highpass', 900, 0.7)
  const fineG = gain()
  fine.connect(fineHp)
  fineHp.connect(fineG)
  fineG.connect(out)
  const heavyG = gain()
  heavy.connect(heavyG)
  heavyG.connect(out)
  // タイヤの跳ね上げ
  const sprayBp = filter('bandpass', 2500, 0.6)
  const sprayLp = filter('lowpass', 7000, 0.5)
  const spray = gain()
  noise.connect(sprayBp)
  sprayBp.connect(sprayLp)
  sprayLp.connect(spray)
  spray.connect(out)
  const off = Math.random()
  noise.start(0, off * 3.7)
  fine.start(0, off * 4.3)
  heavy.start(0, off * 3.1)
  return {
    out,
    /**
     * rain = 雨の降り方（0〜1）、wet = 路面の濡れ（0〜1）、kmh = 車の速さ、gust = 瞬間風速（m/s）、
     * tunnel = トンネルの中の度合い（0〜1）、bike = バイクか、volume = 音量、t = 時刻
     */
    set(rain: number, wet: number, kmh: number, gust: number, tunnel: number, bike: boolean, volume: number, t: number) {
      const open = 1 - 0.95 * Math.max(0, Math.min(1, tunnel))
      const wind = 1 + Math.min(0.4, gust / 30)
      const speed = Math.abs(kmh)
      // 走ると当たる粒が増える（前から当たる）
      const hit = 1 + Math.min(1, speed / 100) * 0.6
      hiss.gain.setTargetAtTime(rain * 0.17 * wind * open, t, 0.2)
      roar.gain.setTargetAtTime(rain * 0.18 * open, t, 0.2)
      fineG.gain.setTargetAtTime(rain * (bike ? 0.2 : 0.6) * hit * wind * open, t, 0.2)
      heavyG.gain.setTargetAtTime(rain * (bike ? 0.15 : 0.45) * hit * open, t, 0.2)
      fine.playbackRate.setTargetAtTime(1 + Math.min(0.25, speed / 400), t, 0.3)
      // 跳ね上げ: 濡れているほど・速いほど大きい（10km/h から）
      const sp = Math.min(1.6, Math.pow(Math.max(0, speed - 10) / 80, 1.3))
      spray.gain.setTargetAtTime(wet * sp * 0.45 * open, t, 0.15)
      sprayBp.frequency.setTargetAtTime(1500 + speed * 18, t, 0.2)
      // ほかの音（エンジン・風）と釣り合う大きさに
      out.gain.setTargetAtTime(volume * 0.4, t, 0.1)
    },
    stop(t: number) {
      out.gain.cancelScheduledValues(t)
      out.gain.setTargetAtTime(0, t, 0.05)
      noise.stop(t + 0.3)
      fine.stop(t + 0.3)
      heavy.stop(t + 0.3)
    },
  }
}

let wetNow = 0
/** 最後に渡された路面の濡れ（0〜1。走行音が水を切る音と入れ替わるのに使う） */
export function roadWetness(): number {
  return wetNow
}

/** 自分の車で聞こえる雨の音（毎フレーム update。雨も濡れもないときは止めておく） */
export class RainSound {
  private graph: ReturnType<typeof createRainGraph> | null = null

  update(rain: number, wet: number, kmh: number, gust: number, tunnel: number, model: CarModel, volume: number): void {
    const a = audioOut()
    // 毎フレームのトンネルの度合いと路面の濡れは、雨が降っていなくてもここに来る。
    // 残響と走行音へも伝える
    wetNow = wet
    setTunnelAcoustics(tunnel, a?.ctx, a?.master)
    if (!a) return
    if (volume <= 0 || (rain < 0.01 && wet < 0.01)) {
      this.stop()
      return
    }
    if (!this.graph) this.graph = createRainGraph(a.ctx, a.master)
    this.graph.set(rain, wet, kmh, gust, tunnel, model === 'bike' || model === 'super-bike' || model === 'moped', volume, a.ctx.currentTime)
  }

  stop(): void {
    const g = this.graph
    if (!g) return
    this.graph = null
    const a = audioOut()
    if (a) g.stop(a.ctx.currentTime)
    setTimeout(() => g.out.disconnect(), 500)
  }
}
