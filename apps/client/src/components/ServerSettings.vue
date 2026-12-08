<script setup lang="ts">
/** 接続先サーバーの設定と、つながるかどうかの確認 */
import { ref } from 'vue'
import { settings } from '../game/state.ts'

const emit = defineEmits<{ apply: [what: 'server'] }>()
const status = ref('')
const checking = ref(false)

/** ws://〜 / wss://〜 を http(s)://〜/health に変えて、サーバーの状態を聞く */
async function check() {
  const url = settings.serverUrl.trim()
  if (!url) {
    status.value = 'サーバーなし（オフライン・1人用）で遊びます。'
    return
  }
  checking.value = true
  status.value = '確認中…'
  try {
    const http = url.replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '')
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 5000)
    const res = await fetch(`${http}/health`, { signal: ctrl.signal })
    clearTimeout(timer)
    const j = (await res.json()) as { players: number; vehicles: number; time?: string }
    status.value = `つながりました：プレイヤー ${j.players} 人 / MOB ${j.vehicles} 台${j.time ? ` / ゲーム内 ${j.time}` : ''}`
  } catch {
    status.value = 'つながりませんでした。アドレス（ws:// または wss://）とサーバーの起動を確認してください。'
  } finally {
    checking.value = false
  }
}
</script>

<template>
  <label>サーバー（空欄ならオフライン・1人用）</label>
  <input v-model.lazy="settings.serverUrl" placeholder="wss://s.shutoko.enoki.xyz" @change="emit('apply', 'server')" />
  <div class="row left">
    <button class="btn" :disabled="checking" @click="check">接続を確認</button>
    <button class="btn" @click="settings.serverUrl = ''; emit('apply', 'server')">オフラインにする</button>
  </div>
  <div v-if="status" class="note">{{ status }}</div>
  <div class="note">自宅サーバーの Docker で動かしているゲームサーバーのアドレス（例: wss://s.shutoko.enoki.xyz）。</div>
</template>

<style scoped>
.row.left {
  justify-content: flex-start;
}
</style>
