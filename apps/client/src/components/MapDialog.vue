<script setup lang="ts">
/**
 * 全体地図のダイアログ。ミニマップのクリック（または M キー）で開く。
 * ドラッグで移動、ホイール・ピンチ・＋－ボタンで拡大縮小、「現在地」で自分の位置に戻る。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { hud, ui } from '../game/state.ts'
import type { MapView } from '../game/ui/WorldMap.ts'

const canvas = ref<HTMLCanvasElement>()
const view: MapView = { cx: 0, cz: 0, scale: 0.25 }
let follow = true
let raf = 0
let last = 0
const pointers = new Map<number, { x: number; y: number }>()
let pinchDist = 0

function close() {
  hud.mapOpen = false
}

function center() {
  follow = true
}

function zoom(f: number, sx?: number, sy?: number) {
  const c = canvas.value
  if (!c) return
  const old = view.scale
  view.scale = Math.min(4, Math.max(0.03, view.scale * f))
  // マウスの位置を中心に拡大縮小
  if (sx !== undefined && sy !== undefined && !follow) {
    const r = c.getBoundingClientRect()
    const dx = sx - r.left - r.width / 2
    const dy = sy - r.top - r.height / 2
    view.cx += dx / old - dx / view.scale
    view.cz += dy / old - dy / view.scale
  }
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY)
}

function onDown(e: PointerEvent) {
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y)
  }
}

function onMove(e: PointerEvent) {
  const p = pointers.get(e.pointerId)
  if (!p) return
  if (pointers.size === 1) {
    follow = false
    view.cx -= (e.clientX - p.x) / view.scale
    view.cz -= (e.clientY - p.y) / view.scale
  }
  p.x = e.clientX
  p.y = e.clientY
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()]
    const d = Math.hypot(a.x - b.x, a.y - b.y)
    if (pinchDist > 0) zoom(d / pinchDist)
    pinchDist = d
  }
}

function onUp(e: PointerEvent) {
  pointers.delete(e.pointerId)
  pinchDist = 0
}

function onKey(e: KeyboardEvent) {
  if (e.code === 'Escape' || e.code === 'KeyM') close()
}

function frame(t: number) {
  raf = requestAnimationFrame(frame)
  // 地図は 1秒に10回描けば十分
  if (t - last < 100 || !canvas.value || !ui.worldMap || !ui.mapLive) return
  last = t
  const live = ui.mapLive()
  if (follow) {
    view.cx = live.x
    view.cz = live.z
  }
  ui.worldMap.draw(canvas.value, view, live)
}

onMounted(() => {
  raf = requestAnimationFrame(frame)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div class="overlay" @click.self="close">
    <div class="dialog">
      <div class="head">
        <strong>地図</strong>
        <span class="hint">ドラッグで移動・ホイールやピンチで拡大</span>
        <button class="btn" @click="close">閉じる</button>
      </div>
      <canvas
        ref="canvas"
        class="map"
        @wheel="onWheel"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onUp"
      />
      <div class="tools">
        <button class="btn" @click="zoom(1.5)">＋</button>
        <button class="btn" @click="zoom(1 / 1.5)">－</button>
        <button class="btn" @click="center">現在地</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  background: rgba(0, 0, 0, 0.45);
  display: grid;
  place-items: center;
}
.dialog {
  position: relative;
  width: min(1100px, calc(100% - 24px));
  height: min(760px, calc(100% - 24px));
  background: #0a0e18;
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
}
.hint {
  flex: 1;
  font-size: 12px;
  color: var(--sub);
}
.map {
  flex: 1;
  width: 100%;
  min-height: 0;
  touch-action: none;
  cursor: grab;
}
.tools {
  position: absolute;
  right: 12px;
  bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tools .btn {
  min-width: 56px;
}
</style>
