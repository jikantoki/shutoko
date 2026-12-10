<script setup lang="ts">
/** クラクションの音の設定（重ね合わせの数と、各音の高さ。試聴つき） */
import { settings } from '../game/state.ts'
import { previewHorn } from '../game/audio.ts'

const FREQS = [300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200]
const LABELS = ['1音目', '2音目', '3音目']

function preview(): void {
  previewHorn(settings.hornFreqs.slice(0, settings.hornCount))
}
</script>

<template>
  <label>クラクションの重ね合わせ</label>
  <select v-model.number="settings.hornCount">
    <option :value="1">1つ</option>
    <option :value="2">2つ</option>
    <option :value="3">3つ</option>
  </select>

  <template v-for="(label, i) in LABELS" :key="label">
    <label v-if="i < settings.hornCount">{{ label }}の高さ</label>
    <select v-if="i < settings.hornCount" v-model.number="settings.hornFreqs[i]">
      <option v-for="f in FREQS" :key="f" :value="f">{{ f }}Hz</option>
    </select>
  </template>

  <div class="row">
    <button class="btn" type="button" @click="preview">試聴する</button>
  </div>
  <div class="note">
    Hキー（ゲームパッドはB）で鳴ります。ほかのプレイヤーの画面でも同じ音で聞こえます。
    MOBのクラクションは400〜700Hzで、車ごとに1つまたは2つの音を重ねます。
  </div>
</template>

<style scoped>
.row {
  margin-top: 10px;
}
</style>
