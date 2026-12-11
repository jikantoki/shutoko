<script setup lang="ts">
/**
 * ゲームの紹介ページ（/）。Docker サーバーのトップページ。
 * アプリ（Android・Windows）ではこのページは出さず、/settings に転送される。
 */
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import ControlsTable from '../components/ControlsTable.vue'
import InstallButton from '../components/InstallButton.vue'

const server = ref<{ players: number; vehicles: number; time?: string } | null>(null)

onMounted(async () => {
  // このページを配信しているサーバーの様子（開発サーバーでは出ない）
  try {
    const res = await fetch('/health')
    if (res.ok) server.value = await res.json()
  } catch {
    server.value = null
  }
})

const FEATURES = [
  { title: '本物の首都高', text: 'OpenStreetMap の道路網から、都心環状線と周辺の高架・トンネル・JCT を自動で組み立て。延長約160km。' },
  { title: 'PLATEAU の街並み', text: '国土交通省の3D都市モデルから約8万棟。夜は窓にひとつずつ明かりが灯る。' },
  { title: '渋滞する MOB', text: 'サーバーで2,500台が自動運転。JCT の合流で、本当に渋滞が起きる。' },
  { title: '好きなナンバーで', text: '地名・分類番号・ひらがな・番号を自由に。ほかのプレイヤーにもそのまま見える。' },
  { title: '昼と夜', text: '20分でゲーム内の1日がめぐる。夕焼け、街灯、トンネルのオレンジの照明、太陽の影。' },
  { title: 'どこでも走れる', text: 'ブラウザ・Android・Windows に対応。ホーム画面に追加すればアプリのように起動。' },
]

const SHOTS = [
  { src: '/images/night.webp', caption: '夜の都心環状線。窓明かりと街灯' },
  { src: '/images/sunset.webp', caption: '夕暮れ。空の色が刻々と変わる' },
  { src: '/images/day.webp', caption: '昼。太陽の光と影' },
  { src: '/images/aerial.webp', caption: '上から見た高架と交差点' },
]
</script>

<template>
  <div class="home">
    <header class="hero">
      <nav class="nav">
        <span class="logo"><img src="/icons/icon-192.png" alt="" width="30" height="30" />Shutoko Drive</span>
        <span class="links">
          <a href="#features">特徴</a>
          <a href="#howto">遊び方</a>
          <RouterLink to="/profile">プロフィール</RouterLink>
          <RouterLink to="/violations">違反・事故履歴</RouterLink>
          <RouterLink to="/view">観覧</RouterLink>
          <RouterLink to="/stats">サーバー状況</RouterLink>
          <RouterLink to="/settings">設定</RouterLink>
        </span>
      </nav>

      <div class="hero-body">
        <p class="eyebrow">夜の首都高を、ブラウザで。</p>
        <h1>SHUTOKO<br />DRIVE</h1>
        <p class="tagline">
          PLATEAU の街並みと、本物の道路網。<br />
          渋滞する車のあいだを、自分だけのナンバーで走る。
        </p>
        <div class="cta">
          <RouterLink to="/play" class="btn primary big">今すぐ走る</RouterLink>
          <RouterLink to="/settings" class="btn big ghost">ナンバー・画質の設定</RouterLink>
          <InstallButton />
        </div>
        <p v-if="server" class="status">
          <span class="dot" />サーバー稼働中 ・ {{ server.players }} 人が走行中 ・ MOB {{ server.vehicles.toLocaleString() }} 台
          <template v-if="server.time"> ・ ゲーム内 {{ server.time }}</template>
        </p>
      </div>
    </header>

    <section id="features" class="section">
      <h2>特徴</h2>
      <div class="features">
        <article v-for="(f, i) in FEATURES" :key="f.title" class="feature">
          <span class="num">{{ String(i + 1).padStart(2, '0') }}</span>
          <h3>{{ f.title }}</h3>
          <p>{{ f.text }}</p>
        </article>
      </div>
    </section>

    <section class="section">
      <h2>スクリーンショット</h2>
      <div class="shots">
        <figure v-for="s in SHOTS" :key="s.src">
          <img :src="s.src" :alt="s.caption" loading="lazy" width="1280" height="720" />
          <figcaption>{{ s.caption }}</figcaption>
        </figure>
      </div>
    </section>

    <section id="howto" class="section">
      <h2>遊び方</h2>
      <ol class="steps">
        <li><strong>設定でナンバーを決める</strong>　地名・ひらがな・番号、車の色を選びます。</li>
        <li><strong>「今すぐ走る」</strong>　都心環状線の上からスタート。右上のミニマップで現在地がわかります。</li>
        <li><strong>流れに乗って走る</strong>　制限速度を超えると「速度超過」として数えられます。</li>
      </ol>
      <div class="card controls">
        <ControlsTable />
      </div>
      <div class="cta center">
        <RouterLink to="/play" class="btn primary big">今すぐ走る</RouterLink>
      </div>
    </section>

    <footer>
      建物: <a href="https://www.mlit.go.jp/plateau/" target="_blank" rel="noopener">PLATEAU</a>（国土交通省） /
      道路・信号: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors<br />
      制作: <a href="https://enoki.xyz" target="_blank" rel="noopener">エノキ電気 ENOKI ELECTRONICS</a>
    </footer>
  </div>
