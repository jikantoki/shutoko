<script setup lang="ts">
/**
 * 自動運転のオプション。設定画面（/settings）のカードと、
 * 全体地図で目的地を選んだときのポップアップの両方で使う。
 * 変更は settings 経由でこの端末に保存され、自動運転中もそのまま効く。
 */
import { settings } from '../game/state.ts'
</script>

<template>
  <label class="check">
    <input v-model="settings.autopilotSignalPriority" type="checkbox" />
    信号優先制御（近づいた信号を青に寄せる）
  </label>
  <!-- 違反に記録される設定は、通常の補助と混ぜず分けて置く -->
  <div class="risk">
    <p class="risk-title">違反に記録される設定</p>
    <label class="check">
      <input v-model="settings.autopilotIgnoreSpeedLimit" type="checkbox" />
      速度制限を無視する
    </label>
    <label class="check">
      <input v-model="settings.autopilotIgnoreSignals" type="checkbox" />
      信号を無視する
    </label>
  </div>
  <ul class="note">
    <li>通常は制限+15km/h程度で走行（住宅街+10、施設内は制限どおり）</li>
    <li>カーブ・右左折・信号・前車追従では速度を落とす</li>
    <li>速度違反は一般道+30km/h・高速+40km/h以上のみ。通常は違反にならない</li>
    <li>信号優先制御: 近づいた信号を黄・全赤を挟んで青に寄せる（全員に同じ色が見える）</li>
    <li class="indent">「信号を無視する」オンの間は働かない</li>
    <li>速度制限無視でもカーブ・右左折・前車追従では減速</li>
    <li>信号無視でも一時停止・右折時の対向車待ちは守る</li>
    <li>無視して走った分は通常どおり違反に記録される</li>
  </ul>
</template>

<style scoped>
.check {
  display: flex !important;
  align-items: center;
  gap: 10px;
  min-height: var(--tap);
  margin: 0 !important;
  padding: 4px 0;
  box-sizing: border-box;
  color: var(--text) !important;
  font-size: 14px !important;
  cursor: pointer;
}
.check input {
  width: 20px !important;
  height: 20px;
  flex: none;
  margin: 0;
  accent-color: var(--accent);
}

.risk {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--danger);
  border-left-width: 4px;
  border-radius: var(--radius);
}
.risk-title {
  margin: 0 0 4px;
  color: var(--danger);
  font-size: 13px;
  font-weight: 700;
}
.note {
  color: var(--sub);
  font-size: 12px;
  line-height: 1.55;
  margin: 10px 0 0;
  padding-left: 18px;
  font-variant-numeric: tabular-nums;
}
.note .indent {
  list-style: none;
  margin-left: 4px;
}
</style>
