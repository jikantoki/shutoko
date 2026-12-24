<script setup lang="ts">
/**
 * リアルタイム入力モニター（操作設定画面内）。
 * 接続中の機器・軸/ボタン数・生の軸値・キャリブレーション後の値・
 * ステアリング回転・ペダルバー・押下中ボタン・応答曲線を表示する。
 * 設定画面が開いている間だけ親（InputSettings）がポーリングして渡す。
 */
import { computed, ref } from 'vue'
import { hud } from '../game/state.ts'
import { InputManager, type PadSnapshot } from '../game/input/manager.ts'
import { shapeBipolar } from '../game/input/normalize.ts'
import type { InputProfile } from '../game/input/profile.ts'

const props = defineProps<{ snapshots: PadSnapshot[]; profile: InputProfile }>()
const selectedKey = ref('')
const manager = new InputManager()
const empty = new Set<never>()

const selected = computed(() =>
  props.snapshots.find((s) => s.deviceKey === selectedKey.value) ?? props.snapshots[0] ?? null,
)

// キャリブレーション後のアクション値（モニター専用の評価。ゲーム側とは別）
const values = computed(() => {
  const pads = props.snapshots.map((s) => ({
    id: s.info.id,
    mapping: s.info.mapping,
    connected: true,
    axes: s.axes,
    buttons: s.buttons.map((value) => ({ value, pressed: value > 0.5 })),
  }))
  return manager.update(props.profile, empty, empty, empty, pads, 1 / 30, performance.now()).values
})

const steerDeg = computed(() =>
  Math.round(values.value.steer * (props.profile.tuning.steering.gameRotationDeg / 2)),
)
const pressedButtons = computed(() =>
  selected.value ? selected.value.buttons.map((v, i) => (v > 0.5 ? i : -1)).filter((i) => i >= 0) : [],
)
const curvePoints = computed(() => {
  const t = props.profile.tuning.steering
  const pts: string[] = []
  for (let i = 0; i <= 20; i++) {
    const x = i / 20
    const y = shapeBipolar(x, { inner: t.innerDeadzone, outer: t.outerDeadzone, curve: t.curve, linearity: t.linearity })
    pts.push(`${(x * 100).toFixed(1)},${(100 - y * 100).toFixed(1)}`)
  }
  return pts.join(' ')
})
const pct = (v: number) => `${Math.round(v * 100)}%`
</script>

<template>
  <div class="monitor">
    <div v-if="snapshots.length === 0" class="note">
      ゲームパッド・ハンコンが認識されていません。接続してからボタンを1つ押すとブラウザが認識します
      （セキュリティのため、押すまでは見えない仕様です）。
    </div>
    <template v-else>
      <div class="devices">
        <button
          v-for="s in snapshots"
          :key="s.deviceKey"
          class="device"
          :class="{ active: selected?.deviceKey === s.deviceKey }"
          @click="selectedKey = s.deviceKey"
        >
          <span class="device-name">{{ s.info.label }}</span>
          <span class="device-meta">
            軸{{ s.info.axes }}・ボタン{{ s.info.buttons }}・{{ s.info.standard ? '標準マッピング' : '非標準' }}
            {{ s.info.vibration ? '・振動あり' : '' }}
          </span>
        </button>
      </div>

      <div class="grid">
        <div class="wheel-box">
          <div class="wheel" :style="{ transform: `rotate(${steerDeg}deg)` }">
            <div class="wheel-spoke" />
            <div class="wheel-top" />
          </div>
          <div class="wheel-label">ステアリング {{ steerDeg }}°（{{ pct(Math.abs(values.steer)) }}）</div>
          <div class="wheel-label">現在のギア: {{ hud.gear }}</div>
        </div>
        <div class="bars">
          <div v-for="row in [
            ['アクセル', values.throttle, '#2e9e5b'],
            ['ブレーキ', values.brake, '#d64545'],
            ['クラッチ', values.clutch, '#4a7dd6'],
            ['サイドブレーキ', values.handbrake, '#f0a23a'],
          ] as const" :key="row[0]" class="bar-row">
            <span class="bar-label">{{ row[0] }}</span>
            <div class="bar"><div class="bar-fill" :style="{ width: pct(row[1]), background: row[2] }" /></div>
            <span class="bar-value">{{ pct(row[1]) }}</span>
          </div>
          <div class="note">押下中のボタン: {{ pressedButtons.length ? pressedButtons.join(', ') : 'なし' }}</div>
          <svg class="curve" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="ステアリング応答曲線">
            <line x1="0" y1="100" x2="100" y2="0" stroke="rgba(255,255,255,0.18)" stroke-width="0.7" />
            <polyline :points="curvePoints" fill="none" stroke="#f0a23a" stroke-width="1.6" />
          </svg>
          <div class="note">ステアリング応答曲線（横=入力、縦=出力）</div>
        </div>
      </div>

      <div v-if="selected" class="raw">
        <div class="raw-title">生の軸入力（{{ selected.info.label }}）</div>
        <div v-for="(v, i) in selected.axes" :key="i" class="bar-row">
          <span class="bar-label">軸{{ i }}</span>
          <div class="bar axis">
            <div class="axis-center" />
            <div
              class="axis-fill"
              :style="{
                left: v < 0 ? `${50 + v * 50}%` : '50%',
                width: `${Math.abs(v) * 50}%`,
              }"
            />
          </div>
          <span class="bar-value">{{ v.toFixed(2) }}</span>
        </div>
        <div class="note">ボタン生値: {{ selected.buttons.map((v, i) => `${i}:${v.toFixed(2)}`).join(' ') }}</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.monitor { display: grid; gap: 12px; }
