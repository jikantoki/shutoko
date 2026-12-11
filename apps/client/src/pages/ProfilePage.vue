<script setup lang="ts">
/**
 * プロフィールページ（/profile）。運転免許証風のプロフィールカードを表示する。
 * 顔写真の代わりにプレイヤーの車、氏名はプレイヤー名、住所の代わりにナンバー、
 * 交付日の代わりに初回プレイ日、有効期限は「サービス終了まで」。
 * 公安委員会の都道府県は下の選択で変えられ、設定に保存される。
 */
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { settings } from '../game/state.ts'
import { totalAccidents, totalViolations } from '../game/violations.ts'
import { PLAYER_CARS } from '../game/vehicles/CarFactory.ts'
import {
  PREFECTURES,
  commissionName,
  formatDateJa,
  licenseCondition,
  licenseKind,
  licenseRank,
} from '../game/profile.ts'
import CarPreview from '../components/CarPreview.vue'
import { drawProfileCard } from '../game/profileCardImage.ts'

const carLabel = computed(() => PLAYER_CARS[settings.carModel].label)
const firstPlay = computed(() => formatDateJa(settings.firstPlayDate))
const numberGrouped = computed(() => settings.licenseNumber.replace(/(\d{4})(?=\d)/g, '$1 '))
const violations = computed(() => totalViolations())
const accidents = computed(() => totalAccidents())
const rank = computed(() => licenseRank(violations.value + accidents.value))
const kind = computed(() => licenseKind(settings.carModel))
const condition = computed(() => licenseCondition(settings.carModel))
/** オドメーター（総走行距離）。メーター側の保存から読む */
const odometerKm = computed(() => {
  try {
    const saved = JSON.parse(localStorage.getItem('shutoko.gauges.v1') ?? 'null')
    return typeof saved?.odometerKm === 'number' && saved.odometerKm >= 0 ? Math.floor(saved.odometerKm) : 0
  } catch {
    return 0
  }
})
const carPreview = ref<InstanceType<typeof CarPreview>>()
const imageBusy = ref(false)
const imageMessage = ref('')

/** カードを PNG Blob にする。車はプレビューの描画直後スナップショットを埋め込む */
async function makeCardBlob(): Promise<Blob> {
  let carImage: HTMLImageElement | null = null
  const shot = carPreview.value?.snapshot()
  if (shot) {
    carImage = await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => resolve(null)
      img.src = shot
    })
  }
  const canvas = drawProfileCard(
    {
      playerName: settings.playerName,
      carLabel: carLabel.value,
      address: '東京都バーチャル区デジタルヶ丘1-1-1',
      firstPlay: firstPlay.value,
      rankLabel: rank.value.label,
      band: rank.value.band,
      condition: condition.value,
      licenseNumber: settings.licenseNumber,
      violations: violations.value,
      accidents: accidents.value,
      odometerKm: odometerKm.value,
      kind: kind.value,
      commission: commissionName(settings.prefecture),
    },
    carImage,
  )
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('画像化に失敗しました'))), 'image/png')
  })
}

function downloadBlob(blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'shutoko-profile.png'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

async function downloadImage() {
  if (imageBusy.value) return
  imageBusy.value = true
  imageMessage.value = ''
  try {
    downloadBlob(await makeCardBlob())
    imageMessage.value = '画像をダウンロードしました。'
  } catch {
    imageMessage.value = '画像化に失敗しました。'
  } finally {
    imageBusy.value = false
  }
}

async function shareImage() {
  if (imageBusy.value) return
  imageBusy.value = true
  imageMessage.value = ''
  try {
    const blob = await makeCardBlob()
    const file = new File([blob], 'shutoko-profile.png', { type: 'image/png' })
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Shutoko Drive プロフィールカード' })
    } else {
      // Web Share API でファイルを共有できない環境ではダウンロードにフォールバック
      downloadBlob(blob)
      imageMessage.value = 'この環境では直接共有できないため、画像をダウンロードしました。'
    }
  } catch (e) {
    // 共有シートを閉じただけ（AbortError）は何も出さない
    if (!(e instanceof DOMException && e.name === 'AbortError')) {
      imageMessage.value = '共有に失敗しました。'
    }
  } finally {
    imageBusy.value = false
  }
}

/** 免許の種類欄（実物の並び）。該当する区分だけ濃く表示する */
const KIND_ROWS: string[][] = [
  ['大型', '中型', '一一', '大特', '大自二', '普自二'],
  ['小特', '原付', '大二', '中二', '普二', '牽引'],
]
</script>

