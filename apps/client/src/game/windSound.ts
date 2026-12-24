/**
 * 風の音と風切り音（自分の車の中・まわりで聞こえる音。Web Audio で雑音から作る）。
 *
 * - 時速30km以下: 風の音。風速（突風込み）が強いほど大きい。
 *   「ゴォー」という低いうなり、「サー」という雑音、強い風では建物の角などで鳴る「ヒュー」という笛のような音
 * - 時速30km以上: 車種ごとの風切り音。車と空気の速さの差（車の速さ＋向かい風の分）で大きさと高さが変わる。
 *   箱型の車（軽ワゴン・軽バン・ワンボックスなど）は大きく低め、スポーツ系は小さく高め、高級ミニバンは静か、
 *   古いセダンはドアのすき間の笛の音、軽トラは荷台のばたつき、バイクはヘルメットに当たる風で一番大きい。
 *   横風が強いと「ボボボ」というばたつき（バフェッティング）が強くなる
 * - 25〜35km/h で2つの音を入れ替える
 * - タイヤと路面の走行音（roadSound.ts）も、走っているときの音としてここで一緒に鳴らす（音量の設定も共通）
 * 物理（車の動き）には使わない
 */
import type { CarModel } from '@shutoko/shared'
import { audioOut } from './audio.ts'
import { RoadSound } from './roadSound.ts'
import { roadWetness } from './rainSound.ts'

/** 車種ごとの風切り音の特徴 */
export interface WindProfile {
  /** 全体の大きさ（1 が標準のセダン） */
  gain: number
  /** 「サー」という音の中心の高さ（100km/h のとき。Hz） */
  hiss: number
  /** 低い「ゴー」の強さ */
  rumble: number
  /** ばたつき（低い音が数Hzでゆれる）の強さ */
  buffet: number
  /** 笛のような音（ミラー・ルーフレール・ドアのすき間）の高さ（Hz。0 = なし）と強さ */
  whistleHz: number
  whistle: number
  /** 説明（設定画面・README 用） */
  name: string
}

const SEDAN: WindProfile = { gain: 1, hiss: 1800, rumble: 0.6, buffet: 0.2, whistleHz: 0, whistle: 0, name: '標準（なめらか）' }
const BOX: WindProfile = { gain: 1.3, hiss: 1300, rumble: 1, buffet: 0.45, whistleHz: 950, whistle: 0.15, name: '箱型（大きく低め・ミラーの笛）' }

export const WIND_PROFILES: Record<CarModel, WindProfile> = {
  sedan: SEDAN,
  'sedan-round': SEDAN,
  'sport-sedan': { gain: 0.9, hiss: 2300, rumble: 0.5, buffet: 0.15, whistleHz: 0, whistle: 0, name: 'スポーツ（小さく高め）' },
  'classic-sedan': { gain: 1.2, hiss: 1600, rumble: 0.7, buffet: 0.25, whistleHz: 1400, whistle: 0.28, name: '古いセダン（ドアのすき間の笛）' },
  matsuroku: { gain: 0.95, hiss: 2100, rumble: 0.55, buffet: 0.2, whistleHz: 0, whistle: 0, name: 'スポーツ寄り' },
  'compact-sport': { gain: 0.95, hiss: 2400, rumble: 0.5, buffet: 0.2, whistleHz: 0, whistle: 0, name: 'スポーツ（小さく高め）' },
  'eco-car': { gain: 0.9, hiss: 2000, rumble: 0.5, buffet: 0.15, whistleHz: 0, whistle: 0, name: '空力重視（静かめ）' },
  'compact-car': { gain: 1.1, hiss: 1700, rumble: 0.7, buffet: 0.3, whistleHz: 0, whistle: 0, name: 'コンパクト' },
  kei: { gain: 1.2, hiss: 1500, rumble: 0.8, buffet: 0.35, whistleHz: 0, whistle: 0, name: '軽（やや大きめ）' },
  'kei-round': { gain: 1.2, hiss: 1500, rumble: 0.8, buffet: 0.35, whistleHz: 0, whistle: 0, name: '軽（やや大きめ）' },
  'kei-wagon': BOX,
  'kei-truck': { gain: 1.5, hiss: 1200, rumble: 1.2, buffet: 0.75, whistleHz: 0, whistle: 0, name: '軽トラ（荷台のばたつき）' },
  'kei-van': BOX,
  'kei-offroad': { gain: 1.4, hiss: 1300, rumble: 1, buffet: 0.5, whistleHz: 1150, whistle: 0.3, name: '四角いオフロード（ルーフレールの笛）' },
  'kei-special': { gain: 1.1, hiss: 1900, rumble: 0.7, buffet: 0.3, whistleHz: 0, whistle: 0, name: '軽スポーツ' },
  'kei-basic': { gain: 1.25, hiss: 1500, rumble: 0.85, buffet: 0.35, whistleHz: 0, whistle: 0, name: '軽（やや大きめ）' },
  minivan: { ...BOX, gain: 1.15, whistle: 0.1 },
  'luxury-minivan': { gain: 0.75, hiss: 1500, rumble: 0.7, buffet: 0.25, whistleHz: 0, whistle: 0, name: '高級ミニバン（遮音で静か）' },
  'one-box': { ...BOX, gain: 1.4, buffet: 0.55 },
  taxi: { gain: 1.05, hiss: 1700, rumble: 0.65, buffet: 0.25, whistleHz: 0, whistle: 0, name: '標準' },
  coupe: { gain: 0.85, hiss: 2600, rumble: 0.45, buffet: 0.15, whistleHz: 0, whistle: 0, name: 'スポーツ（小さく高め）' },
  bike: { gain: 1.8, hiss: 1000, rumble: 1.6, buffet: 1, whistleHz: 0, whistle: 0, name: 'バイク（ヘルメットに当たる風）' },
  'super-bike': { gain: 1.8, hiss: 1000, rumble: 1.6, buffet: 1, whistleHz: 0, whistle: 0, name: 'バイク（ヘルメットに当たる風）' },
  moped: { gain: 1.7, hiss: 1000, rumble: 1.4, buffet: 0.9, whistleHz: 0, whistle: 0, name: '原付（ヘルメットに当たる風）' },
}

