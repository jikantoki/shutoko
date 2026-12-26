<script setup lang="ts">
/**
 * G12: 場所・時刻・天気の常時表示と、スポーン／ジャンプ時の場所カード。
 *
 * 配置は左上（右上の上部ボタン・ミニマップ・コイン表示、中央上の
 * ナビ案内・お知らせ、左下の速度表示、中央下のメーター／配達カード、
 * 左右下のタッチボタンと重ならない場所）。性能表示（HudPanel の .stats）は
 * このピルの下へずらしてある。カードもピルのすぐ下に出し、操作は塞がない
 * （pointer-events: none、ボタンなし）。
 *
 * 時刻は既存の hud.clock（サーバー時刻）、場所・天気は placeHudStore が持つ。
 */
import { computed } from 'vue'
import { hud } from '../game/state.ts'
import { placeHud } from '../game/ui/placeHudStore.ts'
import { formatPlaceHudLine } from '../game/ui/placeHud.ts'

const ariaLabel = computed(() =>
  formatPlaceHudLine(placeHud.placeShort, hud.clock, placeHud.weather ? weatherKindOf(placeHud.weather) : ''),
)

/** 表示名から記号の色分け用に種類へ戻す（store は表示名だけ持つ） */
function weatherKindOf(label: string): string {
  return label === '晴れ' ? 'clear' : label === '曇り' ? 'cloudy' : label === '雨' ? 'rain' : ''
}
const weatherClass = computed(() => weatherKindOf(placeHud.weather))
</script>

<template>
  <div class="place-hud" :aria-label="ariaLabel">
    <span v-if="placeHud.placeShort" class="place">{{ placeHud.placeShort }}</span>
    <span class="clock">{{ hud.clock }}</span>
    <span v-if="placeHud.weather" class="weather" :class="weatherClass">
      <span class="glyph" aria-hidden="true">{{ placeHud.weatherGlyph }}</span>{{ placeHud.weather }}
    </span>
  </div>
  <div
    v-if="placeHud.card.visible"
    :key="placeHud.card.key"
    class="place-card"
    :class="{ 'fading-out': placeHud.card.fadingOut }"
    role="status"
    aria-live="polite"
  >
    <div class="place-card-name">{{ placeHud.card.place }}</div>
    <div class="place-card-sub">{{ placeHud.card.sub }}</div>
  </div>
</template>

<style scoped>
.place-hud {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  left: max(12px, env(safe-area-inset-left));
  display: flex;
  align-items: baseline;
  gap: 10px;
  max-width: min(420px, 40vw);
  box-sizing: border-box;
  background: rgba(8, 10, 18, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  padding: 6px 14px;
  color: #e8ecf5;
  font-size: 13px;
  line-height: 1.35;
  pointer-events: none;
  white-space: nowrap;
  z-index: 6;
}
.place {
  font-weight: 800;
  overflow: hidden;
  text-overflow: ellipsis;
}
.clock {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #c6cede;
}
.weather {
  font-weight: 700;
  color: #c6cede;
}
.weather .glyph {
  margin-right: 4px;
}
.weather.clear { color: #ffd88a; }
.weather.rain { color: #8fd0ff; }
.weather.cloudy { color: #c6cede; }

.place-card {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 46px);
  left: max(12px, env(safe-area-inset-left));
  max-width: min(440px, calc(100vw - 24px));
  box-sizing: border-box;
  background: linear-gradient(135deg, rgba(8, 10, 18, 0.78), rgba(8, 10, 18, 0.52));
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-left: 4px solid rgba(255, 200, 80, 0.85);
  border-radius: 12px;
  padding: 14px 20px 12px;
  color: #f2f5fb;
  pointer-events: none;
  opacity: 1;
  transition: opacity 0.7s ease;
  animation: place-card-in 0.25s ease-out;
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.45);
  /* 性能表示（.stats）の上に重なっても読めるように（数秒で消える） */
  z-index: 6;
}
.place-card.fading-out {
  opacity: 0;
}
@keyframes place-card-in {
  from { opacity: 0; transform: translateY(-6px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .place-card { animation: none; }
}
.place-card-name {
  font-size: clamp(22px, 3.4vw, 34px);
  font-weight: 900;
  letter-spacing: 0.03em;
  line-height: 1.25;
  text-shadow: 0 2px 8px rgba(0, 0, 0, 0.8);
  overflow-wrap: anywhere;
}
.place-card-sub {
  margin-top: 4px;
  font-size: 13px;
  font-weight: 700;
  color: #ffd88a;
  font-variant-numeric: tabular-nums;
}

/*
 * スマホ横画面（高さ600px以下のタッチ端末）: 左上は空いているのでそのまま置き、
 * 文字と余白を詰める。カードは左下の速度表示の上にあるハンドルボタン
 * （上端は画面下から約236px）より上に収まる高さにする。
 * 縦画面（幅700px以下）でも左上に収まり、メニュー等の縦画面には出ない
 * （プレイ画面専用）。
 */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .place-hud {
    top: max(8px, env(safe-area-inset-top));
    left: max(8px, env(safe-area-inset-left));
    gap: 8px;
    max-width: min(320px, 46vw);
    padding: 5px 11px;
    font-size: 12px;
  }
  .place-card {
    top: calc(max(8px, env(safe-area-inset-top)) + 38px);
    left: max(8px, env(safe-area-inset-left));
    max-width: min(340px, calc(100vw - 16px));
    padding: 10px 14px 9px;
    border-radius: 10px;
  }
  .place-card-name { font-size: clamp(19px, 4.5vw, 24px); }
  .place-card-sub { font-size: 12px; margin-top: 2px; }
}
</style>
