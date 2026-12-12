<script setup lang="ts">
/**
 * スマホ・タブレットでは、プレイ画面をフルスクリーンの横向きに固定する。
 *
 * - 画面をタップしたタイミング（ユーザー操作が必要なため）で
 *   Fullscreen API → screen.orientation.lock('landscape') を試みる
 * - PWA マニフェストでは向きを固定しない（トップ・ログイン・設定・プロフィールは
 *   縦画面でも使えるようにするため）。横向き固定はこのプレイページだけ行い、
 *   ページを離れるときに解除して縦画面へ戻れるようにする
 * - API が使えない環境（iOS Safari など）では、縦向きの間だけ
 *   「横向きにしてください」の案内を出して横向きを促す
 * - デスクトップ（マウス操作）と Electron では何もしない
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { isElectron } from '../platform.ts'

/** 主な入力がタッチの端末か（タッチ対応のノートPCは除く） */
const isTouch =
  typeof window !== 'undefined' &&
  !isElectron() &&
  (matchMedia('(pointer: coarse)').matches ||
    (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches))

const portrait = ref(false)
let portraitQuery: MediaQueryList | null = null
let busy = false
/** 自分でフルスクリーンに入ったか（画面を離れるときに戻すため） */
let enteredFullscreen = false

function updatePortrait() {
  portrait.value = portraitQuery?.matches ?? false
}

/** フルスクリーン化と横向き固定を試みる（失敗しても案内表示に任せる） */
async function enforce() {
  if (!isTouch || busy) return
  busy = true
  try {
    const alreadyFullscreen =
      document.fullscreenElement != null || matchMedia('(display-mode: fullscreen)').matches
    // すでに横向きフルスクリーンなら、タップのたびに固定し直さない
    if (alreadyFullscreen && screen.orientation?.type.startsWith('landscape')) return
    if (!alreadyFullscreen && document.documentElement.requestFullscreen) {
      try {
        // navigationUI は型定義にない環境があるためキャストする
        await document.documentElement.requestFullscreen({
          navigationUI: 'hide',
        } as FullscreenOptions)
        enteredFullscreen = true
      } catch {
        // 拒否・非対応（iOS Safari など）。縦向き案内で横向きを促す
      }
    }
    try {
      // lock/unlock は TypeScript の型定義にないためキャストする
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (orientation: string) => Promise<void>
      }
      await orientation?.lock?.('landscape')
    } catch {
      // フルスクリーンでないと固定できないブラウザがある。その場合も案内に任せる
    }
  } finally {
    busy = false
  }
}

function onPointerDown(e: PointerEvent) {
  // メニュー等のリンクを押したときは、離脱を邪魔しない
  if ((e.target as Element | null)?.closest?.('a')) return
  void enforce()
}

onMounted(() => {
  if (!isTouch) return
  portraitQuery = matchMedia('(orientation: portrait)')
  updatePortrait()
  portraitQuery.addEventListener('change', updatePortrait)
  window.addEventListener('pointerdown', onPointerDown)
  // インストール済み PWA など、操作なしでも固定できる環境では先に試しておく
  void enforce()
})

onBeforeUnmount(() => {
  if (!isTouch) return
  portraitQuery?.removeEventListener('change', updatePortrait)
  window.removeEventListener('pointerdown', onPointerDown)
  try {
    const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void }
    orientation?.unlock?.()
  } catch {
    // 固定していなければ何も起きない
  }
  if (enteredFullscreen && document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {})
  }
})
</script>

<template>
  <div v-if="isTouch && portrait" class="rotate-gate" role="alert" aria-live="polite">
    <div class="rotate-inner">
      <svg class="rotate-icon" viewBox="0 0 64 64" aria-hidden="true">
        <rect x="22" y="6" width="20" height="38" rx="4" class="phone" />
        <path d="M12 52a24 24 0 0 0 34 4" class="arrow" />
        <path d="M46 48v9h-9" class="arrow" />
      </svg>
      <p class="rotate-title">横向きにしてください</p>
      <p class="rotate-sub">このゲームはフルスクリーンの横向き画面でプレイできます</p>
    </div>
  </div>
</template>

<style scoped>
.rotate-gate {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  background: rgba(5, 7, 15, 0.94);
  padding: max(24px, env(safe-area-inset-top)) max(24px, env(safe-area-inset-right))
    max(24px, env(safe-area-inset-bottom)) max(24px, env(safe-area-inset-left));
  box-sizing: border-box;
  text-align: center;
}
.rotate-inner {
  display: grid;
  justify-items: center;
  gap: 10px;
}
.rotate-icon {
  width: 72px;
  height: 72px;
}
.rotate-icon .phone {
  fill: none;
  stroke: var(--accent);
  stroke-width: 3;
  transform-origin: 32px 32px;
  animation: rotate-phone 1.8s ease-in-out infinite;
}
.rotate-icon .arrow {
  fill: none;
  stroke: #9aa4ba;
  stroke-width: 3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
@keyframes rotate-phone {
  0%,
  25% {
    transform: rotate(0deg);
  }
  60%,
  100% {
    transform: rotate(90deg);
  }
}
.rotate-title {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
}
.rotate-sub {
  margin: 0;
  font-size: 14px;
  color: #9aa4ba;
  line-height: 1.6;
}
</style>
