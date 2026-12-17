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
        <span>Shutoko Drive</span>
      </RouterLink>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <p v-if="loading" class="sub">読み込み中…</p>

      <section v-else-if="notFound" class="card">
        <h1>ユーザーが見つかりません</h1>
        <p class="sub">この表示IDのユーザーは存在しないか、無効化されています。</p>
        <RouterLink to="/" class="btn">トップへ戻る</RouterLink>
      </section>

      <section v-else-if="error" class="card">
        <h1>プロフィールを読み込めませんでした</h1>
        <p class="sub">{{ error }}（アカウントサーバーが起動していない可能性があります）</p>
        <button class="btn" @click="load">再読み込み</button>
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

        <section class="stats">
          <div class="stat"><span>所持コイン</span><strong>{{ profile.coins.toLocaleString() }}</strong></div>
          <div class="stat"><span>配達・タクシー完了</span><strong>{{ profile.jobsCompleted.toLocaleString() }} 件</strong></div>
          <div class="stat"><span>累計獲得</span><strong>{{ profile.totalEarned.toLocaleString() }} コイン</strong></div>
          <div class="stat"><span>違反</span><strong>{{ profile.violations.toLocaleString() }} 件</strong></div>
          <div class="stat"><span>事故</span><strong>{{ profile.accidents.toLocaleString() }} 件</strong></div>
          <div class="stat"><span>クエスト進捗</span><strong>{{ profile.questProgress }} / 5</strong></div>
        </section>

        <section v-if="ownedLabels.length" class="card">
          <h2>所有車両（{{ ownedLabels.length }}）</h2>
          <p class="sub">{{ ownedLabels.join('、') }}</p>
        </section>
      </template>
    </main>
    <SiteFooter />
  </div>
</template>

<style scoped>
.user-page {
  max-width: 760px;
  margin: 0 auto;
  padding: 16px;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}
.logo {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  color: var(--text);
  text-decoration: none;
  font-weight: 700;
}
h1 {
  margin: 0 0 4px;
  font-size: clamp(24px, 4vw, 32px);
}
h2 {
  margin: 0 0 8px;
  font-size: 17px;
}
.sub {
  color: var(--sub);
  font-size: 14px;
  line-height: 1.6;
}
.card {
  margin-top: 16px;
}
.license-card {
  margin-top: 16px;
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
  margin-top: 16px;
}
.stat {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 12px;
  display: grid;
  gap: 4px;
}
.stat span {
  color: var(--sub);
  font-size: 13px;
}
.stat strong {
  font-size: 19px;
}
</style>
