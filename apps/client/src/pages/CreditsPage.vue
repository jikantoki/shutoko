<script setup lang="ts">
/**
 * クレジット（/credits）。データ・素材の出典をまとめる。未ログインでも見られる。
 * 外部3D素材は導入済み・未導入の別を正確に書く（導入したら表現を更新する）。
 */
import { RouterLink } from 'vue-router'
import SiteFooter from '../components/SiteFooter.vue'
</script>

<template>
  <div class="credits-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Kei Drive</span>
      </RouterLink>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <h1>クレジット</h1>
      <p class="lead">このゲームで使っているデータと素材の出典です。</p>

      <section class="card">
        <h2>3D素材</h2>
        <p>
          街路樹などの3DモデルやPBRテクスチャの出典として、
          <a href="https://3d.freegameui.net/" target="_blank" rel="noopener">Free Game 3D Assets</a>
          （https://3d.freegameui.net/）の素材を使っています（街路樹モデルは導入済み。
          その他の要素は手続き生成のままです）。導入した素材の個別記録は
          ライセンス台帳（apps/client/public/assets/LICENSES.md）に残しています。
        </p>
        <ul class="notes">
          <li>同サイトの素材はすべて CC0 1.0（パブリックドメイン）で配布されており、商用利用・改変・再配布が可能で、クレジット表記は不要とされています。このページの記載は任意の出典表示です</li>
          <li>同サイトの素材は生成AIを使って作成され、人が確認して承認したものだけが公開されていると案内されています</li>
          <li>ライセンスの詳細: <a href="https://3d.freegameui.net/license" target="_blank" rel="noopener">https://3d.freegameui.net/license</a></li>
        </ul>
      </section>

      <section class="card">
        <h2>地図・建物データ</h2>
        <ul class="notes">
          <li>建物: <a href="https://www.mlit.go.jp/plateau/" target="_blank" rel="noopener">PLATEAU</a>（国土交通省の3D都市モデル）</li>
          <li>道路・鉄道・水面・土地利用・店・信号など: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors</li>
          <li>地形: 国土地理院の標高タイル（DEM5A）</li>
          <li>建物の色: <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>の地理院タイル「全国最新写真（シームレス）」を加工して作成（航空写真から建物ごとの平均色だけを算出し、壁と屋根の色に使っています）</li>
          <li>交通規制: JARTIC（日本道路交通情報センター）の交通規制情報</li>
        </ul>
      </section>
    </main>

    <SiteFooter />
  </div>
</template>

<style scoped>
/* 案内ページは装飾の光を敷かず、標識の緑帯の見出しと罫区切りで読ませる */
.credits-page {
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--bg);
  overflow-x: clip;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  max-width: 720px;
  margin: 0 auto;
  padding: max(10px, env(safe-area-inset-top)) 16px 10px;
  box-sizing: border-box;
}
.logo {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  min-height: var(--tap);
  color: var(--text);
  text-decoration: none;
  font-weight: 700;
  white-space: nowrap;
}
.logo img {
  border-radius: var(--radius);
}
main {
  max-width: 720px;
  margin: 0 auto;
  padding: 8px 16px 24px;
  box-sizing: border-box;
}
h1 {
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  /* 案内標識の白い縁取り */
  box-shadow: inset 0 0 0 3px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.9);
}
h1 {
  margin: 12px 0 8px;
  font-size: 24px;
  line-height: 1.4;
  letter-spacing: 0.04em;
  padding: 12px 18px;
}
/* 共通 .card の面と影を消し、罫で区切る節にする */
.card {
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 22px 0 8px;
}
.card h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 10px;
  font-size: 19px;
  line-height: 1.5;
}
.card h2::before {
  content: '';
  flex: none;
  width: 4px;
  height: 20px;
  background: var(--sign);
}
.card p,
.card li {
  line-height: 1.7;
  color: var(--text);
}
.card p {
  margin: 10px 0;
}
/* 黄は主操作だけ。本文リンクは白文字＋下線 */
main a:not(.btn) {
  color: var(--text);
  text-underline-offset: 3px;
  overflow-wrap: anywhere;
}
main a:not(.btn):hover {
  text-decoration-thickness: 2px;
}

.lead {
  margin: 14px 2px 6px;
  color: var(--sub);
  line-height: 1.7;
}
.notes {
  margin: 0;
  padding-left: 1.25em;
  line-height: 1.7;
  color: var(--text);
  overflow-wrap: anywhere;
}
.notes li {
  margin: 6px 0;
}
</style>
