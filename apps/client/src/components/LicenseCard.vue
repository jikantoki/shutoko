<script setup lang="ts">
/**
 * 運転免許証風カード（/profile と /user/{userId} で共通）。
 * 縦横比は実物の免許証とダウンロード画像に合わせた 1200:757 で固定し、
 * 文字・余白はカード幅（cqw）に比例させるため、どの画面でも縦に伸びない。
 * 顔写真の場所には車の3Dプレビュー（静止画）を出す。
 */
import { computed, ref } from 'vue'
import type { CarModel, CarOptions, Plate } from '@shutoko/shared'
import CarPreview from './CarPreview.vue'

const props = defineProps<{
  playerName: string
  carLabel: string
  model?: CarModel
  color?: string
  plate?: Plate
  options?: CarOptions
  /** 交付（初回プレイ日）の表示文字列。分からなければ「—」 */
  firstPlay: string
  /** 免許証番号（16桁）。未同期なら null */
  licenseNumber: string | null
  rank: { label: string; band: 'gold' | 'blue' }
  kind: string
  condition: string
  commission: string
  violations: number
  accidents: number
  /** 総走行距離。公開プロフィールでは未同期のため null（「—」表示） */
  odometerKm?: number | null
}>()

const numberGrouped = computed(() =>
  props.licenseNumber ? props.licenseNumber.replace(/(\d{4})(?=\d)/g, '$1 ') : '—',
)

/** 免許の種類欄（実物の並び）。該当する区分だけ濃く表示する */
const KIND_ROWS: string[][] = [
  ['大型', '中型', '一一', '大特', '大自二', '普自二'],
  ['小特', '原付', '大二', '中二', '普二', '牽引'],
]

const carPreview = ref<InstanceType<typeof CarPreview>>()
defineExpose({ snapshot: () => carPreview.value?.snapshot() ?? null })
</script>

<template>
  <div class="license-wrap">
