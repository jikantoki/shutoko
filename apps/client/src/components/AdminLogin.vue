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
        <button type="button" :disabled="busy" @click="$emit('enter')">管理画面に入る</button>
        <RouterLink to="/account">アカウントを切り替える</RouterLink>
      </div>
    </template>
    <template v-else>
      <p>管理者のオンラインアカウントでログインしてください。</p>
      <p v-if="error" class="error">{{ error }}</p>
      <RouterLink :to="{ path: '/account', query: { redirect: route.path } }">ログインする</RouterLink>
    </template>
  </section>
</template>

<style scoped>
.admin-login {
  background: var(--panel, rgba(127, 127, 127, 0.12));
  border: 1px solid var(--border, rgba(127, 127, 127, 0.3));
  border-radius: 12px;
  padding: 18px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
p {
  margin: 0;
}
.actions {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
button {
  padding: 9px 18px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
  background: transparent;
  color: inherit;
  font-size: 14px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.error {
  color: #e5484d;
  font-size: 14px;
}
</style>
