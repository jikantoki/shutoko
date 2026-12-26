<script setup lang="ts">
/** スマホ・タブレット用のボタン（タッチできる端末のときだけ表示） */
import { touchInput } from '../game/input/Input.ts'

const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)
type Key = keyof typeof touchInput
function set(key: Key, on: boolean) {
  touchInput[key] = on
}
</script>

<template>
  <div v-if="isTouch" class="touch">
    <div class="left">
      <button aria-label="左へ曲がる" @pointerdown.prevent="set('left', true)" @pointerup="set('left', false)" @pointerleave="set('left', false)" @pointercancel="set('left', false)" @contextmenu.prevent>◀</button>
      <button aria-label="右へ曲がる" @pointerdown.prevent="set('right', true)" @pointerup="set('right', false)" @pointerleave="set('right', false)" @pointercancel="set('right', false)" @contextmenu.prevent>▶</button>
    </div>
    <div class="right">
      <button class="brake" aria-label="ブレーキ" @pointerdown.prevent="set('brake', true)" @pointerup="set('brake', false)" @pointerleave="set('brake', false)" @pointercancel="set('brake', false)" @contextmenu.prevent>ブレーキ</button>
      <button class="accel" aria-label="アクセル" @pointerdown.prevent="set('accel', true)" @pointerup="set('accel', false)" @pointerleave="set('accel', false)" @pointercancel="set('accel', false)" @contextmenu.prevent>アクセル</button>
    </div>
  </div>
</template>

<style scoped>
.touch {
  position: absolute;
  inset: auto 0 0 0;
  display: flex;
  justify-content: space-between;
  padding: 0 max(24px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(24px, env(safe-area-inset-left));
  pointer-events: none;
}
/* ペダルと操舵パッド: 丸ボタンではなく、踏む面のある四角い板にする */
.touch button {
  pointer-events: auto;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  width: 84px;
  height: 84px;
  border-radius: var(--radius);
  border: 2px solid rgba(240, 242, 235, 0.35);
  background: rgba(14, 16, 15, 0.5);
  color: var(--text);
  font-size: 22px;
  font-weight: 800;
}
.touch button:active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-ink);
}
.left,
.right {
  display: flex;
  gap: 16px;
  align-items: flex-end;
}
/* 左下の速度表示＋履歴ボタン（44px）の上へ逃がす */
.left {
  margin-bottom: 188px;
}
.touch .brake,
.touch .accel {
  font-size: 14px;
  letter-spacing: 0.04em;
}
/* 踏み分けは上辺の色で: アクセルは軽ナンバーの黄、ブレーキは赤 */
.touch .accel {
  height: 120px;
  border-top: 4px solid var(--accent);
}
.touch .brake {
  border-top: 4px solid var(--danger);
}
.touch .brake:active {
  background: var(--danger);
  border-color: var(--danger);
  color: #fff;
}

/* スマホ横画面: ボタンを少し小さくし、左右の帯を各172pxに収める。
   中央下の配達/チュートリアルカードと、左下の速度表示に被らない配置にする */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .touch {
    padding: 0 max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  }
  .touch button { width: 72px; height: 72px; font-size: 20px; }
  .left, .right { gap: 12px; }
  /* 左下の速度表示(約140px)の上にハンドルボタンを置く */
  /* 速度表示(約99px)+履歴ボタン44px+間隔 の上 */
  .left { margin-bottom: 164px; }
  .touch .brake, .touch .accel { font-size: 13px; }
  .touch .accel { height: 104px; }
}
</style>
