<script setup lang="ts">
/** 違反履歴ページ（/violations）。よくやる違反・事故のランキングと履歴一覧。事故（車どうしの衝突）は赤い印で見分ける */
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { isAccident, totalAccidents, totalViolations, violationStore } from '../game/violations.ts'
import SiteFooter from '../components/SiteFooter.vue'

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
  <div class="violations-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Kei Drive</span>
      </RouterLink>
      <nav>
        <RouterLink to="/settings">設定</RouterLink>
        <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
      </nav>
    </header>

    <main>
      <h1>違反・事故履歴</h1>
      <p class="lead">
        アカウントに保存されています（端末を変えても引き継がれ、消すことはできません）。
      </p>
      <dl class="totals">
        <div><dt>違反</dt><dd>{{ violations }} 件</dd></div>
        <div><dt>交通事故</dt><dd class="acc-total">{{ accidents }} 件</dd></div>
      </dl>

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
      </section>
    </main>
    <SiteFooter />
  </div>
</template>

<style scoped>
/* 記録簿の階層: 罫線と単色の棒だけ。グラデーションとぼかしは使わない */
.violations-page {
  min-height: 100dvh;
}
.bar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  padding: max(8px, env(safe-area-inset-top)) 16px 8px;
  background: var(--bg);
  border-bottom: 1px solid var(--line);
}
.logo {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--tap);
  color: var(--text);
  text-decoration: none;
  font-weight: 800;
}
.bar nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
}
.bar nav a {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  padding: 0 10px;
  color: var(--sub);
  text-decoration: none;
}
.bar nav a:hover {
  color: var(--text);
}
.bar nav a.btn {
  color: var(--accent-ink);
  padding: 8px 16px;
  margin-left: 6px;
}
main {
  max-width: 760px;
  margin: 0 auto;
  padding: 16px 16px 40px;
  box-sizing: border-box;
}
h1 {
  background: var(--sign);
  color: var(--sign-text);
  box-shadow: inset 0 0 0 2px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.85);
  border-radius: var(--radius);
  font-size: 22px;
  line-height: 1.4;
  padding: 12px 16px;
  margin: 0 0 12px;
}
.lead {
  color: var(--sub);
  line-height: 1.8;
  margin: 0 0 16px;
}
/* 合計は2区画の計器表示 */
.totals {
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin: 0 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.totals > div {
  padding: 12px 16px;
}
.totals > div + div {
  border-left: 1px solid var(--line);
}
.totals dt {
  color: var(--sub);
  font-size: 13px;
}
.totals dd {
  margin: 2px 0 0;
  font-size: 24px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
}
.acc-total {
  color: var(--danger);
}
.card {
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 20px 0 4px;
  margin-top: 20px;
}
.card h2 {
  border-left: 6px solid var(--sign);
  padding-left: 10px;
  font-size: 17px;
  line-height: 1.4;
  margin: 0 0 14px;
}
.empty {
  color: var(--sub);
  line-height: 1.8;
  margin: 0;
}
.ranking {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
}
.ranking li {
  display: grid;
  grid-template-columns: 3em minmax(0, 1.2fr) minmax(0, 1fr) 4.5em 3em;
  grid-template-areas: 'rank kind bar count share';
  align-items: center;
  gap: 6px 10px;
  padding: 10px 2px;
  border-bottom: 1px solid var(--line);
}
.rank {
  grid-area: rank;
  font-weight: 800;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.ranking .kind {
  grid-area: kind;
  min-width: 0;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.bar-wrap {
  grid-area: bar;
  height: 10px;
  background: rgba(255, 255, 255, 0.08);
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
  grid-area: count;
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}
.share {
  grid-area: share;
  text-align: right;
  color: var(--sub);
  font-variant-numeric: tabular-nums;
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
  white-space: nowrap;
}
.history {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 420px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.history li {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  padding: 10px 2px;
  border-bottom: 1px solid var(--line);
  font-size: 14px;
  line-height: 1.6;
}
.when {
  color: var(--sub);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.history .kind {
  font-weight: 700;
  overflow-wrap: anywhere;
}
.history li.accident .kind {
  color: var(--danger);
}
.road {
  color: var(--sub);
  overflow-wrap: anywhere;
  min-width: 0;
}
/* 狭い画面では棒を2行目いっぱいに（隠さない） */
@media (max-width: 560px) {
  .ranking li {
    grid-template-columns: 2.6em minmax(0, 1fr) 4em 2.8em;
    grid-template-areas:
      'rank kind count share'
      'rank bar bar bar';
  }
}
</style>
