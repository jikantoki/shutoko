<script setup lang="ts">
/**
 * 三眼メーター（中央スピード＋左タコ＋右燃料計）。
 * 軽自動車の実物メーターをサンプルに、中央の大きなスピードメーター
 * （内側に明るい弧状の帯）、左の小さなタコメーター、右の燃料計、
 * 中央下部の横長液晶窓（左にギア文字、右にオドメーター）を再現する。
 * ギア段数は実物にないので、メーターの外側・中央下に小さく出す。
 * 針はオレンジ、文字盤は黒地に白い数字・目盛り。
 * ヘッドライト点灯時は照明が青く光り、液晶窓はシアン地になる
 * （サンプルの夜間「after」の青照明）。
 * オドメーター・燃料・ギアは既存モデル（hud）を共有する。
 * hud の更新は4回/秒なので、針は requestAnimationFrame で補間する。
 */
import { computed, onMounted, onUnmounted, reactive } from 'vue'
import { hud } from '../game/state.ts'
import SevenSeg from './SevenSeg.vue'
import SixteenSeg from './SixteenSeg.vue'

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

/** 中央スピード: -132°〜132°の264°振れ（0が左下、上限が右下） */
const SPEED_C = { x: 280, y: 126 }
const speedAngleOf = (frac: number) => -132 + 264 * clamp01(frac)
const speedAngle = computed(() => speedAngleOf(disp.speed / hud.speedMax))

interface Tick {
  x1: number
  y1: number
  x2: number
  y2: number
  label?: string
  lx: number
  ly: number
  red?: boolean
}
function makeTicks(
  cx: number,
  cy: number,
  rOut: number,
  rLabel: number,
  max: number,
  labelStep: number,
  minorStep: number,
  angleOf: (frac: number) => number,
  redFrom = Infinity,
): Tick[] {
  const ticks: Tick[] = []
  for (let v = 0; v <= max + 0.001; v += minorStep) {
    const deg = angleOf(v / max)
    const major = Math.abs(v / labelStep - Math.round(v / labelStep)) < 0.001
    const mid = Math.abs(v / (labelStep / 2) - Math.round(v / (labelStep / 2))) < 0.001
    const len = major ? 13 : mid ? 9 : 6
    const [x1, y1] = polar(cx, cy, rOut - len, deg)
    const [x2, y2] = polar(cx, cy, rOut, deg)
    const [lx, ly] = polar(cx, cy, rLabel, deg)
    ticks.push({ x1, y1, x2, y2, label: major ? String(Math.round(v)) : undefined, lx, ly, red: v >= redFrom })
  }
  return ticks
}

const speedTicks = computed(() =>
  makeTicks(
    SPEED_C.x, SPEED_C.y, 98, 76, hud.speedMax,
    hud.speedMax > 200 ? 40 : 20, hud.speedMax > 200 ? 10 : 5, speedAngleOf,
  ),
)
/** 内側の明るい弧状の帯（数字の内側を回る） */
const speedBand = arcPath(SPEED_C.x, SPEED_C.y, 58, -132, 132)

/** 左タコ: -105°〜75°の180°振れ（0が左、レッドゾーンは右上） */
const TACH_C = { x: 102, y: 146 }
const tachAngleOf = (frac: number) => -105 + 180 * clamp01(frac)
const tachMax = computed(() => Math.ceil((hud.redline * 1.15) / 1000) * 1000)
const tachTicks = computed(() =>
  makeTicks(TACH_C.x, TACH_C.y, 64, 46, tachMax.value / 1000, 1, 0.5, tachAngleOf, hud.redline / 1000),
)
const tachBand = arcPath(TACH_C.x, TACH_C.y, 34, -105, 75)
const tachRedArc = computed(() =>
  arcPath(TACH_C.x, TACH_C.y, 64, tachAngleOf(hud.redline / tachMax.value), tachAngleOf(1)),
)
const tachAngle = computed(() => tachAngleOf(disp.rpm / tachMax.value))

