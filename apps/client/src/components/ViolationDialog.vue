<script setup lang="ts">
/**
 * 事故違反歴ダイアログ。プレイ画面を離れずに、違反履歴ページ（/violations）と
 * 同じ情報（累計・ランキング・履歴一覧）を見る。データは violations.ts の
 * violationStore（localStorage shutoko.violations.v1）をそのまま読む。
 */
import { computed } from 'vue'
import { isAccident, totalAccidents, totalViolations, violationStore } from '../game/violations.ts'

defineEmits<{ close: [] }>()

const ranking = computed(() =>
  Object.entries(violationStore.counts)
    .map(([kind, count]) => ({ kind, count, accident: isAccident(kind) }))
    .sort((a, b) => b.count - a.count),
)
const violations = computed(() => totalViolations())
const accidents = computed(() => totalAccidents())
const total = computed(() => violations.value + accidents.value)
const max = computed(() => ranking.value[0]?.count ?? 1)

function fmt(at: number): string {
  const d = new Date(at)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
</script>

<template>
  <div class="backdrop" @click.self="$emit('close')">
    <div class="dialog" role="dialog" aria-label="事故違反歴">
      <header>
        <h2>事故違反歴</h2>
        <button type="button" class="close" aria-label="閉じる" @click="$emit('close')">✕</button>
      </header>
      <p class="lead">
        アカウントに保存されています。違反 <strong>{{ violations }} 件</strong>・交通事故
        <strong class="acc-total">{{ accidents }} 件</strong>。
      </p>
      <h3>よくやる違反・事故ランキング</h3>
      <p v-if="ranking.length === 0" class="empty">まだ違反も事故もありません。安全運転です。</p>
      <ol v-else class="ranking">
        <li v-for="(r, i) in ranking" :key="r.kind">
          <span class="rank">{{ i + 1 }}位</span>
          <span class="kind"><span v-if="r.accident" class="tag">事故</span>{{ r.kind }}</span>
          <span class="bar-wrap">
            <span class="bar-fill" :class="{ acc: r.accident }" :style="{ width: `${(r.count / max) * 100}%` }" />
          </span>
          <span class="count">{{ r.count }} 件</span>
          <span class="share">{{ total ? Math.round((r.count / total) * 100) : 0 }}%</span>
        </li>
      </ol>
      <h3>履歴（新しい順）</h3>
      <p v-if="violationStore.history.length === 0" class="empty">履歴はまだありません。</p>
      <ul v-else class="history">
        <li v-for="(h, i) in violationStore.history" :key="i" :class="{ accident: h.accident }">
          <span class="when">{{ fmt(h.at) }}</span>
          <span class="kind"><span v-if="h.accident" class="tag">事故</span>{{ h.kind }}</span>
          <span v-if="h.road" class="road">{{ h.road }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.6);
  pointer-events: auto;
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right))
    max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  box-sizing: border-box;
}
.dialog {
  width: min(640px, 100%);
  max-height: 100%;
  overflow-y: auto;
  box-sizing: border-box;
  background: rgba(16, 18, 16, 0.98);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 16px 20px 20px;
  color: var(--text);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 2px solid var(--sign);
  padding-bottom: 8px;
}
h2 {
  margin: 0;
  font-size: 20px;
}
h3 {
  margin: 18px 0 10px;
  font-size: 15px;
  border-left: 4px solid var(--sign);
  padding-left: 8px;
}
.close {
  width: var(--tap);
  height: var(--tap);
  flex: none;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text);
  cursor: pointer;
  font-size: 15px;
}
.close:hover {
  background: var(--surface);
}
.lead {
  color: var(--sub);
  margin: 8px 0 0;
  font-size: 14px;
}
.empty {
  color: var(--sub);
  margin: 0;
  font-size: 14px;
}
.ranking {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
  font-size: 14px;
}
.ranking li {
  display: grid;
  grid-template-columns: 3em minmax(8em, auto) 1fr 4.5em 3em;
  align-items: center;
  gap: 10px;
}
.rank {
  font-weight: 800;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.bar-wrap {
  height: 10px;
  border-radius: 2px;
  background: var(--line);
  overflow: hidden;
}
.bar-fill {
  display: block;
  height: 100%;
  background: var(--accent);
}
.bar-fill.acc {
  background: var(--danger);
}
.count {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}
.share {
  text-align: right;
  color: var(--sub);
  font-variant-numeric: tabular-nums;
}
.history {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 300px;
  overflow-y: auto;
}
.history li {
  display: flex;
  gap: 12px;
  padding: 7px 2px;
  border-bottom: 1px solid var(--line);
  font-size: 13.5px;
}
.when {
  color: var(--sub);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.history .kind {
  font-weight: 700;
}
.history li.accident .kind {
  color: #ff8a7e;
}
.road {
  color: var(--sub);
}
.tag {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border-radius: 2px;
  background: var(--danger);
  color: #fff;
  font-size: 11px;
  font-weight: 800;
  vertical-align: 1px;
}
.acc-total {
  color: #ff8a7e;
}
@media (max-width: 560px) {
  .ranking li {
    grid-template-columns: 2.6em 1fr 4em 2.6em;
  }
  .bar-wrap {
    display: none;
  }
}
</style>
