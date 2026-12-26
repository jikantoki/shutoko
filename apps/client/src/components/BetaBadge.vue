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
/* ベータ表示は案内標識の緑地に白文字（橙グラデーションのピルにしない） */
.beta-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.04em;
  line-height: 1.4;
  color: var(--sign-text);
  background: var(--sign);
  border-radius: var(--radius);
  box-shadow: inset 0 0 0 2px var(--sign), inset 0 0 0 3px rgba(255, 255, 255, 0.9);
  padding: 6px 10px;
  white-space: nowrap;
  flex-shrink: 0;
}
</style>
