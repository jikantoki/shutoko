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
      <button @pointerdown.prevent="set('left', true)" @pointerup="set('left', false)" @pointerleave="set('left', false)">◀</button>
      <button @pointerdown.prevent="set('right', true)" @pointerup="set('right', false)" @pointerleave="set('right', false)">▶</button>
    </div>
    <div class="right">
      <button class="rev" @pointerdown.prevent="set('rev', true)" @pointerup="set('rev', false)" @pointerleave="set('rev', false)">空ぶかし</button>
      <button class="brake" @pointerdown.prevent="set('brake', true)" @pointerup="set('brake', false)" @pointerleave="set('brake', false)">ブレーキ</button>
      <button class="accel" @pointerdown.prevent="set('accel', true)" @pointerup="set('accel', false)" @pointerleave="set('accel', false)">アクセル</button>
    </div>
  </div>
</template>

<style scoped>
.touch {
  position: absolute;
  inset: auto 0 0 0;
  display: flex;
  justify-content: space-between;
  padding: 0 24px max(24px, env(safe-area-inset-bottom));
  pointer-events: none;
}
.touch button {
  pointer-events: auto;
  touch-action: none;
  width: 84px;
  height: 84px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.25);
  background: rgba(20, 24, 38, 0.45);
  color: #fff;
  font-size: 22px;
}
.left,
.right {
  display: flex;
  gap: 16px;
  align-items: flex-end;
}
.left {
  margin-bottom: 110px;
}
.touch .brake,
.touch .accel {
  font-size: 14px;
}
.touch .rev {
  width: 64px;
  height: 64px;
  font-size: 12px;
  align-self: flex-start;
}
.touch .accel {
  height: 120px;
  border-radius: 20px;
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
  .left { margin-bottom: 148px; }
  .touch .brake, .touch .accel { font-size: 13px; }
  .touch .accel { height: 104px; }
}
</style>
