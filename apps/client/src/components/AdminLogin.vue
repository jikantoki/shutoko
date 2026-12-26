<script setup lang="ts">
/** 管理画面（/admin・/analysis）に入る前の案内。認証は adminSession.ts */
import { RouterLink, useRoute } from 'vue-router'
import { account } from '../game/account.ts'

defineProps<{ checking: boolean; busy: boolean; error: string }>()
defineEmits<{ enter: [] }>()
const route = useRoute()
</script>

<template>
  <section class="admin-login">
    <p v-if="checking">アカウントを確認しています…</p>
    <template v-else-if="account.loggedIn">
      <p>@{{ account.user?.userId }} でログイン中です。</p>
      <p v-if="error" class="error">{{ error }}</p>
      <div class="actions">
        <button type="button" class="btn primary" :disabled="busy" @click="$emit('enter')">管理画面に入る</button>
        <RouterLink class="link" to="/account">アカウントを切り替える</RouterLink>
      </div>
    </template>
    <template v-else>
      <p>管理者のオンラインアカウントでログインしてください。</p>
      <p v-if="error" class="error">{{ error }}</p>
      <RouterLink class="btn primary" :to="{ path: '/account', query: { redirect: route.path } }">ログインする</RouterLink>
    </template>
  </section>
</template>

<style scoped>
.admin-login {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 18px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  box-sizing: border-box;
  max-width: 100%;
}
p {
  margin: 0;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.link {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  padding: 6px 4px;
  box-sizing: border-box;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.error {
  color: var(--danger);
  font-size: 14px;
}
</style>
