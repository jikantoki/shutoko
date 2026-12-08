<script setup lang="ts">
/** 「ホーム画面に追加」ボタン（ブラウザがインストールできると知らせてきたときだけ出る） */
import { canInstall, install } from '../pwa.ts'
</script>

<template>
  <button v-if="canInstall" class="btn install" @click="install">アプリとしてインストール</button>
</template>

<style scoped>
.install {
  padding: 14px 24px;
  border-radius: 12px;
  font-size: 16px;
}
</style>
