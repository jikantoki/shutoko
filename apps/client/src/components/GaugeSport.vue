<script lang="ts">
/** 水温（このデザイン専用の架空モデル。デザインを切り替えても保持する） */
let waterTemp = 0.15
/** トリップの起点（このデザインを最初に表示したときのオドメーター） */
let tripStartKm: number | null = null
</script>

<script setup lang="ts">
/**
 * 軽スポーツ系の三眼アナログメーター。左にスピードメーター
 * （文字盤内にドラム式オドメーター上段とトリップ下段の小窓）、
 * 中央に大きなタコメーター（0〜12、x1000rpm、レッドラインから
 * 12まで太いレッドゾーン帯）、右に燃料計と水温計の複合計。
 * 針はオレンジ、文字盤は黒地に白い数字・目盛りで、各文字盤は
 * 銀色の円形リングで囲む。
 * ヘッドライト点灯時は数字・目盛りが白く発光し、レッドゾーン帯は
 * ピンクに光る。ドラム窓も点灯時は白く光る。
 * トリップはこのデザインを最初に表示してからの走行距離（km、小数1桁）。
 * 水温計は架空モデル（走ると適温まで上がり、高回転が続くと少し上がる。
 * このデザイン専用で、他のデザインには出さない）。
 * タコ上限はサンプルどおり12固定、レッドゾーンの開始位置は
 * 車種のレッドラインに合わせる。スピード上限は車種連動。
 * オドメーター・燃料は既存モデル（hud）を共有する。
 */
import { computed, onMounted, onUnmounted, reactive } from 'vue'
import { hud } from '../game/state.ts'
import SevenSeg from './SevenSeg.vue'

