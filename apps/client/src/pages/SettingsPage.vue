<script setup lang="ts">
/**
 * 設定画面（/settings）。ナンバー・グラフィック・サーバー・オフラインの設定。
 * アプリ（Android・Windows）ではこの画面から始まる。
 */
import { RouterLink, useRouter } from 'vue-router'
import { hud } from '../game/state.ts'
import { isNativeApp } from '../platform.ts'
import PlateEditor from '../components/PlateEditor.vue'
import GraphicsSettings from '../components/GraphicsSettings.vue'
import HornSettings from '../components/HornSettings.vue'
import AutopilotSettings from '../components/AutopilotSettings.vue'
import DeliverySettings from '../components/DeliverySettings.vue'
import ServerSettings from '../components/ServerSettings.vue'
import OfflineSettings from '../components/OfflineSettings.vue'
import ControlsTable from '../components/ControlsTable.vue'
import InstallButton from '../components/InstallButton.vue'

const native = isNativeApp()
// 設定画面ではゲームが動いていないので、変更は保存だけ（次に走るときに反映）
const noop = () => {}
const router = useRouter()
// ベンチマークはプレイ画面で自動運転しながら測るので、そちらへ移って開始する
const goBenchmark = () => router.push({ path: '/play', query: { benchmark: '1' } })
</script>

<template>
  <div class="settings-page">
    <header class="bar">
      <component :is="native ? 'span' : RouterLink" to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Shutoko Drive</span>
      </component>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <h1>設定</h1>
      <p class="lead">名前・ナンバー・車種などはアカウントに保存され、別の端末でも使えます。画質・音量など端末固有の設定はこの端末に保存されます。</p>
      <div v-if="hud.violations > 0 || hud.accidents > 0" class="lead small">今回の走行の違反：{{ hud.violations }} 件・交通事故：{{ hud.accidents }} 件</div>
      <p class="lead small"><RouterLink to="/account">オンラインアカウント（ログインしてデータを同期）</RouterLink></p>
      <p class="lead small"><RouterLink to="/profile">運転免許証風のプロフィールカードを見る</RouterLink></p>
      <p class="lead small"><RouterLink to="/violations">違反・事故の履歴とランキングを見る</RouterLink></p>

      <div class="grid">
        <section class="card plate">
          <h2>プレイヤー名・車・ナンバー</h2>
          <PlateEditor embedded />
        </section>

        <section class="card">
          <h2>クラクション</h2>
          <HornSettings />
        </section>

        <section class="card">
          <h2>自動運転</h2>
          <AutopilotSettings />
        </section>

        <section class="card">
          <h2>配達</h2>
          <DeliverySettings />
        </section>

        <section class="card">
          <h2>グラフィック</h2>
          <GraphicsSettings @apply="noop" @benchmark="goBenchmark" />
        </section>

        <section class="card">
          <h2>サーバー</h2>
          <ServerSettings @apply="noop" />
        </section>

        <section class="card">
          <h2>オフライン（1人用）</h2>
          <OfflineSettings @apply="noop" />
        </section>

        <section class="card wide">
          <h2>操作方法</h2>
          <ControlsTable />
        </section>
      </div>

      <div class="go">
        <RouterLink to="/play" class="btn primary big">走りに行く</RouterLink>
        <InstallButton />
      </div>
    </main>

    <footer>
      建物: <a href="https://www.mlit.go.jp/plateau/" target="_blank" rel="noopener">PLATEAU</a>（国土交通省） /
      道路・信号: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors<br />
      制作: <a href="https://enoki.xyz" target="_blank" rel="noopener">エノキ電気 ENOKI ELECTRONICS</a>
    </footer>
  </div>
</template>

<style scoped>
.settings-page {
  min-height: 100vh;
  background:
    radial-gradient(1200px 500px at 80% -10%, rgba(240, 162, 58, 0.12), transparent 60%),
    radial-gradient(900px 500px at 0% 0%, rgba(80, 110, 220, 0.12), transparent 60%),
    var(--bg);
}
.bar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: max(10px, env(safe-area-inset-top)) 16px 10px;
  background: rgba(5, 7, 15, 0.8);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--line);
}
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--text);
  text-decoration: none;
  font-weight: 800;
  letter-spacing: 0.02em;
}
.logo img {
  border-radius: 6px;
}
main {
  max-width: 1100px;
  margin: 0 auto;
  padding: 24px 16px 40px;
}
h1 {
  margin: 8px 0 4px;
  font-size: 28px;
}
.lead {
  color: var(--sub);
  margin: 0 0 20px;
}
.lead.small {
  margin-top: -12px;
  font-size: 13px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 16px;
}
.card.wide {
  grid-column: 1 / -1;
}
.go {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: center;
  margin-top: 28px;
}
.btn.big {
  font-size: 18px;
  padding: 14px 40px;
  border-radius: 12px;
}
footer {
  text-align: center;
  color: var(--sub);
  font-size: 12px;
  line-height: 1.8;
  padding: 24px 16px max(24px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
}
</style>
