<script setup lang="ts">
/** 画面の切り替えだけを行う（中身は pages/ の各ページ） */
import { RouterView } from 'vue-router'
</script>

<template>
  <RouterView />
</template>

<style>
/* ---- 全ページ共通 ---- */
:root {
  --bg: #05070f;
  --bg2: #0c1020;
  --line: rgba(255, 255, 255, 0.14);
  --text: #e8ecf5;
  --sub: #9aa4ba;
  --accent: #f0a23a;
  --accent2: #ff6b3d;
  color-scheme: dark;
}
html,
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: system-ui, 'Hiragino Sans', 'Noto Sans JP', 'Yu Gothic UI', 'Meiryo', sans-serif;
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
  background: rgba(20, 24, 38, 0.82);
  color: var(--text);
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 8px;
  padding: 8px 14px;
  cursor: pointer;
  text-decoration: none;
  font-size: 15px;
  line-height: 1.2;
}
.btn:hover {
  border-color: rgba(255, 255, 255, 0.35);
}
.btn.primary {
  background: linear-gradient(135deg, var(--accent), var(--accent2));
  border: none;
  color: #1a0e02;
  font-weight: 700;
}

/* 設定の部品（プレイ中は浮いたパネル、設定ページではカード） */
.panel,
.card {
  background: rgba(12, 15, 26, 0.94);
  border: 1px solid var(--line);
  border-radius: 12px;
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
  color: #aab3c8;
}
.panel input,
.panel select,
.card input,
.card select {
  width: 100%;
  box-sizing: border-box;
  background: #1a1f30;
  color: #fff;
  border: 1px solid #333a52;
  border-radius: 6px;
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
  color: #8d96ab;
  margin-top: 6px;
  line-height: 1.6;
}
</style>
