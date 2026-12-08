<script setup lang="ts">
/** ミニマップの表示枠。描くのはゲーム側（game/ui/Minimap.ts）。タップで縮尺を切り替え */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { settings, ui } from '../game/state.ts'

const canvas = ref<HTMLCanvasElement>()
const RANGES = [250, 400, 800, 1600]

onMounted(() => {
  ui.minimap = canvas.value ?? null
})
onBeforeUnmount(() => {
  ui.minimap = null
})

function cycle() {
  const i = RANGES.indexOf(settings.minimapRange)
  settings.minimapRange = RANGES[(i + 1) % RANGES.length]
}
</script>

<template>
  <canvas ref="canvas" class="minimap" title="タップで縮尺を切り替え" @click="cycle" />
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
@media (max-width: 700px) {
  .minimap {
    width: 140px;
    height: 140px;
  }
}
</style>