/** 右燃料計: F=-12°（上）〜E=96°（右下）。減ると針が時計回りに下がる */
const FUEL_C = { x: 458, y: 146 }
const fuelAngleOf = (frac: number) => -12 + 108 * (1 - clamp01(frac))
const fuelAngle = computed(() => fuelAngleOf(disp.fuel))
const fuelBand = arcPath(FUEL_C.x, FUEL_C.y, 34, -12, 96)
const fuelTicks = [1, 0.75, 0.5, 0.25, 0].map((f) => {
  const deg = fuelAngleOf(f)
  const [x1, y1] = polar(FUEL_C.x, FUEL_C.y, 54, deg)
  const [x2, y2] = polar(FUEL_C.x, FUEL_C.y, 64, deg)
  return { x1, y1, x2, y2 }
})
const fuelLow = computed(() => disp.fuel <= 0.15)

/**
 * 液晶窓: 左にギア文字、右にオドメーター（サンプルどおり）。
 * ギア段数は実物にないゲーム用表示なので、液晶窓には入れず
 * メーターの外側・中央下に小さく出す（Dのときだけ）。
 */
const gearText = computed(() => hud.gear.toUpperCase().charAt(0))
const gearDigit = computed(() => {
  const g = hud.gear.toUpperCase()
  return g.startsWith('D') ? g.slice(1) : ''
})
const odoText = computed(() => String(Math.floor(hud.odometerKm) % 1000000).padStart(6, ' '))
</script>

