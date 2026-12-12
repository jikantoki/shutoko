<script setup lang="ts">
/**
 * グラフィック自動設定ベンチマークの進捗・結果表示（プレイ画面）。
 * 実行中は現在のプリセットと進捗、計測済みの各プリセットのfpsを出し、中断できる。
 * 完了・中断後は結果表と採用結果を出し、閉じるまで残る。
 */
import { benchmark, ui } from '../game/state.ts'
import { QUALITY } from '../game/quality.ts'

function close() {
  benchmark.finished = false
  benchmark.results = []
  benchmark.adopted = null
  benchmark.message = ''
}
</script>

<template>
  <div v-if="benchmark.running || benchmark.finished" class="bench" role="status">
    <div class="title">グラフィック自動設定ベンチマーク</div>
    <div class="label">{{ benchmark.label }}</div>
    <div v-if="benchmark.running" class="bar">
      <div class="fill" :style="{ width: `${Math.round(benchmark.progress * 100)}%` }" />
    </div>
    <table v-if="benchmark.results.length" class="results">
      <thead>
        <tr><th>画質</th><th>平均fps</th><th>下位1%</th><th>解像度倍率</th><th>判定</th></tr>
      </thead>
      <tbody>
        <tr
          v-for="r in benchmark.results"
          :key="r.level"
          :class="{ adopted: benchmark.adopted === r.level }"
        >
          <td>{{ QUALITY[r.level].label }}</td>
          <td>{{ r.fps.toFixed(0) }}</td>
          <td>{{ r.low1Fps.toFixed(0) }}fps</td>
          <td>{{ Math.round(r.scale * 100) }}%</td>
          <td>{{ r.pass ? `目標${r.targetFps}fps達成` : `目標${r.targetFps}fps未達` }}</td>
        </tr>
      </tbody>
    </table>
    <div v-if="benchmark.message" class="message">{{ benchmark.message }}</div>
    <div v-if="benchmark.running" class="note">オフラインで計測中です（サーバーや他のプレイヤーには影響しません）</div>
    <div class="row">
      <button v-if="benchmark.running" class="btn" @click="ui.cancelBenchmark?.()">中断する</button>
      <button v-else class="btn primary" @click="close">閉じる</button>
    </div>
  </div>
</template>

<style scoped>
.bench {
  position: absolute;
  left: 50%;
  top: max(12px, env(safe-area-inset-top));
  transform: translateX(-50%);
  z-index: 20;
  width: min(430px, calc(100vw - 24px));
  padding: 14px 16px;
  border-radius: 14px;
  background: rgba(5, 7, 15, 0.82);
  border: 1px solid var(--line);
  color: var(--text);
  backdrop-filter: blur(8px);
  pointer-events: auto;
}
.title {
  font-weight: 800;
  font-size: 15px;
}
.label {
  color: var(--sub);
  font-size: 13px;
  margin-top: 2px;
}
.bar {
  height: 8px;
  margin-top: 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}
.fill {
  height: 100%;
  background: linear-gradient(90deg, #2e9e5b, #7ee2a8);
  transition: width 0.2s linear;
}
.results {
  width: 100%;
  margin-top: 10px;
  border-collapse: collapse;
  font-size: 13px;
}
.results th,
.results td {
  padding: 4px 6px;
  text-align: right;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}
.results th:first-child,
.results td:first-child {
  text-align: left;
}
.results tr.adopted td {
  color: #7ee2a8;
  font-weight: 700;
}
.message {
  margin-top: 10px;
  font-size: 13px;
}
.note {
  margin-top: 6px;
  color: var(--sub);
  font-size: 12px;
}
.row {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}

@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .bench {
    top: max(8px, env(safe-area-inset-top));
    width: min(400px, calc(100vw - 16px));
    max-height: calc(100dvh - 16px);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 10px 12px;
  }
  .title { font-size: 14px; }
  .label, .message { font-size: 12px; }
  .results { font-size: 12px; }
  .results th, .results td { padding: 3px 4px; }
  .note { font-size: 11px; }
}
</style>