</template>

<style scoped>
.home {
  min-height: 100vh;
}

/* ---- 最初の画面 ---- */
.hero {
  position: relative;
  min-height: 100svh;
  display: flex;
  flex-direction: column;
  background:
    linear-gradient(90deg, rgba(5, 7, 15, 0.92) 0%, rgba(5, 7, 15, 0.55) 55%, rgba(5, 7, 15, 0.15) 100%),
    linear-gradient(0deg, var(--bg) 0%, rgba(5, 7, 15, 0) 35%),
    url('/images/hero.webp') 70% center / cover no-repeat;
}
.nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: max(14px, env(safe-area-inset-top)) clamp(16px, 4vw, 48px) 14px;
}
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 800;
  letter-spacing: 0.03em;
}
.logo img {
  border-radius: 7px;
}
.links {
  display: flex;
  gap: 20px;
  font-size: 14px;
}
.links a {
  color: var(--text);
  text-decoration: none;
  opacity: 0.8;
}
.links a:hover {
  opacity: 1;
}
.hero-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 24px clamp(16px, 6vw, 96px) 72px;
  max-width: 760px;
}
.eyebrow {
  color: var(--accent);
  font-weight: 700;
  letter-spacing: 0.12em;
  margin: 0 0 12px;
}
h1 {
  margin: 0;
  font-size: clamp(56px, 11vw, 128px);
  line-height: 0.92;
  font-weight: 900;
  letter-spacing: 0.02em;
  background: linear-gradient(180deg, #ffffff 30%, #ffd9a0 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  text-shadow: 0 0 40px rgba(240, 162, 58, 0.15);
}
.tagline {
  font-size: clamp(16px, 2vw, 19px);
  line-height: 1.8;
  color: #d4dae8;
  margin: 22px 0 28px;
}
.cta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.cta.center {
  justify-content: center;
  margin-top: 28px;
}
.btn.big {
  font-size: 17px;
  padding: 14px 30px;
  border-radius: 12px;
}
.btn.ghost {
  background: rgba(255, 255, 255, 0.06);
  backdrop-filter: blur(6px);
}
.status {
  margin: 22px 0 0;
  font-size: 13px;
  color: var(--sub);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #3ddc84;
  box-shadow: 0 0 10px #3ddc84;
}

/* ---- 各セクション ---- */
.section {
  max-width: 1120px;
  margin: 0 auto;
  padding: 64px clamp(16px, 4vw, 32px) 24px;
}
.section h2 {
  font-size: 28px;
  margin: 0 0 24px;
}
.section h2::before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 22px;
  margin-right: 12px;
  vertical-align: -2px;
  border-radius: 3px;
  background: linear-gradient(180deg, var(--accent), var(--accent2));
}
.features {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}
.feature {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.04), rgba(255, 255, 255, 0.015));
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 20px;
}
.feature .num {
  color: var(--accent);
  font-weight: 800;
  font-size: 13px;
  letter-spacing: 0.1em;
}
.feature h3 {
  margin: 6px 0 8px;
  font-size: 19px;
}
.feature p {
  margin: 0;
  color: var(--sub);
  line-height: 1.75;
  font-size: 14px;
}
.shots {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
  gap: 16px;
}
@media (max-width: 480px) {
  .shots {
    grid-template-columns: 1fr;
  }
}
figure {
  margin: 0;
}
figure img {
  width: 100%;
  height: auto;
  display: block;
  border-radius: 12px;
  border: 1px solid var(--line);
}
figcaption {
  font-size: 13px;
  color: var(--sub);
  margin-top: 8px;
}
.steps {
  margin: 0 0 20px;
  padding-left: 1.4em;
  line-height: 2;
  color: #d4dae8;
}
.controls {
  margin-top: 8px;
}
footer {
  margin-top: 56px;
  text-align: center;
  color: var(--sub);
  font-size: 12px;
  line-height: 1.8;
  padding: 28px 16px max(28px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
}
@media (max-width: 600px) {
  .links a:not(:last-child) {
    display: none;
  }
}
</style>