<template>
  <div class="cluster" :class="{ lit: hud.lightsOn }">
    <svg viewBox="0 0 560 238" class="cluster-svg" role="img" aria-label="三眼メーター">
      <rect x="1" y="1" width="558" height="236" rx="26" class="panel-bg" />

      <!-- 左: タコメーター（中央の後ろに少し隠れる） -->
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="72" class="face" />
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="72" class="rim" />
      <path :d="tachBand" class="band" />
      <path :d="tachRedArc" class="red-arc" />
      <g v-for="(t, i) in tachTicks" :key="`t${i}`">
        <line :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2" :class="['tick', { major: t.label, red: t.red }]" />
        <text v-if="t.label" :x="t.lx" :y="t.ly" :class="['tick-label small', { red: t.red }]">{{ t.label }}</text>
      </g>
      <text :x="TACH_C.x + 32" :y="TACH_C.y + 4" class="unit-label small">x1000rpm</text>
      <!-- ヘッドライト点灯ランプ（タコ文字盤の下部） -->
      <g :transform="`translate(${TACH_C.x - 9} ${TACH_C.y + 34}) scale(0.4)`" class="lamp" :class="{ on: hud.lightsOn }">
        <path d="M26 4 A12 12 0 0 0 26 28 Z" class="lamp-body" />
        <g class="lamp-rays">
          <line x1="30" y1="7" x2="42" y2="4" />
          <line x1="32" y1="16" x2="45" y2="16" />
          <line x1="30" y1="25" x2="42" y2="28" />
        </g>
      </g>
      <g :transform="`rotate(${tachAngle} ${TACH_C.x} ${TACH_C.y})`">
        <polygon
          :points="`${TACH_C.x - 2.2},${TACH_C.y + 10} ${TACH_C.x + 2.2},${TACH_C.y + 10} ${TACH_C.x + 0.8},${TACH_C.y - 56} ${TACH_C.x - 0.8},${TACH_C.y - 56}`"
          class="needle"
        />
      </g>
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="11" class="hub" />

      <!-- 右: 燃料計 -->
      <circle :cx="FUEL_C.x" :cy="FUEL_C.y" r="72" class="face" />
      <circle :cx="FUEL_C.x" :cy="FUEL_C.y" r="72" class="rim" />
      <path :d="fuelBand" class="band" />
      <line v-for="(t, i) in fuelTicks" :key="`f${i}`" :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2" class="tick major" />
      <text :x="FUEL_C.x + 26" :y="FUEL_C.y - 40" class="fuel-icon">⛽</text>
      <text :x="FUEL_C.x + 44" :y="FUEL_C.y - 22" class="fuel-label">F</text>
      <text :x="FUEL_C.x + 52" :y="FUEL_C.y + 30" class="fuel-label" :class="{ low: fuelLow }">E</text>
      <g :transform="`rotate(${fuelAngle} ${FUEL_C.x} ${FUEL_C.y})`">
        <polygon
          :points="`${FUEL_C.x - 2.2},${FUEL_C.y + 10} ${FUEL_C.x + 2.2},${FUEL_C.y + 10} ${FUEL_C.x + 0.8},${FUEL_C.y - 56} ${FUEL_C.x - 0.8},${FUEL_C.y - 56}`"
          class="needle"
        />
      </g>
      <circle :cx="FUEL_C.x" :cy="FUEL_C.y" r="11" class="hub" />

      <!-- 中央: スピードメーター -->
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="106" class="face" />
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="106" class="rim" />
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="100" class="rim-inner" />
      <path :d="speedBand" class="band wide" />
      <g v-for="(t, i) in speedTicks" :key="`s${i}`">
        <line :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2" :class="t.label ? 'tick major' : 'tick'" />
        <text v-if="t.label" :x="t.lx" :y="t.ly" class="tick-label">{{ t.label }}</text>
      </g>
      <text :x="SPEED_C.x" :y="SPEED_C.y - 52" class="unit-label">km/h</text>
      <g :transform="`rotate(${speedAngle} ${SPEED_C.x} ${SPEED_C.y})`">
        <polygon
          :points="`${SPEED_C.x - 2.8},${SPEED_C.y + 16} ${SPEED_C.x + 2.8},${SPEED_C.y + 16} ${SPEED_C.x + 1},${SPEED_C.y - 90} ${SPEED_C.x - 1},${SPEED_C.y - 90}`"
          class="needle"
        />
      </g>
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="24" class="hub big" />

      <!-- 中央下部: 横長液晶窓（左ギア／右オドメーター） -->
      <rect x="192" y="192" width="176" height="36" rx="3" class="lcd" />
      <!-- ギア文字は16セグメント（色はオドメーターと同じ） -->
      <g transform="translate(218 197)">
        <SixteenSeg
          :char="gearText"
          :color="hud.lightsOn ? '#06303d' : '#ffffff'"
          :off-color="hud.lightsOn ? 'rgba(6, 48, 61, 0.18)' : 'rgba(255, 255, 255, 0.16)'"
          :height="26"
          :glow="!hud.lightsOn"
        />
      </g>
      <line x1="262" y1="197" x2="262" y2="223" class="lcd-divider" />
      <!-- オドメーターは7セグメント（昼は白、点灯時はシアン地に濃い色） -->
      <g transform="translate(281.75 203)">
        <SevenSeg
          :text="odoText"
          :color="hud.lightsOn ? '#06303d' : '#ffffff'"
          :off-color="hud.lightsOn ? 'rgba(6, 48, 61, 0.18)' : 'rgba(255, 255, 255, 0.16)'"
          :digit-width="11"
          :glow="!hud.lightsOn"
        />
      </g>
      <text x="356" y="200" class="lcd-km">km</text>
    </svg>
    <!-- ギア段数（実物にない表示なのでメーターの外側・中央下に小さく） -->
    <div class="gear-digit" :class="{ show: gearDigit }">
      <SevenSeg :text="gearDigit || ' '" color="#ffb35c" off-color="rgba(255, 179, 92, 0.18)" :digit-width="13" />
    </div>
  </div>
</template>

