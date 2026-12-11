<script setup lang="ts">
/** 速度・制限速度・道路名・風・違反回数と、性能の数字（fps など）を表示する */
import { hud, settings } from '../game/state.ts'
import GaugeCluster from './GaugeCluster.vue'

const modeLabel = { online: 'オンライン', offline: 'オフライン（1人）', connecting: '接続中…' }
const camLabel = { chase: '後方', far: '後方（遠）', hood: 'ボンネット' }
</script>

<template>
  <div class="speed" :class="{ over: hud.overSpeed }">
    <div class="road"><span class="clock">{{ hud.clock }}</span>{{ hud.roadName }}<span v-if="hud.wind" class="wind">風 {{ hud.wind }}</span></div>
    <GaugeCluster class="gauge-wrap" />
    <div class="kmh">
      <span class="num">{{ hud.speedKmh }}</span><span class="unit">km/h</span><span class="gear">{{ hud.gear }}</span><span class="rpm">{{ hud.rpm.toLocaleString() }} rpm</span>
    </div>
    <div class="limit-row">
      <span v-if="hud.limit" class="limit">{{ hud.limit }}</span>
      <span v-if="hud.overSpeed" class="warn">速度超過</span>
      <span v-else-if="hud.violationText" class="warn">{{ hud.violationText }}</span>
      <span class="viol">違反 {{ hud.violations }} 件<template v-if="hud.accidents"> / 事故 {{ hud.accidents }} 件</template></span>
    </div>
  </div>
  <div v-if="settings.showStats" class="stats">
    <div>{{ hud.fps }} fps（{{ hud.frameMs.toFixed(1) }}ms）</div>
    <div>CPU {{ hud.cpuMs.toFixed(1) }}ms / 描画 {{ hud.renderMs.toFixed(1) }}ms / 解像度 ×{{ hud.pixelRatio.toFixed(2) }}</div>
    <div>描画命令 {{ hud.drawCalls }} / 三角形 {{ (hud.triangles / 1000).toFixed(0) }}k</div>
    <div>MOB 表示 {{ hud.mobVisible }} 台 / 建物 {{ hud.buildings.toLocaleString() }} 棟（LOD2 {{ hud.lod2.toLocaleString() }}）</div>
    <div v-if="hud.problem" class="problem">⚠ {{ hud.problem }}</div>
    <div>{{ modeLabel[hud.mode] }}<template v-if="hud.mode === 'online'"> / {{ hud.players }} 人</template></div>
    <div>視点: {{ camLabel[hud.camera] }}（C で切替）</div>
  </div>
</template>

<style scoped>
.speed {
  position: absolute;
  left: max(16px, env(safe-area-inset-left));
  bottom: max(16px, env(safe-area-inset-bottom));
  background: rgba(8, 10, 18, 0.55);
  border-radius: 12px;
  padding: 10px 16px;
  min-width: 190px;
  pointer-events: none;
}
.road {
  font-size: 13px;
  color: #aab3c8;
}
.wind {
  font-size: 12px;
  color: #9fc3e0;
  margin-left: 10px;
}
.clock {
  color: #e8ecf5;
  font-weight: 700;
  margin-right: 8px;
  font-variant-numeric: tabular-nums;
}
.kmh {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.num {
  font-size: 46px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.unit {
  font-size: 14px;
  color: #aab3c8;
}
.rpm {
  margin-left: 8px;
  font-size: 12px;
  opacity: 0.75;
  font-variant-numeric: tabular-nums;
}
.gear {
  margin-left: auto;
  font-size: 18px;
  color: #7fd1ff;
}
.over .num {
  color: #ff5a4f;
}
.limit-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}
.limit {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 4px solid #d8282b;
  background: #fff;
  color: #1b3f9a;
  font-weight: 800;
  font-size: 14px;
}
.warn {
  color: #ff5a4f;
  font-weight: 700;
}
.viol {
  color: #aab3c8;
  margin-left: auto;
}
.problem {
  color: #ffb35c;
}
/* 表示領域に余裕があるとき（パソコン等）は二眼メーターを出し、数値表示と置き換える */
.gauge-wrap {
  display: none;
}
@media (min-width: 900px) and (min-height: 600px) {
  .gauge-wrap {
    display: block;
  }
  .kmh {
    display: none;
  }
  .speed {
    min-width: 0;
    box-sizing: border-box;
    max-width: calc(100vw - 32px);
    max-height: calc(100vh - 32px);
  }
}
.stats {
  position: absolute;
  top: max(12px, env(safe-area-inset-top));
  left: 12px;
  font-size: 12px;
  line-height: 1.6;
  background: rgba(8, 10, 18, 0.55);
  border-radius: 8px;
  padding: 6px 10px;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}
</style>
