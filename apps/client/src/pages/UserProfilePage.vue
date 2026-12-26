<script setup lang="ts">
/**
 * 公開プロフィール（/user/{userId}）。表示ID（userId）で引く。
 * 出すのは公開してよい項目だけ（プレイヤー名・車・ナンバー・免許証風カード・
 * コイン・配達完了数・違反/事故件数・登録日）。メールアドレスや内部IDは出さない。
 * 存在しないユーザーと無効化されたアカウントは、どちらも「見つかりません」。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { sanitizeCarOptions, sanitizeModel, sanitizePlate } from '@shutoko/shared'
import { fetchPublicProfile, type PublicProfile } from '../game/account.ts'
import { PLAYER_CARS } from '../game/vehicles/CarFactory.ts'
import {
  commissionName,
  formatDateJa,
  isDateString,
  licenseCondition,
  licenseKind,
  licenseRank,
  sanitizePrefecture,
} from '../game/profile.ts'
import LicenseCard from '../components/LicenseCard.vue'
import PlayerName from '../components/PlayerName.vue'
import SiteFooter from '../components/SiteFooter.vue'

const route = useRoute()
const profile = ref<PublicProfile | null>(null)
const loading = ref(true)
const notFound = ref(false)
const error = ref('')

const model = computed(() => sanitizeModel(profile.value?.carModel ?? 'kei'))
const carLabel = computed(() => PLAYER_CARS[model.value].label)
const plate = computed(() =>
  sanitizePlate({ ...profile.value?.plate, kind: profile.value?.plate.kind as never }, model.value),
)
const carOptions = computed(() => sanitizeCarOptions(profile.value?.carOptions ?? undefined, model.value))
const rank = computed(() =>
  profile.value ? licenseRank(profile.value.violations + profile.value.accidents) : null,
)
const kind = computed(() => licenseKind(model.value))
const condition = computed(() => licenseCondition(model.value))
const commission = computed(() => commissionName(sanitizePrefecture(profile.value?.prefecture)))
const firstPlay = computed(() =>
  profile.value && isDateString(profile.value.firstPlayedOn)
    ? formatDateJa(profile.value.firstPlayedOn)
    : '—',
)
const registered = computed(() =>
  profile.value ? new Date(profile.value.createdAt * 1000).toLocaleDateString('ja-JP') : '—',
)
const ownedLabels = computed(() =>
  (profile.value?.ownedCars ?? [])
    .map((m) => PLAYER_CARS[sanitizeModel(m)]?.label)
    .filter((label, i, all) => label && all.indexOf(label) === i),
)

async function load(): Promise<void> {
  loading.value = true
  notFound.value = false
  error.value = ''
  profile.value = null
  const userId = String(route.params.userId ?? '')
  try {
    const found = await fetchPublicProfile(userId)
    if (found === null) notFound.value = true
    else profile.value = found
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'プロフィールを読み込めませんでした'
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => route.params.userId, load)
</script>

<template>
  <div class="user-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Kei Drive</span>
      </RouterLink>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <p v-if="loading" class="sub" role="status">読み込み中…</p>

      <section v-else-if="notFound" class="card">
        <h1>ユーザーが見つかりません</h1>
        <p class="sub">この表示IDのユーザーは存在しないか、無効化されています。</p>
        <RouterLink to="/" class="btn">トップへ戻る</RouterLink>
      </section>

      <section v-else-if="error" class="card" role="alert">
        <h1>プロフィールを読み込めませんでした</h1>
        <p class="sub">{{ error }}（アカウントサーバーが起動していない可能性があります）</p>
        <button type="button" class="btn" @click="load">再読み込み</button>
      </section>

      <template v-else-if="profile">
        <h1><PlayerName :name="profile.playerName || profile.userId" :user-id="profile.playerName ? profile.userId : null" /></h1>
        <p class="sub">登録日: {{ registered }}</p>

        <LicenseCard
          class="license-card"
          :player-name="profile.playerName || profile.userId"
          :car-label="carLabel"
          :model="model"
          :color="profile.carColor ?? undefined"
          :plate="plate"
          :options="carOptions"
          :first-play="firstPlay"
          :license-number="profile.licenseNumber"
          :rank="rank!"
          :kind="kind"
          :condition="condition"
          :commission="commission"
          :violations="profile.violations"
          :accidents="profile.accidents"
        />

        <section class="section">
          <h2>記録</h2>
          <dl class="stats">
            <div class="stat"><dt>所持コイン</dt><dd>{{ profile.coins.toLocaleString() }}</dd></div>
            <div class="stat"><dt>配達・タクシー完了</dt><dd>{{ profile.jobsCompleted.toLocaleString() }} 件</dd></div>
            <div class="stat"><dt>累計獲得</dt><dd>{{ profile.totalEarned.toLocaleString() }} コイン</dd></div>
            <div class="stat"><dt>違反</dt><dd>{{ profile.violations.toLocaleString() }} 件</dd></div>
            <div class="stat"><dt>事故</dt><dd>{{ profile.accidents.toLocaleString() }} 件</dd></div>
            <div class="stat"><dt>クエスト進捗</dt><dd>{{ profile.questProgress }} / 5</dd></div>
          </dl>
        </section>

        <section v-if="ownedLabels.length" class="section">
          <h2>所有車両（{{ ownedLabels.length }}）</h2>
          <ul class="owned">
            <li v-for="label in ownedLabels" :key="label">{{ label }}</li>
          </ul>
        </section>
      </template>
    </main>
    <SiteFooter />
  </div>
</template>

<style scoped>
/* 免許証カードが主役、記録は台帳の罫線行で並べる */
.user-page {
  max-width: 760px;
  margin: 0 auto;
  padding: 16px;
  box-sizing: border-box;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.logo {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  min-height: var(--tap);
  color: var(--text);
  text-decoration: none;
  font-weight: 700;
}
h1 {
  margin: 0 0 4px;
  font-size: clamp(22px, 5vw, 30px);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.sub {
  color: var(--sub);
  font-size: 14px;
  line-height: 1.8;
}
.card {
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 20px 0 4px;
  margin-top: 20px;
}
.card h1 {
  font-size: 20px;
}
.license-card {
  margin-top: 16px;
}
.section {
  border-top: 1px solid var(--line);
  padding-top: 20px;
  margin-top: 24px;
}
.section h2 {
  border-left: 6px solid var(--sign);
  padding-left: 10px;
  font-size: 17px;
  line-height: 1.4;
  margin: 0 0 8px;
}
/* 360pxでも2列に収まる台帳（旧minmax(160px)は1列化していた） */
.stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin: 0;
}
.stat {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  padding: 10px 12px 10px 2px;
  border-bottom: 1px solid var(--line);
  min-width: 0;
}
.stat:nth-child(even) {
  padding-left: 12px;
  border-left: 1px solid var(--line);
}
.stat dt {
  color: var(--sub);
  font-size: 13px;
  line-height: 1.5;
}
.stat dd {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.owned {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
}
.owned li {
  padding: 10px 12px 10px 2px;
  border-bottom: 1px solid var(--line);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.owned li:nth-child(even) {
  padding-left: 12px;
  border-left: 1px solid var(--line);
}
</style>
