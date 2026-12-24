/**
 * 入力デバイス対応（第3弾 Muse33）の検証。実機なしで Gamepad API モックを使う。
 * 実機未検証の機種を動作確認済みにはしない（docs/r3-muse-input-devices.md）。
 *
 * 使い方: node --experimental-transform-types tools/test-input-devices.ts
 */
const { calibrateBipolar, calibrateUnipolar, shapeBipolar, shapeUnipolar, circularDeadzone, smoothToward, rotationScale } =
  await import('../apps/client/src/game/input/normalize.ts')
const { classifyDevice, deviceFingerprint, assignDeviceKeys, describePad } =
  await import('../apps/client/src/game/input/devices.ts')
const { freshDefaultBindings, findConflicts, swapBinding, bindingLabel, browserReservedWarning, bindingsOverlap, sameBinding } =
  await import('../apps/client/src/game/input/bindings.ts')
const { defaultProfile, sanitizeProfile, sanitizeStoreData, InputProfileStore } =
  await import('../apps/client/src/game/input/profile.ts')
const { InputManager, snapshotPads, detectCapture } =
  await import('../apps/client/src/game/input/manager.ts')
const { hapticLevels } = await import('../apps/client/src/game/input/haptics.ts')
const { desiredTorque, ForceFeedback } = await import('../apps/client/src/game/input/ffb.ts')

let failed = 0
const check = (ok: boolean, msg: string) => { if (!ok) failed++; console.log(`${ok ? 'OK' : 'NG'}: ${msg}`) }
const near = (a: number, b: number, eps = 0.02) => Math.abs(a - b) <= eps

// ---- 正規化・キャリブレーション ----
check(calibrateBipolar(0) === 0 && calibrateBipolar(1) === 1 && calibrateBipolar(-1) === -1, '-1〜1軸')
check(near(calibrateBipolar(0.5, { min: 0, center: 0.5, max: 1 }), 0) && calibrateBipolar(1, { min: 0, center: 0.5, max: 1 }) === 1, '0〜1軸（中央0.5）')
check(calibrateBipolar(1, { min: 1, center: 0, max: -1 }) === -1 && calibrateBipolar(-1, { min: 1, center: 0, max: -1 }) === 1, '1〜-1の逆向き軸')
check(near(calibrateBipolar(0.1, { min: -0.8, center: 0.1, max: 0.9 }), 0), '中心ズレの補正')
check(near(calibrateBipolar(-0.8, { min: -0.8, center: 0.1, max: 0.9 }), -1) && near(calibrateBipolar(0.9, { min: -0.8, center: 0.1, max: 0.9 }), 1), '左右非対称の操舵範囲')
check(calibrateUnipolar(1, { rest: 1, full: -1 }, -1) === 0 && calibrateUnipolar(-1, { rest: 1, full: -1 }, -1) === 1, '逆方向ペダル（1→-1）')
check(near(calibrateUnipolar(0.8, { rest: 0, full: 0.8 }, 1), 1), '不完全な最大入力でも1に届く')
check(calibrateUnipolar(Number.NaN) === 0 && calibrateBipolar(Number.POSITIVE_INFINITY) === 0, 'NaN・異常値は0')
check(shapeBipolar(0.05, { inner: 0.09 }) === 0 && shapeBipolar(0.98, { inner: 0.09, outer: 0.98 }) === 1, '内側・外側デッドゾーン')
check(shapeBipolar(0.5, { curve: 2 }) < 0.3 && near(shapeBipolar(0.5, { curve: 2, linearity: 1 }), 0.5), '応答曲線とリニアリティ')
check(shapeUnipolar(0.02, { deadzone: 0.04 }) === 0 && shapeUnipolar(0.97, { maxAt: 0.97 }) === 1, 'ペダルのデッドゾーンと最大補正')
check(circularDeadzone(0.05, 0.05, 0.09).x === 0 && circularDeadzone(1, 0, 0.09).x === 1, '円形デッドゾーン')
check(near(smoothToward(0, 1, 1 / 30, 50), smoothToward(smoothToward(0, 1, 1 / 60, 50), 1, 1 / 60, 50), 0.001), 'スムージングはfpsで変わらない（30/60）')
check(near(rotationScale(900, 540), 900 / 540) && rotationScale(0, 540) === 1, '回転角度の換算')

