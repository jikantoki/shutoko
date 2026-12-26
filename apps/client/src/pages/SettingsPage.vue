<script setup lang="ts">
/**
 * 設定画面（/settings）。ナンバー・グラフィック・サーバー・オフラインの設定。
 * トップ画面（開始画面）のメニューから入る。
 */
import { RouterLink, useRouter } from 'vue-router'
import { hud, settings } from '../game/state.ts'
import { QUALITY } from '../game/quality.ts'
import PlateEditor from '../components/PlateEditor.vue'
import GraphicsSettings from '../components/GraphicsSettings.vue'
import HornSettings from '../components/HornSettings.vue'
import AutopilotSettings from '../components/AutopilotSettings.vue'
import DeliverySettings from '../components/DeliverySettings.vue'
import ServerSettings from '../components/ServerSettings.vue'
import OfflineSettings from '../components/OfflineSettings.vue'
import ControlsTable from '../components/ControlsTable.vue'
import InputSettings from '../components/InputSettings.vue'
import InstallButton from '../components/InstallButton.vue'
import SiteFooter from '../components/SiteFooter.vue'

// 設定画面ではゲームが動いていないので、変更は保存だけ（次に走るときに反映）
const noop = () => {}
const router = useRouter()
// ベンチマークはプレイ画面で自動運転しながら測るので、そちらへ移って開始する
const goBenchmark = () => router.push({ path: '/play', query: { benchmark: '1' } })
</script>

<template>
  <div class="settings-page">
    <header class="bar">
      <RouterLink to="/" class="logo" title="トップ画面へ">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Kei Drive</span>
      </RouterLink>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <h1>設定</h1>
      <p class="lead">名前・ナンバー・車種などはアカウントに保存され、別の端末でも使えます。画質・音量など端末固有の設定はこの端末に保存されます。変更はその場で保存され、次に走るときに反映されます。</p>

      <!-- 現在値の要約と目次。探す前に「今どうなっているか」と行き先が分かるようにする -->
      <nav class="toc" aria-label="設定の目次">
        <a href="#set-car">車・ナンバー</a>
        <a href="#set-screen">画面<span>画質 {{ settings.quality === 'custom' ? 'カスタム' : QUALITY[settings.quality].label }}</span></a>
        <a href="#set-input">操作</a>
        <a href="#set-sound">音<span>エンジン {{ Math.round(settings.engineVolume * 100) }}%</span></a>
        <a href="#set-work">走行・仕事<span>配達 {{ settings.deliveryEnabled ? '受付中' : '停止中' }}</span></a>
        <a href="#set-net">接続<span>{{ settings.serverUrl ? 'サーバー接続' : 'オフライン' }}</span></a>
      </nav>

      <ul class="links">
        <li><RouterLink to="/account">オンラインアカウント（ログインしてデータを同期）</RouterLink></li>
        <li><RouterLink to="/profile">運転免許証風のプロフィールカードを見る</RouterLink></li>
        <li><RouterLink to="/violations">違反・事故の履歴とランキングを見る{{ hud.violations > 0 || hud.accidents > 0 ? `（今回の走行: 違反 ${hud.violations} 件・交通事故 ${hud.accidents} 件）` : '' }}</RouterLink></li>
      </ul>

      <section id="set-car" class="card">
        <h2>車・ナンバー</h2>
        <PlateEditor embedded />
      </section>

      <section id="set-screen" class="card">
        <h2>画面</h2>
        <GraphicsSettings @apply="noop" @benchmark="goBenchmark" />
      </section>

      <section id="set-input" class="card">
        <h2>操作</h2>
        <h3>キーコンフィグ・ゲームパッド・ハンコン</h3>
        <InputSettings />
        <h3>操作方法（現在の割り当て）</h3>
        <ControlsTable />
      </section>

      <section id="set-sound" class="card">
        <h2>音</h2>
        <HornSettings />
      </section>

      <div class="grid">
        <section id="set-work" class="card">
          <h2>走行・仕事</h2>
          <h3>自動運転</h3>
          <AutopilotSettings />
          <h3>配達</h3>
          <DeliverySettings />
        </section>

        <section id="set-net" class="card">
          <h2>接続</h2>
          <h3>サーバー</h3>
          <ServerSettings @apply="noop" />
          <h3>オフライン（1人用）</h3>
          <OfflineSettings @apply="noop" />
        </section>
      </div>

      <div class="go">
        <RouterLink to="/play" class="btn primary big">走りに行く</RouterLink>
        <InstallButton />
      </div>
    </main>

    <SiteFooter />
  </div>
</template>

<style scoped>
/* 案内標識の言語で統一: 緑の見出し帯・白文字、黄は主操作だけ。グラデーションと影は使わない */
.settings-page {
  min-height: 100vh;
  background: var(--bg);
}
.bar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: max(10px, env(safe-area-inset-top)) 16px 10px;
  background: var(--bg);
  border-bottom: 1px solid var(--line);
}
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: var(--tap);
  color: var(--text);
  text-decoration: none;
  font-weight: 800;
}
.logo img {
  border-radius: var(--radius);
}
main {
  max-width: 1100px;
  margin: 0 auto;
  padding: 24px 16px 40px;
  box-sizing: border-box;
}
h1 {
  margin: 8px 0 4px;
  font-size: 28px;
}
.lead {
  color: var(--sub);
  margin: 0 0 16px;
}
/* 目次は標識の行き先表示のように、現在値つきで並べる */
.toc {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
  gap: 8px;
  margin-bottom: 16px;
}
.toc a {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
  min-height: var(--tap);
  padding: 8px 12px;
  box-sizing: border-box;
  background: var(--sign);
  color: var(--sign-text);
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: var(--radius);
  text-decoration: none;
  font-weight: 700;
  line-height: 1.35;
}
.toc a span {
  font-size: 12px;
  font-weight: 400;
  opacity: 0.85;
  font-variant-numeric: tabular-nums;
}
.links {
  list-style: none;
  margin: 0 0 20px;
  padding: 0;
  border-top: 1px solid var(--line);
}
.links li {
  border-bottom: 1px solid var(--line);
}
.links a {
  display: flex;
  align-items: center;
  min-height: var(--tap);
  padding: 6px 4px;
  box-sizing: border-box;
  color: var(--text);
  text-decoration: none;
  font-variant-numeric: tabular-nums;
}
.links a::after {
  content: '›';
  margin-left: auto;
  color: var(--sub);
}
section.card {
  margin-bottom: 16px;
  scroll-margin-top: 76px;
  min-width: 0;
}
.card > h2 {
  margin: -16px -16px 14px;
  padding: 9px 16px;
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius) var(--radius) 0 0;
  font-size: 17px;
  line-height: 1.4;
}
.card > h3 {
  margin: 22px 0 8px;
  padding-bottom: 4px;
  border-bottom: 2px solid var(--sign);
  font-size: 15px;
}
.card > h3:first-of-type {
  margin-top: 4px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr));
  gap: 16px;
  align-items: start;
}
.grid section.card {
  margin-bottom: 0;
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
}
@media (max-width: 480px) {
  main {
    padding: 16px 12px 32px;
  }
  .card > h2 {
    margin: -16px -16px 12px;
  }
}
</style>
