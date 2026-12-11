<script setup lang="ts">
/**
 * 7セグメント表示（SVGポリゴン描画。フォントに依存しない）。
 * 光るセグメントはオレンジ、光らないセグメントは黒に限りなく近い
 * 暗いオレンジで、実物のLED表示らしい見た目。
 * 数字0〜9と、ギア表示用の D・R・N・空白に対応。
 */
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 表示する文字列（1文字=1桁） */
    text: string
    /** 点灯セグメントの色 */
    color?: string
    /** 消灯セグメントの色（黒に限りなく近い暗いオレンジ） */
    offColor?: string
    /** 1桁の幅（SVG単位。全体の幅は桁数ぶん） */
    digitWidth?: number
  }>(),
  { color: '#ff7a1a', offColor: '#1a0d00', digitWidth: 20 },
)

/** セグメント配置: a=上 b=右上 c=右下 d=下 e=左下 f=左上 g=中央 */
const SEGMENTS: Record<string, string> = {
  '0': 'abcdef',
  '1': 'bc',
  '2': 'abged',
  '3': 'abgcd',
  '4': 'fgbc',
  '5': 'afgcd',
  '6': 'afgedc',
  '7': 'abc',
  '8': 'abcdefg',
  '9': 'abfgcd',
  D: 'bcdeg', // 小文字dの形（0と区別するため）
  R: 'abcefg',
  N: 'abcef',
  ' ': '',
  '-': 'g',
}

/** 1桁ぶんのセグメント形状（幅20×高さ36、太さ4.4） */
const SHAPES: Record<string, string> = {
  a: '2,0 18,0 15.8,4.4 4.2,4.4',
  b: '20,2 20,16 15.6,13.8 15.6,4.2',
  c: '20,20 20,34 15.6,31.8 15.6,22.2',
  d: '2,36 18,36 15.8,31.6 4.2,31.6',
  e: '0,20 0,34 4.4,31.8 4.4,22.2',
  f: '0,2 0,16 4.4,13.8 4.4,4.2',
  g: '2,18 4.2,15.8 15.8,15.8 18,18 15.8,20.2 4.2,20.2',
}
const ALL = 'abcdefg'
const GAP = 3

const digits = computed(() =>
  [...props.text.toUpperCase()].map((ch, i) => ({
    x: i * (20 + GAP),
    lit: SEGMENTS[ch] ?? '',
  })),
)
const viewWidth = computed(() => Math.max(1, digits.value.length) * (20 + GAP) - GAP)
const scale = computed(() => props.digitWidth / 20)
</script>

<template>
  <svg
    :viewBox="`0 0 ${viewWidth} 36`"
    :width="viewWidth * scale"
    :height="36 * scale"
    class="seven-seg"
    :style="{ color }"
    role="img"
    :aria-label="text"
  >
    <g v-for="(digit, i) in digits" :key="i" :transform="`translate(${digit.x} 0)`">
      <polygon
        v-for="seg in ALL"
        :key="seg"
        :points="SHAPES[seg]"
        :fill="digit.lit.includes(seg) ? color : offColor"
        :class="digit.lit.includes(seg) ? 'seg on' : 'seg off'"
      />
    </g>
  </svg>
</template>

<style scoped>
.seven-seg {
  display: block;
}
.seg.on {
  opacity: 1;
  filter: drop-shadow(0 0 2.5px currentColor);
}
.seg.off {
  opacity: 1;
}
</style>