// ---- デバイス判定 ----
check(classifyDevice('Xbox 360 Controller (XInput STANDARD GAMEPAD)', 'standard', 4, 17).kind === 'xbox', 'Xbox判定')
check(classifyDevice('DualSense Wireless Controller', 'standard', 4, 18).kind === 'playstation', 'DualSense判定')
check(classifyDevice('Pro Controller', 'standard', 4, 18).kind === 'switch-pro', 'Switch Pro判定')
check(classifyDevice('Logitech G29 Driving Force Racing Wheel', '', 6, 25).kind === 'wheel', 'Logitech G29判定')
check(classifyDevice('Thrustmaster T300RS', '', 6, 13).kind === 'wheel', 'Thrustmaster判定')
check(classifyDevice('FANATEC CSL DD', '', 6, 30).kind === 'wheel', 'Fanatec判定')
check(classifyDevice('MOZA R9', '', 6, 20).kind === 'wheel', 'MOZA判定')
check(classifyDevice('Generic USB Joystick', '', 4, 12).kind === 'unknown', '不明機器は断定しない')
check(deviceFingerprint('Pad', 'standard', 4, 17) === deviceFingerprint('Pad', 'standard', 4, 17), '指紋は安定')
check(deviceFingerprint('Pad', 'standard', 4, 17) !== deviceFingerprint('Pad', '', 6, 17), '構成が違えば指紋も違う')
{
  const infos = [describePad({ id: 'Same', mapping: '', axes: [0, 0], buttons: [] }, 0), describePad({ id: 'Same', mapping: '', axes: [0, 0], buttons: [] }, 1)]
  const keys = assignDeviceKeys(infos)
  check(keys[0] !== keys[1] && keys[1]?.endsWith('#2'), '同一機種2台は出現順で区別')
}

// ---- 既定割り当て・競合 ----
{
  const map = freshDefaultBindings()
  check(findConflicts(map).length === 0, `既定割り当てに競合がない（${findConflicts(map).length}件）`)
  check(bindingLabel(map.throttle![0]) === 'W' && bindingLabel(map.throttle![2]) === 'RT / R2', '割り当て表示名')
  check(browserReservedWarning({ kind: 'key', code: 'KeyW', mods: ['ctrl'] }) !== null, 'ブラウザ予約ショートカット警告')
  const swapped = swapBinding(map, 'throttle', 'brake', map.throttle![0])
  check(!swapped.throttle!.some((b) => b.kind === 'key' && b.code === 'KeyW') && swapped.brake!.some((b) => b.kind === 'key' && b.code === 'KeyW'), '競合する割り当ての交換')
}

// ---- プロファイル保存・復旧・入出力 ----
{
  const mem = new Map<string, string>()
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) } }
  const store = new InputProfileStore(storage)
  const p2 = store.createProfile('ハンコン用')
  store.assignDevice('dev-test', p2.id)
  const store2 = new InputProfileStore(storage)
  check(store2.data.profiles.length === 2 && store2.profileForDevice('dev-test')?.name === 'ハンコン用', 'プロファイル保存と機種別自動読み込み')
  const dup = store2.duplicateProfile(p2.id)
  check(!!dup && dup.id !== p2.id, 'プロファイル複製')
  store2.renameProfile(dup!.id, '複製後')
  check(store2.active.name === '複製後', '名称変更')
  check(store2.deleteProfile(dup!.id) && store2.data.profiles.length === 2, '削除')
  const json = store2.exportJson()
  const imported = store2.importJson(json)
  check(!!imported && imported.id !== p2.id, 'JSONエクスポート/インポート')
  check(store2.importJson('{壊れたJSON') === null, '壊れたJSONは取り込まない')
  mem.set('shutoko.input.v1', '{"profiles":"壊れている"}')
  const recovered = new InputProfileStore(storage)
  check(recovered.data.profiles.length === 1 && recovered.recoveredNote.length > 0, '破損設定からの復旧')
  const broken = sanitizeProfile({ bindings: { throttle: [{ kind: 'key', code: 'KeyW' }, { kind: 'bogus' }], unknownAction: [] }, tuning: { steering: { curve: 99 } } })
  check(broken.bindings.throttle?.length === 1 && broken.tuning.steering.curve <= 3, '壊れた項目だけ既定値で補う')
  check(sanitizeStoreData(null).profiles.length === 1, '空データでも既定プロファイル')
}

