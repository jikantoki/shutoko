<script setup lang="ts">
/** 画質・サーバー・MOB台数の設定 */
import { settings } from '../game/state.ts'
import { QUALITY, type QualityLevel } from '../game/quality.ts'

const emit = defineEmits<{ apply: [what: 'quality' | 'server' | 'plate' | 'traffic' | 'time']; close: [] }>()
const levels = Object.keys(QUALITY) as QualityLevel[]
const hourLabel = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`
</script>

<template>
  <div class="panel">
    <h2>設定</h2>
    <label>画質</label>
    <select v-model="settings.quality" @change="emit('apply', 'quality')">
      <option v-for="l in levels" :key="l" :value="l">{{ QUALITY[l].label }}</option>
    </select>
    <div class="note">アンチエイリアスの切り替えだけは再起動後に反映されます。</div>

    <label>サーバー（空欄ならオフライン・1人用）</label>
    <input v-model.lazy="settings.serverUrl" placeholder="ws://192.168.1.10:8787" @change="emit('apply', 'server')" />
    <div class="note">自宅サーバーの Docker で動かしているゲームサーバーのアドレス。</div>

    <label>オフライン時の MOB 台数：{{ settings.offlineTraffic }} 台</label>
    <input
      v-model.number="settings.offlineTraffic"
      type="range"
      min="0"
      max="5000"
      step="100"
      @change="emit('apply', 'traffic')"
    />
    <div class="note">台数を増やすと、JCT の合流で渋滞が起きやすくなります。</div>

    <label>オフライン時の時刻：{{ hourLabel(settings.offlineHour) }}</label>
    <input
      v-model.number="settings.offlineHour"
      type="range"
      min="0"
      max="23.75"
      step="0.25"
      @input="emit('apply', 'time')"
    />
    <label>オフライン時の1日の長さ（分、0 で時刻を止める）</label>
    <input v-model.number="settings.offlineDayMinutes" type="number" min="0" max="1440" @change="emit('apply', 'time')" />
    <div class="note">サーバーにつないでいるときは、サーバーの時刻（START_HOUR・DAY_MINUTES）に合わせます。</div>

    <label class="check"><input v-model="settings.showStats" type="checkbox" /> 性能の数字（fps など）を表示</label>
    <div class="row">
      <button @click="emit('close')">閉じる</button>
    </div>
  </div>
</template>

<style scoped>
.check {
  display: flex !important;
  align-items: center;
  gap: 8px;
}
.check input {
  width: auto;
}
</style>
