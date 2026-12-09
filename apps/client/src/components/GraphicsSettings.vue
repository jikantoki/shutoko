<script setup lang="ts">
/** グラフィックの設定（画質・ミニマップ・性能表示） */
import { settings } from '../game/state.ts'
import { QUALITY, type QualityLevel } from '../game/quality.ts'

const emit = defineEmits<{ apply: [what: 'quality'] }>()
const levels = Object.keys(QUALITY) as QualityLevel[]
const DESCRIPTION: Record<QualityLevel, string> = {
  low: 'スマホでも遊べる設定。建物は半径900mまで（すべて箱型）、光のにじみ・影なし、小物と街路樹は少なめ。',
  mid: 'デスクトップPCのオンボードでも動く設定。建物は半径1.5kmまで、600m以内は屋根の形まで（LOD2）、街灯の光のにじみあり。',
  high: 'GTX 1080で快適に遊べる設定。建物は半径2.5kmまで、1.1km以内は屋根の形まで（LOD2）、太陽の影・環境遮蔽・色収差あり。',
  ultra: '考えられる限りの最高画質。建物は半径3.5kmまで、1.6km以内はLOD2、4K影・被写界深度・モーションブラー・小物と街路樹は最大密度。',
}
const RANGES = [250, 400, 800, 1600]
</script>

<template>
  <label>画質</label>
  <select v-model="settings.quality" @change="emit('apply', 'quality')">
    <option v-for="l in levels" :key="l" :value="l">{{ QUALITY[l].label }}</option>
  </select>
  <div class="note">{{ DESCRIPTION[settings.quality] }}アンチエイリアスの切り替えだけは、走り直したときに反映されます。</div>

  <label>天候</label>
  <select v-model="settings.weather">
    <option value="clear">晴れ</option>
    <option value="cloudy">曇り</option>
    <option value="rain">雨</option>
  </select>
  <div class="note">雨では路面が濡れて映り込み、雨粒が降ります（低画質では雨粒なし）。</div>

  <label>ミニマップの表示範囲</label>
  <select v-model.number="settings.minimapRange">
    <option v-for="r in RANGES" :key="r" :value="r">半径 {{ r }}m</option>
  </select>

  <label class="check"><input v-model="settings.showStats" type="checkbox" /> 性能の数字（fps など）を表示</label>
</template>

<style scoped>
.check {
  display: flex !important;
  align-items: center;
  gap: 8px;
}
.check input {
  width: auto !important;
}
</style>
