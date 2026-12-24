<script setup lang="ts">
/** プレイ中に開く設定パネル（画質・サーバー・オフライン） */
import GraphicsSettings from './GraphicsSettings.vue'
import HornSettings from './HornSettings.vue'
import ServerSettings from './ServerSettings.vue'
import OfflineSettings from './OfflineSettings.vue'
import DeliverySettings from './DeliverySettings.vue'
import InputSettings from './InputSettings.vue'

type What = 'quality' | 'memory' | 'server' | 'plate' | 'traffic' | 'time'
const emit = defineEmits<{ apply: [what: What]; close: [] }>()
const forward = (w: What) => emit('apply', w)
</script>

<template>
  <div class="panel">
    <h2>設定</h2>
    <GraphicsSettings @apply="forward" @benchmark="emit('close')" />
    <h2 class="sub">操作設定（キーコンフィグ・ゲームパッド・ハンコン）</h2>
    <InputSettings @close="emit('close')" />
    <h2 class="sub">配達</h2>
    <DeliverySettings />
    <h2 class="sub">クラクション</h2>
    <HornSettings />
    <h2 class="sub">サーバー</h2>
    <ServerSettings @apply="forward" />
    <h2 class="sub">オフライン（1人用）</h2>
    <OfflineSettings @apply="forward" />
    <div class="row">
      <button class="btn" @click="emit('close')">閉じる</button>
    </div>
  </div>
</template>

<style scoped>
.sub {
  margin-top: 22px !important;
  font-size: 15px !important;
}
</style>
