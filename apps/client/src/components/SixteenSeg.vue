<script setup lang="ts">
/**
 * 16セグメント表示の1文字（SVGポリゴン描画。フォントに依存しない）。
 * 7セグメントでは読みにくいアルファベット用で、ギアの P・R・N・D に使う。
 * 消灯セグメントの見せ方は SevenSeg に合わせてある（SevenSeg の桁の高さは digitWidth の1.8倍）。
 */
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 表示する1文字 */
    char: string
    /** 点灯セグメントの色 */
    color?: string
    /** 消灯セグメントの色 */
    offColor?: string
    /** 文字の高さ（SVG単位。幅は高さの 26/36 倍） */
    height?: number
    /** 点灯セグメントを光らせるか */
    glow?: boolean
  }>(),
  { color: '#ff7a1a', offColor: '#1a0d00', height: 36, glow: true },
)

/**
 * セグメントの形（幅26×高さ36、太さ3.2。斜めと縦の線が混み合って読みにくくならないよう、7セグメントの桁より広い）。
 * a1 a2=上の左右 b c=右の上下 d1 d2=下の左右 e f=左の下上 g1 g2=中央の左右
 * h=左上の斜め i=上の縦 j=右上の斜め k=右下の斜め l=下の縦 m=左下の斜め
 */
const SHAPES: Record<string, string> = {
  a1: '1.2,0 12.6,0 12.6,1.6 11,3.2 4.4,3.2',
  a2: '13.4,0 24.8,0 21.6,3.2 15,3.2 13.4,1.6',
  b: '26,1.2 26,16.2 24.4,17.6 22.8,16 22.8,4.4',
  c: '26,19.8 26,34.8 22.8,31.6 22.8,20 24.4,18.4',
  d1: '1.2,36 12.6,36 12.6,34.4 11,32.8 4.4,32.8',
  d2: '13.4,36 24.8,36 21.6,32.8 15,32.8 13.4,34.4',
  e: '0,19.8 0,34.8 3.2,31.6 3.2,20 1.6,18.4',
  f: '0,1.2 0,16.2 1.6,17.6 3.2,16 3.2,4.4',
  g1: '2.2,18 3.8,16.4 11,16.4 12.6,18 11,19.6 3.8,19.6',
  g2: '13.4,18 15,16.4 22.2,16.4 23.8,18 22.2,19.6 15,19.6',
  h: '4,4 6.6,4 10.8,12.4 10.8,15.6 8.6,15.6 4,6.8',
  i: '13,2.2 14.6,3.8 14.6,15.6 13,17.2 11.4,15.6 11.4,3.8',
  j: '22,4 19.4,4 15.2,12.4 15.2,15.6 17.4,15.6 22,6.8',
  k: '22,32 19.4,32 15.2,23.6 15.2,20.4 17.4,20.4 22,29.2',
  l: '13,33.8 14.6,32.2 14.6,20.4 13,18.8 11.4,20.4 11.4,32.2',
  m: '4,32 6.6,32 10.8,23.6 10.8,20.4 8.6,20.4 4,29.2',
}
const CHARS: Record<string, string[]> = {
  P: ['a1', 'a2', 'b', 'e', 'f', 'g1', 'g2'],
  R: ['a1', 'a2', 'b', 'e', 'f', 'g1', 'g2', 'k'],
  N: ['b', 'c', 'e', 'f', 'h', 'k'],
  D: ['a1', 'a2', 'b', 'c', 'd1', 'd2', 'i', 'l'],
}
/** 消灯を先に描き、点灯セグメントの光が隠れないようにする */
const segments = computed(() => {
  const lit = new Set(CHARS[props.char.toUpperCase()] ?? [])
  return Object.keys(SHAPES)
    .map((id) => ({ id, on: lit.has(id) }))
    .sort((a, b) => Number(a.on) - Number(b.on))
})
</script>

<template>
  <svg
    viewBox="0 0 26 36"
    :width="(height * 26) / 36"
    :height="height"
    class="sixteen-seg"
    :style="{ color }"
    role="img"
    :aria-label="char"
  >
    <polygon
      v-for="s in segments"
      :key="s.id"
      :points="SHAPES[s.id]"
      :fill="s.on ? color : offColor"
      :class="{ glow: s.on && glow }"
    />
  </svg>
</template>

<style scoped>
.sixteen-seg {
  display: block;
}
.glow {
  filter: drop-shadow(0 0 2.5px currentColor);
}
</style>
