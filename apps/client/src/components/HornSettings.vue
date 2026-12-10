<script setup lang="ts">
/** クラクションの音の設定（種類・重ね合わせの数・各音の高さ。試聴つき） */
import { settings } from '../game/state.ts'
import { previewHorn } from '../game/audio.ts'

const FREQS = [300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200]
const LABELS = ['1音目', '2音目', '3音目']

function preview(): void {
  previewHorn(settings.hornFreqs.slice(0, settings.hornCount), settings.hornType)
}
</script>

<template>
  <label>クラクションの種類</label>
  <select v-model="settings.hornType">
    <option value="spiral">渦巻きホーン（厚い音）</option>
    <option value="flat">平型ホーン（安物・薄い音）</option>
  </select>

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
    MOBのクラクションは、軽自動車・ミニバン・バイクとそれ以外の5ナンバーが平型のシングル（400〜700Hzの1音）、
    セダン系・クーペ・バス・トラックはナンバー区分によらず渦巻き（400〜700Hzの1〜2音）です。
  </div>
</template>

<style scoped>
.row {
  margin-top: 10px;
}
</style>
