<script setup lang="ts">
/**
 * バイク用フル液晶メーター。横長液晶パネルの上部に横一列の
 * タコメーター（0〜12、x1000r/min、10〜12は赤いレッドゾーン、
 * 回転数に応じてセグメントバーが伸びる）、左にGEAR表示と大きな
 * ギア文字、中央右に大きなデジタル速度、右端に燃料計
 * （F〜1/2〜E、バー表示）、下部にオドメーターと時計（ゲーム内時刻）。
 * 液晶の外側に警告灯類（左: Nランプ緑・ヘッドライト青、
 * 右: ABS橙・警告三角橙）。ABSと警告三角は正常時消灯として
 * 薄く表示するだけ（点灯演出はしない）。
 * 昼は白〜薄灰色の液晶に黒い表示、ヘッドライト点灯時は
 * 青いバックライト液晶に白い表示に切り替わる。
 * オドメーター・燃料・ギアは既存モデル（hud）を共有する。
 * hud の更新は4回/秒なので、バーは requestAnimationFrame で補間する。
 */
import { computed, onMounted, onUnmounted, reactive } from 'vue'
import { hud } from '../game/state.ts'
import SevenSeg from './SevenSeg.vue'

const disp = reactive({ speed: 0, rpm: 0, fuel: 0.82 })
let raf = 0
let last = 0
function tick(now: number): void {
  const dt = Math.min(0.1, last ? (now - last) / 1000 : 0.016)
  last = now
  const kFast = 1 - Math.exp(-dt * 10)
  const kSlow = 1 - Math.exp(-dt * 3)
  disp.speed += (hud.speedKmh - disp.speed) * kFast
  disp.rpm += (hud.rpm - disp.rpm) * kFast
  disp.fuel += (hud.fuel - disp.fuel) * kSlow
  raf = requestAnimationFrame(tick)
}
onMounted(() => {
  disp.speed = hud.speedKmh
  disp.rpm = hud.rpm
  disp.fuel = hud.fuel
  raf = requestAnimationFrame(tick)
})
onUnmounted(() => cancelAnimationFrame(raf))

/** タコメーター: 0〜12（x1000r/min）。液晶上部を横一列に使う */
const TACH_MAX = 12000
const TACH_X0 = 118
const TACH_X1 = 420
const tachX = (v: number) => TACH_X0 + ((TACH_X1 - TACH_X0) * v) / 12
const tachLabels = Array.from({ length: 13 }, (_, v) => ({ v, x: tachX(v), red: v >= 10 }))
/** セグメントバー（60分割）。点灯数は回転数に比例 */
const SEGMENTS = 60
const litSegments = computed(() =>
  Math.round(Math.max(0, Math.min(1, disp.rpm / TACH_MAX)) * SEGMENTS),
)
const segments = Array.from({ length: SEGMENTS }, (_, i) => {
  const w = (TACH_X1 - TACH_X0) / SEGMENTS
  return { x: TACH_X0 + i * w + 0.6, w: w - 1.2, red: i >= SEGMENTS * (10 / 12) }
})

const gearText = computed(() => hud.gear.toUpperCase())
const isNeutral = computed(() => gearText.value.startsWith('N'))
/** ギアは文字（P/R/N/D）と段数数字に分ける。段数は7セグメントで出す */
const gearLetter = computed(() => gearText.value.charAt(0))
const gearDigit = computed(() => {
  const m = gearText.value.match(/^[A-Z](\d)$/)
  return m ? m[1] : ''
})
/** 速度は3桁の7セグメント（先行桁は消灯セグメントが薄く見える） */
const speedText = computed(() => String(Math.round(disp.speed)).padStart(3, ' '))
/** 液晶の表示色（昼は黒、点灯時は白）と消灯セグメントの色 */
const lcdColor = computed(() => (hud.lightsOn ? '#ffffff' : '#14161a'))
const lcdOffColor = computed(() =>
  hud.lightsOn ? 'rgba(255, 255, 255, 0.16)' : 'rgba(20, 22, 26, 0.14)',
)
const odoText = computed(() => String(Math.floor(hud.odometerKm) % 1000000).padStart(6, '0'))

/** 燃料計: 右端の縦バー（8段）。下から残量分だけ点灯 */
const FUEL_SEGMENTS = 8
const litFuel = computed(() =>
  Math.round(Math.max(0, Math.min(1, disp.fuel)) * FUEL_SEGMENTS),
)
const fuelLow = computed(() => disp.fuel <= 0.15)
</script>

