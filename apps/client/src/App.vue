<script setup lang="ts">
/** 画面の切り替えだけを行う（中身は pages/ の各ページ） */
import { RouterView } from 'vue-router'
import { account, dismissLoginBonus } from './game/account.ts'
</script>

<template>
  <RouterView />
  <!-- ログインボーナス（日本時間で1日1回500コイン）を受け取ったときの表示。
       どの画面でも見えるよう共通で出し、閉じるか10秒で消える -->
  <div v-if="account.loginBonus" class="login-bonus" role="status">
    <div class="login-bonus-main">
      ログインボーナス
      <strong>+{{ account.loginBonus.coins.toLocaleString() }}コイン</strong>
    </div>
    <div class="login-bonus-sub">
      {{ account.loginBonus.day }} の分を受け取りました（残高
      {{ account.loginBonus.balance.toLocaleString() }}コイン）
    </div>
    <button type="button" class="login-bonus-close" aria-label="閉じる" @click="dismissLoginBonus">
      ×
    </button>
  </div>
</template>

<style scoped>
.login-bonus {
  position: fixed;
  top: max(12px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  z-index: 100;
  max-width: calc(100vw - 24px);
  box-sizing: border-box;
  padding: 10px 40px 10px 16px;
  border-radius: var(--radius);
  border: 1px solid var(--accent);
  background: rgba(16, 18, 16, 0.96);
  color: var(--text);
  text-align: center;
}
.login-bonus-main {
  font-size: 16px;
  font-weight: 700;
}
.login-bonus-main strong {
  color: var(--accent);
}
.login-bonus-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--sub);
}
.login-bonus-close {
  position: absolute;
  top: 4px;
  right: 6px;
  border: none;
  background: transparent;
  color: var(--sub);
  font-size: 18px;
  line-height: 1;
  padding: 6px;
  cursor: pointer;
}
</style>

<style>
/* ---- 全ページ共通 ---- */
:root {
  /* Kei Drive デザイン言語: 実物の道路から取る。
     アスファルトの黒、案内標識の緑、軽自動車ナンバーの黄、標識の白。
     紫青グラデーションや均一カードの影は使わない（docs/ui-redesign-2026-12-26.md） */
  --bg: #0e100f;
  --bg2: #161916;
  --surface: #1b1e1a;
  --line: rgba(240, 242, 235, 0.16);
  --text: #f0f2eb;
  --sub: #a9aea2;
  --accent: #ffd400; /* 軽ナンバーの黄: 主操作と現在地だけ */
  --accent-ink: #1a1a05;
  --sign: #0b5c46; /* 案内標識の緑: 見出し帯と選択状態 */
  --sign-text: #ffffff;
  --danger: #e5484d;
  --ok: #3fae6a;
  --radius: 4px; /* 標識・ナンバープレートの角。丸みは状態表示の点だけ */
  --tap: 44px;
  color-scheme: dark;
}
html,
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: 'Hiragino Kaku Gothic ProN', 'Hiragino Sans', 'Yu Gothic UI', 'Noto Sans JP', 'Meiryo', sans-serif;
  line-height: 1.7;
  font-variant-numeric: tabular-nums;
  -webkit-text-size-adjust: 100%;
}
/* プレイ中は画面を固定（スクロールやバウンドを防ぐ） */
html.playing,
html.playing body {
  overflow: hidden;
  overscroll-behavior: none;
  height: 100%;
}
a {
  color: var(--accent);
}
button,
input,
select {
  font: inherit;
}

/* ボタン */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  min-height: var(--tap);
  padding: 8px 16px;
  cursor: pointer;
  text-decoration: none;
  font-size: 15px;
  line-height: 1.2;
}
.btn:hover {
  border-color: rgba(255, 255, 255, 0.35);
}
.btn.primary {
  background: var(--accent);
  border: 1px solid var(--accent);
  color: var(--accent-ink);
  font-weight: 700;
}
.btn:focus-visible,
a:focus-visible,
input:focus-visible,
select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
}

/* 設定の部品（プレイ中は浮いたパネル、設定ページではカード） */
.panel,
.card {
  background: rgba(16, 18, 16, 0.96);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 16px;
  box-sizing: border-box;
}
/* プレイ画面右上の「車・ナンバー」「設定」は中央のダイアログ。
   パソコンは画面の80%（80dvw×80dvh）、スマホは全画面 */
.panel {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 80vw;
  width: 80dvw;
  height: 80vh;
  height: 80dvh;
  /* 縦だけスクロールさせる。横スクロールバーは出さない
     （中身が数pxはみ出すだけで出てしまうため。はみ出し自体も各部品で直す） */
  overflow-x: hidden;
  overflow-y: auto;
  z-index: 10;
}
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .panel {
    left: 0;
    top: 0;
    transform: none;
    width: 100vw;
    width: 100dvw;
    height: 100vh;
    height: 100dvh;
    border: none;
    border-radius: 0;
    padding:
      max(16px, env(safe-area-inset-top))
      max(16px, env(safe-area-inset-right))
      max(16px, env(safe-area-inset-bottom))
      max(16px, env(safe-area-inset-left));
  }
}
.panel h2,
.card h2 {
  margin: 0 0 12px;
  font-size: 17px;
}
.panel label,
.card label {
  display: block;
  margin: 12px 0 4px;
  font-size: 13px;
  color: var(--sub);
}
.panel input,
.panel select,
.card input,
.card select {
  width: 100%;
  box-sizing: border-box;
  background: var(--bg2);
  color: #fff;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  min-height: var(--tap);
  padding: 8px 10px;
}
.panel .row,
.card .row {
  display: flex;
  gap: 8px;
  margin-top: 14px;
  justify-content: flex-end;
}
.panel .note,
.card .note {
  font-size: 12px;
  color: var(--sub);
  margin-top: 6px;
  line-height: 1.6;
}
</style>
