<script setup lang="ts">
/**
 * スマホ・タブレットでは、プレイ画面をフルスクリーンの横向きに固定する。
 *
 * - 画面をタップしたタイミング（ユーザー操作が必要なため）で
 *   Fullscreen API → screen.orientation.lock('landscape') を試みる
 * - PWA マニフェストでは向きを固定しない（トップ・ログイン・設定・プロフィールは
 *   縦画面でも使えるようにするため）。横向き固定はこのプレイページだけ行い、
 *   ページを離れるときに解除して縦画面へ戻れるようにする
 * - Android アプリ（Capacitor）では WebView 内の Fullscreen API /
 *   screen.orientation.lock が効かないため、公式プラグイン
 *   @capacitor/screen-orientation で横向き固定し、離れるときに解除する
 *   （アプリ全体の向きは AndroidManifest で固定しない。トップ・ログイン・
 *   設定は縦画面のまま使える。フルスクリーンは MainActivity の没入モードが
 *   担うので、案内バナーは出さない）
 * - API が使えない環境（iOS Safari など）では、縦向きの間だけ
 *   「横向きにしてください」の案内を出して横向きを促す
 * - デスクトップ（マウス操作）と Electron では何もしない
 * - 設定「スマホでフルスクリーン＋横向きで開く」がオフなら自動では切り替えない
 *   （画面下のボタンからは手動で切り替えられる）
 * - iPhone Safari は要素フルスクリーン非対応（iPad は対応）。その場合は
 *   ホーム画面に追加して開く案内を出す（PWA は display: standalone で
 *   アドレスバーのない表示になる）。プレイ画面自体は 100dvh＋セーフエリアで
 *   アドレスバーに被らないようにしてある（PlayPage.vue）
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ScreenOrientation } from '@capacitor/screen-orientation'
import { isCapacitor, isElectron, isIPhone, isStandalonePwa } from '../platform.ts'
import { settings } from '../game/state.ts'

/** 主な入力がタッチの端末か（タッチ対応のノートPCは除く） */
const isTouch =
  typeof window !== 'undefined' &&
  !isElectron() &&
  (matchMedia('(pointer: coarse)').matches ||
    (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches))

const portrait = ref(false)
/** フルスクリーン（または PWA のスタンドアロン）表示か */
const fullscreen = ref(false)
/** 案内バナーを閉じたか（このプレイ中だけ） */
const bannerDismissed = ref(false)
/** 要素フルスクリーンに対応しているか（iPhone Safari は非対応） */
const canFullscreen = typeof document !== 'undefined' && !!document.documentElement.requestFullscreen
let portraitQuery: MediaQueryList | null = null
let busy = false
/** 自分でフルスクリーンに入ったか（画面を離れるときに戻すため） */
let enteredFullscreen = false

function updatePortrait() {
  portrait.value = portraitQuery?.matches ?? false
}

function updateFullscreen() {
  fullscreen.value =
    // Android アプリは MainActivity の没入モードで常時フルスクリーン
    isCapacitor() ||
    document.fullscreenElement != null ||
    matchMedia('(display-mode: fullscreen)').matches ||
    isStandalonePwa()
}

/** フルスクリーン化と横向き固定を試みる（失敗しても案内表示に任せる） */
async function enforce() {
  if (!isTouch || busy) return
  busy = true
  try {
    if (isCapacitor()) {
      // WebView 内では Web 側の向き固定が効かないため、ネイティブ側で固定する。
      // 大画面（タブレット等）では Android 16 以降この固定が無効になる場合があり、
      // そのときは縦向き案内（rotate-gate）に任せる
      if (!screen.orientation?.type.startsWith('landscape')) {
        await ScreenOrientation.lock({ orientation: 'landscape' }).catch(() => {})
      }
      return
    }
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
  // 設定でオフなら自動では切り替えない（バナーのボタンからは手動でできる）
  if (!settings.fullscreenOnPlay) return
  // メニュー等のリンクを押したときは、離脱を邪魔しない
  if ((e.target as Element | null)?.closest?.('a')) return
  void enforce()
}

/** バナーのボタン: ユーザージェスチャの中でフルスクリーン化する */
function onBannerTap() {
  if (canFullscreen) void enforce()
  else bannerDismissed.value = true
}

onMounted(() => {
  if (!isTouch) return
  portraitQuery = matchMedia('(orientation: portrait)')
  updatePortrait()
  portraitQuery.addEventListener('change', updatePortrait)
  window.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('fullscreenchange', updateFullscreen)
  updateFullscreen()
  // 案内はしばらくしたら自動で引っ込める（タッチボタンの邪魔をしないため）
  setTimeout(() => (bannerDismissed.value = true), 15000)
  // インストール済み PWA など、操作なしでも固定できる環境では先に試しておく
  if (settings.fullscreenOnPlay) void enforce()
})

onBeforeUnmount(() => {
  if (!isTouch) return
  portraitQuery?.removeEventListener('change', updatePortrait)
  window.removeEventListener('pointerdown', onPointerDown)
  document.removeEventListener('fullscreenchange', updateFullscreen)
  if (isCapacitor()) {
    // トップ・設定等で縦画面へ戻れるよう、プレイを離れたら固定を解除する
    void ScreenOrientation.unlock().catch(() => {})
  }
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
  <!-- フルスクリーンでない間だけ出す案内。タップがユーザージェスチャになるので
       その場でフルスクリーン化できる（読み込み中でも押せる） -->
  <div v-if="isTouch && !portrait && !fullscreen && !bannerDismissed" class="fs-banner">
    <button v-if="canFullscreen" class="fs-btn" @click="onBannerTap">
      タップしてフルスクリーン（横向き）で開く
    </button>
    <template v-else>
      <span class="fs-note">
        {{ isIPhone() ? 'iPhone では、共有ボタンから「ホーム画面に追加」して開くとアドレスバーのないフルスクリーン表示になります' : 'ホーム画面に追加して開くとフルスクリーン表示になります' }}
      </span>
      <button class="fs-close" aria-label="案内を閉じる" @click="bannerDismissed = true">×</button>
    </template>
    <button v-if="canFullscreen" class="fs-close" aria-label="案内を閉じる" @click="bannerDismissed = true">×</button>
  </div>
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
.fs-banner {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: max(10px, env(safe-area-inset-bottom));
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 8px;
  /* 左右のタッチボタン帯(各172px)を避けて中央に収める */
  max-width: min(560px, calc(100vw - 360px));
  min-width: min(300px, calc(100vw - 24px));
  padding: 6px 6px 6px 12px;
  border: 1px solid var(--line);
  border-top: 3px solid var(--accent);
  border-radius: var(--radius);
  background: rgba(14, 16, 15, 0.94);
  color: var(--text);
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
}
.fs-btn {
  border: 0;
  border-radius: var(--radius);
  min-height: var(--tap);
  padding: 8px 14px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.fs-note { text-align: left; }
.fs-close {
  border: 0;
  background: transparent;
  color: var(--sub);
  font-size: 18px;
  line-height: 1;
  width: var(--tap);
  height: var(--tap);
  padding: 0;
  cursor: pointer;
  flex: none;
}
.rotate-gate {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  background: var(--bg);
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
  stroke: var(--sub);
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
  color: var(--sub);
  line-height: 1.6;
}
</style>
