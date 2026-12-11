<script setup lang="ts">
/**
 * 二眼メーター（スピード＋タコメーター）。軽自動車の実物メーターを
 * サンプルに、黒い樹脂パネル・銀色の縁取りリング・赤い針・黒いハブ、
 * 左文字盤下部のオレンジ液晶窓（オドメーター）、中央上の扇形燃料計、
 * 中央のギアポジション縦並び表示（現在位置が緑に光る）を再現する。
 * ギア段数はDの右に1桁の7セグメント表示（オレンジ発光／消灯部は
 * 黒に限りなく近い暗いオレンジ）。ヘッドライト点灯時はメーター照明として
 * 数字・目盛り・縁がオレンジに光り、針は赤く光る。
 * 表示領域に余裕があるときだけ HudPanel が出す。
 * hud の更新は4回/秒なので、針は requestAnimationFrame で補間する。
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

/** 割合（0〜1）→ 針の角度（度。-120°〜120°の240°振れ） */
function angle(frac: number): number {
  return -120 + 240 * Math.max(0, Math.min(1, frac))
}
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
  max: number,
  labelStep: number,
  minorStep: number,
  redFrom = Infinity,
): Tick[] {
  const ticks: Tick[] = []
  for (let v = 0; v <= max + 0.001; v += minorStep) {
    const deg = angle(v / max)
    const major = Math.abs(v / labelStep - Math.round(v / labelStep)) < 0.001
    const mid = Math.abs(v / (labelStep / 2) - Math.round(v / (labelStep / 2))) < 0.001
    const [x1, y1] = polar(cx, cy, major ? 76 : mid ? 81 : 85, deg)
    const [x2, y2] = polar(cx, cy, 90, deg)
    const [lx, ly] = polar(cx, cy, 62, deg)
    ticks.push({ x1, y1, x2, y2, label: major ? String(Math.round(v)) : undefined, lx, ly, red: v >= redFrom })
  }
  return ticks
}

const SPEED_C = { x: 128, y: 118 }
const TACH_C = { x: 432, y: 118 }
const speedTicks = computed(() =>
  makeTicks(SPEED_C.x, SPEED_C.y, hud.speedMax, hud.speedMax > 200 ? 40 : 20, hud.speedMax > 200 ? 10 : 5),
)
const tachMax = computed(() => Math.ceil((hud.redline * 1.15) / 1000) * 1000)
const tachTicks = computed(() =>
  makeTicks(TACH_C.x, TACH_C.y, tachMax.value / 1000, 1, 0.25, hud.redline / 1000),
)
const redArc = computed(() =>
  arcPath(TACH_C.x, TACH_C.y, 90, angle(hud.redline / tachMax.value), angle(1)),
)
const speedAngle = computed(() => angle(disp.speed / hud.speedMax))
const tachAngle = computed(() => angle(disp.rpm / tachMax.value))

/** 燃料計（中央上の扇形。E=-50°〜F=50°） */
const FUEL_C = { x: 280, y: 66 }
const fuelAngle = computed(() => -50 + 100 * Math.max(0, Math.min(1, disp.fuel)))
const fuelArc = arcPath(FUEL_C.x, FUEL_C.y, 34, -50, 50)
const fuelTicks = [-50, -25, 0, 25, 50].map((deg) => {
  const [x1, y1] = polar(FUEL_C.x, FUEL_C.y, 29, deg)
  const [x2, y2] = polar(FUEL_C.x, FUEL_C.y, 36, deg)
  return { x1, y1, x2, y2 }
})
const fuelLow = computed(() => disp.fuel <= 0.15)

/** ギアポジション縦並び（現在の位置が緑に光る） */
const positions = ['P', 'R', 'N', 'D']
const currentPos = computed(() => {
  const g = hud.gear.toUpperCase()
  if (g.startsWith('R')) return 'R'
  if (g.startsWith('N')) return 'N'
  if (g.startsWith('P')) return 'P'
  return 'D'
})

/** ギア段数（Dの右に1桁の7セグメント。D以外は消灯） */
const gearDigit = computed(() => {
  const m = hud.gear.toUpperCase().match(/^D(\d)$/)
  return m ? m[1] : ' '
})
/** オドメーターは6桁（km、整数部のみ。999999を超えたら一周） */
const odoText = computed(() => String(Math.floor(hud.odometerKm) % 1000000).padStart(6, '0'))