const disp = reactive({ speed: 0, rpm: 0, fuel: 0.82, temp: waterTemp })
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
  // 水温: 走ると適温（針がほぼ水平）へ、高回転が続くと少し高めへ寄る
  const target = hud.rpm > hud.redline * 0.85 ? 0.68 : hud.rpm > 1500 ? 0.45 : 0.25
  waterTemp += (target - waterTemp) * (1 - Math.exp(-dt / 45))
  disp.temp = waterTemp
  raf = requestAnimationFrame(tick)
}
onMounted(() => {
  disp.speed = hud.speedKmh
  disp.rpm = hud.rpm
  disp.fuel = hud.fuel
  if (tripStartKm === null) tripStartKm = hud.odometerKm
  raf = requestAnimationFrame(tick)
})
onUnmounted(() => cancelAnimationFrame(raf))

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]
}
function arcPath(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): string {
  const [x1, y1] = polar(cx, cy, r, fromDeg)
  const [x2, y2] = polar(cx, cy, r, toDeg)
  const large = toDeg - fromDeg > 180 ? 1 : 0
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`
}
const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
/** -125°〜125°の250°振れ */
const angleOf = (frac: number) => -125 + 250 * clamp01(frac)

interface Tick {
  x1: number
  y1: number
  x2: number
  y2: number
  label?: string
  lx: number
  ly: number
}
function makeTicks(
  cx: number, cy: number, rOut: number, rLabel: number,
  max: number, labelStep: number, minorStep: number,
): Tick[] {
  const ticks: Tick[] = []
  for (let v = 0; v <= max + 0.001; v += minorStep) {
    const deg = angleOf(v / max)
    const major = Math.abs(v / labelStep - Math.round(v / labelStep)) < 0.001
    const mid = Math.abs(v / (labelStep / 2) - Math.round(v / (labelStep / 2))) < 0.001
    const len = major ? 12 : mid ? 8 : 5
    const [x1, y1] = polar(cx, cy, rOut - len, deg)
    const [x2, y2] = polar(cx, cy, rOut, deg)
    const [lx, ly] = polar(cx, cy, rLabel, deg)
    ticks.push({ x1, y1, x2, y2, label: major ? String(Math.round(v)) : undefined, lx, ly })
  }
  return ticks
}

/** 左: スピードメーター */
const SPEED_C = { x: 110, y: 124 }
const speedTicks = computed(() =>
  makeTicks(SPEED_C.x, SPEED_C.y, 88, 68, hud.speedMax, hud.speedMax > 200 ? 40 : 20, hud.speedMax > 200 ? 10 : 5),
)
const speedAngle = computed(() => angleOf(disp.speed / hud.speedMax))
/** ドラム式オドメーター（6桁） */
const odoDigits = computed(() =>
  String(Math.floor(hud.odometerKm) % 1000000).padStart(6, '0').split(''),
)
/** トリップ（このデザイン表示開始からの距離。3桁＋小数1桁） */
const tripDigits = computed(() => {
  const trip = Math.max(0, hud.odometerKm - (tripStartKm ?? hud.odometerKm))
  const whole = String(Math.floor(trip) % 1000).padStart(3, '0')
  const tenth = String(Math.floor(trip * 10) % 10)
  return [...whole.split(''), tenth]
})

/** 中央: タコメーター（0〜12固定、レッドゾーン開始は車種のレッドライン） */
const TACH_C = { x: 308, y: 118 }
const TACH_MAX = 12000
const tachTicks = makeTicks(TACH_C.x, TACH_C.y, 96, 74, 12, 1, 0.5)
const redFrom = computed(() => Math.max(4, Math.min(11.5, hud.redline / 1000)))
const redBand = computed(() => arcPath(TACH_C.x, TACH_C.y, 88, angleOf(redFrom.value / 12), angleOf(1)))
const tachAngle = computed(() => angleOf(disp.rpm / TACH_MAX))

/** 右: 燃料計（左）と水温計（右）の複合計 */
const FUEL_C = { x: 440, y: 132 }
const TEMP_C = { x: 510, y: 132 }
/** 燃料: F=-35°（上）〜E=-115°（左下） */
const fuelAngle = computed(() => -115 + 80 * clamp01(disp.fuel))
const fuelTicks = [1, 0.75, 0.5, 0.25, 0].map((f) => {
  const deg = -115 + 80 * f
  const [x1, y1] = polar(FUEL_C.x, FUEL_C.y, 30, deg)
  const [x2, y2] = polar(FUEL_C.x, FUEL_C.y, 38, deg)
  return { x1, y1, x2, y2, low: f === 0 }
})
const fuelLow = computed(() => disp.fuel <= 0.15)
/** 水温: C=115°（右下）〜H=35°（上） */
const tempAngle = computed(() => 115 - 80 * clamp01(disp.temp))
const tempTicks = [0, 0.25, 0.5, 0.75, 0.9, 1].map((f) => {
  const deg = 115 - 80 * f
  const [x1, y1] = polar(TEMP_C.x, TEMP_C.y, 30, deg)
  const [x2, y2] = polar(TEMP_C.x, TEMP_C.y, 38, deg)
  return { x1, y1, x2, y2, hot: f >= 0.9 }
})
</script>

<template>
  <div class="cluster" :class="{ lit: hud.lightsOn }">
    <svg viewBox="0 0 560 238" class="cluster-svg" role="img" aria-label="軽スポーツ三眼メーター">
      <rect x="1" y="1" width="558" height="236" rx="26" class="panel-bg" />

      <!-- 左: スピードメーター -->
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="96" class="face" />
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="96" class="rim" />
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="90" class="rim-inner" />
      <g v-for="(t, i) in speedTicks" :key="`s${i}`">
        <line :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2" :class="t.label ? 'tick major' : 'tick'" />
        <text v-if="t.label" :x="t.lx" :y="t.ly" class="tick-label">{{ t.label }}</text>
      </g>
      <!-- ドラム式オドメーター（上段）とトリップ（下段） -->
      <g class="drum">
        <rect :x="SPEED_C.x - 42" :y="SPEED_C.y - 40" width="84" height="19" rx="2" class="drum-bg" />
        <g
          v-for="(dgt, i) in odoDigits"
          :key="`o${i}`"
          :transform="`translate(${SPEED_C.x - 40 + i * 14} ${SPEED_C.y - 39.5})`"
        >
          <SevenSeg
            :text="dgt"
            :color="hud.lightsOn ? '#14161a' : '#f2f2f2'"
            :off-color="hud.lightsOn ? 'rgba(20, 22, 26, 0.16)' : 'rgba(255, 255, 255, 0.16)'"
            :digit-width="10"
            :glow="!hud.lightsOn"
          />
        </g>
        <rect :x="SPEED_C.x - 30" :y="SPEED_C.y + 24" width="60" height="18" rx="2" class="drum-bg" />
        <rect :x="SPEED_C.x + 16" :y="SPEED_C.y + 24" width="14" height="18" class="drum-tenth" />
        <g
          v-for="(dgt, i) in tripDigits"
          :key="`tr${i}`"
          :transform="`translate(${SPEED_C.x - 27.5 + i * 14} ${SPEED_C.y + 24.9})`"
        >
          <SevenSeg
            :text="dgt"
            :color="i === 3 || hud.lightsOn ? '#14161a' : '#f2f2f2'"
            :off-color="i === 3 || hud.lightsOn ? 'rgba(20, 22, 26, 0.16)' : 'rgba(255, 255, 255, 0.16)'"
            :digit-width="9"
            :glow="!hud.lightsOn && i !== 3"
          />
        </g>
      </g>
      <text :x="SPEED_C.x" :y="SPEED_C.y + 62" class="unit-label">Km/h</text>
      <g :transform="`rotate(${speedAngle} ${SPEED_C.x} ${SPEED_C.y})`">
        <polygon
          :points="`${SPEED_C.x - 2.4},${SPEED_C.y + 12} ${SPEED_C.x + 2.4},${SPEED_C.y + 12} ${SPEED_C.x + 0.8},${SPEED_C.y - 78} ${SPEED_C.x - 0.8},${SPEED_C.y - 78}`"
          class="needle"
        />
      </g>
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="13" class="hub" />

      <!-- 中央: タコメーター -->
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="104" class="face" />
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="104" class="rim" />
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="98" class="rim-inner" />
      <path :d="redBand" class="red-band" />
      <g v-for="(t, i) in tachTicks" :key="`t${i}`">
        <line :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2" :class="t.label ? 'tick major' : 'tick'" />
        <text v-if="t.label" :x="t.lx" :y="t.ly" class="tick-label big">{{ t.label }}</text>
      </g>
      <text :x="TACH_C.x + 34" :y="TACH_C.y + 66" class="unit-label">x1000rpm</text>
      <!-- ヘッドライト点灯ランプ（タコ文字盤の左下、小さく） -->
      <g :transform="`translate(${TACH_C.x - 66} ${TACH_C.y + 48}) scale(0.36)`" class="lamp" :class="{ on: hud.lightsOn }">
        <path d="M26 4 A12 12 0 0 0 26 28 Z" class="lamp-body" />
        <g class="lamp-rays">
          <line x1="30" y1="7" x2="42" y2="4" />
          <line x1="32" y1="16" x2="45" y2="16" />
          <line x1="30" y1="25" x2="42" y2="28" />
        </g>
      </g>
      <g :transform="`rotate(${tachAngle} ${TACH_C.x} ${TACH_C.y})`">
        <polygon
          :points="`${TACH_C.x - 2.6},${TACH_C.y + 14} ${TACH_C.x + 2.6},${TACH_C.y + 14} ${TACH_C.x + 0.9},${TACH_C.y - 84} ${TACH_C.x - 0.9},${TACH_C.y - 84}`"
          class="needle"
        />
      </g>
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="15" class="hub" />

      <!-- 右: 燃料計と水温計の複合計 -->
      <circle cx="475" cy="124" r="82" class="face" />
      <circle cx="475" cy="124" r="82" class="rim" />
      <circle cx="475" cy="124" r="76" class="rim-inner" />
      <line
        v-for="(t, i) in fuelTicks"
        :key="`f${i}`"
        :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2"
        :class="['tick', 'major', { red: t.low }]"
      />
      <text :x="FUEL_C.x - 12" :y="FUEL_C.y - 42" class="sub-label">F</text>
      <text :x="FUEL_C.x - 34" :y="FUEL_C.y + 34" class="sub-label" :class="{ low: fuelLow }">E</text>
      <text :x="FUEL_C.x + 16" :y="FUEL_C.y + 38" class="sub-icon">⛽</text>
      <g :transform="`rotate(${fuelAngle} ${FUEL_C.x} ${FUEL_C.y})`">
        <polygon
          :points="`${FUEL_C.x - 2},${FUEL_C.y + 8} ${FUEL_C.x + 2},${FUEL_C.y + 8} ${FUEL_C.x + 0.7},${FUEL_C.y - 34} ${FUEL_C.x - 0.7},${FUEL_C.y - 34}`"
          class="needle"
        />
      </g>
      <circle :cx="FUEL_C.x" :cy="FUEL_C.y" r="10" class="hub" />

      <line
        v-for="(t, i) in tempTicks"
        :key="`w${i}`"
        :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2"
        :class="['tick', 'major', { red: t.hot }]"
      />
      <text :x="TEMP_C.x + 10" :y="TEMP_C.y - 42" class="sub-label">H</text>
      <text :x="TEMP_C.x + 32" :y="TEMP_C.y + 34" class="sub-label">C</text>
      <!-- 水温アイコン（温度計と波） -->
      <g :transform="`translate(${TEMP_C.x - 24} ${TEMP_C.y + 26})`" class="temp-icon">
        <rect x="-1.6" y="-9" width="3.2" height="11" rx="1.6" />
        <circle cx="0" cy="4" r="3.6" />
        <path d="M-8 11 q2.7 -2.4 5.3 0 q2.7 2.4 5.4 0 q2.6 -2.4 5.3 0" class="temp-wave" />
      </g>
      <g :transform="`rotate(${tempAngle} ${TEMP_C.x} ${TEMP_C.y})`">
        <polygon
          :points="`${TEMP_C.x - 2},${TEMP_C.y + 8} ${TEMP_C.x + 2},${TEMP_C.y + 8} ${TEMP_C.x + 0.7},${TEMP_C.y - 34} ${TEMP_C.x - 0.7},${TEMP_C.y - 34}`"
          class="needle"
        />
      </g>
      <circle :cx="TEMP_C.x" :cy="TEMP_C.y" r="10" class="hub" />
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
.panel-bg {
  fill: #050505;
  stroke: #2b2b2b;
  stroke-width: 1.5;
}
.face {
  fill: #0a0a0c;
}
/* 文字盤を囲む円形の縁取り（銀色リング＋内側の細いリング） */
.rim {
  fill: none;
  stroke: #c8ccd2;
  stroke-width: 3;
}
.rim-inner {
  fill: none;
  stroke: #6d7278;
  stroke-width: 1;
}
.tick {
  stroke: #cfd4da;
  stroke-width: 1.3;
}
.tick.major {
  stroke: #fff;
  stroke-width: 2.4;
}
.tick.red {
  stroke: #ff3b30;
}
.tick-label {
  fill: #fff;
  font-size: 16px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
  font-variant-numeric: tabular-nums;
}
.tick-label.big {
  font-size: 19px;
}
.unit-label {
  fill: #cfd4da;
  font-size: 13px;
  text-anchor: middle;
}
.needle {
  fill: #ff6a00;
}
.hub {
  fill: #111;
  stroke: #3a3a3a;
  stroke-width: 1.5;
}
/* 太いレッドゾーン帯（昼は赤、点灯時はピンクに光る） */
.red-band {
  fill: none;
  stroke: #e01e37;
  stroke-width: 15;
}
/* ドラム式の小窓（昼は暗い地に白数字、小数桁は白地に黒数字） */
.drum-bg {
  fill: #16181c;
  stroke: #33373e;
  stroke-width: 1;
}
.drum-tenth {
  fill: #e8e8e8;
}
.sub-label {
  fill: #fff;
  font-size: 15px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
}
.sub-label.low {
  fill: #ffb35c;
}
.sub-icon {
  font-size: 14px;
  text-anchor: middle;
}
.temp-icon {
  fill: #cfd4da;
}
.temp-wave {
  fill: none;
  stroke: #cfd4da;
  stroke-width: 1.6;
}
.lamp {
  color: #4a556e;
  transition: color 0.25s;
}
.lamp-body {
  fill: currentColor;
}
.lamp-rays line {
  stroke: currentColor;
  stroke-width: 3;
  stroke-linecap: round;
}
.lamp.on {
  color: #51e07a;
  filter: drop-shadow(0 0 6px rgba(81, 224, 122, 0.95)) drop-shadow(0 0 14px rgba(81, 224, 122, 0.55));
}

/* ヘッドライト点灯時: 白い照明（数字・目盛りが白く発光、レッドゾーンはピンク） */
.rim,
.rim-inner,
.tick,
.tick-label,
.unit-label,
.sub-label,
.needle,
.red-band,
.drum-bg {
  transition:
    stroke 0.35s,
    fill 0.35s,
    filter 0.35s;
}
.cluster.lit .rim {
  stroke: #ffffff;
  filter: drop-shadow(0 0 6px rgba(220, 235, 255, 0.9));
}
.cluster.lit .rim-inner {
  stroke: #9db8d6;
}
.cluster.lit .tick {
  stroke: #eaf2ff;
  filter: drop-shadow(0 0 2.5px rgba(220, 235, 255, 0.9));
}
.cluster.lit .tick.major {
  stroke: #ffffff;
}
.cluster.lit .tick.red {
  stroke: #ff5a8a;
  filter: drop-shadow(0 0 3px rgba(255, 90, 138, 0.9));
}
.cluster.lit .tick-label,
.cluster.lit .sub-label {
  fill: #ffffff;
  filter: drop-shadow(0 0 3.5px rgba(220, 235, 255, 0.95));
}
.cluster.lit .unit-label {
  fill: #dbe7f5;
}
.cluster.lit .needle {
  fill: #ff7a1a;
  filter: drop-shadow(0 0 5px rgba(255, 122, 26, 0.95));
}
.cluster.lit .red-band {
  stroke: #ff5a8a;
  filter: drop-shadow(0 0 7px rgba(255, 90, 138, 0.95));
}
.cluster.lit .drum-bg {
  fill: #e8edf2;
  filter: drop-shadow(0 0 5px rgba(230, 240, 255, 0.8));
}
</style>
