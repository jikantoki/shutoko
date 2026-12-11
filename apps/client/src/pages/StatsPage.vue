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
      <RouterLink to="/" class="logo">Shutoko Drive</RouterLink>
      <span class="links">
        <RouterLink to="/play">走る</RouterLink>
        <RouterLink to="/view">観覧</RouterLink>
        <RouterLink to="/settings">設定</RouterLink>
      </span>
    </header>

    <main>
      <h1>サーバーの使用状況</h1>
      <ServerStats />
    </main>
  </div>
</template>

<style scoped>
.stats {
  min-height: 100vh;
}
.nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: max(14px, env(safe-area-inset-top)) clamp(16px, 4vw, 48px) 14px;
}
.logo {
  font-weight: 800;
  color: var(--text);
  text-decoration: none;
}
.links {
  display: flex;
  gap: 20px;
  font-size: 14px;
}
.links a {
  color: var(--text);
  text-decoration: none;
  opacity: 0.8;
}
main {
  max-width: 1080px;
  margin: 0 auto;
  padding: 12px clamp(16px, 4vw, 48px) 64px;
}
h1 {
  font-size: clamp(26px, 4vw, 38px);
  margin: 12px 0 8px;
}
</style>
