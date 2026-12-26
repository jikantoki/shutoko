<script setup lang="ts">
/** プレイ中に開く設定パネル（画面・操作・音・走行/仕事・接続）。設定ページと同じ並びにする */
import GraphicsSettings from './GraphicsSettings.vue'
import HornSettings from './HornSettings.vue'
import ServerSettings from './ServerSettings.vue'
import OfflineSettings from './OfflineSettings.vue'
import DeliverySettings from './DeliverySettings.vue'
import AutopilotSettings from './AutopilotSettings.vue'
import InputSettings from './InputSettings.vue'

type What = 'quality' | 'memory' | 'server' | 'plate' | 'traffic' | 'time'
const emit = defineEmits<{ apply: [what: What]; close: [] }>()
const forward = (w: What) => emit('apply', w)
</script>

<template>
  <div class="panel">
    <h2 class="band">設定</h2>

    <h3 class="sub">画面</h3>
    <GraphicsSettings @apply="forward" @benchmark="emit('close')" />

    <h3 class="sub">操作（キーコンフィグ・ゲームパッド・ハンコン）</h3>
    <InputSettings @close="emit('close')" />

    <h3 class="sub">音</h3>
    <HornSettings />

    <h3 class="sub">走行・仕事</h3>
    <h4>自動運転</h4>
    <AutopilotSettings />
    <h4>配達</h4>
    <DeliverySettings />

    <h3 class="sub">接続</h3>
    <h4>サーバー</h4>
    <ServerSettings @apply="forward" />
    <h4>オフライン（1人用）</h4>
    <OfflineSettings @apply="forward" />

    <div class="row">
      <button class="btn" @click="emit('close')">閉じる</button>
    </div>
  </div>
</template>

<style scoped>
/* 見出しは案内標識の緑帯、区切りは緑の下線。設定ページと同順・同名にする */
.band {
  margin: -16px -16px 6px;
  padding: 10px 16px;
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius) var(--radius) 0 0;
  font-size: 17px;
}
.sub {
  margin: 26px 0 10px;
  padding: 7px 12px;
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  font-size: 15px;
  line-height: 1.4;
}
h4 {
  margin: 18px 0 6px;
  padding-bottom: 3px;
  border-bottom: 2px solid var(--sign);
  font-size: 14px;
}
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .band {
    margin-top: calc(-1 * max(16px, env(safe-area-inset-top)));
    margin-right: calc(-1 * max(16px, env(safe-area-inset-right)));
    margin-left: calc(-1 * max(16px, env(safe-area-inset-left)));
    border-radius: 0;
  }
}
</style>