// ---- InputManager（モックパッド） ----
type PadOpts = { id?: string; mapping?: string; axes?: number[]; buttons?: Record<number, number>; connected?: boolean }
const pad = (o: PadOpts = {}) => ({
  id: o.id ?? 'Xbox 360 Controller',
  mapping: o.mapping ?? 'standard',
  connected: o.connected ?? true,
  axes: o.axes ?? [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, (_, i) => ({ value: o.buttons?.[i] ?? 0, pressed: (o.buttons?.[i] ?? 0) > 0.5 })),
})
const noKeys = new Set<string>()
const noMouse = new Set<number>()
const noMods = new Set<never>()

{
  // Xbox標準: 左スティック操舵・RTアクセル・Aサイドブレーキ・Bシフトアップ
  const mgr = new InputManager()
  const profile = defaultProfile()
  // 接続したばかりの機器は中立確認が済むまで通さない（押しっぱなし接続対策、R4 Muse39）
  let s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ axes: [0.8, 0, 0, 0], buttons: { 7: 1, 0: 1 } })], 1 / 60, 1000)
  check(s.values.steer === 0 && s.values.throttle === 0 && s.values.handbrake === 0, '接続直後は中立確認まで操舵・アクセル・サイドブレーキを通さない')
  mgr.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 1008)
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ axes: [0.8, 0, 0, 0] })], 1 / 60, 1012)
  check(s.values.steer > 0.2 && s.steerAnalog, `Xbox標準スティック操舵（${s.values.steer.toFixed(2)}）`)
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 1016)
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 0.5, 0: 1 } })], 1 / 60, 1032)
  check(s.values.throttle > 0.2 && s.values.throttle < 0.8, `アナログトリガー0〜100%（${s.values.throttle.toFixed(2)}）`)
  check(s.values.handbrake === 1, 'Aボタンでサイドブレーキ')
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 1: 1 } })], 1 / 60, 1048)
  check(s.pressed.includes('shiftUp'), 'Bボタンでシフトアップ（押した瞬間）')
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 1: 1 } })], 1 / 60, 1064)
  check(!s.pressed.includes('shiftUp'), '押しっぱなしでは連打にならない')
  // 切断で入力が残らない
  s = mgr.update(profile, noKeys, noMouse, noMods, [null], 1 / 60, 1080)
  check(s.values.throttle === 0 && s.values.handbrake === 0, '切断でアクセル・サイドブレーキ解除')
  // 再接続直後の全開防止
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 1 } })], 1 / 60, 2000)
  check(s.values.throttle === 0, '再接続直後の意図しない全開を防ぐ')
  mgr.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 2016)
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 1 } })], 1 / 60, 2032)
  check(s.values.throttle > 0.9, '一度離せば通常どおり全開になる')
}

{
  // DualSense相当（標準マッピング）・非標準パッド・カメラ・後方確認
  const mgr = new InputManager()
  const profile = defaultProfile()
  mgr.update(profile, noKeys, noMouse, noMods, [pad({ id: 'DualSense Wireless Controller' })], 1 / 60, 0)
  const s = mgr.update(profile, noKeys, noMouse, noMods,
    [pad({ id: 'DualSense Wireless Controller', axes: [0, 0, 0.9, -0.9], buttons: { 11: 1, 12: 1 } })], 1 / 60, 16)
  check(s.values.cameraX > 0.5 && s.values.cameraY < -0.5, '右スティックでカメラ操作')
  check(s.values.lookBack === 1 && s.pressed.includes('lights'), '右スティック押込=後方確認 / 十字キー上=ヘッドライト')
}

