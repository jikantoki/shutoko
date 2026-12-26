<script setup lang="ts">
/** オフライン（1人用）のときの MOB 台数と時刻 */
import { OFFLINE_TRAFFIC_MAX } from '@shutoko/shared'
import { useId } from 'vue'
import { settings } from '../game/state.ts'

const uid = useId()

const emit = defineEmits<{ apply: [what: 'traffic' | 'time'] }>()
const hourLabel = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`
</script>

<template>
  <label :for="`${uid}-traffic`">MOB の台数 <span class="val">{{ settings.offlineTraffic.toLocaleString() }} 台</span></label>
  <input
    :id="`${uid}-traffic`"
    v-model.number="settings.offlineTraffic"
    type="range"
    min="0"
    :max="OFFLINE_TRAFFIC_MAX"
    step="100"
    @change="emit('apply', 'traffic')"
  />
  <div class="note">台数を増やすと、JCT の合流で渋滞が起きやすくなります。一般道の MOB はこの台数の0.8倍、自転車 MOB は5/3倍の台数で連動します（上限 {{ OFFLINE_TRAFFIC_MAX.toLocaleString() }} 台では全体約34,667台。端末の性能によっては重くなります）。</div>

  <label :for="`${uid}-hour`">時刻 <span class="val">{{ hourLabel(settings.offlineHour) }}</span></label>
  <input
    :id="`${uid}-hour`"
    v-model.number="settings.offlineHour"
    type="range"
    min="0"
    max="23.75"
    step="0.25"
    @input="emit('apply', 'time')"
  />
  <label :for="`${uid}-day`">1日の長さ（分。0 で時刻を止める）</label>
  <input :id="`${uid}-day`" v-model.number="settings.offlineDayMinutes" type="number" min="0" max="1440" @change="emit('apply', 'time')" />
  <div class="note">サーバーにつないでいるときは、サーバーの時刻に合わせます。</div>
</template>

<style scoped>
label {
  font-variant-numeric: tabular-nums;
}
.val {
  color: var(--text);
  font-weight: 700;
}
input[type='range'] {
  min-height: var(--tap);
  accent-color: var(--accent);
  padding: 0 !important;
}
</style>
