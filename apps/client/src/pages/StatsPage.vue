<script setup lang="ts">
/**
 * サーバーの使用状況（/stats）。中身は観覧画面（/view）と共通の ServerStats 部品。
 */
import { RouterLink } from 'vue-router'
import ServerStats from '../components/ServerStats.vue'
</script>

<template>
  <div class="stats">
    <header class="nav">
      <RouterLink to="/" class="logo">Kei Drive</RouterLink>
      <span class="links">
        <RouterLink to="/play">走る</RouterLink>
        <RouterLink to="/view">観覧</RouterLink>
        <RouterLink to="/settings">設定</RouterLink>
      </span>
    </header>

    <main>
      <h1>サーバーの使用状況</h1>
      <p class="lead">サーバーの負荷と接続状況です。走行中の様子は<RouterLink to="/view">観覧画面</RouterLink>で見られます。</p>
      <ServerStats />
    </main>
  </div>
</template>

<style scoped>
.stats {
  min-height: 100dvh;
}
.nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  padding: max(8px, env(safe-area-inset-top)) clamp(16px, 4vw, 48px) 8px;
  border-bottom: 1px solid var(--line);
}
.logo {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  font-weight: 800;
  color: var(--text);
  text-decoration: none;
}
.links {
  display: flex;
  flex-wrap: wrap;
  font-size: 14px;
}
.links a {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  padding: 0 10px;
  color: var(--sub);
  text-decoration: none;
}
.links a:hover {
  color: var(--text);
}
main {
  max-width: 1080px;
  margin: 0 auto;
  padding: 16px clamp(16px, 4vw, 48px) 64px;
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
  margin: 0 0 20px;
}
</style>