{
  // ハンコン相当: 手動軸割り当て（ステアリング・独立ペダル・共通軸・反転軸・中心ズレ）
  const profile = defaultProfile()
  const wheel = { id: 'Logitech G29', mapping: '', axes: [0, 1, 1, 1], buttons: Array.from({ length: 25 }, () => ({ value: 0, pressed: false })) }
  const info = describePad(wheel, 0)
  profile.bindings.steer = [{ kind: 'padAxis', device: info.fingerprint, index: 0, direction: 'both', calibration: { min: -0.9, center: 0.05, max: 0.95 } }]
  profile.bindings.throttle = [{ kind: 'padAxis', device: info.fingerprint, index: 1, direction: -1, calibration: { rest: 1, full: -1 } }]
  profile.bindings.brake = [{ kind: 'padAxis', device: info.fingerprint, index: 2, direction: -1, calibration: { rest: 1, full: -0.6 } }]
  profile.bindings.clutch = [{ kind: 'padAxis', device: info.fingerprint, index: 3, direction: -1, calibration: { rest: 1, full: -1 } }]
  profile.tuning.steering.smoothingMs = 0
  const mgr = new InputManager()
  mgr.update(profile, noKeys, noMouse, noMods, [wheel], 1 / 60, 0)
  const turned = { ...wheel, axes: [0.95, -1, -0.6, 0] }
  const s = mgr.update(profile, noKeys, noMouse, noMods, [turned], 1 / 60, 16)
  check(s.values.steer > 0.9 && s.steerAnalog, `ハンコン軸で操舵（${s.values.steer.toFixed(2)}）`)
  check(s.values.throttle > 0.9 && s.values.brake > 0.9 && s.values.clutch > 0.4, '独立ペダル軸（反転・不完全な最大）')
  // 共通軸: 1軸の＋側アクセル / −側ブレーキ
  profile.bindings.throttle = [{ kind: 'padAxis', device: info.fingerprint, index: 1, direction: 1, calibration: { rest: 0, full: 1 } }]
  profile.bindings.brake = [{ kind: 'padAxis', device: info.fingerprint, index: 1, direction: -1, calibration: { rest: 0, full: -1 } }]
  const s2 = mgr.update(profile, noKeys, noMouse, noMods, [{ ...wheel, axes: [0.05, -0.8, 1, 1] }], 1 / 60, 32)
  check(s2.values.brake > 0.7 && s2.values.throttle === 0, 'アクセル/ブレーキ共通軸')
  // 複数デバイス同時: ハンコン＋独立シフター（ボタン）
  const shifter = { id: 'USB Shifter', mapping: '', axes: [0], buttons: Array.from({ length: 8 }, (_, i) => ({ value: i === 2 ? 1 : 0, pressed: i === 2 })) }
  const shifterInfo = describePad(shifter, 1)
  profile.bindings.gear3 = [{ kind: 'padButton', device: shifterInfo.fingerprint, index: 2 }]
  // 接続したばかりのシフターは中立確認が済むまで通さない（ギアに入れたまま接続対策）
  const shifterNeutral = { ...shifter, buttons: shifter.buttons.map(() => ({ value: 0, pressed: false })) }
  mgr.update(profile, noKeys, noMouse, noMods, [turned, shifterNeutral], 1 / 60, 40)
  const s3 = mgr.update(profile, noKeys, noMouse, noMods, [turned, shifter], 1 / 60, 48)
  check(s3.pressed.includes('gear3') && s3.devices.length === 2, '複数デバイス同時接続（ハンコン＋シフター）')
  // 未登録の非標準機器は従来互換フォールバック
  const mgr2 = new InputManager()
  const legacy = { id: 'Unknown Wheel', mapping: '', axes: [0.5, 0], buttons: [] as { value: number; pressed: boolean }[] }
  mgr2.update(defaultProfile(), noKeys, noMouse, noMods, [{ ...legacy, axes: [0, 0] }], 1 / 60, 0)
  const s4 = mgr2.update(defaultProfile(), noKeys, noMouse, noMods, [legacy], 1 / 60, 16)
  check(s4.values.steer > 0.2, '未登録ハンコンの従来互換フォールバック（軸0）')
}

