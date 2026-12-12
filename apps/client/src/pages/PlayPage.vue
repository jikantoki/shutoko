<script setup lang="ts">
/**
 * プレイ画面（/play）。3D の描画は Game クラスに任せ、ここではボタンや表示（HUD）だけを扱う。
 */
import { markRaw, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { Game } from '../game/Game.ts'
import { startScreenWakeLock, stopScreenWakeLock } from '../game/wakeLock.ts'
import { benchmark, hud, ui } from '../game/state.ts'
import HudPanel from '../components/HudPanel.vue'
import PlateEditor from '../components/PlateEditor.vue'
import SettingsPanel from '../components/SettingsPanel.vue'
import TouchControls from '../components/TouchControls.vue'
import ShortcutKeys from '../components/ShortcutKeys.vue'
import MiniMap from '../components/MiniMap.vue'
import MapDialog from '../components/MapDialog.vue'
import LandscapeGate from '../components/LandscapeGate.vue'
import BenchmarkOverlay from '../components/BenchmarkOverlay.vue'

const route = useRoute()

const view = ref<HTMLDivElement>()
const panel = ref<'none' | 'plate' | 'settings'>('none')
let game: Game | null = null

onMounted(async () => {
  document.documentElement.classList.add('playing')
  // プレイ中は無操作でも画面がオフにならないようにする（非対応ブラウザでは何もしない）
  startScreenWakeLock()
  hud.loading = '準備中…'
  hud.loadingProgress = 0
  // Game は Vue に監視させない（markRaw）。中身を監視すると重くなるため
  game = markRaw(new Game(view.value!))
  await game.start()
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
  stopScreenWakeLock()
  document.documentElement.classList.remove('playing')
  game?.dispose()
  game = null
})

function apply(what: 'quality' | 'server' | 'plate' | 'traffic' | 'time') {
  game?.applySettings(what)
}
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
      </div>
    </div>
    <HudPanel />
    <BenchmarkOverlay />
    <MiniMap />
    <div class="buttons">
      <RouterLink to="/settings" class="btn" title="設定画面へ（走行は終了します）">メニュー</RouterLink>
      <button class="btn" @click="panel = panel === 'plate' ? 'none' : 'plate'">車・ナンバー</button>
      <button class="btn" @click="panel = panel === 'settings' ? 'none' : 'settings'">設定</button>
    </div>
    <PlateEditor v-if="panel === 'plate'" @apply="apply('plate')" @close="panel = 'none'" />
    <SettingsPanel v-if="panel === 'settings'" @apply="apply" @close="panel = 'none'" />
    <TouchControls />
    <ShortcutKeys />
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
  background: #05070f;
  z-index: 10;
}
.loading-inner {
  width: min(420px, 80vw);
  display: grid;
  gap: 14px;
  text-align: center;
}
.loading-label {
  color: #e8ecf4;
}
.loading-bar {
  height: 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}
.loading-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #2e9e5b, #7ee2a8);
  transition: width 0.15s ease-out;
}
.loading-percent {
  font-size: 15px;
  color: rgba(232, 236, 244, 0.75);
  font-variant-numeric: tabular-nums;
}
.buttons {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  right: 12px;
  display: flex;
  gap: 8px;
}
.credit {
  position: absolute;
  right: 8px;
  bottom: 4px;
  font-size: 10px;
  color: rgba(255, 255, 255, 0.45);
  pointer-events: none;
}
/* スマホ横画面: 上部ボタンを詰め、クレジットはアクセルボタンと重なるため隠す */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .buttons {
    top: max(8px, env(safe-area-inset-top));
    right: max(8px, env(safe-area-inset-right));
    gap: 6px;
  }
  .buttons .btn { font-size: 13px; padding: 7px 11px; }
  .credit { display: none; }
}
</style>
