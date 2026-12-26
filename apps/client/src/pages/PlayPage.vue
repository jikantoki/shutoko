<script setup lang="ts">
/**
 * プレイ画面（/play）。3D の描画は Game クラスに任せ、ここではボタンや表示（HUD）だけを扱う。
 */
import { markRaw, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { Game } from '../game/Game.ts'
import { startScreenWakeLock, stopScreenWakeLock } from '../game/wakeLock.ts'
import { benchmark, hud, ui } from '../game/state.ts'
import { inputProfileStore } from '../game/input/profile.ts'
import HudPanel from '../components/HudPanel.vue'
import PlateEditor from '../components/PlateEditor.vue'
import SettingsPanel from '../components/SettingsPanel.vue'
import TouchControls from '../components/TouchControls.vue'
import ShortcutKeys from '../components/ShortcutKeys.vue'
import MiniMap from '../components/MiniMap.vue'
import MapDialog from '../components/MapDialog.vue'
import LandscapeGate from '../components/LandscapeGate.vue'
import BenchmarkOverlay from '../components/BenchmarkOverlay.vue'
import InviteDialog from '../components/InviteDialog.vue'
import LoadingTips from '../components/LoadingTips.vue'

const route = useRoute()

const view = ref<HTMLDivElement>()
const panel = ref<'none' | 'plate' | 'settings'>('none')
/** 招待コードのダイアログを開いているか */
const inviteOpen = ref(false)
const loadFailed = ref(false)
/** 読み込みが一定時間進まないとき（無表示で固まって見えないよう理由と再読み込み手段を出す） */
const loadStalled = ref(false)
let stallTimer: ReturnType<typeof setInterval> | null = null

/** 省メモリ（低画質）で読み直す。チェックポイントを残すと次回起動が省メモリになる */
function reloadLowQuality() {
  try {
    localStorage.setItem(
      'shutoko.loadingCheckpoint',
      JSON.stringify({ stage: 'manual', percent: Math.round(Math.max(0, hud.loadingProgress) * 100), label: '手動で省メモリ再読み込み' }),
    )
  } catch {
    // 保存できなくても再読み込みはする
  }
  location.reload()
}
let game: Game | null = null

onMounted(async () => {
  document.documentElement.classList.add('playing')
  // プレイ中は無操作でも画面がオフにならないようにする（非対応ブラウザでは何もしない）
  startScreenWakeLock()
  hud.loading = '準備中…'
  hud.loadingProgress = 0
  hud.finalLoading = false
  hud.finalLoadingProgress = 0
  hud.finalLoadingDetail = ''
  // 進捗・作業名が45秒変わらなければ、止まっている理由と
  // 省メモリ（低画質）で読み直す手段を出す（真っ黒・無反応で止めない）
  let lastProgressKey = ''
  let lastProgressAt = Date.now()
  stallTimer = setInterval(() => {
    if (!hud.loading || hud.loadingProgress < 0) return
    const key = `${hud.loading}|${hud.loadingProgress}`
    if (key !== lastProgressKey) {
      lastProgressKey = key
      lastProgressAt = Date.now()
      loadStalled.value = false
      return
    }
    if (!loadStalled.value && Date.now() - lastProgressAt > 45000) {
      loadStalled.value = true
      if (!hud.loadingDetail) {
        hud.loadingDetail = '読み込みが進んでいないようです。下のボタンで省メモリ（低画質）で読み直せます'
      }
      console.warn('[読み込み] 45秒進捗がありません:', hud.loading, hud.loadingProgress)
    }
  }, 1000)
  // Game は Vue に監視させない（markRaw）。中身を監視すると重くなるため
  game = markRaw(new Game(view.value!))
  try {
    await game.start()
  } catch (e) {
    // 無反応・無表示で止めない。理由と、低画質で読み直す手段を出す
    console.error('[読み込み] 失敗しました', e)
    hud.loading = '読み込みに失敗しました'
    hud.loadingProgress = -1
    const stackHead = e instanceof Error && e.stack ? e.stack.split('\n').slice(1, 4).join(' / ') : ''
    hud.loadingDetail =
      `理由: ${e instanceof Error ? e.message : String(e)}` +
      (stackHead ? `（${stackHead}）` : '') +
      '。下のボタンで省メモリ（低画質）で読み直せます'
    loadFailed.value = true
    return
  }
  // 設定画面の「ベンチマークで自動設定」から来たら、読み込み完了後にそのまま開始する
  if (route.query.benchmark === '1' && ui.startBenchmark) {
    const err = ui.startBenchmark()
    if (err) {
      benchmark.finished = true
      benchmark.label = 'ベンチマークを開始できませんでした'
      benchmark.message = err
      benchmark.results = []
      benchmark.adopted = null
    }
  }
})

onBeforeUnmount(() => {
  if (stallTimer) clearInterval(stallTimer)
  stallTimer = null
  stopScreenWakeLock()
  document.documentElement.classList.remove('playing')
  game?.dispose()
  game = null
})

function apply(what: 'quality' | 'memory' | 'server' | 'plate' | 'traffic' | 'time') {
  game?.applySettings(what)
}

/**
 * ダイアログを閉じる。車・ナンバーは入力した時点で保存される仕様のため、
 * 「反映する」以外の閉じ方（閉じる・Esc・外クリック）でもサーバーへ送って名前等を反映する
 */
function closePanel() {
  if (panel.value === 'plate') apply('plate')
  panel.value = 'none'
}

/** 車・ナンバー／設定ダイアログは Esc でも閉じられる（全体地図・他プレイヤー一覧と同じ） */
function onPanelKey(e: KeyboardEvent) {
  // Esc が menu/settings アクションに割り当てられている場合は Input 側のトグルに任せる（二重発火防止）
  const escBound = (['menu', 'settings'] as const).some((a) =>
    (inputProfileStore.active.bindings[a] ?? []).some((b) => b.kind === 'key' && b.code === 'Escape'))
  if (e.code === 'Escape' && panel.value !== 'none' && !escBound) closePanel()
}
/** ゲームパッドの Start 等（menu/settings アクション）で設定パネルを開閉する */
function onInputPanel() {
  if (panel.value === 'settings') closePanel()
  else panel.value = 'settings'
}
/**
 * ダイアログの外をクリックで閉じる。ダイアログ内からドラッグして外で離した場合も
 * click は背景に届くため、押し始めも背景だったときだけ閉じる
 */
let backdropDown = false
function onBackdropClick() {
  if (backdropDown) closePanel()
  backdropDown = false
}
onMounted(() => { window.addEventListener('keydown', onPanelKey); window.addEventListener('shutoko:input-panel', onInputPanel) })
onBeforeUnmount(() => { window.removeEventListener('keydown', onPanelKey); window.removeEventListener('shutoko:input-panel', onInputPanel) })
</script>

<template>
  <div class="play">
    <div ref="view" class="view" />
    <div v-if="hud.loading" class="loading">
      <div class="loading-inner">
        <div class="loading-label">{{ hud.loading }}</div>
        <template v-if="hud.loadingProgress >= 0">
          <div
            class="loading-bar"
            role="progressbar"
            aria-label="読み込みの進捗"
            :aria-valuenow="Math.round(hud.loadingProgress * 100)"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <div class="loading-fill" :style="{ width: `${Math.round(hud.loadingProgress * 100)}%` }" />
          </div>
          <div class="loading-percent">{{ Math.round(hud.loadingProgress * 100) }}%</div>
        </template>
        <LoadingTips variant="initial" :active="!!hud.loading" :error="loadFailed || loadStalled || hud.loadingProgress < 0" />
        <div v-if="hud.loadingDetail" class="loading-detail">{{ hud.loadingDetail }}</div>
        <button v-if="loadFailed || loadStalled || hud.loadingProgress < 0" class="btn primary loading-retry" @click="reloadLowQuality">
          省メモリ（低画質）で読み直す
        </button>
      </div>
    </div>
    <!-- プレイ画面が出たあとの最終処理（遅延読み込み・周囲タイル生成）中だけ出す。
         操作は塞がない（pointer-events: none）ので、重い間も画面と運転はそのまま見える -->
    <div v-if="hud.finalLoading && !hud.loading" class="final-loading" role="status" aria-live="polite">
      <div class="final-loading-title">ローディング最終処理中</div>
      <div class="final-loading-detail">{{ hud.finalLoadingDetail }}</div>
      <div
        class="loading-bar final-loading-bar"
        role="progressbar"
        aria-label="ローディング最終処理の進捗"
        :aria-valuenow="Math.round(hud.finalLoadingProgress * 100)"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div class="loading-fill" :style="{ width: `${Math.round(hud.finalLoadingProgress * 100)}%` }" />
      </div>
      <div class="final-loading-percent">{{ Math.round(hud.finalLoadingProgress * 100) }}%</div>
      <LoadingTips variant="final" :active="hud.finalLoading && !hud.loading" />
    </div>
    <!-- ショートカットキー一覧は配達・タクシーの依頼やイベントの表示より優先度が低いので、HUD より先に置いて下のレイヤーにする -->
    <ShortcutKeys />
    <HudPanel />
    <BenchmarkOverlay />
    <MiniMap />
    <div class="buttons">
      <RouterLink to="/settings" class="btn" title="設定画面へ（走行は終了します）">メニュー</RouterLink>
      <button class="btn" @click="panel = panel === 'plate' ? 'none' : 'plate'">車・ナンバー</button>
      <button class="btn" @click="panel = panel === 'settings' ? 'none' : 'settings'">設定</button>
      <button class="btn" @click="inviteOpen = true">招待</button>
    </div>
    <!-- 車・ナンバー／設定ダイアログ: 開いている間はプレイ画面を暗くし、
         ダイアログの外をクリック／タップするとプレイ画面に戻る（全体地図と同じ形）。
         スマホはダイアログが全画面で外側がないため、閉じるボタンで戻る -->
    <div
      v-if="panel !== 'none'"
      class="panel-backdrop"
      @pointerdown.self="backdropDown = true"
      @click.self="onBackdropClick"
    >
      <PlateEditor v-if="panel === 'plate'" @apply="apply('plate')" @close="closePanel" />
      <SettingsPanel v-if="panel === 'settings'" @apply="apply" @close="closePanel" />
    </div>
    <InviteDialog v-if="inviteOpen" @close="inviteOpen = false" />
    <TouchControls />
    <MapDialog v-if="hud.mapOpen" />
    <!-- スマホではフルスクリーンの横向きに固定（縦向きのときは案内を出す） -->
    <LandscapeGate />
    <div class="credit">建物: PLATEAU（国土交通省） / 地形: 国土地理院 / 道路・水面・鉄道: © OpenStreetMap contributors</div>
  </div>
</template>

<style scoped>
.play {
  position: fixed;
  inset: 0;
  /* iPhone Safari のアドレスバーで高さが変わっても被らないよう dvh を使う */
  height: 100dvh;
  user-select: none;
  -webkit-user-select: none;
  overflow: hidden;
}
.view {
  position: absolute;
  inset: 0;
}
.loading {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 20px;
  background: var(--bg);
  z-index: 10;
  overflow-y: auto;
  padding: 16px 0;
  box-sizing: border-box;
}
.loading-inner {
  width: min(520px, 90vw);
  display: grid;
  gap: 14px;
  text-align: center;
}
.loading-label {
  color: var(--text);
  font-size: 22px;
  font-weight: 800;
  letter-spacing: 0.02em;
}
/* 進捗バーは計器の目盛り: 角を立て、案内標識の緑で単色に塗る */
.loading-bar {
  height: 6px;
  border-radius: 2px;
  background: var(--line);
  overflow: hidden;
}
.loading-fill {
  height: 100%;
  background: var(--sign);
  transition: width 0.15s ease-out;
}
.loading-detail {
  font-size: 13px;
  line-height: 1.6;
  color: var(--sub);
}
.loading-retry {
  justify-self: center;
}
.loading-percent {
  font-size: 17px;
  font-weight: 800;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.final-loading {
  position: absolute;
  left: 50%;
  top: max(64px, calc(env(safe-area-inset-top) + 56px));
  transform: translateX(-50%);
  width: min(360px, calc(100vw - 32px));
  box-sizing: border-box;
  display: grid;
  gap: 8px;
  padding: 14px 18px 12px;
  border: 1px solid var(--line);
  border-top: 3px solid var(--sign);
  border-radius: var(--radius);
  background: rgba(14, 16, 15, 0.88);
  color: var(--text);
  text-align: center;
  pointer-events: none;
  z-index: 9;
}
.final-loading-title {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.final-loading-detail {
  min-height: 1.4em;
  font-size: 13px;
  line-height: 1.4;
  color: var(--sub);
}
.final-loading-bar {
  height: 8px;
}
.final-loading-percent {
  font-size: 13px;
  color: var(--accent);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}
/* 車・ナンバー／設定ダイアログの背景。全体地図の overlay と同じ暗さにする。
   中の .panel（z-index 10）が中央に浮く。スマホ全画面では外側が見えない */
.panel-backdrop {
  position: absolute;
  inset: 0;
  z-index: 10;
  background: rgba(0, 0, 0, 0.45);
}
.buttons {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  right: max(12px, env(safe-area-inset-right));
  z-index: 7;
  display: flex;
  gap: 8px;
}
.credit {
  position: absolute;
  right: max(8px, env(safe-area-inset-right));
  bottom: max(4px, env(safe-area-inset-bottom));
  font-size: 10px;
  color: rgba(240, 242, 235, 0.45);
  pointer-events: none;
}
/* スマホ横画面: 上部ボタンを詰め、クレジットはアクセルボタンと重なるため隠す */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .buttons {
    top: max(8px, env(safe-area-inset-top));
    right: max(8px, env(safe-area-inset-right));
    gap: 6px;
  }
  /* 横画面でもタップ44pxは落とさない（横の余白だけ詰める） */
  .buttons .btn { font-size: 13px; min-height: var(--tap); padding: 4px 10px; }
  .credit { display: none; }
  .final-loading {
    top: max(92px, calc(env(safe-area-inset-top) + 84px));
    width: min(320px, calc(100vw - 24px));
    gap: 5px;
    padding: 10px 14px 8px;
  }
  .final-loading-title { font-size: 15px; }
  .final-loading-detail { font-size: 12px; }
}
</style>