{
  // キーボード既存操作・組み合わせ・長押し・トグル・抑制（チャット中等）
  const mgr = new InputManager()
  const profile = defaultProfile()
  let s = mgr.update(profile, new Set(['KeyW', 'KeyA']), noMouse, noMods, [], 1 / 60, 0)
  check(s.values.throttle === 1 && s.values.steerLeft === 1, 'キーボード既存操作')
  profile.bindings.map = [{ kind: 'key', code: 'KeyM', mods: ['ctrl'] }]
  s = mgr.update(profile, new Set(['KeyM']), noMouse, noMods, [], 1 / 60, 16)
  check(!s.pressed.includes('map'), '組み合わせキーは修飾なしでは発火しない')
  s = mgr.update(profile, new Set(['KeyM', 'ControlLeft']), noMouse, new Set(['ctrl']), [], 1 / 60, 32)
  check(s.pressed.includes('map'), 'Ctrl+Mで発火')
  profile.actionSettings.reset = { activation: 'longPress', longPressMs: 500 }
  mgr.update(profile, new Set(['KeyR']), noMouse, noMods, [], 1 / 60, 100)
  s = mgr.update(profile, new Set(['KeyR']), noMouse, noMods, [], 1 / 60, 300)
  check(!s.pressed.includes('reset'), '長押し判定前は発火しない')
  s = mgr.update(profile, new Set(['KeyR']), noMouse, noMods, [], 1 / 60, 650)
  check(s.pressed.includes('reset'), '長押しで発火')
  s = mgr.update(profile, new Set(['KeyW']), noMouse, noMods, [], 1 / 60, 700, { suppressed: true })
  check(s.values.throttle === 0, 'チャット入力中・設定画面では運転入力を通さない')
  mgr.reset()
  s = mgr.update(profile, noKeys, noMouse, noMods, [], 1 / 60, 716)
  check(s.values.throttle === 0 && s.pressed.length === 0, 'フォーカス喪失リセットで入力が残らない')
  // 複数割り当てでも100%を超えない
  s = mgr.update(profile, new Set(['KeyW']), noMouse, noMods, [pad({ buttons: { 7: 1 } })], 1 / 60, 2000)
  mgr.update(profile, new Set(['KeyW']), noMouse, noMods, [pad({})], 1 / 60, 2016)
  s = mgr.update(profile, new Set(['KeyW']), noMouse, noMods, [pad({ buttons: { 7: 1 } })], 1 / 60, 2032)
  check(s.values.throttle <= 1, '複数入力でもアクセル100%を超えない')
}

{
  // キャプチャ検出（押して登録・軸を動かして登録・ノイズ無視）
  const base = snapshotPads([pad({})])
  check(detectCapture(base, snapshotPads([pad({ axes: [0.05, 0, 0, 0] })])) === null, '軸ノイズでは登録しない')
  const button = detectCapture(base, snapshotPads([pad({ buttons: { 3: 1 } })]))
  check(button?.kind === 'padButton' && button.index === 3, 'ボタンを押して登録')
  const axisHit = detectCapture(base, snapshotPads([pad({ axes: [0.8, 0, 0, 0] })]))
  check(axisHit?.kind === 'padAxis' && axisHit.index === 0, '軸を動かして登録')
  const pedalBase = snapshotPads([{ id: 'Pedals', mapping: '', axes: [1, 1], buttons: [] }])
  const pedalHit = detectCapture(pedalBase, snapshotPads([{ id: 'Pedals', mapping: '', axes: [-0.5, 1], buttons: [] }]))
  check(pedalHit?.kind === 'padAxis' && pedalHit.direction === -1, '端から動くペダル軸は単方向で登録')
}

