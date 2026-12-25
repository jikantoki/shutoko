<script setup lang="ts">
/**
 * ベータ版であることを示すバッジ（Home／Intro のロゴ付近に表示）。
 * 既知の問題とフィードバック先は運営情報（/info）にまとめる。
 */
</script>

<template>
  <span class="beta-badge" title="ベータ版として公開中です。既知の問題は運営情報ページをご覧ください">β ベータ版</span>
</template>

<style scoped>
.beta-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  line-height: 1;
  color: #1a0e02;
  background: linear-gradient(135deg, #ffd166, #f0a23a);
  border-radius: 999px;
  padding: 4px 8px;
  white-space: nowrap;
  flex-shrink: 0;
  text-shadow: none;
}
</style>
