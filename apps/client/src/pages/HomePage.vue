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
          <a href="#coins">配達とコイン</a>
          <RouterLink to="/account">アカウント</RouterLink>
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
        <p class="status">プレイにはアカウント登録・ログインが必要です（コインや違反歴はアカウントに保存され、別の端末でも続きから遊べます）。観覧はログインなしで見られます。</p>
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
        <li><strong>アカウント登録・ログイン</strong>　プレイにはログインが必要です。コイン・購入済み車種・違反歴はアカウントに保存されます。</li>
        <li><strong>設定でナンバーを決める</strong>　地名・ひらがな・番号、車の色を選びます。</li>
        <li><strong>「今すぐ走る」</strong>　都心環状線の上からスタート。右上のミニマップで現在地がわかります。</li>
        <li><strong>流れに乗って走る</strong>　速度違反は一般道で制限速度+30km/h以上、高速道路で+40km/h以上のときだけ数えられます（赤切符のみ取り締まるイメージなので、流れに乗る程度の超過は違反になりません）。自動運転も制限速度+15km/h程度で流れに乗って走ります。</li>
        <li><strong>配達でコインを稼ぐ</strong>　約1分ごとに届く依頼を受注して配達すると、コインがもらえます（下の「配達とコイン」）。</li>
      </ol>
      <div class="card controls">
        <ControlsTable />
      </div>
      <div class="cta center">
        <RouterLink to="/play" class="btn primary big">今すぐ走る</RouterLink>
      </div>
    </section>

    <section id="coins" class="section">
      <h2>配達とコイン</h2>
      <!-- 長文だと読むのが疲れるため、短い箇条書きにする -->
      <div class="coin-groups">
        <div class="coin-group">
          <h3>依頼と配達</h3>
          <ul class="points">
            <li>約1分ごとに配達の依頼が届く</li>
            <li>受注は法定遵守（Yキー）かタイムアタック（Uキー）、拒否はNキー</li>
            <li>集荷は近くの下道、配達先は地図の範囲内ならどこでも（距離の上限なし）</li>
            <li>集荷・配達地点は地図とミニマップに表示</li>
            <li>目的地の近くで2秒止まると集荷・配達が完了</li>
            <li>受注中は地図ジャンプ不可。キャンセルにペナルティなし</li>
            <li>依頼が不要なら設定で配送の受注をオフにできる</li>
          </ul>
        </div>
        <div class="coin-group">
          <h3>コインの稼ぎ方</h3>
          <ul class="points">
            <li><strong>基本報酬</strong>: 経路1kmあたり1000コイン（必ずもらえる）</li>
            <li><strong>法定遵守</strong>: ボーナス最大+300%。違反1回ごとに-5%</li>
            <li><strong>タイムアタック</strong>: 見込み時間より速いほどボーナス（最大+200%）</li>
            <li><strong>自動運転</strong>を使うと報酬は合計70%</li>
            <li><strong>タクシー仕事</strong>: タクシー車種のみ／安全運転モードのみ／基本報酬は配達の3倍</li>
            <li><strong>クエスト</strong>: 配達＋タクシー5回成功ごとに+5000コイン</li>
            <li><strong>運転中</strong>: 1分で1コイン（時速20km超の手動運転のみ）</li>
            <li><strong>抜き打ちイベント</strong>: 30分に1回。10分以内に半径100mへ入れば1000〜5000コイン</li>
            <li class="indent">場所は地図とピンクのビーコン。期間中のジャンプは対象外</li>
          </ul>
        </div>
        <div class="coin-group">
          <h3>使い道と減り方</h3>
          <ul class="points">
            <li><strong>初期コイン</strong>: 新規アカウントに1000コイン</li>
            <li><strong>車両購入</strong>: 軽自動車は最初から解放、その他は1車種1000コイン</li>
            <li class="indent">未購入でも3Dプレビュー可。残高不足では購入不可</li>
            <li><strong>高速料金</strong>: 降りたとき直線1kmあたり100コイン</li>
            <li><strong>地図ジャンプ</strong>: 1回200コイン</li>
            <li class="indent">高速→下道は降りたことにして精算、下道→高速は入場したことになる</li>
            <li><strong>ホーン</strong>: 1回1コイン（押しっぱなしは1回分）</li>
            <li><strong>チャット</strong>: 「/」キーで入力、Enterで送信。1回5コイン、送信後60秒送れない</li>
            <li>残高はマイナスになることもある</li>
          </ul>
        </div>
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
/* 配達とコインの説明は長文を避けて箇条書きにする */
.coin-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
  gap: 8px 32px;
  color: #d4dae8;
}
.coin-group h3 {
  font-size: 17px;
  margin: 12px 0 8px;
  color: #ffd88a;
}
ul.points {
  margin: 0 0 16px;
  padding-left: 1.25em;
  line-height: 1.75;
}
ul.points li {
  margin: 3px 0;
}
ul.points li.indent {
  margin-left: 1em;
  list-style: circle;
  font-size: 0.92em;
  color: var(--sub);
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