{
  // fps間の入力比較: 同じ入力を30/60/120fpsで進めても操舵がほぼ一致
  const run = (fps: number) => {
    const mgr = new InputManager()
    const profile = defaultProfile()
    mgr.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / fps, 0)
    let v = 0
    for (let i = 1; i <= fps / 2; i++) {
      v = mgr.update(profile, noKeys, noMouse, noMods, [pad({ axes: [0.8, 0, 0, 0] })], 1 / fps, i * (1000 / fps)).values.steer
    }
    return v
  }
  const [a, b, c] = [run(30), run(60), run(120)]
  check(Math.abs(a - b) < 0.03 && Math.abs(b - c) < 0.03, `30/60/120fpsで操舵が一致（${a.toFixed(3)}/${b.toFixed(3)}/${c.toFixed(3)}）`)
}

// ---- R4 Muse39: 再接続・フォーカス喪失・設定表示を挟んだ押しっぱなし ----
{
  const held = () => pad({ axes: [1, 0, 0, 0], buttons: { 7: 1, 6: 1, 8: 1, 1: 1, 0: 1 } })
  const isNeutral = (s: ReturnType<InputManager['update']>) =>
    s.pressed.length === 0 && s.values.steer === 0 && s.values.throttle === 0
    && s.values.brake === 0 && s.values.handbrake === 0

  // 切断→押しっぱなしで再接続: 全開・全切り・シフト・車両復帰が入らない
  const mgr = new InputManager()
  const profile = defaultProfile()
  mgr.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 0)
  mgr.update(profile, noKeys, noMouse, noMods, [null], 1 / 60, 16)
  let s = mgr.update(profile, noKeys, noMouse, noMods, [held()], 1 / 60, 32)
  check(isNeutral(s), '押しっぱなし再接続で暴走しない（操舵・ペダル・シフト・車両復帰すべて無効）')
  s = mgr.update(profile, noKeys, noMouse, noMods, [held()], 1 / 60, 48)
  check(isNeutral(s), '押しっぱなしが続く間は通さない')
  mgr.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 64)
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 1: 1 } })], 1 / 60, 80)
  check(s.pressed.includes('shiftUp'), '一度中立に戻れば通常どおり効く')

  // 設定/チャット表示中（suppressed）に押したまま閉じても入らない
  const mgr2 = new InputManager()
  mgr2.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 0)
  mgr2.update(profile, noKeys, noMouse, noMods, [held()], 1 / 60, 16, { suppressed: true })
  s = mgr2.update(profile, noKeys, noMouse, noMods, [held()], 1 / 60, 32)
  check(isNeutral(s), '設定/チャットを閉じた瞬間に押しっぱなしが入らない')
  mgr2.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 48)
  s = mgr2.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 1 } })], 1 / 60, 64)
  check(s.values.throttle > 0.9, '中立確認後はアクセルが通常どおり効く')

  // フォーカス喪失（reset）後も押しっぱなしを通さない。キーも一度離すまで通さない
  const mgr3 = new InputManager()
  mgr3.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 0)
  mgr3.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 1 } })], 1 / 60, 16)
  mgr3.reset()
  s = mgr3.update(profile, new Set(['KeyW', 'KeyR']), noMouse, noMods, [held()], 1 / 60, 32)
  check(isNeutral(s), 'フォーカス喪失後はパッドもキーも押しっぱなしを通さない')
  mgr3.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 48)
  s = mgr3.update(profile, new Set(['KeyW']), noMouse, noMods, [pad({})], 1 / 60, 64)
  check(s.values.throttle === 1, '一度全部離せばキーボードも通常どおり効く')

  // 切断で操舵スムージングが残らない
  const mgr4 = new InputManager()
  const smoothProfile = defaultProfile()
  smoothProfile.tuning.steering.smoothingMs = 300
  mgr4.update(smoothProfile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 0)
  for (let i = 1; i <= 30; i++) {
    s = mgr4.update(smoothProfile, noKeys, noMouse, noMods, [pad({ axes: [1, 0, 0, 0] })], 1 / 60, i * 16)
  }
  check(s.values.steer > 0.3, 'スムージング中は操舵が入る')
  s = mgr4.update(smoothProfile, noKeys, noMouse, noMods, [null], 1 / 60, 600)
  check(s.values.steer === 0, '切断した瞬間に操舵が中央へ戻る（残らない）')
}

