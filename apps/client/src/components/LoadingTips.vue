<script setup lang="ts">
/**
 * ローディング画面のTips・豆知識・寄付案内（Muse50）。
 *
 * 初期ローディング（variant="initial"）では進捗表示の下にカードを出し、
 * 最終処理中（variant="final"）では運転を妨げないコンパクト表示にする。
 * 読み込み完了を遅らせない（表示はタイマーだけで、完了判定には関与しない）。
 * エラー時は隠して再試行ボタンを優先する。タイマーは表示中だけ持ち、
 * 画面離脱・バックグラウンドで止める。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { hud } from '../game/state.ts'
import { inputProfileStore } from '../game/input/profile.ts'
import { bindingLabel } from '../game/input/bindings.ts'
import { isTouchDevice, platformKind } from '../platform.ts'
import {
  DONATION_DISPLAY,
  DONATION_INFO,
  LOADING_TIP_CATEGORY_LABELS,
  type LoadingTip,
  type LoadingTipCategory,
} from '../game/ui/loadingTips.ts'
import {
  LoadingTipSelector,
  resolveTipText,
  tipDisplayMs,
  type LoadingTipContext,
} from '../game/ui/loadingTipSelector.ts'

const props = withDefaults(
  defineProps<{
    variant?: 'initial' | 'final'
    active?: boolean
    /** エラー・停滞時はTipsを隠して再試行手段を優先する */
    error?: boolean
  }>(),
  { variant: 'initial', active: true, error: false },
)

/**
 * 初期→最終処理で同じセッションとして扱うため、選択器はモジュールで共有する
 * （寄付案内の「1ローディング最大1回」や履歴が二重に進まない）。
 */
const selector = new LoadingTipSelector()

const current = ref<LoadingTip | null>(null)
const currentText = ref('')
const fading = ref(false)
const copied = ref('')
const gamepadConnected = ref(false)

let timer: ReturnType<typeof setTimeout> | null = null
let fadeTimer: ReturnType<typeof setTimeout> | null = null
let copyTimer: ReturnType<typeof setTimeout> | null = null
let started = false

const reducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** カテゴリごとの小さな線画アイコン（外部画像・絵文字は使わない） */
const CATEGORY_ICONS: Record<LoadingTipCategory, string> = {
  basic: 'M12 3v3M12 18v3M3 12h3M18 12h3M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 0v14M15 6v14',
  vehicle: 'M5 16 6.5 9h11L19 16M5 16h14M5 16v3M19 16v3M7.5 13h.01M16.5 13h.01',
  road: 'M7 21 10 3M17 21 14 3M12 6v3M12 12v3M12 18v2',
  jobs: 'M4 8h13v9H4zM17 11h3l1 3v3h-4M7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm10 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  online: 'M8 12h8M12 8v8M5 5a9 9 0 1 0 14 14M19 5a9 9 0 0 1 0 14',
  world: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-9-9h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  behind: 'M8 6 3 12l5 6M16 6l5 6-5 6',
  tokyo: 'M12 3v18M8 21l4-18 4 18M6 15h12M8.5 10h7',
  settings: 'M5 7h9M18 7h1M5 12h3M12 12h7M5 17h11M20 17h-1M16 5v4M10 10v4M18 15v4',
  donation: 'M12 20s-7-4.3-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.7-9 9-9 9Z',
}

const isDonation = computed(() => current.value?.category === 'donation')
const showCopyButtons = computed(
  () => props.variant === 'initial' && isDonation.value && current.value?.donationContact,
)

function refreshGamepad() {
  try {
    gamepadConnected.value = [...(navigator.getGamepads?.() ?? [])].some((p) => p?.connected)
  } catch {
    gamepadConnected.value = false
  }
}

function donationAllowed(): boolean {
  // 最終処理中は運転を妨げないため寄付案内は出さない
  if (props.variant !== 'initial') return false
  let override: string | null = null
  try {
    override = localStorage.getItem('shutoko.donationTips')
  } catch {
    override = null
  }
  if (override === 'off') return false
  if (override === 'on') return true
  return DONATION_DISPLAY.enabled && !DONATION_DISPLAY.disabledPlatforms.includes(platformKind())
}

function buildContext(): LoadingTipContext {
  refreshGamepad()
  return {
    touch: isTouchDevice(),
    gamepad: gamepadConnected.value,
    // オフラインと確定しているときだけオンライン専用Tipsを止める（接続試行中は出す）
    online: hud.mode !== 'offline',
    platform: platformKind(),
    donationAllowed: donationAllowed(),
  }
}

/** 現在の割り当て表示（キー変更・ゲームパッド接続を反映）。取れなければ null */
function keyLabelFor(tip: LoadingTip): string | null {
  if (!tip.action) return null
  try {
    const bindings = inputProfileStore.active.bindings[tip.action] ?? []
    if (bindings.length === 0) return null
    const pad = bindings.find((b) => b.kind === 'padButton' || b.kind === 'padAxis')
    const key = bindings.find((b) => b.kind === 'key')
    if (gamepadConnected.value && pad) {
      const label = bindingLabel(pad)
      return /キー|押込|スティック/.test(label) ? label : `${label}ボタン`
    }
    if (key) return `${bindingLabel(key)}キー`
    if (pad) {
      const label = bindingLabel(pad)
      return /キー|押込|スティック/.test(label) ? label : `${label}ボタン`
    }
    return null
  } catch {
    return null
  }
}