<template>
  <div class="cluster" :class="{ lit: hud.lightsOn }">
    <svg viewBox="0 0 560 238" class="cluster-svg" role="img" aria-label="バイク液晶メーター">
      <!-- 外側の黒い筐体 -->
      <path
        d="M60 26 L150 12 L410 12 L500 26 L538 78 L528 196 Q524 224 492 226 L68 226 Q36 224 32 196 L22 78 Z"
        class="case"
      />
      <text x="280" y="220" class="brand">SHUTOKO</text>
      <text x="86" y="216" class="case-label">SEL</text>
      <text x="474" y="216" class="case-label">ADJ</text>

      <!-- 左の警告灯: Nランプ（緑）・ヘッドライト（青） -->
      <text x="58" y="104" class="lamp-n" :class="{ on: isNeutral }">N</text>
      <g transform="translate(40 124) scale(0.55)" class="lamp-head" :class="{ on: hud.lightsOn }">
        <path d="M26 4 A12 12 0 0 0 26 28 Z" class="lamp-body" />
        <g class="lamp-rays">
          <line x1="30" y1="7" x2="42" y2="4" />
          <line x1="32" y1="16" x2="45" y2="16" />
          <line x1="30" y1="25" x2="42" y2="28" />
        </g>
      </g>
      <!-- 右の警告灯: ABS（橙）・警告三角（橙）。正常時は消灯（薄く表示） -->
      <g class="lamp-abs">
        <circle cx="502" cy="96" r="13" class="lamp-abs-ring" />
        <text x="502" y="97" class="lamp-abs-text">ABS</text>
      </g>
      <g class="lamp-warn">
        <path d="M502 122 L516 146 L488 146 Z" class="lamp-warn-tri" />
        <text x="502" y="142" class="lamp-warn-text">!</text>
      </g>

      <!-- 液晶パネル -->
      <rect x="96" y="30" width="368" height="172" rx="6" class="lcd" />
      <defs>
        <linearGradient id="bike-lcd-lit" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#0a5fe0" />
          <stop offset="1" stop-color="#0a3fb8" />
        </linearGradient>
      </defs>
      <rect v-if="hud.lightsOn" x="96" y="30" width="368" height="172" rx="6" fill="url(#bike-lcd-lit)" />

      <!-- 上部: タコメーター（数字＋目盛り線＋セグメントバー） -->
      <g v-for="t in tachLabels" :key="t.v">
        <text :x="t.x" y="52" :class="['tach-label', { red: t.red }]">{{ t.v }}</text>
        <line :x1="t.x" y1="58" :x2="t.x" y2="76" :class="['tach-tick', { red: t.red }]" />
      </g>
      <rect
        v-for="(s, i) in segments"
        :key="i"
        :x="s.x"
        y="78"
        :width="s.w"
        height="13"
        :class="['seg', { on: i < litSegments, red: s.red }]"
      />
      <text x="268" y="106" class="unit-label">x1000r/min</text>

      <!-- 左: GEAR表示と大きなギア文字 -->
      <path d="M112 116 L196 116 L178 168 L112 168" class="frame-line" />
      <text x="154" y="112" class="gear-caption">GEAR</text>
      <text :x="gearDigit ? 128 : 146" y="146" class="gear-text">{{ gearLetter }}</text>
      <g v-if="gearDigit" transform="translate(152 124)">
        <SevenSeg :text="gearDigit" :color="lcdColor" :off-color="lcdOffColor" :digit-width="24" :glow="hud.lightsOn" />
      </g>

      <!-- 中央右: デジタル速度（3桁でもギア表示・燃料バーに侵入しない大きさ） -->
      <g transform="translate(257.6 122.8)">
        <SevenSeg :text="speedText" :color="lcdColor" :off-color="lcdOffColor" :digit-width="28" :glow="hud.lightsOn" />
      </g>
      <text x="384" y="162" class="unit-label">km/h</text>

      <!-- 右端: 燃料計（F〜1/2〜E、バー表示） -->
      <text x="434" y="112" class="fuel-icon">⛽</text>
      <text x="455" y="112" class="fuel-label">F</text>
      <text x="455" y="140" class="fuel-label small">1/2</text>
      <text x="455" y="170" class="fuel-label" :class="{ low: fuelLow }">E</text>
      <rect
        v-for="i in FUEL_SEGMENTS"
        :key="`fuel${i}`"
        x="424"
        :y="168 - i * 7.5"
        width="22"
        height="5"
        :class="['seg', { on: i <= litFuel, low: fuelLow && i <= litFuel }]"
      />

      <!-- 下部: オドメーターと時計 -->
      <line x1="112" y1="174" x2="448" y2="174" class="frame-line" />
      <g transform="translate(164.25 179.3)">
        <SevenSeg :text="odoText" :color="lcdColor" :off-color="lcdOffColor" :digit-width="13" :glow="hud.lightsOn" />
      </g>
      <text x="262" y="193" class="unit-label">km</text>
      <g transform="translate(355 179.3)">
        <SevenSeg :text="hud.clock" :color="lcdColor" :off-color="lcdOffColor" :digit-width="13" :glow="hud.lightsOn" />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.cluster {
  pointer-events: none;
  background: #000;
  border-radius: 18px;
  padding: 6px 8px 8px;
  box-sizing: border-box;
  width: 100%;
}
.cluster-svg {
  display: block;
  width: 100%;
  height: auto;
}
.case {
  fill: #101013;
  stroke: #2e2e33;
  stroke-width: 1.5;
}
.brand {
  fill: #cfd4da;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 3px;
  text-anchor: middle;
}
.case-label {
  fill: #9aa0a8;
  font-size: 11px;
  text-anchor: middle;
}
/* 警告灯（液晶の外側） */
.lamp-n {
  fill: #1d3a24;
  font-size: 26px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
  transition: fill 0.2s, filter 0.2s;
}
.lamp-n.on {
  fill: #2ee66b;
  filter: drop-shadow(0 0 7px rgba(46, 230, 107, 0.95));
}
.lamp-head {
  color: #1c2a44;
  transition: color 0.2s, filter 0.2s;
}
.lamp-head.on {
  color: #35b6ff;
  filter: drop-shadow(0 0 7px rgba(53, 182, 255, 0.95));
}
.lamp-body {
  fill: currentColor;
}
.lamp-rays line {
  stroke: currentColor;
  stroke-width: 3;
  stroke-linecap: round;
}
/* ABS・警告三角は正常時消灯（薄く見えるだけ） */
.lamp-abs-ring {
  fill: none;
  stroke: #4a3410;
  stroke-width: 2;
}
.lamp-abs-text {
  fill: #4a3410;
  font-size: 10px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
}
.lamp-warn-tri {
  fill: none;
  stroke: #4a3410;
  stroke-width: 2;
  stroke-linejoin: round;
}
.lamp-warn-text {
  fill: #4a3410;
  font-size: 13px;
  font-weight: 700;
  text-anchor: middle;
}
/* 液晶（昼は白〜薄灰色地に黒表示） */
.lcd {
  fill: #e9eae7;
  stroke: #3a3a3e;
  stroke-width: 1.5;
  transition: fill 0.35s;
}
.tach-label {
  fill: #14161a;
  font-size: 15px;
  font-weight: 700;
  font-style: italic;
  text-anchor: middle;
  dominant-baseline: central;
}
.tach-label.red {
  fill: #d8282b;
}
.tach-tick {
  stroke: #14161a;
  stroke-width: 1.6;
}
.tach-tick.red {
  stroke: #d8282b;
}
.seg {
  fill: rgba(20, 22, 26, 0.14);
}
.seg.on {
  fill: #14161a;
}
.seg.red.on {
  fill: #d8282b;
}
.seg.low.on {
  fill: #d8282b;
}
.frame-line {
  fill: none;
  stroke: #14161a;
  stroke-width: 1.6;
}
.gear-caption {
  fill: #14161a;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 2px;
  text-anchor: middle;
}
.gear-text {
  fill: #14161a;
  font-size: 52px;
  font-weight: 800;
  font-style: italic;
  text-anchor: middle;
  dominant-baseline: central;
}
.unit-label {
  fill: #14161a;
  font-size: 12px;
  text-anchor: middle;
}
.fuel-icon {
  font-size: 13px;
  text-anchor: middle;
}
.fuel-label {
  fill: #14161a;
  font-size: 14px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
}
.fuel-label.small {
  font-size: 10px;
}
.fuel-label.low {
  fill: #d8282b;
}

/* ヘッドライト点灯時: 青いバックライト液晶に白い表示 */
.cluster.lit .lcd {
  fill: #0a4fd6;
}
.cluster.lit .tach-label,
.cluster.lit .gear-caption,
.cluster.lit .gear-text,
.cluster.lit .unit-label,
.cluster.lit .fuel-label {
  fill: #fff;
  filter: drop-shadow(0 0 3px rgba(140, 210, 255, 0.8));
}
.cluster.lit .tach-label.red {
  fill: #ff5a6e;
}
.cluster.lit .fuel-label.low {
  fill: #ff5a6e;
}
.cluster.lit .tach-tick,
.cluster.lit .frame-line {
  stroke: #d9efff;
}
.cluster.lit .tach-tick.red {
  stroke: #ff5a6e;
}
.cluster.lit .seg {
  fill: rgba(255, 255, 255, 0.16);
}
.cluster.lit .seg.on {
  fill: #fff;
  filter: drop-shadow(0 0 3px rgba(160, 220, 255, 0.9));
}
.cluster.lit .seg.red.on,
.cluster.lit .seg.low.on {
  fill: #ff5a6e;
}
</style>
