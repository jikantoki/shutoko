<script setup lang="ts">
/** 違反履歴ページ（/violations）。よくやる違反・事故のランキングと履歴一覧。事故（車どうしの衝突）は赤い印で見分ける */
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { clearViolations, isAccident, totalAccidents, totalViolations, violationStore } from '../game/violations.ts'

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

function clearAll() {
  if (confirm('違反・事故の履歴をすべて消しますか？')) clearViolations()
}
</script>

<template>
  <div class="violations-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Shutoko Drive</span>
      </RouterLink>
      <nav>
        <RouterLink to="/settings">設定</RouterLink>
        <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
      </nav>
    </header>

    <main>
      <h1>違反・事故履歴</h1>
      <p class="lead">
        この端末に保存されています（再読み込みしても消えません）。違反
        <strong>{{ violations }} 件</strong>・交通事故 <strong class="acc-total">{{ accidents }} 件</strong>。
      </p>

      <section class="card">
        <h2>よくやる違反・事故ランキング</h2>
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
      </section>

      <section class="card">
        <h2>履歴（新しい順）</h2>
        <p v-if="violationStore.history.length === 0" class="empty">履歴はまだありません。</p>
        <ul v-else class="history">
          <li v-for="(h, i) in violationStore.history" :key="i" :class="{ accident: h.accident }">
            <span class="when">{{ fmt(h.at) }}</span>
            <span class="kind"><span v-if="h.accident" class="tag">事故</span>{{ h.kind }}</span>
            <span v-if="h.road" class="road">{{ h.road }}</span>
          </li>
        </ul>
        <button v-if="total > 0" class="btn danger" @click="clearAll">履歴をすべて消す</button>
      </section>
    </main>
  </div>
</template>

<style scoped>
.violations-page {
  min-height: 100vh;
  background:
    radial-gradient(1200px 500px at 80% -10%, rgba(240, 162, 58, 0.12), transparent 60%),
    var(--bg);
}
.bar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: max(10px, env(safe-area-inset-top)) 16px 10px;
  background: rgba(5, 7, 15, 0.8);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--line);
}
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--text);
  text-decoration: none;
  font-weight: 800;
}
.bar nav {
  display: flex;
  align-items: center;
  gap: 16px;
}
.bar nav a {
  color: var(--sub);
  text-decoration: none;
}
main {
  max-width: 760px;
  margin: 0 auto;
  padding: 24px 16px 40px;
}
h1 {
  margin: 8px 0 4px;
  font-size: 28px;
}
.lead {
  color: var(--sub);
  margin: 0 0 20px;
}
.card {
  background: var(--card, rgba(20, 26, 44, 0.6));
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 18px;
  margin-bottom: 16px;
}
.card h2 {
  margin: 0 0 14px;
  font-size: 17px;
}
.empty {
  color: var(--sub);
  margin: 0;
}
.ranking {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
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
}
.bar-wrap {
  height: 12px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.bar-fill {
  display: block;
  height: 100%;
  border-radius: 6px;
  background: linear-gradient(90deg, #e86a10, #f2c200);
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
  margin: 0 0 14px;
  padding: 0;
  display: grid;
  gap: 0;
  max-height: 420px;
  overflow-y: auto;
}
.history li {
  display: flex;
  gap: 12px;
  padding: 8px 2px;
  border-bottom: 1px solid var(--line);
  font-size: 14px;
}
.when {
  color: var(--sub);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.history .kind {
  font-weight: 700;
}
.road {
  color: var(--sub);
}
.danger {
  color: #ff8a7a;
  border-color: rgba(255, 120, 100, 0.4);
}
@media (max-width: 560px) {
  .ranking li {
    grid-template-columns: 2.6em 1fr 4em 2.6em;
  }
  .bar-wrap {
    display: none;
  }
}
.tag {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border-radius: 6px;
  background: #d8342c;
  color: #fff;
  font-size: 11px;
  font-weight: 800;
  vertical-align: 1px;
}
.bar-fill.acc {
  background: linear-gradient(90deg, #ff6a5a, #d8342c);
}
.history li.accident .kind {
  color: #ff8a7e;
}
.acc-total {
  color: #ff8a7e;
}
</style>