/** 風切り音（時速30km以上）の大きさ。風の音（時速30km以下）はそのまま */
const DRIVE_LEVEL = 0.3

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** 風の音の部品をつなぐ（AudioContext でも OfflineAudioContext でも使える） */
export function createWindGraph(c: BaseAudioContext, dest: AudioNode) {
  // 白い雑音（4秒をループ）
  const len = c.sampleRate * 4
  const buf = c.createBuffer(1, len, c.sampleRate)
  const d = buf.getChannelData(0)
  let r = 0x2545f491
  for (let i = 0; i < len; i++) {
    r ^= r << 13
    r ^= r >>> 17
    r ^= r << 5
    d[i] = ((r >>> 0) / 4294967296) * 2 - 1
  }
  const src = c.createBufferSource()
  src.buffer = buf
  src.loop = true
  const out = c.createGain()
  out.gain.value = 0
  out.connect(dest)
  const filter = (type: BiquadFilterType, f: number, q: number) => {
    const b = c.createBiquadFilter()
    b.type = type
    b.frequency.value = f
    b.Q.value = q
    return b
  }
  const gain = (v = 0) => {
    const g = c.createGain()
    g.gain.value = v
    return g
  }
  // 低い「ゴー」（ばたつきは LFO で大きさをゆらす）
  const rumbleLp = filter('lowpass', 140, 0.7)
  const rumbleLp2 = filter('lowpass', 220, 0.5)
  const rumble = gain()
  const buffetLfo = c.createOscillator()
  buffetLfo.frequency.value = 5
  const buffetDepth = gain()
  buffetLfo.connect(buffetDepth)
  buffetDepth.connect(rumble.gain)
  src.connect(rumbleLp)
  rumbleLp.connect(rumbleLp2)
  rumbleLp2.connect(rumble)
  rumble.connect(out)
  // 「サー」（中心が動く帯域）
  const hissBp = filter('bandpass', 1500, 0.55)
  const hissLp = filter('lowpass', 6000, 0.5)
  const hiss = gain()
  src.connect(hissBp)
  hissBp.connect(hissLp)
  hissLp.connect(hiss)
  hiss.connect(out)
  // 「ヒュー」（狭い帯域。高さがゆっくりゆれる）
  const whistleBp = filter('bandpass', 900, 22)
  const whistleBp2 = filter('bandpass', 900, 22)
  const whistle = gain()
  src.connect(whistleBp)
  whistleBp.connect(whistleBp2)
  whistleBp2.connect(whistle)
  whistle.connect(out)
  buffetLfo.start()
  src.start(0, Math.random() * 4)

  // 突風の細かいゆれ（サーバーから1秒ごとに届く風速の間を埋める）
  let flutter = 0
  let flutterTarget = 0
  let wander = 0
  return {
    out,
    /**
     * kmh = 車の速さ、gust = 瞬間風速（m/s）、head = 向かい風の成分（m/s。追い風は負）、cross = 横風の成分（m/s）、
     * p = 車種の特徴、volume = 音量、dt = 前の呼び出しからの時間、t = 時刻
     */
    set(kmh: number, gust: number, head: number, cross: number, p: WindProfile, volume: number, dt: number, t: number) {
      // 細かいゆれ（0.3〜1秒ごとに決め直す）
      if (Math.random() < dt * 2) flutterTarget = (Math.random() - 0.5) * 0.7
      flutter += (flutterTarget - flutter) * Math.min(1, dt * 3)
      wander += dt * (0.3 + gust * 0.02)
      const g = Math.max(0, gust * (1 + flutter))
      // ---- 風の音（止まっている・ゆっくりのとき） ----
      const slow = 1 - smooth(25, 35, kmh)
      const amb = Math.min(1.3, Math.pow(g / 14, 1.4)) * slow
      // ---- 風切り音（走っているとき） ----
      const fast = smooth(25, 35, kmh)
      const vrel = Math.max(0, kmh + head * 3.6)
      // 走っているときの風切り音は控えめに（以前の30%の大きさ）
      const drive = Math.min(2.2, Math.pow(vrel / 100, 2.2)) * fast * p.gain * DRIVE_LEVEL
      const crossK = Math.min(1, Math.abs(cross) / 10)
      // 低い「ゴー」
      const rumbleAmp = amb * 0.9 + drive * p.rumble * 0.55
      const buffet = amb * 0.25 + drive * (p.buffet + crossK * 0.5) * 0.4
      rumble.gain.setTargetAtTime(rumbleAmp, t, 0.08)
      buffetDepth.gain.setTargetAtTime(Math.min(rumbleAmp * 0.9, buffet), t, 0.1)
      buffetLfo.frequency.setTargetAtTime(3 + Math.min(6, vrel / 25) + Math.sin(wander * 1.7) * 1.2, t, 0.2)
      // 「サー」: 風だけのときは低め（300Hz前後）、走ると車種の高さへ。速いほど高い
      const hissHz = slow > 0.5 ? 280 + g * 22 + Math.sin(wander) * 60 : p.hiss * (0.65 + 0.35 * Math.min(1.6, vrel / 100))
      hissBp.frequency.setTargetAtTime(hissHz, t, 0.15)
      hiss.gain.setTargetAtTime(amb * 0.55 + drive * 0.35, t, 0.08)
      // 「ヒュー」: 風だけのときは強い風（6m/s 以上）で。走るときは車種に笛があれば 60km/h あたりから
      const ambWhistle = amb * smooth(6, 12, g) * 0.35
      const driveWhistle = p.whistleHz ? drive * p.whistle * smooth(55, 95, vrel) * 0.6 : 0
      const wHz = slow > 0.5 ? 650 + g * 25 + Math.sin(wander * 0.7) * 90 : (p.whistleHz || 900) * (0.85 + 0.25 * Math.min(1.5, vrel / 100))
      whistleBp.frequency.setTargetAtTime(wHz, t, 0.2)
      whistleBp2.frequency.setTargetAtTime(wHz, t, 0.2)
      whistle.gain.setTargetAtTime((ambWhistle + driveWhistle) * (1 + flutter), t, 0.1)
      out.gain.setTargetAtTime(volume, t, 0.1)
    },
    stop(t: number) {
      out.gain.cancelScheduledValues(t)
      out.gain.setTargetAtTime(0, t, 0.05)
      src.stop(t + 0.3)
      buffetLfo.stop(t + 0.3)
    },
  }
}

/** 自分の車で聞こえる風の音・風切り音（毎フレーム update） */
export class WindSound {
  private graph: ReturnType<typeof createWindGraph> | null = null
  private road = new RoadSound()

  update(kmh: number, gust: number, head: number, cross: number, model: CarModel, volume: number, dt: number): void {
    const a = audioOut()
    if (!a) return
    if (volume <= 0) {
      this.stop()
      return
    }
    this.road.update(kmh, model, roadWetness(), volume)
    if (!this.graph) this.graph = createWindGraph(a.ctx, a.master)
    this.graph.set(Math.abs(kmh), gust, head, cross, WIND_PROFILES[model] ?? WIND_PROFILES.sedan, volume, dt, a.ctx.currentTime)
  }

  stop(): void {
    this.road.stop()
    const g = this.graph
    const a = audioOut()
    if (!g) return
    this.graph = null
    if (a) g.stop(a.ctx.currentTime)
    setTimeout(() => g.out.disconnect(), 500)
  }
}