function clearTimers() {
  if (timer) clearTimeout(timer)
  if (fadeTimer) clearTimeout(fadeTimer)
  timer = null
  fadeTimer = null
}

function showNext() {
  const tip = selector.next(buildContext())
  current.value = tip
  currentText.value = tip ? resolveTipText(tip, keyLabelFor) : ''
  fading.value = false
  if (!tip) return
  timer = setTimeout(advance, tipDisplayMs(tip, currentText.value))
}

function advance() {
  if (!props.active || props.error || document.hidden) return
  if (reducedMotion()) {
    showNext()
    return
  }
  fading.value = true
  fadeTimer = setTimeout(showNext, 280)
}

function start() {
  if (started || !props.active || props.error) return
  started = true
  if (props.variant === 'initial') selector.resetSession()
  // 短時間の読み込みで一瞬だけ光らないよう少し待つ（最終処理は長め）
  const delay = props.variant === 'initial' ? 350 : 1200
  timer = setTimeout(showNext, delay)
}

function stop() {
  started = false
  clearTimers()
  fading.value = false
  current.value = null
  currentText.value = ''
}

function onVisibility() {
  if (document.hidden) {
    // バックグラウンドでは切り替えを止める
    clearTimers()
    fading.value = false
  } else if (started && props.active && !props.error) {
    // 戻ったら現在の1枚を読み直せるよう、表示時間を最初から数える
    if (current.value) timer = setTimeout(advance, tipDisplayMs(current.value, currentText.value))
    else start()
  }
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    copied.value = value
  } catch {
    copied.value = ''
    return
  }
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => (copied.value = ''), 2500)
}

watch(
  () => [props.active, props.error] as const,
  ([active, error]) => {
    if (active && !error) start()
    else stop()
  },
)

onMounted(() => {
  refreshGamepad()
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('gamepadconnected', refreshGamepad)
  window.addEventListener('gamepaddisconnected', refreshGamepad)
  start()
})

onBeforeUnmount(() => {
  stop()
  if (copyTimer) clearTimeout(copyTimer)
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('gamepadconnected', refreshGamepad)
  window.removeEventListener('gamepaddisconnected', refreshGamepad)
})
</script>

<template>
  <div
    v-if="current && active && !error"
    class="loading-tips"
    :class="{ final: variant === 'final', donation: isDonation, fading }"
    aria-live="off"
  >
    <div class="tips-head">
      <svg class="tips-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path :d="CATEGORY_ICONS[current.category]" />
      </svg>
      <span class="tips-badge">TIPS</span>
      <span class="tips-category">{{ LOADING_TIP_CATEGORY_LABELS[current.category] }}</span>
    </div>
    <p class="tips-text">{{ currentText }}</p>
    <div v-if="showCopyButtons" class="tips-copy">
      <button type="button" class="tips-copy-btn" @click="copyText(DONATION_INFO.email)">
        {{ copied === DONATION_INFO.email ? 'コピーしました' : `${DONATION_INFO.email} をコピー` }}
      </button>
      <button type="button" class="tips-copy-btn" @click="copyText(DONATION_INFO.xAccount)">
        {{ copied === DONATION_INFO.xAccount ? 'コピーしました' : `X ${DONATION_INFO.xAccount} をコピー` }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.loading-tips {
  box-sizing: border-box;
  width: 100%;
  min-height: 92px;
  display: grid;
  align-content: start;
  gap: 7px;
  padding: 13px 16px 14px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-left: 3px solid #2e9e5b;
  border-radius: 12px;
  background: rgba(12, 16, 32, 0.82);
  color: #e8ecf4;
  text-align: left;
  opacity: 1;
  transition: opacity 0.28s ease;
  pointer-events: none;
}
.loading-tips.fading {
  opacity: 0;
}
.loading-tips.donation {
  border-left-color: var(--accent, #f0a23a);
  background: rgba(28, 21, 10, 0.85);
}
.tips-head {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #7ee2a8;
}
.donation .tips-head {
  color: var(--accent, #f0a23a);
}
.tips-icon {
  width: 17px;
  height: 17px;
  flex: none;
}
.tips-badge {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
}
.tips-category {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: rgba(232, 236, 244, 0.85);
}
.tips-text {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.tips-copy {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}
.tips-copy-btn {
  pointer-events: auto;
  appearance: none;
  border: 1px solid rgba(240, 162, 58, 0.55);
  border-radius: 999px;
  background: rgba(240, 162, 58, 0.12);
  color: #f5e9d5;
  font: inherit;
  font-size: 12.5px;
  padding: 6px 12px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.tips-copy-btn:active {
  background: rgba(240, 162, 58, 0.28);
}
/* 最終処理中: 運転を妨げないコンパクト表示 */
.loading-tips.final {
  min-height: 0;
  gap: 4px;
  padding: 9px 12px 10px;
  border-radius: 10px;
  background: rgba(5, 8, 18, 0.55);
}
.loading-tips.final .tips-text {
  font-size: 12.5px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.loading-tips.final .tips-icon {
  width: 14px;
  height: 14px;
}
/* スマホ横画面など高さが小さい画面 */
@media (max-height: 520px) {
  .loading-tips {
    min-height: 0;
    gap: 4px;
    padding: 9px 13px 10px;
  }
  .tips-text {
    font-size: 13px;
    line-height: 1.5;
  }
}
@media (prefers-reduced-motion: reduce) {
  .loading-tips {
    transition: none;
  }
}
</style>
