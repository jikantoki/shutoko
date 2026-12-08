<script setup lang="ts">
/** ナンバープレートと車の色の編集。入力すると下のプレビューがすぐ変わる */
import { onMounted, ref, watch } from 'vue'
import { settings } from '../game/state.ts'
import { drawPlate } from '../game/vehicles/plateTexture.ts'
import { sanitizePlate } from '@shutoko/shared'

const emit = defineEmits<{ apply: []; close: [] }>()
const preview = ref<HTMLCanvasElement>()

function redraw() {
  if (preview.value) drawPlate(sanitizePlate(settings.plate), preview.value)
}
onMounted(redraw)
watch(() => ({ ...settings.plate }), redraw)

function save() {
  emit('apply')
  emit('close')
}
</script>

<template>
  <div class="panel">
    <h2>ナンバープレート</h2>
    <canvas ref="preview" class="preview" />
    <label>種類</label>
    <select v-model="settings.plate.kind">
      <option value="private">自家用（白）</option>
      <option value="commercial">事業用（緑）</option>
      <option value="kei">軽自動車（黄）</option>
      <option value="keiCommercial">軽・事業用（黒）</option>
    </select>
    <label>地名</label>
    <input v-model="settings.plate.region" maxlength="4" placeholder="品川" />
    <label>分類番号</label>
    <input v-model="settings.plate.classNo" maxlength="3" placeholder="300" />
    <label>ひらがな</label>
    <input v-model="settings.plate.kana" maxlength="1" placeholder="さ" />
    <label>番号（1〜4桁）</label>
    <input v-model="settings.plate.number" maxlength="4" inputmode="numeric" placeholder="1234" />
    <label>車の色</label>
    <input v-model="settings.carColor" type="color" class="color" />
    <div class="row">
      <button @click="emit('close')">閉じる</button>
      <button @click="save">反映する</button>
    </div>
  </div>
</template>

<style scoped>
.preview {
  width: 100%;
  aspect-ratio: 2 / 1;
  border-radius: 6px;
}
.color {
  height: 40px;
  padding: 2px;
}
</style>
