<script setup lang="ts">
/** 「ホーム画面に追加」ボタン（ブラウザがインストールできると知らせてきたときだけ出る） */
import { canInstall, install } from '../pwa.ts'
</script>

<template>
  <button v-if="canInstall" type="button" class="btn install" @click="install">アプリとしてインストール</button>
</template>

<style scoped>
/* 副操作なので黄にせず、メニュー幅いっぱいの通常ボタンにする */
.install {
  width: 100%;
  min-height: var(--tap);
  padding: 12px 20px;
  border-radius: var(--radius);
  font-size: 15px;
}
</style>