.note { color: var(--sub); font-size: 13px; line-height: 1.6; }
.devices { display: flex; flex-wrap: wrap; gap: 8px; }
.device {
  display: grid; gap: 2px; text-align: left; cursor: pointer;
  background: rgba(255,255,255,0.05); color: var(--text);
  border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px;
}
.device.active { border-color: var(--accent); }
.device-name { font-weight: 700; font-size: 14px; }
.device-meta { color: var(--sub); font-size: 12px; }
.grid { display: grid; grid-template-columns: 150px 1fr; gap: 16px; align-items: start; }
.wheel-box { display: grid; justify-items: center; gap: 6px; }
.wheel {
  width: 110px; height: 110px; border-radius: 50%;
  border: 10px solid #2a3049; position: relative;
  transition: transform 0.03s linear;
}
.wheel-spoke { position: absolute; left: 8%; right: 8%; top: calc(50% - 5px); height: 10px; background: #2a3049; border-radius: 5px; }
.wheel-top { position: absolute; left: calc(50% - 4px); top: -10px; width: 8px; height: 18px; background: var(--accent); border-radius: 4px; }
.wheel-label { font-size: 13px; color: var(--sub); }
.bars { display: grid; gap: 7px; }
.bar-row { display: grid; grid-template-columns: 92px 1fr 52px; gap: 8px; align-items: center; font-size: 13px; }
.bar-label { color: var(--sub); }
.bar { height: 12px; background: rgba(255,255,255,0.09); border-radius: 999px; overflow: hidden; position: relative; }
.bar-fill { height: 100%; border-radius: 999px; }
.bar-value { font-variant-numeric: tabular-nums; text-align: right; }
.bar.axis { overflow: visible; }
.axis-center { position: absolute; left: 50%; top: -2px; bottom: -2px; width: 1px; background: rgba(255,255,255,0.35); }
.axis-fill { position: absolute; top: 0; bottom: 0; background: #7ea2e8; border-radius: 999px; }
.curve { width: 100%; height: 90px; background: rgba(255,255,255,0.04); border: 1px solid var(--line); border-radius: 8px; }
.raw { display: grid; gap: 6px; }
.raw-title { font-weight: 700; font-size: 14px; }
@media (max-width: 640px) {
  .grid { grid-template-columns: 1fr; }
  .bar-row { grid-template-columns: 78px 1fr 46px; }
}
</style>
