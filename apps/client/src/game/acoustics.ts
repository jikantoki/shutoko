/**
 * 周りの空間の響き（トンネルの残響）。
 *
 * 【2026-12-27 無効化中】トンネルに入ると音が鳴らなくなったりおかしくなったりする
 * 不具合の原因が未特定のため、TUNNEL_REVERB_ENABLED=false で残響と走行音の
 * 壁反射ゲインを止め、トンネル内も普通の道路と同じ音にしている。
 * 原因が分かったらこのフラグを true に戻すだけで復活する。
 * トンネル判定自体（照明など）と雨音のトンネル減衰は反響ではないので残している。
 *
 * エンジン・タイヤ・クラクションの音を分けて送り、長さの違う4本の遅延を互いに混ぜながら
 * 繰り返す（フィードバック遅延網）。録音した響きを畳み込む方式より計算がずっと軽く、
 * スマホでも使える。トンネルの外では送りを 0 にし、しばらくしたら部品ごと切り離して
 * 計算もさせない。
 *
 * トンネルの度合いは毎フレーム RainSound.update に渡っている値（Game の tunnelBlend）を
 * そこから受け取る。Game が直接 setTunnelAcoustics を呼んでもよい
 *
 * 【安定性の注意】BiquadFilterNode の lowpass / highpass では Q の単位は dB で、
 * 線形Q = 10^(Q/20)。以前はダンピングのローパスに Q=0.3 と入れていたため線形Q≈1.035 となり、
 * 2600Hz のローパスが約1908Hz に 1.18倍（+1.45dB）のピークを持っていた。最短遅延の
 * decayGain(0.0297)=0.886 と掛けるとループ増幅率が 1.047 > 1 になり、1.7〜2.4kHz 付近が
 * 減衰せず自己増殖して、トンネル進入から数秒で金属的な共振・発振として育ち、走行音を
 * マスクして最後はクリッピング／NaN に至っていた（OfflineAudioContext 実測: 6秒でピーク
 * 10万超、docs/r3-muse-tunnel-audio-fix.md）。
 * そのため Q はピークを持たない Butterworth（線形Q=1/√2 ≒ -3.01dB）に固定する。
 * このとき |H(f)| ≤ 1 なので、ループ増幅率は最大でも decayGain(最短遅延)=0.886 に収まり、
 * 混合行列（直交行列）と合わせても全体が安定する。Q を変えるときは tools/test-tunnel-audio.ts
 * の安定性チェック（周波数応答のピークとループ増幅率）を必ず通すこと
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
/** ダンピング用ローパスの上限（Hz）。壁に当たるたびに高い音から消えていく */
export const TUNNEL_DAMP_HZ = 2600
/** 入口ハイパスの下限（Hz）。送る音の低すぎる成分は濁るので落とす */
export const TUNNEL_HP_HZ = 110
/**
 * フィルターの Q（dB 単位。lowpass / highpass では線形Q = 10^(Q/20)）。
 * -3.01dB = 線形Q 1/√2（Butterworth）で、周波数応答にピークができない上限。
 * これより大きい値（0.3 など）を入れるとピークができ、フィードバックが発振する
 */
export const TUNNEL_FILTER_Q_DB = -3.0103
/** トンネル度合い1のときの送り量（input ゲイン） */
export const TUNNEL_INPUT_GAIN = 0.55
/** 残響出力のゲイン（4本の遅延の合算に対して） */
export const TUNNEL_OUTPUT_GAIN = 0.5
/**
 * トンネル残響の有効フラグ。2026-12-27、不具合（トンネルで音が消える/おかしくなる）
 * の原因未特定のため false。false の間は残響部品を作らず、tunnelAcoustics() も
 * 常に 0 になるので走行音の壁反射ゲインも効かず、普通の道路と同じ音になる
 */
export const TUNNEL_REVERB_ENABLED = false

/** その長さの遅延を1周するごとの減り方（全部の遅延が同じ時間で消えるように） */
export function decayGain(delay: number, rt60 = TUNNEL_RT60): number {
  return Math.pow(10, (-3 * delay) / rt60)
}

export function createTunnelSpace(ctx: BaseAudioContext, dest: AudioNode): Space {
  const input = ctx.createGain()
  const out = ctx.createGain()
  input.gain.value = 0
  out.gain.value = TUNNEL_OUTPUT_GAIN
  // 送る音の低すぎる成分は濁るので落とす（Q は dB 単位。ピークを作らない値に固定）
  const hp = ctx.createBiquadFilter()
  hp.type = 'highpass'
  hp.frequency.value = TUNNEL_HP_HZ
  hp.Q.value = TUNNEL_FILTER_Q_DB
  input.connect(hp)
  const lines = TUNNEL_DELAYS.map((t) => {
    const delay = ctx.createDelay(0.2)
    delay.delayTime.value = t
    // 壁に当たるたびに高い音から消えていく（Q は dB 単位。ピークを作らない値に固定）
    const damp = ctx.createBiquadFilter()
    damp.type = 'lowpass'
    damp.frequency.value = TUNNEL_DAMP_HZ
    damp.Q.value = TUNNEL_FILTER_Q_DB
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
/** 送りを 0 にした時刻（響きが消えるのを待って切り離す）。-1 = 送り中、-2 = 切り離し済み */
let quietAt = -1

/** トンネルの中の度合い（0〜1） */
export function tunnelAcoustics(): number {
  return tunnel
}

/** トンネルの度合いを合わせる（毎フレーム）。ctx・dest は audioOut() のもの */
export function setTunnelAcoustics(amount: number, ctx?: AudioContext, dest?: AudioNode): void {
  // 無効化中はトンネル度合いを常に 0 にし、残響部品を作らない（普通の道路と同じ音）
  tunnel = TUNNEL_REVERB_ENABLED ? Math.max(0, Math.min(1, amount)) : 0
  if (!ctx || !dest) return
  if (tunnel > 0.02) {
    if (!space || space.ctx !== ctx) {
      // AudioContext が作り直されたら残響も作り直す（古い部品は古い ctx と一緒に捨てる）。
      // 送り側（エンジン・走行音）は reverbInput() の変化を見てつなぎ直す
      space = createTunnelSpace(ctx, dest)
      quietAt = -1
    } else if (quietAt === -2) {
      // 切り離していた出力をつなぎ直す。切り離し時点で残響は RT60+1 秒分（約-95dB）まで
      // 減衰しているので、遅延バッファに古い響きが残っていても再進入時に聞こえることはない
      space.out.connect(dest)
      quietAt = -1
    }
    // 進入は 0.25秒の時定数でなめらかに（tunnelBlend 自体も Game 側でならされている）
    space.input.gain.setTargetAtTime(tunnel * TUNNEL_INPUT_GAIN, ctx.currentTime, 0.25)
  } else if (space && space.ctx === ctx) {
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
  if (!TUNNEL_REVERB_ENABLED) return null
  return space?.input ?? null
}
