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
    <input v-model="settings.autopilotIgnoreSpeedLimit" type="checkbox" />
    速度制限を無視する
  </label>
  <label class="check">
    <input v-model="settings.autopilotIgnoreSignals" type="checkbox" />
    信号を無視する
  </label>
  <label class="check">
    <input v-model="settings.autopilotSignalPriority" type="checkbox" />
    信号優先制御（近づいた信号を青に寄せる）
  </label>
  <div class="note">
    自動運転は通常、制限速度+15km/h程度で流れに乗って走ります（住宅街は+10km/h、施設内の道は制限どおり。カーブ・右左折・信号・前車追従では従来どおり速度を落とします）。速度違反は一般道で制限+30km/h以上、高速道路で+40km/h以上のときだけ記録されるため、通常の自動運転で速度違反になることはありません。いずれも自動運転のときだけ効きます。信号優先制御は、近づいた交差点の信号を黄・全赤を挟んで青に寄せるもので、ほかのプレイヤーやMOBにも同じ色が見えます（「信号を無視する」がオンの間は働きません）。速度制限を無視してもカーブ・右左折・前の車への追従では速度を落とし、信号を無視しても一時停止と右折時の対向車待ちは守ります。「速度制限を無視する」は+15km/hの頭打ち自体を外すもので、無視して走った分は、速度超過（一般道+30km/h・高速+40km/h以上）・信号無視として通常どおり違反に記録されます。
  </div>
</template>

<style scoped>
.check {
  display: flex !important;
  align-items: center;
  gap: 8px;
}
.check input {
  width: auto !important;
}
.note {
  color: var(--sub);
  font-size: 12px;
  line-height: 1.6;
  margin-top: 6px;
}
</style>
