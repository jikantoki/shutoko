<script setup lang="ts">
/**
 * 他プレイヤーの名前表示（名前＋付近に表示IDを「@xxxxx」と薄く小さく）。
 * ほかのプレイヤー一覧・チャット・管理画面など、名前が出る場所で共通に使う。
 * 表示IDが無い（古いサーバー等）ときは名前だけ出す。
 */
defineProps<{ name: string; userId?: string | null }>()
</script>

<template>
  <span class="player-name-wrap">
    <span class="player-name-text">{{ name }}</span>
    <span v-if="userId" class="player-user-id" :title="`@${userId}`">@{{ userId }}</span>
  </span>
</template>

<style scoped>
.player-name-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 0.35em;
  min-width: 0;
  max-width: 100%;
}
.player-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.player-user-id {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.78em;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  opacity: 0.65;
}
</style>
