<script setup lang="ts">
/** ミニマップの表示枠。描くのはゲーム側（game/ui/Minimap.ts）。クリックで全体地図を開く */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { hud, ui } from '../game/state.ts'

const canvas = ref<HTMLCanvasElement>()

onMounted(() => {
  ui.minimap = canvas.value ?? null
})
onBeforeUnmount(() => {
  ui.minimap = null
})

function open() {
  hud.mapOpen = true
}
</script>

<template>
  <canvas ref="canvas" class="minimap" title="クリックで地図を開く（M キー）" @click="open" />
</template>

<style scoped>
.minimap {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 48px);
  right: 12px;
  width: 190px;
  height: 190px;
  border-radius: 50%;
  cursor: pointer;
}
/* スマホ横画面は幅が700pxを超えることが多いので、高さとタッチでも判定する。
   上部ボタンとコイン表示の間に収まる112pxにする */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .minimap {
    top: calc(max(8px, env(safe-area-inset-top)) + 46px);
    right: max(8px, env(safe-area-inset-right));
    width: 112px;
    height: 112px;
  }
}
</style>
