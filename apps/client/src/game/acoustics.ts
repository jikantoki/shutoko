/**
 * 周りの空間の響き（トンネルの残響）。
 *
 * エンジン・タイヤ・クラクションの音を分けて送り、長さの違う4本の遅延を互いに混ぜながら
 * 繰り返す（フィードバック遅延網）。録音した響きを畳み込む方式より計算がずっと軽く、
 * スマホでも使える。トンネルの外では送りを 0 にし、しばらくしたら部品ごと切り離して
 * 計算もさせない。
 *
 * トンネルの度合いは毎フレーム RainSound.update に渡っている値（Game の tunnelBlend）を
 * そこから受け取る。Game が直接 setTunnelAcoustics を呼んでもよい
 */
interface Space {
  ctx: BaseAudioContext
  input: GainNode
  out: GainNode
}

/** 4本の遅延の長さ（秒）。トンネルの幅・高さを行き来する時間。割り切れない比にして金属的な響きを避ける */
export const TUNNEL_DELAYS = [0.0297, 0.0411, 0.0533, 0.0671]
/** 音が60dB小さくなるまでの時間（秒）。都市トンネルの実測の目安（1.5〜3秒）の短め */
export const TUNNEL_RT60 = 1.7

/** その長さの遅延を1周するごとの減り方（全部の遅延が同じ時間で消えるように） */
export function decayGain(delay: number, rt60 = TUNNEL_RT60): number {
  return Math.pow(10, (-3 * delay) / rt60)
}

export function createTunnelSpace(ctx: BaseAudioContext, dest: AudioNode): Space {
  const input = ctx.createGain()
  const out = ctx.createGain()
  input.gain.value = 0
  out.gain.value = 0.5
  // 送る音の低すぎる成分は濁るので落とす
  const hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = 110
  input.connect(hp)
  const lines = TUNNEL_DELAYS.map((t) => {
    const delay = ctx.createDelay(0.2)
    delay.delayTime.value = t
    // 壁に当たるたびに高い音から消えていく
    const damp = ctx.createBiquadFilter()
    damp.type = 'lowpass'
    damp.frequency.value = 2600
    damp.Q.value = 0.3
    const g = ctx.createGain()
    g.gain.value = decayGain(t)
    hp.connect(delay)
    delay.connect(damp)
    damp.connect(g)
    g.connect(out)
    return { delay, g }
  })
  // 混ぜ方: 自分以外へ -1/2、自分へ +1/2（大きさを変えない行列なので、減り方は decayGain だけで決まる）
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const m = ctx.createGain()
      m.gain.value = i === j ? 0.5 : -0.5
      lines[i].g.connect(m)
      m.connect(lines[j].delay)
    }
  }
  out.connect(dest)
  return { ctx, input, out }
}

let space: Space | null = null
let tunnel = 0
/** 送りを 0 にした時刻（響きが消えるのを待って切り離す） */
let quietAt = -1

/** トンネルの中の度合い（0〜1） */
export function tunnelAcoustics(): number {
  return tunnel
}

/** トンネルの度合いを合わせる（毎フレーム）。ctx・dest は audioOut() のもの */
export function setTunnelAcoustics(amount: number, ctx?: AudioContext, dest?: AudioNode): void {
  tunnel = Math.max(0, Math.min(1, amount))
  if (!ctx || !dest) return
  if (tunnel > 0.02) {
    if (!space || space.ctx !== ctx) space = createTunnelSpace(ctx, dest)
    if (quietAt === -2) space.out.connect(dest)
    quietAt = -1
    space.input.gain.setTargetAtTime(tunnel * 0.55, ctx.currentTime, 0.25)
  } else if (space) {
    if (quietAt === -1) {
      space.input.gain.setTargetAtTime(0, ctx.currentTime, 0.12)
      quietAt = ctx.currentTime
    } else if (quietAt >= 0 && ctx.currentTime - quietAt > TUNNEL_RT60 + 1) {
      space.out.disconnect()
      quietAt = -2
    }
  }
}

/** 響かせたい音のつなぎ先（トンネルに入ったことがなければ null。そのまま鳴らせばよい） */
export function reverbInput(): AudioNode | null {
  return space?.input ?? null
}
