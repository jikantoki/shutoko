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
import LicenseCard from '../components/LicenseCard.vue'
import SiteFooter from '../components/SiteFooter.vue'
import { drawProfileCard } from '../game/profileCardImage.ts'

const carLabel = computed(() => PLAYER_CARS[settings.carModel].label)
const firstPlay = computed(() => formatDateJa(settings.firstPlayDate))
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
const carPreview = ref<InstanceType<typeof LicenseCard>>()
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
      <p class="lead">運転免許証風のプロフィールカードです。アカウントに保存されています。</p>

      <LicenseCard
        ref="carPreview"
        :player-name="settings.playerName"
        :car-label="carLabel"
        :first-play="firstPlay"
        :license-number="settings.licenseNumber"
        :rank="rank"
        :kind="kind"
        :condition="condition"
        :commission="commissionName(settings.prefecture)"
        :violations="violations"
        :accidents="accidents"
        :odometer-km="odometerKm"
      />

      <div class="actions">
        <button class="btn primary" :disabled="imageBusy" @click="downloadImage">画像をダウンロード</button>
        <button class="btn" :disabled="imageBusy" @click="shareImage">共有</button>
        <span v-if="imageMessage" class="note">{{ imageMessage }}</span>
      </div>

      <section class="card">
        <h2>公安委員会の都道府県</h2>
        <p class="note">カード右下の発行者を選べます。選択はアカウントに保存されます。</p>
        <select v-model="settings.prefecture" aria-label="都道府県">
          <option v-for="p in PREFECTURES" :key="p" :value="p">{{ p }}（{{ commissionName(p) }}）</option>
        </select>
      </section>

      <p class="note">
        氏名・車種・ナンバーは<RouterLink to="/settings">設定</RouterLink>で変えられます。
        番号と初回プレイ日は一度決まったら変わりません。
      </p>
    </main>
    <SiteFooter />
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

</style>
