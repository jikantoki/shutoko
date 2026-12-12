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
import CarPreview from '../components/CarPreview.vue'

const route = useRoute()
const profile = ref<PublicProfile | null>(null)
const loading = ref(true)
const notFound = ref(false)
const error = ref('')

const model = computed(() => sanitizeModel(profile.value?.carModel ?? 'kei'))
const carLabel = computed(() => PLAYER_CARS[model.value].label)
const plate = computed(() =>
  sanitizePlate({ ...profile.value?.plate, kind: profile.value?.plate.kind as never }),
)
const plateText = computed(() => {
  const p = plate.value
  return p.region ? `${p.region} ${p.classNo} ${p.kana} ${p.number}` : '—'
})
const carOptions = computed(() => sanitizeCarOptions(profile.value?.carOptions ?? undefined, model.value))
const rank = computed(() =>
  profile.value ? licenseRank(profile.value.violations + profile.value.accidents) : null,
)
const kind = computed(() => licenseKind(model.value))
const condition = computed(() => licenseCondition(model.value))
const commission = computed(() => commissionName(sanitizePrefecture(profile.value?.prefecture)))
const numberGrouped = computed(() =>
  profile.value?.licenseNumber ? profile.value.licenseNumber.replace(/(\d{4})(?=\d)/g, '$1 ') : '—',
)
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
        <h1>{{ profile.playerName || profile.userId }}</h1>
        <p class="sub">表示ID: {{ profile.userId }} ／ 登録日: {{ registered }}</p>

        <section class="license" :class="{ gold: rank?.band === 'gold' }">
          <div class="license-head">
            <span>運転免許証</span>
            <span class="rank">{{ rank?.label }}・{{ rank?.band === 'gold' ? '金帯' : '青帯' }}</span>
          </div>
          <div class="license-body">
            <div class="photo">
              <CarPreview
                still
                :model="model"
                :color="profile.carColor ?? undefined"
                :plate="plate"
                :options="carOptions"
              />
              <p class="car-label">{{ carLabel }}</p>
            </div>
            <dl>
              <div><dt>氏名</dt><dd>{{ profile.playerName || '—' }}</dd></div>
              <div><dt>住所</dt><dd>東京都バーチャル区デジタルヶ丘1-1-1</dd></div>
              <div><dt>ナンバー</dt><dd>{{ plateText }}</dd></div>
              <div><dt>交付（初回プレイ）</dt><dd>{{ firstPlay }}</dd></div>
              <div><dt>有効期限</dt><dd>サービス終了まで有効</dd></div>
              <div><dt>種類・条件</dt><dd>{{ kind }}（{{ condition }}）</dd></div>
              <div><dt>番号</dt><dd class="mono">{{ numberGrouped }}</dd></div>
              <div><dt>発行</dt><dd>{{ commission }}</dd></div>
            </dl>
          </div>
        </section>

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
.license {
  margin-top: 16px;
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.04);
}
.license-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 16px;
  font-weight: 700;
  letter-spacing: 0.2em;
  background: linear-gradient(90deg, rgba(70, 110, 190, 0.55), rgba(70, 110, 190, 0.25));
}
.license.gold .license-head {
  background: linear-gradient(90deg, rgba(212, 160, 32, 0.65), rgba(212, 160, 32, 0.3));
}
.license-head .rank {
  letter-spacing: normal;
  font-size: 13px;
  font-weight: 600;
}
.license-body {
  display: grid;
  grid-template-columns: minmax(200px, 300px) 1fr;
  gap: 16px;
  padding: 16px;
}
@media (max-width: 620px) {
  .license-body {
    grid-template-columns: 1fr;
  }
}
.car-label {
  margin: 8px 0 0;
  text-align: center;
  font-size: 14px;
  color: var(--sub);
}
dl {
  margin: 0;
  display: grid;
  gap: 8px;
  align-content: start;
}
dl div {
  display: grid;
  grid-template-columns: 130px 1fr;
  gap: 10px;
  font-size: 14px;
}
dt {
  color: var(--sub);
}
dd {
  margin: 0;
}
.mono {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.08em;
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