<template>
  <div class="profile-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Shutoko Drive</span>
      </RouterLink>
      <nav>
        <RouterLink to="/settings">設定</RouterLink>
        <RouterLink to="/violations">違反・事故履歴</RouterLink>
        <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
      </nav>
    </header>

    <main>
      <h1>プロフィール</h1>
      <p class="lead">運転免許証風のプロフィールカードです。この端末に保存されています。</p>

      <div class="license" role="img" :aria-label="`${settings.playerName} のプロフィールカード`">
        <div class="row name-row">
          <span class="label">氏名</span>
          <span class="name">{{ settings.playerName }}</span>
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
                <div><span class="label">走行</span>{{ odometerKm.toLocaleString() }} km</div>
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
              <div class="photo"><CarPreview ref="carPreview" still /></div>
            </div>
            <div class="commission">
              <span class="circles">○○○○○</span>
              <span>{{ commissionName(settings.prefecture) }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="actions">
        <button class="btn primary" :disabled="imageBusy" @click="downloadImage">画像をダウンロード</button>
        <button class="btn" :disabled="imageBusy" @click="shareImage">共有</button>
        <span v-if="imageMessage" class="note">{{ imageMessage }}</span>
      </div>

      <section class="card">
        <h2>公安委員会の都道府県</h2>
        <p class="note">カード右下の発行者を選べます。選択はこの端末に保存されます。</p>
        <select v-model="settings.prefecture" aria-label="都道府県">
          <option v-for="p in PREFECTURES" :key="p" :value="p">{{ p }}（{{ commissionName(p) }}）</option>
        </select>
      </section>

      <p class="note">
        氏名・車種・ナンバーは<RouterLink to="/settings">設定</RouterLink>で変えられます。
        番号と初回プレイ日は一度決まったら変わりません。
      </p>
    </main>
  </div>
</template>

<style scoped>
.profile-page {
  min-height: 100dvh;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 20px;
}
.logo {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  color: var(--text);
  text-decoration: none;
}
nav {
  display: flex;
  gap: 16px;
  align-items: center;
}
nav a {
  color: var(--text);
  text-decoration: none;
  font-size: 14px;
}
main {
  max-width: 760px;
  margin: 0 auto;
  padding: 8px 20px 48px;
}
.lead {
  opacity: 0.85;
}
.note {
  font-size: 13px;
  opacity: 0.8;
}
.actions {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 16px;
}
.card {
  margin-top: 20px;
  padding: 16px;
  border: 1px solid var(--line, #2a3049);
  border-radius: 12px;
}
.card h2 {
  margin: 0 0 6px;
  font-size: 16px;
}
.card select {
  width: 100%;
  max-width: 320px;
  padding: 8px;
  font-size: 15px;
}

/* 運転免許証風カード */
.license {
  --ink: #1c2430;
  --line-c: #8a94a6;
  background: linear-gradient(160deg, #fdfdf8, #f3f1e4);
  color: var(--ink);
  border: 1px solid #c9c4ae;
  border-radius: 18px;
  padding: 14px 16px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  font-family: 'Hiragino Mincho ProN', 'Yu Mincho', serif;
}
.row,
.field {
  display: flex;
  align-items: center;
  gap: 12px;
  border: 1px solid var(--line-c);
  border-radius: 8px;
  padding: 4px 10px;
}
.label {
  font-size: 12px;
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
  font-size: clamp(20px, 4.5vw, 30px);
  letter-spacing: 0.35em;
  font-weight: 700;
}
.car-kind {
  font-size: clamp(13px, 2.6vw, 17px);
  white-space: nowrap;
}
.car-kind small {
  font-size: 11px;
  margin-right: 6px;
  letter-spacing: 0.2em;
}
.body {
  display: flex;
  gap: 14px;
  margin-top: 10px;
}
.fields {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field .value {
  font-size: clamp(15px, 3.2vw, 21px);
  letter-spacing: 0.08em;
}
.band {
  font-size: clamp(17px, 3.8vw, 26px);
  font-weight: 700;
  letter-spacing: 0.06em;
  padding: 2px 10px;
  border-radius: 4px;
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
  gap: 18px;
  padding: 2px 6px;
}
.rank-stamp {
  border: 2.5px solid var(--ink);
  border-radius: 8px;
  padding: 2px 8px;
  font-size: clamp(15px, 3vw, 20px);
  font-weight: 700;
  letter-spacing: 0.2em;
}
.big {
  font-size: clamp(24px, 6vw, 44px);
  font-weight: 700;
  letter-spacing: 0.18em;
  white-space: nowrap;
}
.number .value {
  font-size: clamp(16px, 3.6vw, 25px);
  letter-spacing: 0.12em;
  font-variant-numeric: tabular-nums;
}
.bottom {
  display: flex;
  gap: 12px;
  align-items: stretch;
}
.history {
  font-size: clamp(11px, 2.4vw, 14px);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 2px;
}
.history .label {
  display: inline-block;
  width: 3.2em;
  border: 1px solid var(--line-c);
  border-radius: 4px;
  text-align: center;
  margin-right: 6px;
  padding: 1px 0;
}
.kinds {
  border-collapse: collapse;
  font-size: clamp(10px, 2.2vw, 13px);
}
.kinds td {
  border: 1px solid var(--line-c);
  padding: 2px 4px;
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
  min-width: 120px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.photo-row {
  display: flex;
  gap: 6px;
  width: 100%;
  align-items: stretch;
}
.photo {
  flex: 1;
  min-width: 0;
  aspect-ratio: 3 / 4;
  border-radius: 4px;
  overflow: hidden;
}
.side-title {
  writing-mode: vertical-rl;
  font-size: clamp(15px, 3vw, 21px);
  letter-spacing: 0.45em;
  color: #1d5fa8;
  font-weight: 700;
}
.commission {
  display: flex;
  flex-direction: column;
  align-items: center;
  color: #b03a2e;
  font-size: clamp(11px, 2.4vw, 15px);
  letter-spacing: 0.1em;
  text-align: center;
}
.circles {
  letter-spacing: 0.3em;
}
@media (max-width: 560px) {
  .body {
    gap: 8px;
  }
  .photo-side {
    min-width: 96px;
  }
  .bottom {
    flex-direction: column;
  }
}
</style>
