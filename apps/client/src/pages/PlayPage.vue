<script setup lang="ts">
/**
 * プレイ画面（/play）。3D の描画は Game クラスに任せ、ここではボタンや表示（HUD）だけを扱う。
 */
import { markRaw, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Game } from '../game/Game.ts'
import { hud } from '../game/state.ts'
import HudPanel from '../components/HudPanel.vue'
import PlateEditor from '../components/PlateEditor.vue'
import SettingsPanel from '../components/SettingsPanel.vue'
import TouchControls from '../components/TouchControls.vue'
import MiniMap from '../components/MiniMap.vue'
import MapDialog from '../components/MapDialog.vue'

const view = ref<HTMLDivElement>()
const panel = ref<'none' | 'plate' | 'settings'>('none')
let game: Game | null = null

onMounted(async () => {
  document.documentElement.classList.add('playing')
  hud.loading = '準備中…'
  // Game は Vue に監視させない（markRaw）。中身を監視すると重くなるため
  game = markRaw(new Game(view.value!))
  await game.start()
})

onBeforeUnmount(() => {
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
    <div v-if="hud.loading" class="loading">{{ hud.loading }}</div>
    <HudPanel />
    <MiniMap />
    <div class="buttons">
      <RouterLink to="/settings" class="btn" title="設定画面へ（走行は終了します）">メニュー</RouterLink>
      <button class="btn" @click="panel = panel === 'plate' ? 'none' : 'plate'">車・ナンバー</button>
      <button class="btn" @click="panel = panel === 'settings' ? 'none' : 'settings'">設定</button>
    </div>
    <PlateEditor v-if="panel === 'plate'" @apply="apply('plate')" @close="panel = 'none'" />
    <SettingsPanel v-if="panel === 'settings'" @apply="apply" @close="panel = 'none'" />
    <TouchControls />
    <MapDialog v-if="hud.mapOpen" />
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
</style>
