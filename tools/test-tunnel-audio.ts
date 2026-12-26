/**
 * トンネル残響（acoustics.ts）の安定性・回帰テスト（ブラウザなしで動く部分）。
 *
 * 背景: BiquadFilterNode の lowpass / highpass では Q の単位は dB（線形Q = 10^(Q/20)）。
 * 以前ダンピング用ローパス（2600Hz）に Q=0.3 と入れていたため約1908Hz に 1.18倍の
 * ピークができ、フィードバックループの増幅率が 1 を超えて発振していた
 * （トンネル進入から数秒で金属的共振が育ち、走行音をマスクする不具合。
 *  OfflineAudioContext 実測は docs/r3-muse-tunnel-audio-fix.md）。
 *
 * ここでは定数から周波数応答とループ増幅率を計算し、時間領域でも遅延網を回して
 * 「ピークができない・ループが増幅しない・残響が減衰する」ことを固定する。
 * Q や遅延・減衰の定数を変えたらこのテストが落ちるようにしてある。
 *
 * 使い方: node --experimental-transform-types tools/test-tunnel-audio.ts
 */
const {
  TUNNEL_DELAYS, TUNNEL_RT60, TUNNEL_DAMP_HZ, TUNNEL_HP_HZ, TUNNEL_FILTER_Q_DB,
  TUNNEL_INPUT_GAIN, TUNNEL_OUTPUT_GAIN, TUNNEL_REVERB_ENABLED, decayGain, createTunnelSpace, setTunnelAcoustics, reverbInput, tunnelAcoustics,
} = await import('../apps/client/src/game/acoustics.ts')

let failed = 0
const check = (ok: boolean, msg: string) => { if (!ok) failed++; console.log(`${ok ? 'OK' : 'NG'}: ${msg}`) }

// ---- RBJ biquad（Web Audio の lowpass / highpass。Q は dB 単位） ----
function biquad(type: 'lowpass' | 'highpass', fc: number, qDb: number, sr: number) {
  const q = Math.pow(10, qDb / 20) // dB → 線形Q
  const w = (2 * Math.PI * fc) / sr
  const alpha = Math.sin(w) / (2 * q)
  const c = Math.cos(w)
  const a0 = 1 + alpha
  const b = type === 'lowpass'
    ? [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0]
    : [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0]
  const a = [(-2 * c) / a0, (1 - alpha) / a0]
  return { b, a }
}
function magAt(f: { b: number[]; a: number[] }, hz: number, sr: number): number {
  const w = (2 * Math.PI * hz) / sr
  const zr = Math.cos(w), zi = -Math.sin(w)
  const z2r = Math.cos(2 * w), z2i = -Math.sin(2 * w)
  const nr = f.b[0] + f.b[1] * zr + f.b[2] * z2r
  const ni = f.b[1] * zi + f.b[2] * z2i
  const dr = 1 + f.a[0] * zr + f.a[1] * z2r
  const di = f.a[0] * zi + f.a[1] * z2i
  return Math.hypot(nr, ni) / Math.hypot(dr, di)
}

for (const sr of [44100, 48000]) {
  const damp = biquad('lowpass', TUNNEL_DAMP_HZ, TUNNEL_FILTER_Q_DB, sr)
  const hp = biquad('highpass', TUNNEL_HP_HZ, TUNNEL_FILTER_Q_DB, sr)
  let dampPeak = 0, hpPeak = 0, loopMax = 0, loopHz = 0
  for (let hz = 20; hz <= 10000; hz *= 1.005) {
    dampPeak = Math.max(dampPeak, magAt(damp, hz, sr))
    hpPeak = Math.max(hpPeak, magAt(hp, hz, sr))
    // ループ増幅率の上限: 混合行列は直交（大きさを変えない）ので、
    // 最大の decayGain × |ダンピング(f)| が 1 未満なら全体は安定
    const loop = Math.max(...TUNNEL_DELAYS.map(decayGain)) * magAt(damp, hz, sr)
    if (loop > loopMax) { loopMax = loop; loopHz = hz }
  }
  check(dampPeak <= 1.001, `${sr}Hz: ダンピングローパスにピークがない（最大 ${dampPeak.toFixed(4)}倍）`)
  check(hpPeak <= 1.001, `${sr}Hz: 入口ハイパスにピークがない（最大 ${hpPeak.toFixed(4)}倍）`)
  check(loopMax < 0.95, `${sr}Hz: ループ増幅率の上限 ${loopMax.toFixed(3)} < 0.95（最大は ${Math.round(loopHz)}Hz 付近）`)
  // 旧設定（Q=0.3dB）がこのチェックで落ちることの確認（テスト自体の感度）
  const oldDamp = biquad('lowpass', TUNNEL_DAMP_HZ, 0.3, sr)
  let oldPeak = 0
  for (let hz = 20; hz <= 10000; hz *= 1.005) oldPeak = Math.max(oldPeak, magAt(oldDamp, hz, sr))
  check(oldPeak > 1.1, `${sr}Hz: 旧Q=0.3dB はピーク ${oldPeak.toFixed(3)}倍で検出できる`)
}