{
  // 組み合わせキーの最長一致と、修飾キー自体が別アクションの組み合わせ
  const profile = defaultProfile()
  profile.bindings.map = [{ kind: 'key', code: 'KeyW', mods: ['ctrl'] }]
  const mgr = new InputManager()
  let s = mgr.update(profile, new Set(['KeyW', 'ControlLeft']), noMouse, new Set(['ctrl']), [], 1 / 60, 0)
  check(s.pressed.includes('map') && s.values.throttle === 0, 'Ctrl+Wでは地図だけが効き、アクセルは同時に入らない')
  check(findConflicts(profile.bindings).length === 0, 'Ctrl+WとWは競合として警告しない（最長一致）')
  const mgr2 = new InputManager()
  s = mgr2.update(defaultProfile(), new Set(['KeyW', 'ShiftLeft']), noMouse, new Set(['shift']), [], 1 / 60, 0)
  check(s.values.throttle === 1 && s.values.clutch === 1, 'Shift（クラッチ）+Wでは両方効く')
  const shiftProfile = defaultProfile()
  shiftProfile.bindings.shiftUp = [{ kind: 'key', code: 'PageUp', mods: ['shift'] }]
  const mgr3 = new InputManager()
  s = mgr3.update(shiftProfile, new Set(['PageUp', 'ShiftLeft']), noMouse, new Set(['shift']), [], 1 / 60, 0)
  check(s.pressed.includes('shiftUp') && s.values.clutch === 1, 'Shift+PageUpではクラッチとシフトアップが両方効く')
}

{
  // 競合検出の重なり（any/特定機器・軸方向・マウス修飾キー）
  check(!sameBinding({ kind: 'mouse', button: 0, mods: ['ctrl'] }, { kind: 'mouse', button: 0 }), 'マウスは修飾キーが違えば別割り当て')
  check(bindingsOverlap(
    { kind: 'padButton', device: 'any', index: 7 },
    { kind: 'padButton', device: 'any-standard', index: 7 },
  ), 'anyとany-standardの同じボタンは競合')
  check(bindingsOverlap(
    { kind: 'padAxis', device: 'any-standard', index: 0, direction: 'both' },
    { kind: 'padAxis', device: 'dev-x', index: 0, direction: 1 },
  ), '軸bothと+方向は競合')
  check(!bindingsOverlap(
    { kind: 'padAxis', device: 'dev-x', index: 1, direction: 1 },
    { kind: 'padAxis', device: 'dev-x', index: 1, direction: -1 },
  ), '共通軸の+方向と-方向は競合にしない（アクセル/ブレーキ）')
  const profile = defaultProfile()
  profile.bindings.cameraX = [{ kind: 'padAxis', device: 'any', index: 0, direction: 1 }]
  check(findConflicts(profile.bindings).some((c) => c.actions.includes('steer') && c.actions.includes('cameraX')),
    '操舵軸とカメラ軸の重なりを警告する')
}