</script>

<template>
  <div class="cluster" :class="{ lit: hud.lightsOn }">
    <!-- class名は全体共通CSSの .panel（浮いた設定パネル用）と衝突させない -->
    <svg viewBox="0 0 560 238" class="cluster-svg" role="img" aria-label="二眼メーター">
      <rect x="1" y="1" width="558" height="236" rx="26" class="panel-bg" />

      <!-- スピードメーター -->
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="100" class="face" />
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="100" class="rim" />
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="94" class="rim-inner" />
      <g v-for="(t, i) in speedTicks" :key="`s${i}`">
        <line :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2" :class="t.label ? 'tick major' : 'tick'" />
        <text v-if="t.label" :x="t.lx" :y="t.ly" class="tick-label">{{ t.label }}</text>
      </g>
      <!-- ヘッドライト点灯ランプ（文字盤内、小さく） -->
      <g transform="translate(122 62) scale(0.25)" class="lamp" :class="{ on: hud.lightsOn }">
        <path d="M26 4 A12 12 0 0 0 26 28 Z" class="lamp-body" />
        <g class="lamp-rays">
          <line x1="30" y1="7" x2="42" y2="4" />
          <line x1="32" y1="16" x2="45" y2="16" />
          <line x1="30" y1="25" x2="42" y2="28" />
        </g>
      </g>
      <text :x="SPEED_C.x" y="94" class="unit-label">km/h</text>
      <!-- オドメーター液晶窓（オレンジ地に濃い7セグ） -->
      <rect x="72" y="176" width="112" height="26" rx="3" class="lcd" />
      <g transform="translate(80.5 180.5)">
        <SevenSeg :text="odoText" color="#2a1503" off-color="#e07b1f" :digit-width="13" />
      </g>
      <g :transform="`rotate(${speedAngle} ${SPEED_C.x} ${SPEED_C.y})`">
        <polygon
          :points="`${SPEED_C.x - 2.6},${SPEED_C.y + 14} ${SPEED_C.x + 2.6},${SPEED_C.y + 14} ${SPEED_C.x + 0.9},${SPEED_C.y - 82} ${SPEED_C.x - 0.9},${SPEED_C.y - 82}`"
          class="needle"
        />
      </g>
      <circle :cx="SPEED_C.x" :cy="SPEED_C.y" r="13" class="hub" />

      <!-- 中央上: 燃料計（扇形） -->
      <path :d="fuelArc" class="fuel-arc" />
      <line
        v-for="(t, i) in fuelTicks"
        :key="`f${i}`"
        :x1="t.x1"
        :y1="t.y1"
        :x2="t.x2"
        :y2="t.y2"
        class="tick major"
      />
      <text x="238" y="52" class="fuel-label" :class="{ low: fuelLow }">E</text>
      <text x="322" y="52" class="fuel-label">F</text>
      <text x="280" y="34" class="fuel-icon">⛽</text>
      <g :transform="`rotate(${fuelAngle} ${FUEL_C.x} ${FUEL_C.y})`">
        <polygon points="278.4,72 281.6,72 280.7,36 279.3,36" class="needle small" />
      </g>
      <circle :cx="FUEL_C.x" :cy="FUEL_C.y" r="8" class="hub" />

      <!-- 中央: ギアポジション縦並び -->
      <g v-for="(p, i) in positions" :key="p">
        <rect
          v-if="currentPos === p"
          x="268"
          :y="86 + i * 24"
          width="24"
          height="21"
          rx="4"
          class="pos-box"
        />
        <text x="280" :y="97 + i * 24" class="pos-label" :class="{ current: currentPos === p }">
          {{ p }}
        </text>
      </g>

      <!-- ギア段数（Dの右に1桁の7セグメント） -->
      <g transform="translate(298 159)">
        <SevenSeg :text="gearDigit" :digit-width="11" />
      </g>

      <!-- タコメーター -->
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="100" class="face" />
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="100" class="rim" />
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="94" class="rim-inner" />
      <path :d="redArc" class="red-arc" />
      <g v-for="(t, i) in tachTicks" :key="`t${i}`">
        <line :x1="t.x1" :y1="t.y1" :x2="t.x2" :y2="t.y2" :class="['tick', { major: t.label, red: t.red }]" />
        <text v-if="t.label" :x="t.lx" :y="t.ly" :class="['tick-label', { red: t.red }]">{{ t.label }}</text>
      </g>
      <text :x="TACH_C.x" y="94" class="unit-label">x1000rpm</text>
      <g :transform="`rotate(${tachAngle} ${TACH_C.x} ${TACH_C.y})`">
        <polygon
          :points="`${TACH_C.x - 2.6},${TACH_C.y + 14} ${TACH_C.x + 2.6},${TACH_C.y + 14} ${TACH_C.x + 0.9},${TACH_C.y - 82} ${TACH_C.x - 0.9},${TACH_C.y - 82}`"
          class="needle"
        />
      </g>
      <circle :cx="TACH_C.x" :cy="TACH_C.y" r="13" class="hub" />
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
  /* 画面からはみ出さない範囲で500px。狭い側の余裕が小さいときは縮む */
  width: min(500px, calc(100vw - 64px));
}
.cluster-svg {
  display: block;
  width: 100%;
  height: auto;
}
.panel-bg {
  fill: #000;
  stroke: #2b2b2b;
  stroke-width: 1.5;
}
.face {
  fill: #000;
}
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
  font-size: 17px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
  font-variant-numeric: tabular-nums;
}
.tick-label.red {
  fill: #ff3b30;
}
.red-arc {
  fill: none;
  stroke: #d8282b;
  stroke-width: 5;
}
.unit-label {
  fill: #cfd4da;
  font-size: 13px;
  text-anchor: middle;
}
.needle {
  fill: #e8321e;
}
.hub {
  fill: #111;
  stroke: #3a3a3a;
  stroke-width: 1.5;
}
.lcd {
  fill: #ff8c1a;
}
.fuel-arc {
  fill: none;
  stroke: #fff;
  stroke-width: 2.2;
}
.fuel-label {
  fill: #fff;
  font-size: 15px;
  font-weight: 700;
  text-anchor: middle;
}
.fuel-label.low {
  fill: #ffb35c;
}
.fuel-icon {
  font-size: 13px;
  text-anchor: middle;
}
.pos-label {
  fill: #9aa0a8;
  font-size: 15px;
  font-weight: 700;
  text-anchor: middle;
  dominant-baseline: central;
}
.pos-label.current {
  fill: #062b12;
}
.pos-box {
  fill: #35e065;
  filter: drop-shadow(0 0 5px rgba(53, 224, 101, 0.8));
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

/* ヘッドライト点灯時: 数字・目盛り・縁がオレンジに発光、針は赤く発光 */
.rim,
.rim-inner,
.tick,
.tick-label,
.unit-label,
.needle,
.fuel-arc,
.fuel-label,
.lcd {
  transition:
    stroke 0.35s,
    fill 0.35s,
    filter 0.35s;
}
.cluster.lit .rim {
  stroke: #ff7a1a;
  filter: drop-shadow(0 0 5px rgba(255, 122, 26, 0.85));
}
.cluster.lit .rim-inner {
  stroke: #b3540a;
}
.cluster.lit .tick {
  stroke: #ff7a1a;
  filter: drop-shadow(0 0 2.5px rgba(255, 122, 26, 0.8));
}
.cluster.lit .tick.major {
  stroke: #ffa04d;
}
.cluster.lit .tick.red {
  stroke: #ff3b30;
  filter: drop-shadow(0 0 2.5px rgba(255, 59, 48, 0.85));
}
.cluster.lit .tick-label {
  fill: #ffa04d;
  filter: drop-shadow(0 0 3px rgba(255, 122, 26, 0.85));
}
.cluster.lit .tick-label.red {
  fill: #ff3b30;
  filter: drop-shadow(0 0 3px rgba(255, 59, 48, 0.85));
}
.cluster.lit .unit-label,
.cluster.lit .fuel-label {
  fill: #ffa04d;
}
.cluster.lit .fuel-arc {
  stroke: #ff7a1a;
  filter: drop-shadow(0 0 3px rgba(255, 122, 26, 0.8));
}
.cluster.lit .needle {
  fill: #ff2a1a;
  filter: drop-shadow(0 0 5px rgba(255, 42, 26, 0.95));
}
.cluster.lit .red-arc {
  filter: drop-shadow(0 0 3px rgba(216, 40, 43, 0.8));
}
.cluster.lit .lcd {
  fill: #ffa04d;
  filter: drop-shadow(0 0 6px rgba(255, 140, 26, 0.75));
}

</style>