// ---- 減衰の設計値 ----
for (const d of TUNNEL_DELAYS) {
  const loops = TUNNEL_RT60 / d
  check(Math.abs(20 * Math.log10(decayGain(d)) * loops + 60) < 0.01,
    `遅延 ${(d * 1000).toFixed(1)}ms は ${TUNNEL_RT60}秒で60dB減る`)
}
check(TUNNEL_INPUT_GAIN > 0.3 && TUNNEL_INPUT_GAIN <= 1, `送り量 ${TUNNEL_INPUT_GAIN}（残響を消して隠していない）`)
check(TUNNEL_OUTPUT_GAIN > 0.2 && TUNNEL_OUTPUT_GAIN <= 1, `残響出力 ${TUNNEL_OUTPUT_GAIN}`)

// ---- 時間領域シミュレーション（遅延網をそのまま回す） ----
function simulate(sr: number, seconds: number, input: (i: number) => number) {
  const damp = biquad('lowpass', TUNNEL_DAMP_HZ, TUNNEL_FILTER_Q_DB, sr)
  const hp = biquad('highpass', TUNNEL_HP_HZ, TUNNEL_FILTER_Q_DB, sr)
  const n = Math.floor(sr * seconds)
  const out = new Float64Array(n)
  const lens = TUNNEL_DELAYS.map((d) => Math.round(d * sr))
  const buf = lens.map((l) => new Float64Array(l))
  const pos = [0, 0, 0, 0]
  const sx = TUNNEL_DELAYS.map(() => [0, 0])
  const sy = TUNNEL_DELAYS.map(() => [0, 0])
  let hx = [0, 0], hy = [0, 0]
  const line = [0, 0, 0, 0]
  for (let i = 0; i < n; i++) {
    const inp = input(i) * TUNNEL_INPUT_GAIN
    const h = hp.b[0] * inp + hp.b[1] * hx[0] + hp.b[2] * hx[1] - hp.a[0] * hy[0] - hp.a[1] * hy[1]
    hx = [inp, hx[0]]; hy = [h, hy[0]]
    for (let k = 0; k < 4; k++) {
      const d = buf[k][pos[k]]
      const o = damp.b[0] * d + damp.b[1] * sx[k][0] + damp.b[2] * sx[k][1] - damp.a[0] * sy[k][0] - damp.a[1] * sy[k][1]
      sx[k] = [d, sx[k][0]]; sy[k] = [o, sy[k][0]]
      line[k] = o * decayGain(TUNNEL_DELAYS[k])
    }
    out[i] = TUNNEL_OUTPUT_GAIN * (line[0] + line[1] + line[2] + line[3])
    for (let k = 0; k < 4; k++) {
      let mix = 0
      for (let j = 0; j < 4; j++) mix += (j === k ? 0.5 : -0.5) * line[j]
      buf[k][pos[k]] = h + mix
      pos[k] = (pos[k] + 1) % lens[k]
    }
  }
  return out
}
const rms = (d: Float64Array, sr: number, t0: number, t1: number) => {
  let s = 0; const a = Math.floor(t0 * sr), b = Math.floor(t1 * sr)
  for (let i = a; i < b; i++) s += d[i] * d[i]
  return Math.sqrt(s / (b - a))
}
const peakOf = (d: Float64Array) => { let p = 0; for (const v of d) p = Math.max(p, Math.abs(v)); return p }

for (const sr of [44100, 48000]) {
  // インパルス: 残響が減衰し、3秒後にはほぼ消える
  const imp = simulate(sr, 4, (i) => (i === 0 ? 1 : 0))
  check(imp.every(Number.isFinite), `${sr}Hz: インパルス応答に NaN/Infinity がない`)
  check(rms(imp, sr, 2.9, 3.1) < rms(imp, sr, 0, 0.5) * 0.02,
    `${sr}Hz: 残響は3秒で初期の2%未満まで減衰（${rms(imp, sr, 0, 0.5).toFixed(5)} → ${rms(imp, sr, 2.9, 3.1).toFixed(6)}）`)
  // 持続するエンジン倍音（100Hz 基音）: 増殖せず定常になる
  const eng = simulate(sr, 6, (i) => {
    let v = 0
    for (let k = 1; k < 40; k++) v += Math.sin((2 * Math.PI * 100 * k * i) / sr + 0.3 * k) / k
    return v * 0.28
  })
  check(eng.every(Number.isFinite) && peakOf(eng) < 1,
    `${sr}Hz: エンジン倍音6秒でピーク ${peakOf(eng).toFixed(3)} < 1（発振しない）`)
  check(rms(eng, sr, 5, 6) < rms(eng, sr, 1, 2) * 1.5,
    `${sr}Hz: 定常RMSが増殖しない（1-2秒 ${rms(eng, sr, 1, 2).toFixed(3)} / 5-6秒 ${rms(eng, sr, 5, 6).toFixed(3)}）`)
  check(rms(eng, sr, 5, 6) > 0.01, `${sr}Hz: 残響が聞こえる大きさで残る（RMS ${rms(eng, sr, 5, 6).toFixed(3)}）`)
  // 旧不具合帯（1932Hz 純音）でも増殖しない
  const sine = simulate(sr, 6, (i) => 0.3 * Math.sin((2 * Math.PI * 1932 * i) / sr))
  check(peakOf(sine) < 0.6 && rms(sine, sr, 5, 6) < rms(sine, sr, 1, 2) * 1.5,
    `${sr}Hz: 1932Hz純音でもピーク ${peakOf(sine).toFixed(3)} で定常`)
}