<style scoped>
.cluster {
  pointer-events: none;
  box-sizing: border-box;
  width: 100%;
}
/* ギア段数: メーターの外側・中央下の小さな表示（Dのときだけ見える） */
.gear-digit {
  width: fit-content;
  margin: 4px auto 0;
  padding: 3px 10px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.72);
  visibility: hidden;
}
.gear-digit.show {
  visibility: visible;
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
.rim {
  fill: none;
  stroke: #d7dce2;
  stroke-width: 3;
}
.rim-inner {
  fill: none;
  stroke: #7d838c;
  stroke-width: 1;
}
/* 内側の明るい弧状の帯 */
.band {
  fill: none;
  stroke: #c9ced6;
  stroke-width: 13;
  opacity: 0.85;
}
.band.wide {
  stroke-width: 17;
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
  font-size: 13.3px;
  font-weight: 700;
  font-style: italic;
  text-anchor: middle;
  dominant-baseline: central;
  font-variant-numeric: tabular-nums;
}
.tick-label.small {
  font-size: 9.1px;
}
.tick-label.red {
  fill: #ff3b30;
}
.red-arc {
  fill: none;
  stroke: #d8282b;
  stroke-width: 4;
}
.unit-label {
  fill: #cfd4da;
  font-size: 13px;
  text-anchor: middle;
}
.unit-label.small {
  font-size: 9px;
}
.needle {
  fill: #ff6a00;
}
.hub {
  fill: #111;
  stroke: #3a3a3a;
  stroke-width: 1.5;
}
.hub.big {
  fill: #0d0d0f;
  stroke: #26262a;
}
.fuel-label {
  fill: #fff;
  font-size: 15px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
}
.fuel-label.low {
  fill: #ffb35c;
}
.fuel-icon {
  font-size: 13px;
  text-anchor: middle;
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
/* 液晶窓（昼は暗い紫灰色地に白文字） */
.lcd {
  fill: #2a2438;
  stroke: #17131f;
  stroke-width: 1;
}
.lcd-divider {
  stroke: #8f8aa3;
  stroke-width: 1.2;
}
.lcd-km {
  fill: #cfc9dd;
  font-size: 10px;
  text-anchor: end;
}

/* ヘッドライト点灯時: 青照明（数字・目盛り・帯・縁が青く発光、液晶はシアン地） */
.rim,
.rim-inner,
.band,
.tick,
.tick-label,
.unit-label,
.needle,
.fuel-label,
.lcd,
.lcd-km,
.lcd-divider {
  transition:
    stroke 0.35s,
    fill 0.35s,
    filter 0.35s;
}
.cluster.lit .rim {
  stroke: #35b6ff;
  filter: drop-shadow(0 0 6px rgba(53, 182, 255, 0.9));
}
.cluster.lit .rim-inner {
  stroke: #1a6fb8;
}
.cluster.lit .band {
  stroke: #1e9bf0;
  filter: drop-shadow(0 0 7px rgba(30, 155, 240, 0.95));
}
.cluster.lit .tick {
  stroke: #35b6ff;
  filter: drop-shadow(0 0 2.5px rgba(53, 182, 255, 0.85));
}
.cluster.lit .tick.major {
  stroke: #8fd8ff;
}
.cluster.lit .tick.red {
  stroke: #ff3b30;
  filter: drop-shadow(0 0 2.5px rgba(255, 59, 48, 0.85));
}
.cluster.lit .tick-label {
  fill: #a8e2ff;
  filter: drop-shadow(0 0 3.5px rgba(53, 182, 255, 0.9));
}
.cluster.lit .tick-label.red {
  fill: #ff3b30;
  filter: drop-shadow(0 0 3px rgba(255, 59, 48, 0.85));
}
.cluster.lit .unit-label,
.cluster.lit .fuel-label {
  fill: #8fd8ff;
}
.cluster.lit .needle {
  fill: #ff2a1a;
  filter: drop-shadow(0 0 5px rgba(255, 42, 26, 0.95));
}
.cluster.lit .red-arc {
  filter: drop-shadow(0 0 3px rgba(216, 40, 43, 0.8));
}
.cluster.lit .lcd {
  fill: #19d3e6;
  filter: drop-shadow(0 0 9px rgba(25, 211, 230, 0.8));
}
.cluster.lit .lcd-km {
  fill: #0a4a5c;
}
.cluster.lit .lcd-divider {
  stroke: #0a6d85;
}
</style>