<div class="license" role="img" :aria-label="`${playerName} のプロフィールカード`">
  <div class="row name-row">
    <span class="label">氏名</span>
    <span class="name">{{ playerName }}</span>
    <span class="car-kind"><small>車種</small>{{ carLabel }}</span>
  </div>

  <div class="body">
    <div class="fields">
      <div class="field">
        <span class="label">住所</span>
        <span class="value">東京都バーチャル区デジタルヶ丘1-1-1</span>
      </div>
      <div class="field">
        <span class="label">初回プレイ日</span>
        <span class="value">{{ firstPlay }}</span>
      </div>
      <div class="band" :class="rank.band">サービス終了まで有効</div>
      <div class="field condition">
        <span class="label small">免許の<br />条件等</span>
        <span class="value">{{ condition }}</span>
      </div>
      <div class="middle">
        <span class="rank-stamp">{{ rank.label }}</span>
        <span class="big">{{ carLabel }}</span>
      </div>
      <div class="field number">
        <span class="label">番号</span>
        <span class="value">第 {{ numberGrouped }} 号</span>
      </div>
      <div class="bottom">
        <div class="history">
          <div><span class="label">初回</span>{{ firstPlay }}</div>
          <div><span class="label">違反</span>{{ violations }}件・事故{{ accidents }}件</div>
          <div><span class="label">走行</span>{{ odometerKm == null ? '—' : odometerKm.toLocaleString() }} km</div>
        </div>
        <table class="kinds" aria-label="免許の種類">
          <tbody>
            <tr v-for="(row, i) in KIND_ROWS" :key="i">
              <td v-for="k in row" :key="k" :class="{ on: k === kind }">{{ k }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="photo-side">
      <div class="photo-row">
        <div class="side-title">運転免許証</div>
        <div class="photo"><CarPreview ref="carPreview" still :model="model" :color="color" :plate="plate" :options="options" /></div>
      </div>
      <div class="commission">
        <span class="circles">○○○○○</span>
        <span>{{ commission }}</span>
      </div>
    </div>
  </div>
  </div>
  </div>
</template>

<style scoped>
/* 運転免許証風カード
   どの画面でも実物の免許証（約85.6×54mm）とダウンロード画像（1200×757px）に
   合わせた縦横比 1200:757（約1.586:1）を保つ。カード幅をコンテナとして
   文字・余白・枠をすべて cqw（カード幅の1%）で比例させるので、
   小さい画面ではカード全体がそのまま縮小され、文字が潰れたり
   折り返して縦に伸びたりしない。基準はカード幅720px時の見た目。 */
.license-wrap {
  container-type: inline-size;
}
.license {
  --ink: #1c2430;
  --line-c: #8a94a6;
  aspect-ratio: 1200 / 757;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: linear-gradient(160deg, #fdfdf8, #f3f1e4);
  color: var(--ink);
  border: 1px solid #c9c4ae;
  border-radius: 2.5cqw;
  padding: 1.94cqw 2.22cqw;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  font-family: 'Hiragino Mincho ProN', 'Yu Mincho', serif;
  line-height: 1.25;
}
.row,
.field {
  display: flex;
  align-items: center;
  gap: 1.67cqw;
  border: max(1px, 0.14cqw) solid var(--line-c);
  border-radius: 1.11cqw;
  padding: 0.56cqw 1.39cqw;
  min-width: 0;
}
.label {
  font-size: 1.67cqw;
  letter-spacing: 0.2em;
  white-space: nowrap;
}
.label.small {
  letter-spacing: 0.05em;
  line-height: 1.3;
  text-align: center;
}
.name-row {
  justify-content: space-between;
}
.name {
  font-size: 4.17cqw;
  letter-spacing: 0.35em;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.car-kind {
  font-size: 2.36cqw;
  white-space: nowrap;
}
.car-kind small {
  font-size: 1.53cqw;
  margin-right: 0.83cqw;
  letter-spacing: 0.2em;
}
.body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 1.94cqw;
  margin-top: 1.39cqw;
}
.fields {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.83cqw;
}
.field .value {
  font-size: 2.92cqw;
  letter-spacing: 0.08em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.band {
  font-size: 3.61cqw;
  font-weight: 700;
  letter-spacing: 0.06em;
  padding: 0.28cqw 1.39cqw;
  border-radius: 0.56cqw;
  white-space: nowrap;
}
.band.gold {
  background: linear-gradient(90deg, #c9a86a, #e3cf9e);
}
.band.blue {
  background: linear-gradient(90deg, #7fa8c9, #b8d2e8);
}
.middle {
  display: flex;
  align-items: center;
  gap: 2.5cqw;
  padding: 0.28cqw 0.83cqw;
  min-width: 0;
}
.rank-stamp {
  border: max(1.5px, 0.35cqw) solid var(--ink);
  border-radius: 1.11cqw;
  padding: 0.28cqw 1.11cqw;
  font-size: 2.78cqw;
  font-weight: 700;
  letter-spacing: 0.2em;
  white-space: nowrap;
}
.big {
  font-size: 6.11cqw;
  font-weight: 700;
  letter-spacing: 0.18em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.number .value {
  font-size: 3.47cqw;
  letter-spacing: 0.12em;
  font-variant-numeric: tabular-nums;
}
.bottom {
  display: flex;
  gap: 1.67cqw;
  align-items: stretch;
  min-width: 0;
}
.history {
  font-size: 1.94cqw;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.28cqw;
  white-space: nowrap;
}
.history .label {
  display: inline-block;
  width: 3.2em;
  border: max(1px, 0.14cqw) solid var(--line-c);
  border-radius: 0.56cqw;
  text-align: center;
  margin-right: 0.83cqw;
  padding: 0.14cqw 0;
}
.kinds {
  border-collapse: collapse;
  font-size: 1.81cqw;
}
.kinds td {
  border: max(1px, 0.14cqw) solid var(--line-c);
  padding: 0.28cqw 0.56cqw;
  text-align: center;
  color: #9aa3b2;
  white-space: nowrap;
}
.kinds td.on {
  color: var(--ink);
  font-weight: 700;
  background: rgba(240, 162, 58, 0.25);
}
.photo-side {
  width: 27%;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.83cqw;
}
.photo-row {
  display: flex;
  gap: 0.83cqw;
  width: 100%;
  align-items: stretch;
}
.photo {
  flex: 1;
  min-width: 0;
  aspect-ratio: 3 / 4;
  border-radius: 0.56cqw;
  overflow: hidden;
}
.side-title {
  writing-mode: vertical-rl;
  font-size: 2.92cqw;
  letter-spacing: 0.45em;
  color: #1d5fa8;
  font-weight: 700;
  white-space: nowrap;
}
.commission {
  display: flex;
  flex-direction: column;
  align-items: center;
  color: #b03a2e;
  font-size: 2.08cqw;
  letter-spacing: 0.1em;
  text-align: center;
  white-space: nowrap;
}
.circles {
  letter-spacing: 0.3em;
}
</style>
