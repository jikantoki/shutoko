/**
 * 入力の曲線・ハンドルのならし・走行音/スキール音/残響の数値の検証（ブラウザなしで動く部分）。
 *
 * 使い方: node --experimental-transform-types tools/test-driving-audio-input.ts
 */
const listeners: Record<string, ((e: unknown) => void)[]> = {}
const g = globalThis as Record<string, unknown>
g.window = { addEventListener: (k: string, f: (e: unknown) => void) => (listeners[k] ??= []).push(f), removeEventListener: () => {} }
let pads: unknown[] = []
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => pads }, configurable: true })
const { Input, shapeAxis, shapeTrigger, touchAnalog, touchInput } = await import('../apps/client/src/game/input/Input.ts')
const { SteeringFilter } = await import('../apps/client/src/game/input/steering.ts')
const { TouchSteer, TouchPedal } = await import('../apps/client/src/game/input/touchPad.ts')
const { hapticLevels } = await import('../apps/client/src/game/input/haptics.ts')
const { decayGain, TUNNEL_DELAYS, TUNNEL_RT60 } = await import('../apps/client/src/game/acoustics.ts')

let failed = 0
const check = (ok: boolean, msg: string) => { if (!ok) failed++; console.log(`${ok ? 'OK' : 'NG'}: ${msg}`) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const key = (type: 'keydown' | 'keyup', code: string) => listeners[type].forEach((f) => f({ code, target: null, repeat: false, preventDefault() {} }))

// ---- 曲線 ----
check(shapeAxis(0.09, 0.09, 1.6) === 0 && shapeAxis(0.1, 0.09, 1.6) < 0.01, 'スティックは遊びを越えた所から 0 で始まる')
check(shapeAxis(0.98, 0.09, 1.6) === 1 && shapeAxis(-1, 0.09, 1.6) === -1, 'スティックの端で最大になる')
check(shapeTrigger(0.03) === 0 && shapeTrigger(1) === 1, 'トリガーの遊びと最大')
// ---- キーボード ----
const input = new Input()
input.update()
key('keydown', 'KeyW')
await sleep(20)
const first = input.update().throttle
await sleep(130)
const later = input.update().throttle
check(first >= 0.35 && first < 0.8 && later === 1, `アクセルのキーは踏み込みになる（${first.toFixed(2)} → ${later.toFixed(2)}）`)
key('keyup', 'KeyW')
await sleep(120)
check(input.update().throttle === 0, '離すと戻る')
key('keydown', 'KeyA')
key('keyup', 'KeyA')
check(input.update().steer === -1 && input.update().steer === 0, '1フレームより短いちょん押しも1回分は効く')
// ---- ゲームパッド ----
const pad = (o: { ax?: number; b?: Record<number, number>; mapping?: string }) => ({
  axes: [o.ax ?? 0, 0], mapping: o.mapping ?? 'standard',
  buttons: Array.from({ length: 17 }, (_, i) => ({ value: o.b?.[i] ?? 0, pressed: (o.b?.[i] ?? 0) > 0.5 })),
})
pads = [pad({}), pad({ ax: 0.6, b: { 7: 0.5 } })]
let s = input.update()
// 接続直後は中立確認のため一度離すまで通らない（第3弾 Muse33 / R4 Muse39で操舵・ボタンにも拡大）
check(s.throttle === 0 && s.steer === 0, '接続直後のアクセル・操舵は中立確認で通さない')
pads = [pad({}), pad({})]
input.update()
pads = [pad({}), pad({ ax: 0.6, b: { 7: 0.5 } })]
s = input.update()
check(s.device === 'stick' && s.analog && s.steer > 0.3 && s.steer < 0.6 && s.throttle > 0.3, '2台つながっていても、触っている方のパッドが使われる')
pads = [pad({ mapping: '' })]
input.update() // 中立確認
pads = [pad({ ax: 0.05, mapping: '' })]
s = input.update()
check(s.device === 'wheel' && s.steer > 0.03, 'ハンコンは小さい切れ角も直線で通る')
let mapOpened = false
input.onMap = () => { mapOpened = true }
pads = [pad({})]
input.update() // 中立確認
pads = [pad({ b: { 14: 1 } })]
s = input.update()
check(mapOpened, '十字キー左でマップ（第3弾 Muse33の既定配置）')
pads = []
// ---- タッチ ----
touchInput.left = true
s = input.update()
check(s.steer === -1 && s.touch === true && !s.analog, 'タッチのボタンは従来どおり使える')
touchInput.left = false
const wheel = new TouchSteer(80)
wheel.down(1, 200)
wheel.move(1, 240)
s = input.update()
check(s.device === 'slide' && s.analog && s.steer > 0.2 && s.steer < 0.5, `スライド式ハンドルは動かした量で切れる（${s.steer.toFixed(2)}）`)
wheel.move(1, 400)
wheel.move(1, 340)
check(touchAnalog.steer! < 0.3, '端まで切ったあと戻すとすぐ反応する')
wheel.up(1)
const pedal = new TouchPedal('throttle')
pedal.down(2, 500)
pedal.move(2, 460)
check(touchAnalog.throttle === 1, 'ペダルは上へずらすと全開')
pedal.up(2)
check(touchAnalog.steer === null && touchAnalog.throttle === null, '離すと使わない状態に戻る')
input.dispose()
// ---- ハンドルのならし ----
const base = { throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0 as const }
const timeTo = (speed: number, amount: number) => {
  const f = new SteeringFilter()
  for (let i = 1; i < 400; i++) { f.update(1 / 120, { ...base, steer: 1, analog: false }, speed, 0.2); if (f.amount >= amount) return i / 120 }
  return Infinity
}
check(timeTo(5, 1) < 0.35 && timeTo(45, 1) > timeTo(5, 1) * 1.3, `キー: 高速ほどゆっくり切れる（いっぱいまで 低速${timeTo(5, 1).toFixed(2)}秒・高速${timeTo(45, 1).toFixed(2)}秒）`)
check(timeTo(45, 0.05) < 0.05 && timeTo(45, 0.4) < 0.3, `押した瞬間から切れ始める（5%まで ${(timeTo(45, 0.05) * 1000).toFixed(0)}ミリ秒・4割まで ${timeTo(45, 0.4).toFixed(2)}秒）`)
{
  // 入力の種類ごとにならし方が違う: ハンコンは素通し、スライドは速く、スティックは弾いても急に端まで行かない
  const after = (device: 'wheel' | 'slide' | 'stick', sec: number) => { const f = new SteeringFilter(); for (let i = 0; i < sec * 120; i++) f.update(1 / 120, { ...base, steer: 1, analog: true, device }, 30, 0.1); return f.amount }
  check(after('wheel', 0.01) === 1 && after('slide', 0.05) > after('stick', 0.05) && after('stick', 0.05) < 0.6 && after('stick', 0.25) > 0.95, `ハンコンは素通し・スライドは ${after('slide', 0.05).toFixed(2)}・スティックは ${after('stick', 0.05).toFixed(2)}（0.05秒後）`)
}
{
  const run = (hz: number) => { const f = new SteeringFilter(); for (let i = 0; i < hz * 0.3; i++) f.update(1 / hz, { ...base, steer: 1, analog: false }, 20, 0.2); return f.amount }
  check(Math.abs(run(120) - run(60)) < 0.03, '刻みの細かさで切れ方が変わらない')
}
// ---- 振動 ----
check(hapticLevels({ speed: 0, slip: 0, assist: false, crashed: 0 }).strong === 0, '止まっていれば振動しない')
check(hapticLevels({ speed: 20, slip: 0.2, assist: true, crashed: 0 }).weak > 0.4, 'ABS の細かい震え')
check(hapticLevels({ speed: 20, slip: 0, assist: false, crashed: 0.4 }).strong === 1, '衝突は強い振動')
// ---- 残響 ----
for (const d of TUNNEL_DELAYS) {
  const loops = TUNNEL_RT60 / d
  check(Math.abs(20 * Math.log10(decayGain(d)) * loops + 60) < 0.01, `遅延 ${(d * 1000).toFixed(0)}ms は ${TUNNEL_RT60}秒で60dB減る`)
}
{
  // 4本の遅延を混ぜても発散しない（1周ごとの大きさが必ず減る）
  let v = [1, -0.4, 0.7, 0.2]
  const n0 = Math.hypot(...v)
  for (let k = 0; k < 20; k++) {
    const w = v.map((x, i) => x * decayGain(TUNNEL_DELAYS[i]))
    v = w.map((_, j) => w.reduce((a, x, i) => a + x * (i === j ? 0.5 : -0.5), 0))
  }
  check(Math.hypot(...v) < n0 * 0.3, '残響は必ず減っていく')
}
if (failed) { console.error(`${failed}件 失敗`); process.exit(1) }
console.log('全部OK')
process.exit(0)
