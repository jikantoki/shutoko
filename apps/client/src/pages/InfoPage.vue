<script setup lang="ts">
/**
 * 運営情報（/info）。運営者・寄付のお願い・利用規約／プライバシーポリシーへのリンク。
 * 未ログインでも見られる。
 */
import { RouterLink } from 'vue-router'
import SiteFooter from '../components/SiteFooter.vue'
import { DONATION_INFO } from '../game/ui/loadingTips.ts'
</script>

<template>
  <div class="info-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Kei Drive</span>
      </RouterLink>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <h1>運営情報</h1>

      <section class="card">
        <h2>ベータ版について</h2>
        <p>
          現在ベータ版（バージョン 0.2.1）として公開しています。正式版に向けて改善を続けているため、
          動作や表示が変わることがあります。
        </p>
        <p>既知の問題:</p>
        <ul class="links">
          <li>動作が重い場面があります。画質設定を「低」にすると軽くなります</li>
          <li>建物と道路が重なって見える箇所がまれにあります</li>
          <li>分岐・合流の見た目が少しおかしい箇所があります</li>
        </ul>
        <p>
          不具合や感想は X（旧Twitter）
          <a href="https://twitter.com/jikantoki" target="_blank" rel="noopener">@jikantoki</a>
          または <a href="mailto:info@enoki.xyz">info@enoki.xyz</a> へお願いします。
          場所が分かるスクリーンショットがあると直しやすいです。
        </p>
      </section>

      <section class="card">
        <h2>運営</h2>
        <p>
          エノキ電気 / ENOKI ELECTRONICS<br />
          <a href="https://enoki.xyz" target="_blank" rel="noopener">https://enoki.xyz</a>
        </p>
      </section>

      <section class="card">
        <h2>寄付のお願い</h2>
        <p>エノキ電気は寄付によってプロジェクトを維持しています。皆様からの寄付をお待ちしております。寄付は任意です。</p>
        <p>
          {{ DONATION_INFO.methods }}を、X（旧Twitter）
          <a href="https://twitter.com/jikantoki" target="_blank" rel="noopener">{{ DONATION_INFO.xAccount }}</a> のDMもしくは
          <a :href="`mailto:${DONATION_INFO.email}`">{{ DONATION_INFO.email }}</a>
          宛にお送り頂けますと大変励みになります。ゲーム内の特典や優遇はありません。
        </p>
      </section>

      <section class="card">
        <h2>クレジット</h2>
        <p>
          データと素材の出典は<RouterLink to="/credits">クレジットページ</RouterLink>にまとめています。
        </p>
      </section>

      <section class="card">
        <h2>利用規約・プライバシーポリシー</h2>
        <ul class="links">
          <li><a href="https://enoki.xyz/terms" target="_blank" rel="noopener">利用規約</a></li>
          <li><a href="https://enoki.xyz/privacy" target="_blank" rel="noopener">プライバシーポリシー</a></li>
        </ul>
      </section>
    </main>

    <SiteFooter />
  </div>
</template>

<style scoped>
/* 案内ページは装飾の光を敷かず、標識の緑帯の見出しと罫区切りで読ませる */
.info-page {
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--bg);
  overflow-x: clip;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  max-width: 720px;
  margin: 0 auto;
  padding: max(10px, env(safe-area-inset-top)) 16px 10px;
  box-sizing: border-box;
}
.logo {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  min-height: var(--tap);
  color: var(--text);
  text-decoration: none;
  font-weight: 700;
  white-space: nowrap;
}
.logo img {
  border-radius: var(--radius);
}
main {
  max-width: 720px;
  margin: 0 auto;
  padding: 8px 16px 24px;
  box-sizing: border-box;
}
h1 {
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  /* 案内標識の白い縁取り */
  box-shadow: inset 0 0 0 3px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.9);
}
h1 {
  margin: 12px 0 8px;
  font-size: 24px;
  line-height: 1.4;
  letter-spacing: 0.04em;
  padding: 12px 18px;
}
/* 共通 .card の面と影を消し、罫で区切る節にする */
.card {
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 22px 0 8px;
}
.card h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 10px;
  font-size: 19px;
  line-height: 1.5;
}
.card h2::before {
  content: '';
  flex: none;
  width: 4px;
  height: 20px;
  background: var(--sign);
}
.card p,
.card li {
  line-height: 1.7;
  color: var(--text);
}
.card p {
  margin: 10px 0;
}
/* 黄は主操作だけ。本文リンクは白文字＋下線 */
main a:not(.btn) {
  color: var(--text);
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}
main a:not(.btn):hover {
  text-decoration-thickness: 2px;
}

.links {
  margin: 0;
  padding-left: 1.25em;
  line-height: 1.7;
}
.links li {
  margin: 4px 0;
}
/* 規約リンクは行として押せる高さにする */
.links a {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
}
</style>
