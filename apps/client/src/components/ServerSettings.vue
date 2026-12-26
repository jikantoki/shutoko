<script setup lang="ts">
/** 接続先サーバーの設定と、つながるかどうかの確認 */
import { ref, useId } from 'vue'
import { settings } from '../game/state.ts'
import { classifyHealth, maintenanceText, updateRequiredText } from '../game/connectionStatus.ts'
import { platformKind } from '../platform.ts'

const emit = defineEmits<{ apply: [what: 'server'] }>()
const uid = useId()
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
    const data = (await res.json().catch(() => null)) as unknown
    const checked = classifyHealth(res.status, data)
    if (checked.state === 'online') {
      status.value = `つながりました：プレイヤー ${checked.players} 人 / MOB ${checked.vehicles} 台${checked.time ? ` / ゲーム内 ${checked.time}` : ''}`
    } else if (checked.state === 'update-required') {
      // 通信はできているが規格が合わない場合は、メンテナンス中ではなく更新を促す
      status.value = updateRequiredText(platformKind(), checked.serverProtocol, checked.minProtocol)
    } else if (checked.state === 'maintenance') {
      status.value = maintenanceText(checked.reason)
    } else {
      status.value = 'サーバーの応答の形式が合っていません。アドレス（ws:// または wss://）を確認してください。'
    }
  } catch {
    // 届かない・タイムアウトはメンテナンス中として出す（アドレス違いの可能性も添える）
    status.value = `${maintenanceText('サーバーに接続できません')} アドレス（ws:// または wss://）が合っているかも確認してください。`
  } finally {
    checking.value = false
  }
}
</script>

<template>
  <label :for="`${uid}-url`">サーバー（空欄ならオフライン・1人用）</label>
  <input
    :id="`${uid}-url`"
    v-model.lazy="settings.serverUrl"
    type="url"
    inputmode="url"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    placeholder="wss://s.shutoko.enoki.xyz"
    @change="emit('apply', 'server')"
  />
  <div class="note current">現在: {{ settings.serverUrl.trim() ? settings.serverUrl.trim() : 'オフライン（1人用）' }}</div>
  <div class="row left">
    <button class="btn" :disabled="checking" @click="check">接続を確認</button>
    <button class="btn" @click="settings.serverUrl = ''; emit('apply', 'server')">オフラインにする</button>
  </div>
  <div v-if="status" class="note status" role="status">{{ status }}</div>
  <div class="note">自宅サーバーの Docker で動かしているゲームサーバーのアドレス（例: wss://s.shutoko.enoki.xyz）。</div>
</template>

<style scoped>
.row.left {
  justify-content: flex-start;
  flex-wrap: wrap;
}
input {
  min-height: var(--tap);
  overflow-wrap: anywhere;
}
.current {
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.status {
  color: var(--text) !important;
  border-left: 3px solid var(--sign);
  padding-left: 10px;
}
</style>