{
  // 円形デッドゾーンは1回だけ掛かる（実効デッドゾーンが設定値どおり）
  const mgr = new InputManager()
  const profile = defaultProfile() // stickDeadzone 0.09、circularDeadzone 有効
  mgr.update(profile, noKeys, noMouse, noMods, [pad({})], 1 / 60, 0)
  let s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ axes: [0.08, 0, 0, 0] })], 1 / 60, 16)
  check(s.values.steer === 0, 'スティック0.08はデッドゾーン内')
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ axes: [0.13, 0, 0, 0] })], 1 / 60, 32)
  check(s.values.steer > 0, `スティック0.13はデッドゾーンを越えて効く（${s.values.steer.toFixed(3)}）`)
  // トリガーはデッドゾーン+ペダル調整の二段だが、軽い踏み込みで効き始め全開に届く
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 0.05 } })], 1 / 60, 48)
  check(s.values.throttle === 0, 'RT 5%は遊びの範囲')
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 0.15 } })], 1 / 60, 64)
  check(s.values.throttle > 0 && s.values.throttle < 0.2, 'RT 15%で細かく効き始める')
  s = mgr.update(profile, noKeys, noMouse, noMods, [pad({ buttons: { 7: 0.96 } })], 1 / 60, 80)
  check(s.values.throttle === 1, 'RT 96%で全開に届く')
}

{
  // 保存データの復旧（重複・空の機器指定・潰れたキャリブレーション・調整値の関係・保存失敗）
  const broken = sanitizeProfile({
    bindings: {
      brake: [{ kind: 'key', code: 'KeyW' }, { kind: 'key', code: 'KeyW' }],
      steer: [{ kind: 'padAxis', device: '', index: 0, direction: 'both' }],
      throttle: [{ kind: 'padAxis', device: 'dev-x', index: 1, direction: 1, calibration: { rest: 0.5, full: 0.5 } }],
    },
    tuning: { steering: { innerDeadzone: 0.9, outerDeadzone: 0.1 }, throttle: { deadzone: 0.9, maxAt: 0.05 } },
  })
  check(broken.bindings.brake?.length === 1, '重複した割り当ては1つにまとめる')
  check(broken.bindings.steer?.length === 0, '機器指定が空の割り当ては捨てる')
  check(broken.bindings.throttle?.[0]?.kind === 'padAxis'
    && !(broken.bindings.throttle[0] as { calibration?: unknown }).calibration,
  '幅が潰れたペダルキャリブレーションは捨てる')
  check(broken.tuning.steering.outerDeadzone > broken.tuning.steering.innerDeadzone
    && broken.tuning.throttle.maxAt > broken.tuning.throttle.deadzone,
  'デッドゾーンと最大到達位置の関係を保つ')
  let failSave = true
  const flaky = {
    getItem: () => null,
    setItem: () => { if (failSave) throw new Error('quota') },
  }
  const store = new InputProfileStore(flaky)
  store.createProfile('保存失敗テスト')
  check(store.saveError.length > 0, '保存失敗を黙らず知らせる')
  failSave = false
  store.save()
  check(store.saveError === '', '保存できたら失敗表示を消す')
}

// ---- 振動・FFB ----
check(hapticLevels({ speed: 0, slip: 0, assist: false, crashed: 0 }).strong === 0, '静止時は振動しない')
check(hapticLevels({ speed: 20, slip: 1.5, assist: true, crashed: 0.4, brake: 1, rpmRatio: 0.95 }).weak <= 1, '振動は合成しても最大を超えない')
{
  const tuning = defaultProfile().tuning.ffb
  check(desiredTorque({ speedKmh: 60, steer: 0.5, frontGrip: 1, kickback: 0, crash: 0, steerVelocity: 0 }, tuning) === 0, 'FFB初期OFFではトルク要求なし')
  const on = { ...tuning, enabled: true }
  const t = desiredTorque({ speedKmh: 60, steer: 0.5, frontGrip: 1, kickback: 0, crash: 0, steerVelocity: 0 }, on)
  check(t < 0 && Math.abs(t) <= on.maxOutput, 'セルフアライニングトルクと出力上限')
  const ffb = new ForceFeedback()
  check(!ffb.available, 'FFB出力先は未対応（実機命令を送らない）')
  ffb.emergencyStop()
  check(ffb.update({ speedKmh: 60, steer: 0.5, frontGrip: 1, kickback: 0, crash: 0, steerVelocity: 0 }, on) === 0, '緊急停止後は出力しない')
}

console.log(failed === 0 ? '\n全テスト合格' : `\n${failed}件失敗`)
process.exit(failed === 0 ? 0 : 1)
