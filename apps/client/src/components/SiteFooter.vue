<script setup lang="ts">
/**
 * 共通フッター。運営情報・利用規約・プライバシーポリシーへの導線と、
 * データ出典クレジットをまとめる。詳しい運営情報と寄付のお願いは /info。
 */
import { RouterLink } from 'vue-router'
</script>

<template>
  <footer class="site-footer">
    <p class="operator">
      運営: <a href="https://enoki.xyz" target="_blank" rel="noopener">エノキ電気 / ENOKI ELECTRONICS</a>
      （<a href="https://enoki.xyz" target="_blank" rel="noopener">https://enoki.xyz</a>）
    </p>
    <p>エノキ電気は寄付によってプロジェクトを維持しています。皆様からの寄付をお待ちしております。</p>
    <nav class="links" aria-label="運営情報と規約">
      <RouterLink to="/about">紹介</RouterLink>
      <RouterLink to="/info">運営情報</RouterLink>
      <RouterLink to="/credits">クレジット</RouterLink>
      <RouterLink to="/account-deletion">アカウント削除</RouterLink>
      <a href="https://enoki.xyz/terms" target="_blank" rel="noopener">利用規約</a>
      <a href="https://enoki.xyz/privacy" target="_blank" rel="noopener">プライバシーポリシー</a>
    </nav>
    <p class="credits">
      建物: <a href="https://www.mlit.go.jp/plateau/" target="_blank" rel="noopener">PLATEAU</a>（国土交通省） /
      道路・信号: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors
    </p>
  </footer>
</template>

<style scoped>
.site-footer {
  margin-top: 56px;
  text-align: center;
  color: var(--sub);
  font-size: 12px;
  line-height: 1.8;
  padding: 28px 16px max(28px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
}
.site-footer p {
  margin: 0;
}
.operator {
  font-size: 13px;
}
.links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px 20px;
  margin: 8px 0;
  font-size: 13px;
}
.credits {
  font-size: 11px;
}
</style>