// ---- setTunnelAcoustics の状態遷移（偽 AudioContext で接続回数を数える） ----
interface FakeNode { connects: number; disconnects: number; gain: { value: number; targets: [number, number, number][]; setTargetAtTime(v: number, t: number, tau: number): void }; connect(): void; disconnect(): void }
function fakeCtx() {
  const mk = (): FakeNode => ({
    connects: 0, disconnects: 0,
    gain: { value: 0, targets: [], setTargetAtTime(v, t, tau) { this.targets.push([v, t, tau]) } },
    connect() { this.connects++ }, disconnect() { this.disconnects++ },
  })
  const ctx = {
    currentTime: 0,
    createGain: mk,
    createDelay: () => ({ ...mk(), delayTime: { value: 0 } }),
    createBiquadFilter: () => ({ ...mk(), type: '', frequency: { value: 0 }, Q: { value: 0 } }),
  }
  return ctx as unknown as AudioContext & { currentTime: number }
}
if (!TUNNEL_REVERB_ENABLED) {
  // 2026-12-27 無効化中: トンネルに入っても残響部品を作らず、度合いも 0 のまま
  // （走行音の壁反射ゲインも効かず、普通の道路と同じ音になる）
  const ctx = fakeCtx()
  const dest = {} as AudioNode
  setTunnelAcoustics(1, ctx, dest)
  check(reverbInput() === null, '無効化中はトンネル進入でも残響が作られない')
  check(tunnelAcoustics() === 0, '無効化中はトンネル度合いが常に0')
  for (let i = 0; i < 100; i++) { ctx.currentTime += 1 / 60; setTunnelAcoustics(1, ctx, dest) }
  check(reverbInput() === null && tunnelAcoustics() === 0, '無効化中は毎フレーム更新しても残響が作られない')
  check(typeof createTunnelSpace === 'function', 'createTunnelSpace が公開されている（復活時に使える）')
} else {
  const ctx = fakeCtx()
  const dest = {} as AudioNode
  setTunnelAcoustics(1, ctx, dest)
  const input1 = reverbInput()
  check(input1 !== null, 'トンネル進入で残響が作られる')
  // 毎フレーム呼んでも部品は増えない（同じ input を返し続ける）
  for (let i = 0; i < 100; i++) { ctx.currentTime += 1 / 60; setTunnelAcoustics(1, ctx, dest) }
  check(reverbInput() === input1, '毎フレーム更新しても残響部品が増殖しない')
  // 退出: 送りが 0 へ向かい、RT60+1 秒後に切り離される
  setTunnelAcoustics(0, ctx, dest)
  ctx.currentTime += TUNNEL_RT60 + 1.1
  setTunnelAcoustics(0, ctx, dest)
  // 再進入: 同じ部品をつなぎ直して使う（作り直さない）
  ctx.currentTime += 1
  setTunnelAcoustics(1, ctx, dest)
  check(reverbInput() === input1, '再進入でも同じ残響部品を再利用する')
  // 50回出入りしても部品は1つのまま
  for (let i = 0; i < 50; i++) {
    ctx.currentTime += 0.4; setTunnelAcoustics(0, ctx, dest)
    ctx.currentTime += 0.4; setTunnelAcoustics(1, ctx, dest)
  }
  check(reverbInput() === input1, '50回出入りしても残響部品が増殖しない')
  // AudioContext が作り直されたら残響も作り直す
  const ctx2 = fakeCtx()
  setTunnelAcoustics(1, ctx2, dest)
  check(reverbInput() !== input1 && reverbInput() !== null, 'AudioContext 変更で残響を作り直す')
  // createTunnelSpace 単体でも使える（OfflineAudioContext 用）
  check(typeof createTunnelSpace === 'function', 'createTunnelSpace が公開されている')
}

console.log(failed ? `\n${failed} 件失敗` : '\n全て合格')
process.exit(failed ? 1 : 0)
