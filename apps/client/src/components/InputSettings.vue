<script setup lang="ts">
/**
 * 操作設定（キーコンフィグ・ゲームパッド・ハンコン・キャリブレーション）。
 *
 * - 全アクションに複数割り当て（キー/マウス/ボタン/軸）。押して登録・軸を動かして登録
 * - 競合警告と交換、個別/全体初期化、作動方式（押した瞬間/トグル/長押し）
 * - プロファイル複数持ち・複製・名称変更・削除・JSON入出力・機種別自動読み込み
 * - リアルタイム入力モニター、キャリブレーションウィザード、詳細調整
 * - ゲームパッドだけでも操作できる（十字キー/スティックで移動、A決定、LB/RBタブ切替、B閉じる）
 * 開いている間は運転入力を通さない（inputUiState）。閉じたらポーリングも止まる。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ACTIONS, ACTION_CATEGORIES, type ActionId } from '../game/input/actions.ts'
import {
  bindingLabel, bindingsOverlap, browserReservedWarning, findConflicts, freshDefaultBindings, sameBinding,
  type Activation, type InputBinding, type Modifier,
} from '../game/input/bindings.ts'
import { KNOWN_DEVICE_FAMILIES } from '../game/input/devices.ts'
import { inputUiState } from '../game/input/Input.ts'
import { detectCapture, snapshotPads, type PadSnapshot } from '../game/input/manager.ts'
import { ROTATION_PRESETS } from '../game/input/normalize.ts'
import { inputProfileStore } from '../game/input/profile.ts'
import { webHidAvailable } from '../game/input/ffb.ts'
import InputMonitor from './InputMonitor.vue'

const emit = defineEmits<{ close: [] }>()
const store = inputProfileStore
const version = ref(0)
const message = ref(store.recoveredNote)
const unsubscribe = store.subscribe(() => {
  version.value++
  if (store.saveError) message.value = store.saveError
})
const profile = computed(() => { void version.value; return store.active })
const tab = ref<string>('driving')
const root = ref<HTMLElement>()
const snapshots = ref<PadSnapshot[]>([])
const renameText = ref('')
const importText = ref('')
const showImport = ref(false)

// ---- ポーリング（開いている間だけ） ----
let raf = 0
let frame = 0
const prevPadButtons = new Map<string, boolean[]>()
function poll() {
  raf = requestAnimationFrame(poll)
  frame++
  const pads = (navigator.getGamepads?.() ?? []) as readonly (Gamepad | null)[]
  const snaps = snapshotPads(pads)
  if (frame % 2 === 0) snapshots.value = snaps
  if (capture.value) {
    const hit = detectCapture(capture.value.baseline, snaps)
    if (hit) finishCapture(hit)
  }
  if (wizard.value?.phase === 'detect') {
    const hit = detectCapture(wizard.value.baseline, snaps, { axisThreshold: 0.3 })
    if (hit?.kind === 'padAxis') wizardAxisDetected(hit)
  }
  padNav(snaps)
}

// ゲームパッドだけで設定画面を操作する
function padNav(snaps: PadSnapshot[]) {
  if (capture.value || wizard.value) return
  // 切断された機器は忘れる。再接続時は押しっぱなしを「押した瞬間」にしない
  const present = new Set(snaps.map((s) => s.deviceKey))
  for (const key of [...prevPadButtons.keys()]) if (!present.has(key)) prevPadButtons.delete(key)
  for (const snap of snaps) {
    if (!snap.info.standard) continue
    if (!prevPadButtons.has(snap.deviceKey)) {
      prevPadButtons.set(snap.deviceKey, snap.buttons.map((v) => v > 0.5))
      continue
    }
    const prev = prevPadButtons.get(snap.deviceKey) ?? []
    const pressed = (i: number) => (snap.buttons[i] ?? 0) > 0.5 && !prev[i]
    const focusables = () =>
      [...(root.value?.querySelectorAll<HTMLElement>('button, select, input, textarea, [tabindex]') ?? [])]
        .filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null)
    const move = (dir: 1 | -1) => {
      const list = focusables()
      if (!list.length) return
      const i = list.indexOf(document.activeElement as HTMLElement)
      list[(i + dir + list.length) % list.length]?.focus()
    }
    if (pressed(13) || pressed(15)) move(1)
    if (pressed(12) || pressed(14)) move(-1)
    if (pressed(0)) (document.activeElement as HTMLElement | null)?.click?.()
    if (pressed(1)) emit('close')
    if (pressed(4) || pressed(5)) {
      const ids = ACTION_CATEGORIES.map((c) => c.id)
      const i = ids.indexOf(tab.value as never)
      tab.value = ids[(i + (pressed(5) ? 1 : -1) + ids.length) % ids.length]
    }
    prevPadButtons.set(snap.deviceKey, snap.buttons.map((v) => v > 0.5))
  }
}

// ---- 割り当てキャプチャ ----
interface CaptureState { action: ActionId; baseline: PadSnapshot[] }
const capture = ref<CaptureState | null>(null)
const pendingConflict = ref<{ action: ActionId; binding: InputBinding; others: ActionId[] } | null>(null)

function startCapture(action: ActionId) {
  capture.value = { action, baseline: snapshotPads((navigator.getGamepads?.() ?? []) as readonly (Gamepad | null)[]) }
  inputUiState.captureActive = true
  message.value = '割り当てたいキー・ボタン・マウスを押すか、軸（スティック・ハンドル・ペダル）を大きく動かしてください。Escでキャンセル'
}
function cancelCapture() {
  capture.value = null
  inputUiState.captureActive = false
  message.value = ''
}
function finishCapture(binding: InputBinding) {
  const action = capture.value?.action
  cancelCapture()
  if (!action) return
  const warning = browserReservedWarning(binding)
  const others = (Object.entries(profile.value.bindings) as [ActionId, InputBinding[]][])
    .filter(([id, list]) => id !== action && (list ?? []).some((b) => bindingsOverlap(b, binding)))
    .map(([id]) => id)
  if (others.length) {
    pendingConflict.value = { action, binding, others }
    message.value = '同じ入力が別の操作にも割り当てられています'
    return
  }
  addBinding(action, binding)
  message.value = warning ?? '割り当てました'
}
function addBinding(action: ActionId, binding: InputBinding) {
  const list = profile.value.bindings[action] ?? []
  if (!list.some((b) => sameBinding(b, binding))) list.push(binding)
  profile.value.bindings[action] = list
  // 手動登録した機器は、このプロファイルを自動で読み込む対象にする
  if (binding.kind === 'padButton' || binding.kind === 'padAxis') {
    if (binding.device !== 'any' && binding.device !== 'any-standard') {
      store.data.deviceProfiles[binding.device] = profile.value.id
    }
  }
  store.save()
}
function resolveConflict(mode: 'both' | 'swap' | 'cancel') {
  const pending = pendingConflict.value
  pendingConflict.value = null
  if (!pending || mode === 'cancel') { message.value = ''; return }
  if (mode === 'swap') {
    for (const other of pending.others) {
      profile.value.bindings[other] = (profile.value.bindings[other] ?? []).filter((b) => !bindingsOverlap(b, pending.binding))
    }
  }
  addBinding(pending.action, pending.binding)
  message.value = mode === 'swap' ? '競合先から移して割り当てました' : '両方に割り当てました（同時に効きます）'
}
function onCaptureKey(e: KeyboardEvent) {
  if (!capture.value) return
  e.preventDefault()
  e.stopPropagation()
  if (e.code === 'Escape') { cancelCapture(); return }
  if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) {
    // 修飾キー単体の割り当て（クラッチ等）は離した時点で確定させるため、ここでは待つ
    return
  }
  const mods: Modifier[] = []
  if (e.ctrlKey) mods.push('ctrl')
  if (e.altKey) mods.push('alt')
  if (e.shiftKey) mods.push('shift')
  if (e.metaKey) mods.push('meta')
  finishCapture({ kind: 'key', code: e.code, ...(mods.length ? { mods } : {}) })
}
function onCaptureKeyUp(e: KeyboardEvent) {
  if (!capture.value) return
  if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) {
    finishCapture({ kind: 'key', code: e.code })
  }
}
function onCaptureMouse(e: MouseEvent) {
  if (!capture.value) return
  e.preventDefault()
  const mods: Modifier[] = []
  if (e.ctrlKey) mods.push('ctrl')
  if (e.altKey) mods.push('alt')
  if (e.shiftKey) mods.push('shift')
  if (e.metaKey) mods.push('meta')
  finishCapture({ kind: 'mouse', button: e.button, ...(mods.length ? { mods } : {}) })
}

function removeBinding(action: ActionId, binding: InputBinding) {
  profile.value.bindings[action] = (profile.value.bindings[action] ?? []).filter((b) => !sameBinding(b, binding))
  store.save()
}
function resetAction(action: ActionId) {
  profile.value.bindings[action] = freshDefaultBindings()[action] ?? []
  delete profile.value.actionSettings[action]
  store.save()
}
function setActivation(action: ActionId, activation: Activation) {
  profile.value.actionSettings[action] = { ...profile.value.actionSettings[action], activation }
  store.save()
}
function activationOf(action: ActionId): Activation {
  return profile.value.actionSettings[action]?.activation
    ?? ACTIONS.find((a) => a.id === action)?.activation ?? 'press'
}
const conflicts = computed(() => { void version.value; return findConflicts(profile.value.bindings) })
const tabActions = computed(() => ACTIONS.filter((a) => a.category === tab.value))
const deviceLabel = (device: string) =>
  snapshots.value.find((s) => s.deviceKey === device)?.info.label

// ---- プロファイル操作 ----
function onSelectProfile(e: Event) { store.setActive((e.target as HTMLSelectElement).value) }
function exportProfile() {
  const blob = new Blob([store.exportJson()], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `shutoko-input-${profile.value.name}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}
function importProfile() {
  const imported = store.importJson(importText.value)
  message.value = imported ? `プロファイル「${imported.name}」を取り込みました` : 'JSONが壊れているため取り込めませんでした'
  if (imported) { importText.value = ''; showImport.value = false }
}
function resetAll() {
  store.resetActiveToDefaults()
  message.value = 'このプロファイルを初期値に戻しました'
}

// ---- キャリブレーションウィザード ----
type WizardTarget = 'steer' | 'throttle' | 'brake' | 'clutch' | 'handbrake'
const WIZARD_STEPS: { target: WizardTarget; label: string; phases: string[] }[] = [
  { target: 'steer', label: 'ステアリング', phases: ['ハンドルを大きく回して軸を検出', 'ハンドルを中央に合わせて「記録」', '左いっぱいまで回して「記録」', '右いっぱいまで回して「記録」'] },
  { target: 'throttle', label: 'アクセル', phases: ['アクセルを大きく踏んで軸を検出', 'アクセルを離して「記録」', 'アクセルを最大まで踏んで「記録」'] },
  { target: 'brake', label: 'ブレーキ', phases: ['ブレーキを大きく踏んで軸を検出', 'ブレーキを離して「記録」', 'ブレーキを最大まで踏んで「記録」'] },
  { target: 'clutch', label: 'クラッチ', phases: ['クラッチを大きく踏んで軸を検出', 'クラッチを離して「記録」', 'クラッチを最大まで踏んで「記録」'] },
  { target: 'handbrake', label: 'アナログサイドブレーキ', phases: ['サイドブレーキを大きく引いて軸を検出', '戻して「記録」', '最大まで引いて「記録」'] },
]
interface WizardState {
  step: number
  phase: 'detect' | 'record' | 'done'
  phaseIndex: number
  baseline: PadSnapshot[]
  axis: { device: string; index: number } | null
  recorded: Record<string, number[]>
  axes: Partial<Record<WizardTarget, { device: string; index: number }>>
}
const wizard = ref<WizardState | null>(null)
function startWizard() {
  wizard.value = {
    step: 0, phase: 'detect', phaseIndex: 0,
    baseline: snapshotPads((navigator.getGamepads?.() ?? []) as readonly (Gamepad | null)[]),
    axis: null, recorded: {}, axes: {},
  }
  inputUiState.captureActive = true
}
function wizardAxisDetected(binding: InputBinding) {
  const w = wizard.value
  if (!w || binding.kind !== 'padAxis') return
  w.axis = { device: binding.device, index: binding.index }
  w.axes[WIZARD_STEPS[w.step].target] = w.axis
  w.phase = 'record'
  w.phaseIndex = 1
}
function wizardCurrentRaw(): number | null {
  const w = wizard.value
  if (!w?.axis) return null
  const snap = snapshots.value.find((s) => s.deviceKey === w.axis!.device)
  return snap ? (snap.axes[w.axis.index] ?? null) : null
}
function wizardRecord() {
  const w = wizard.value
  const raw = wizardCurrentRaw()
  if (!w || raw === null) { message.value = '機器の軸値が読めません。接続を確認してください'; return }
  const target = WIZARD_STEPS[w.step].target
  ;(w.recorded[target] ??= []).push(raw)
  w.phaseIndex++
  if (w.phaseIndex >= WIZARD_STEPS[w.step].phases.length) wizardNextStep()
}
function wizardSkip() {
  const w = wizard.value
  if (!w) return
  delete w.recorded[WIZARD_STEPS[w.step].target]
  delete w.axes[WIZARD_STEPS[w.step].target]
  wizardNextStep()
}
function wizardNextStep() {
  const w = wizard.value
  if (!w) return
  w.step++
  w.axis = null
  w.phaseIndex = 0
  if (w.step >= WIZARD_STEPS.length) {
    w.phase = 'done'
  } else {
    w.phase = 'detect'
    w.baseline = snapshotPads((navigator.getGamepads?.() ?? []) as readonly (Gamepad | null)[])
  }
}
function wizardSave() {
  const w = wizard.value
  if (!w) return
  for (const stepDef of WIZARD_STEPS) {
    const axisInfo = w.axes[stepDef.target]
    const rec = w.recorded[stepDef.target]
    if (!axisInfo || !rec?.length) continue
    const binding: InputBinding = stepDef.target === 'steer'
      ? { kind: 'padAxis', device: axisInfo.device, index: axisInfo.index, direction: 'both',
          calibration: { center: rec[0], min: rec[1], max: rec[2] } }
      : { kind: 'padAxis', device: axisInfo.device, index: axisInfo.index,
          direction: (rec[1] ?? 1) >= (rec[0] ?? 0) ? 1 : -1,
          calibration: { rest: rec[0], full: rec[1] } }
    // 同じ機器の古い軸割り当てだけ置き換え、キー割り当ては残す
    const list = (profile.value.bindings[stepDef.target] ?? [])
      .filter((b) => !(b.kind === 'padAxis' && b.device === axisInfo.device))
    list.push(binding)
    profile.value.bindings[stepDef.target] = list
    store.data.deviceProfiles[axisInfo.device] = profile.value.id
  }
  store.save()
  wizard.value = null
  inputUiState.captureActive = false
  message.value = 'キャリブレーションをプロファイルに保存しました'
}
function wizardCancel() {
  wizard.value = null
  inputUiState.captureActive = false
}

// ---- 調整値 ----
function saveTuning() { store.save() }
const tuning = computed(() => profile.value.tuning)

onMounted(() => {
  inputUiState.settingsOpen = true
  window.addEventListener('keydown', onCaptureKey, true)
  window.addEventListener('keyup', onCaptureKeyUp, true)
  poll()
})
onBeforeUnmount(() => {
  inputUiState.settingsOpen = false
  inputUiState.captureActive = false
  cancelAnimationFrame(raf)
  window.removeEventListener('keydown', onCaptureKey, true)
  window.removeEventListener('keyup', onCaptureKeyUp, true)
  unsubscribe()
})
</script>

<template>
  <div ref="root" class="input-settings">
    <!-- プロファイル操作は「選ぶ・作る」「名前・入出力」「危険な操作」に分ける -->
    <div class="profile-bar">
      <label class="profile-select">プロファイル
        <select :value="profile.id" @change="onSelectProfile">
          <option v-for="p in store.data.profiles" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </label>
      <button class="btn small" @click="store.createProfile('新しいプロファイル')">新規</button>
      <button class="btn small" @click="store.duplicateProfile(profile.id)">複製</button>
      <label class="check">
        <input type="checkbox" v-model="store.data.autoLoadByDevice" @change="store.save()">
        接続時に機種別プロファイルを自動で読み込む
      </label>
    </div>
    <div class="profile-bar">
      <input v-model="renameText" class="rename" :placeholder="profile.name" aria-label="プロファイル名">
      <button class="btn small" :disabled="!renameText.trim()" @click="store.renameProfile(profile.id, renameText); renameText = ''">名称変更</button>
      <button class="btn small" @click="exportProfile">JSON出力</button>
      <button class="btn small" :aria-expanded="showImport" @click="showImport = !showImport">JSON取込</button>
    </div>
    <div class="danger-zone">
      <span class="danger-title">危険な操作</span>
      <button class="btn small danger" :disabled="store.data.profiles.length <= 1" @click="store.deleteProfile(profile.id)">このプロファイルを削除</button>
      <button class="btn small danger" @click="resetAll">全設定を初期化</button>
    </div>
    <div v-if="showImport" class="import-box">
      <textarea v-model="importText" rows="5" placeholder="エクスポートしたJSONを貼り付け" />
      <button class="btn small" @click="importProfile">取り込む</button>
    </div>
    <p v-if="message" class="message" role="status">{{ message }}</p>
    <p v-if="conflicts.length" class="warn">
      競合している割り当てが{{ conflicts.length }}件あります（同じ入力で複数の操作が同時に効きます）。
    </p>
    <div v-if="pendingConflict" class="conflict-box">
      <span>「{{ bindingLabel(pendingConflict.binding, deviceLabel) }}」は既に別の操作に割り当てられています。</span>
      <button class="btn small" @click="resolveConflict('swap')">競合先から移す（交換）</button>
      <button class="btn small" @click="resolveConflict('both')">両方に割り当てる</button>
      <button class="btn small" @click="resolveConflict('cancel')">キャンセル</button>
    </div>
    <div v-if="capture" class="capture-box" @mousedown="onCaptureMouse">
      入力待ち… キー・ボタン・マウスを押すか、軸を大きく動かしてください（Escでキャンセル）
      <button class="btn small" @mousedown.stop @click="cancelCapture">キャンセル</button>
    </div>

    <nav class="tabs" aria-label="操作カテゴリ">
      <button
        v-for="c in ACTION_CATEGORIES" :key="c.id"
        class="tab" :class="{ active: tab === c.id }" :aria-pressed="tab === c.id" @click="tab = c.id"
      >{{ c.label }}</button>
    </nav>

    <!-- アクション割り当て -->
    <div v-if="!['gamepad', 'wheel', 'calibration'].includes(tab)" class="actions">
      <div v-for="def in tabActions" :key="def.id" class="action-row">
        <div class="action-head">
          <span class="action-label">{{ def.label }}</span>
          <span v-if="def.note" class="action-note">{{ def.note }}</span>
        </div>
        <div class="bindings">
          <span v-for="(b, i) in profile.bindings[def.id] ?? []" :key="i" class="chip">
            {{ bindingLabel(b, deviceLabel) }}
            <button class="chip-x" :aria-label="`${def.label}の割り当てを解除`" @click="removeBinding(def.id, b)">×</button>
          </span>
          <span v-if="!(profile.bindings[def.id]?.length)" class="unbound">未割り当て</span>
          <button class="btn small" @click="startCapture(def.id)">＋ 割り当て</button>
          <button class="btn small ghost" @click="resetAction(def.id)">初期化</button>
          <select
            v-if="def.kind !== 'analog'"
            :value="activationOf(def.id)"
            :aria-label="`${def.label}の作動方式`"
            @change="setActivation(def.id, ($event.target as HTMLSelectElement).value as Activation)"
          >
            <option value="press">押した瞬間／押している間</option>
            <option value="toggle">トグル</option>
            <option value="longPress">長押し</option>
          </select>
          <label v-if="def.kind !== 'analog' && activationOf(def.id) === 'longPress'" class="long-ms">
            長押し判定
            <input
              type="number" min="100" max="3000" step="50"
              :value="profile.actionSettings[def.id]?.longPressMs ?? 500"
              @change="profile.actionSettings[def.id] = { ...profile.actionSettings[def.id], longPressMs: Number(($event.target as HTMLInputElement).value) }; store.save()"
            >ms
          </label>
        </div>
      </div>
    </div>

    <!-- ゲームパッド -->
    <div v-else-if="tab === 'gamepad'" class="pane">
      <InputMonitor :snapshots="snapshots" :profile="profile" />
      <h3>ゲームパッド調整</h3>
      <div class="sliders">
        <label>スティックデッドゾーン {{ Math.round(tuning.gamepad.stickDeadzone * 100) }}%
          <input type="range" min="0" max="0.4" step="0.01" v-model.number="tuning.gamepad.stickDeadzone" @change="saveTuning"></label>
        <label>トリガーデッドゾーン {{ Math.round(tuning.gamepad.triggerDeadzone * 100) }}%
          <input type="range" min="0" max="0.4" step="0.01" v-model.number="tuning.gamepad.triggerDeadzone" @change="saveTuning"></label>
        <label>振動の強さ {{ Math.round(tuning.gamepad.vibration * 100) }}%
          <input type="range" min="0" max="1" step="0.05" v-model.number="tuning.gamepad.vibration" @change="saveTuning"></label>
        <label>カメラ感度 {{ tuning.gamepad.cameraSensitivity.toFixed(2) }}
          <input type="range" min="0.2" max="3" step="0.05" v-model.number="tuning.gamepad.cameraSensitivity" @change="saveTuning"></label>
        <label>操舵復帰速度 {{ tuning.gamepad.steerReturnRate.toFixed(2) }}
          <input type="range" min="0.2" max="4" step="0.1" v-model.number="tuning.gamepad.steerReturnRate" @change="saveTuning"></label>
        <label>高速域の操舵感度 {{ tuning.gamepad.highSpeedSensitivity.toFixed(2) }}
          <input type="range" min="0.1" max="1.5" step="0.05" v-model.number="tuning.gamepad.highSpeedSensitivity" @change="saveTuning"></label>
        <label class="check"><input type="checkbox" v-model="tuning.gamepad.circularDeadzone" @change="saveTuning"> 円形デッドゾーン（スティックドリフト補正）</label>
        <label class="check"><input type="checkbox" v-model="tuning.gamepad.cameraInvertY" @change="saveTuning"> カメラ上下反転</label>
      </div>
      <p class="note">対応を想定する機種（実機検証済みという意味ではありません）: {{ KNOWN_DEVICE_FAMILIES.slice(0, 4).join(' / ') }}</p>
    </div>

    <!-- ハンコン -->
    <div v-else-if="tab === 'wheel'" class="pane">
      <InputMonitor :snapshots="snapshots" :profile="profile" />
      <h3>ステアリング調整</h3>
      <div class="sliders">
        <label>内側デッドゾーン {{ Math.round(tuning.steering.innerDeadzone * 100) }}%
          <input type="range" min="0" max="0.3" step="0.005" v-model.number="tuning.steering.innerDeadzone" @change="saveTuning"></label>
        <label>外側デッドゾーン（最大になる位置） {{ Math.round(tuning.steering.outerDeadzone * 100) }}%
          <input type="range" min="0.5" max="1" step="0.01" v-model.number="tuning.steering.outerDeadzone" @change="saveTuning"></label>
        <label>感度 {{ tuning.steering.sensitivity.toFixed(2) }}
          <input type="range" min="0.3" max="2" step="0.05" v-model.number="tuning.steering.sensitivity" @change="saveTuning"></label>
        <label>応答曲線 {{ tuning.steering.curve.toFixed(2) }}
          <input type="range" min="0.5" max="2.5" step="0.05" v-model.number="tuning.steering.curve" @change="saveTuning"></label>
        <label>リニアリティ {{ Math.round(tuning.steering.linearity * 100) }}%
          <input type="range" min="0" max="1" step="0.05" v-model.number="tuning.steering.linearity" @change="saveTuning"></label>
        <label>スムージング {{ tuning.steering.smoothingMs }}ms
          <input type="range" min="0" max="150" step="5" v-model.number="tuning.steering.smoothingMs" @change="saveTuning"></label>
        <label>中心位置補正 {{ tuning.steering.centerOffset.toFixed(3) }}
          <input type="range" min="-0.2" max="0.2" step="0.005" v-model.number="tuning.steering.centerOffset" @change="saveTuning"></label>
        <label>速度依存補正 {{ tuning.steering.speedSensitivity.toFixed(2) }}
          <input type="range" min="0" max="2" step="0.05" v-model.number="tuning.steering.speedSensitivity" @change="saveTuning"></label>
        <label>物理ハンコンの回転角（度。0=未設定）
          <input type="number" min="0" max="2880" step="90" v-model.number="tuning.steering.physicalRotationDeg" @change="saveTuning"></label>
        <label>ゲーム側の最大入力角度
          <select v-model.number="tuning.steering.gameRotationDeg" @change="saveTuning">
            <option v-for="deg in ROTATION_PRESETS" :key="deg" :value="deg">{{ deg }}°</option>
          </select>
          <input type="number" min="90" max="2880" step="10" v-model.number="tuning.steering.gameRotationDeg" @change="saveTuning" aria-label="カスタム回転角">
        </label>
        <label class="check"><input type="checkbox" v-model="tuning.steering.invert" @change="saveTuning"> 左右反転</label>
        <label class="check"><input type="checkbox" v-model="tuning.steering.wheelRaw" @change="saveTuning"> ハンコンでは自動補正・過剰スムージングを無効化</label>
        <label class="check"><input type="checkbox" v-model="tuning.steering.legacyWheelFallback" @change="saveTuning"> 未登録の非標準機器を軸0=ステアリングで使う（従来互換）</label>
      </div>
      <h3>ペダル調整</h3>
      <div class="sliders">
        <template v-for="pedal in (['throttle', 'brake', 'clutch'] as const)" :key="pedal">
          <label>{{ { throttle: 'アクセル', brake: 'ブレーキ', clutch: 'クラッチ' }[pedal] }} デッドゾーン {{ Math.round(tuning[pedal].deadzone * 100) }}%
            <input type="range" min="0" max="0.3" step="0.01" v-model.number="tuning[pedal].deadzone" @change="saveTuning"></label>
          <label>{{ { throttle: 'アクセル', brake: 'ブレーキ', clutch: 'クラッチ' }[pedal] }} 最大踏み込み補正 {{ Math.round(tuning[pedal].maxAt * 100) }}%
            <input type="range" min="0.5" max="1" step="0.01" v-model.number="tuning[pedal].maxAt" @change="saveTuning"></label>
          <label>{{ { throttle: 'アクセル', brake: 'ブレーキ', clutch: 'クラッチ' }[pedal] }} 感度曲線（ガンマ） {{ tuning[pedal].gamma.toFixed(2) }}
            <input type="range" min="0.5" max="2.5" step="0.05" v-model.number="tuning[pedal].gamma" @change="saveTuning"></label>
        </template>
      </div>
      <h3>フォースフィードバック（FFB）</h3>
      <p class="note">
        ブラウザのGamepad APIではハンコンのモーターを直接制御できません。現在は
        <strong>未対応</strong>で、トルク要求の計算と安全制限だけを用意しています
        （WebHID: {{ webHidAvailable() ? 'このブラウザで利用可能' : '利用不可' }}。
        実機仕様が不明な命令は送りません）。初期状態はOFFです。
      </p>
      <div class="sliders">
        <label class="check"><input type="checkbox" v-model="tuning.ffb.enabled" @change="saveTuning"> FFBを有効にする（出力先が接続されるまで実機は動きません）</label>
        <label>強さ {{ Math.round(tuning.ffb.strength * 100) }}%
          <input type="range" min="0" max="1" step="0.05" v-model.number="tuning.ffb.strength" @change="saveTuning"></label>
        <label>出力上限 {{ Math.round(tuning.ffb.maxOutput * 100) }}%
          <input type="range" min="0" max="1" step="0.05" v-model.number="tuning.ffb.maxOutput" @change="saveTuning"></label>
        <label>減衰 {{ Math.round(tuning.ffb.damper * 100) }}%
          <input type="range" min="0" max="1" step="0.05" v-model.number="tuning.ffb.damper" @change="saveTuning"></label>
        <label>センタリング {{ Math.round(tuning.ffb.centering * 100) }}%
          <input type="range" min="0" max="1" step="0.05" v-model.number="tuning.ffb.centering" @change="saveTuning"></label>
      </div>
      <p class="note">対応を想定する機種（実機検証済みという意味ではありません）: {{ KNOWN_DEVICE_FAMILIES.slice(4).join(' / ') }}</p>
    </div>

    <!-- キャリブレーション -->
    <div v-else class="pane">
      <InputMonitor :snapshots="snapshots" :profile="profile" />
      <div v-if="!wizard">
        <p class="note">
          初めて使う機器向けの手順です。ハンドル・ペダルの軸を検出して、
          中央・最大・離した位置を記録します。各工程はスキップできます。
          独立ペダル・独立シフターなど複数機器の組み合わせもそのまま使えます
          （シフターのボタンは「トランスミッション」タブで割り当ててください）。
        </p>
        <button class="btn" @click="startWizard">キャリブレーション開始</button>
      </div>
      <div v-else-if="wizard.phase === 'done'" class="wizard">
        <p>記録が終わりました。内容を確認して保存してください（保存するまで現在の設定は変わりません）。</p>
        <ul>
          <li v-for="stepDef in WIZARD_STEPS" :key="stepDef.target">
            {{ stepDef.label }}:
            {{ wizard.recorded[stepDef.target]?.length ? wizard.recorded[stepDef.target]!.map((v) => v.toFixed(2)).join(' → ') : 'スキップ' }}
          </li>
        </ul>
        <button class="btn" @click="wizardSave">プロファイルに保存</button>
        <button class="btn ghost" @click="wizardCancel">保存せず終了</button>
      </div>
      <div v-else class="wizard">
        <p class="wizard-step">
          {{ wizard.step + 1 }} / {{ WIZARD_STEPS.length }}: {{ WIZARD_STEPS[wizard.step].label }}
        </p>
        <p>{{ WIZARD_STEPS[wizard.step].phases[wizard.phaseIndex] }}</p>
        <p v-if="wizard.phase === 'record'" class="note">現在の軸値: {{ wizardCurrentRaw()?.toFixed(3) ?? '読めません' }}</p>
        <div class="row">
          <button v-if="wizard.phase === 'record'" class="btn" @click="wizardRecord">記録</button>
          <button class="btn ghost" @click="wizardSkip">この項目をスキップ</button>
          <button class="btn ghost" @click="wizardCancel">中止</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.input-settings { display: grid; gap: 12px; min-width: 0; font-variant-numeric: tabular-nums; }
.profile-bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.profile-bar label { display: flex; gap: 8px; align-items: center; font-size: 14px; margin: 0; color: var(--text); }
.profile-select select { min-width: min(200px, 60vw); }
.rename { width: min(180px, 100%); flex: 1 1 140px; }
.check {
  display: flex; gap: 10px; align-items: center; min-height: var(--tap);
  font-size: 13px; color: var(--text); cursor: pointer;
}
.check input { width: 20px; height: 20px; flex: none; margin: 0; accent-color: var(--accent); }
.danger-zone {
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
  padding: 10px 12px;
  border: 1px solid var(--danger); border-left-width: 4px; border-radius: var(--radius);
}
.danger-title { color: var(--danger); font-size: 13px; font-weight: 700; margin-right: auto; }
.btn.small { min-height: var(--tap); padding: 8px 12px; font-size: 13px; }
.btn.ghost { background: transparent; border: 1px solid var(--line); color: var(--sub); }
.btn.danger { color: var(--danger); border-color: var(--danger); background: transparent; }
.message { color: var(--text); border-left: 3px solid var(--sign); padding-left: 10px; font-size: 14px; margin: 0; }
.warn { color: var(--accent); font-size: 13px; margin: 0; }
.note { color: var(--sub); font-size: 13px; line-height: 1.6; }
.conflict-box, .capture-box {
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
  border: 1px solid var(--accent); border-left-width: 4px;
  border-radius: var(--radius); padding: 10px 12px; font-size: 14px;
}
.import-box { display: grid; gap: 8px; justify-items: start; }
.import-box textarea { width: 100%; box-sizing: border-box; }
.tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.tab {
  min-height: var(--tap); padding: 8px 14px;
  background: var(--surface); color: var(--sub); cursor: pointer;
  border: 1px solid var(--line); border-radius: var(--radius); font-size: 13px;
}
.tab.active {
  color: var(--sign-text); background: var(--sign);
  border-color: rgba(255, 255, 255, 0.55); font-weight: 700;
}
.actions { display: grid; gap: 4px; }
.action-row {
  display: grid; grid-template-columns: minmax(0, 220px) minmax(0, 1fr); gap: 10px; align-items: start;
  padding: 8px 0; border-bottom: 1px solid var(--line);
}
.action-label { font-weight: 700; font-size: 14px; display: block; }
.action-note { color: var(--sub); font-size: 12px; line-height: 1.5; display: block; }
.bindings { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-width: 0; }
.chip {
  display: inline-flex; gap: 2px; align-items: center; min-height: var(--tap);
  box-sizing: border-box;
  background: var(--bg2); border: 1px solid var(--line); border-bottom-width: 2px;
  border-radius: var(--radius); padding: 2px 2px 2px 10px; font-size: 13px;
  overflow-wrap: anywhere;
}
.chip-x {
  min-width: 40px; min-height: var(--tap);
  background: none; border: none; color: var(--sub); cursor: pointer; font-size: 16px; padding: 0;
}
.unbound { color: var(--sub); font-size: 13px; }
.long-ms { font-size: 13px; color: var(--sub); display: flex; gap: 4px; align-items: center; margin: 0; }
.long-ms input { width: 84px; }
.pane { display: grid; gap: 12px; min-width: 0; }
.pane h3 {
  margin: 10px 0 0; padding-bottom: 3px;
  border-bottom: 2px solid var(--sign); font-size: 15px;
}
.sliders { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); gap: 6px 18px; }
.sliders label { display: grid; gap: 2px; font-size: 13px; color: var(--sub); margin: 0; }
.sliders label.check { display: flex; color: var(--text); font-size: 14px; }
.sliders input[type='range'] { min-height: var(--tap); accent-color: var(--accent); padding: 0; }
.wizard { display: grid; gap: 10px; justify-items: start; }
.wizard-step { font-weight: 700; margin: 0; }
.row { display: flex; gap: 8px; flex-wrap: wrap; }
select, input[type='number'], input[type='text'], .rename, textarea {
  background: var(--bg2); color: var(--text); border: 1px solid var(--line);
  border-radius: var(--radius); min-height: var(--tap); padding: 8px 10px;
  font-size: 14px; box-sizing: border-box; max-width: 100%;
}
button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible {
  outline: 2px solid var(--accent); outline-offset: 1px;
}
@media (max-width: 640px) {
  .action-row { grid-template-columns: minmax(0, 1fr); }
  .danger-title { width: 100%; }
}
</style>
