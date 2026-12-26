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
  <canvas ref="canvas" class="minimap" title="クリックで地図を開く（M キー）" aria-label="ミニマップ。クリックで地図を開く" @click="open" />
</template>

<style scoped>
.minimap {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 56px);
  right: max(12px, env(safe-area-inset-right));
  width: 190px;
  height: 190px;
  box-sizing: border-box;
  /* 計器の丸窓としてだけ円を残し、縁取りで画面から切り分ける */
  border: 2px solid rgba(240, 242, 235, 0.35);
  border-radius: 50%;
  background: rgba(14, 16, 15, 0.55);
  cursor: pointer;
}
/* スマホ横画面は幅が700pxを超えることが多いので、高さとタッチでも判定する。
   上部ボタンとコイン表示の間に収まる112pxにする */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .minimap {
    top: calc(max(8px, env(safe-area-inset-top)) + 52px);
    right: max(8px, env(safe-area-inset-right));
    width: 112px;
    height: 112px;
  }
}
</style>
