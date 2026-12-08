<script setup lang="ts">
/**
 * 画面全体。3D の描画は Game クラスに任せ、ここではボタンや表示（HUD）だけを扱う。
 */
import { markRaw, onBeforeUnmount, onMounted, ref } from 'vue'
import { Game } from './game/Game.ts'
import { hud } from './game/state.ts'
import HudPanel from './components/HudPanel.vue'
import PlateEditor from './components/PlateEditor.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import TouchControls from './components/TouchControls.vue'
import MiniMap from './components/MiniMap.vue'

const view = ref<HTMLDivElement>()
const panel = ref<'none' | 'plate' | 'settings'>('none')
let game: Game | null = null

onMounted(async () => {
  // Game は Vue に監視させない（markRaw）。中身を監視すると重くなるため
  game = markRaw(new Game(view.value!))
  await game.start()
})

onBeforeUnmount(() => game?.dispose())

function apply(what: 'quality' | 'server' | 'plate' | 'traffic' | 'time') {
  game?.applySettings(what)
}
</script>

<template>
  <div class="root">
    <div ref="view" class="view" />
    <div v-if="hud.loading" class="loading">{{ hud.loading }}</div>
    <HudPanel />
    <MiniMap />
    <div class="buttons">
      <button @click="panel = panel === 'plate' ? 'none' : 'plate'">ナンバー</button>
      <button @click="panel = panel === 'settings' ? 'none' : 'settings'">設定</button>
    </div>
    <PlateEditor v-if="panel === 'plate'" @apply="apply('plate')" @close="panel = 'none'" />
    <SettingsPanel v-if="panel === 'settings'" @apply="apply" @close="panel = 'none'" />
    <TouchControls />
    <div class="credit">建物: PLATEAU（国土交通省） / 道路: © OpenStreetMap contributors</div>
  </div>
</template>

<style>
.root {
  position: relative;
  width: 100%;
  height: 100%;
  user-select: none;
  -webkit-user-select: none;
}
.credit {
  position: absolute;
  right: 8px;
  bottom: 4px;
  font-size: 10px;
  color: rgba(255, 255, 255, 0.45);
  pointer-events: none;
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
button,
.panel select,
.panel input {
  font: inherit;
}
.buttons button,
.panel button {
  background: rgba(20, 24, 38, 0.8);
  color: #e8ecf5;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 8px;
  padding: 8px 14px;
  cursor: pointer;
}
.panel {
  position: absolute;
  top: 60px;
  right: 12px;
  width: min(360px, calc(100% - 24px));
  max-height: calc(100% - 80px);
  overflow: auto;
  background: rgba(12, 15, 26, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: 12px;
  padding: 16px;
  box-sizing: border-box;
}
.panel h2 {
  margin: 0 0 12px;
  font-size: 17px;
}
.panel label {
  display: block;
  margin: 10px 0 4px;
  font-size: 13px;
  color: #aab3c8;
}
.panel input,
.panel select {
  width: 100%;
  box-sizing: border-box;
  background: #1a1f30;
  color: #fff;
  border: 1px solid #333a52;
  border-radius: 6px;
  padding: 7px 9px;
}
.panel .row {
  display: flex;
  gap: 8px;
  margin-top: 14px;
  justify-content: flex-end;
}
.panel .note {
  font-size: 12px;
  color: #8d96ab;
  margin-top: 6px;
  line-height: 1.5;
}
</style>
