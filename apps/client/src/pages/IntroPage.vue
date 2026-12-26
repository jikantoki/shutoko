<script setup lang="ts">
/**
 * 紹介ページ（/about）。Google Play 掲載素材（store/google-play/listing.md と
 * スクリーンショット）に合わせた、初めて来た人向けの紹介用ホームページ。
 * トップ（/）はプレイ前の開始画面として残し、こちらは説明とダウンロード導線に寄せる。
 * 画像は掲載素材から縮小・WebP 化したものを public/images/intro/ に置く
 * （元画像は store/google-play/ が正。差し替え時はそちらから作り直す）。
 */
import { RouterLink } from 'vue-router'
import BetaBadge from '../components/BetaBadge.vue'
import SiteFooter from '../components/SiteFooter.vue'

const SHOTS = [
  { src: '/images/intro/01_night_expressway.webp', title: '夜の都市高速を、どこまでも', sub: '本物の地図データで再現した東京の道' },
  { src: '/images/intro/02_tokyo_tower.webp', title: '東京タワーを目指して', sub: 'ランドマークも実際の場所に' },
  { src: '/images/intro/03_night_shinjuku.webp', title: 'ネオンが灯る新宿の街', sub: '店や看板が実際の位置に並ぶ' },
  { src: '/images/intro/04_sunset_skytree.webp', title: '夕暮れのスカイツリー', sub: '朝・昼・夕方・夜と時間が流れる' },
  { src: '/images/intro/05_rainbow_bridge.webp', title: 'レインボーブリッジを渡って', sub: '湾岸エリアまで走れる' },
  { src: '/images/intro/06_day_expressway.webp', title: '街を流れる、たくさんの車', sub: '信号・合流・渋滞まで再現した交通' },
  { src: '/images/intro/07_bike_ginza.webp', title: 'バイクでも走れる', sub: '車種・色・ナンバーを自由にカスタマイズ' },
]

/** listing.md の詳しい説明を、短い箇条書きに整えたもの（文面は素材を尊重する） */
const SECTIONS = [
  {
    title: '本物のデータで作った実在の街',
    points: [
      '範囲は一都三県。高速も下道も、実在の道をそのまま走れます',
      '建物は国土交通省の 3D 都市モデル「PLATEAU」等から約594万棟。近くのビルは屋根の形や屋上の設備まで再現',
      '道路・鉄道・川・お堀・土地利用は OpenStreetMap から自動生成',
      '国土地理院の標高データで、台地や坂道の高低差もそのまま',
      '東京タワー、スカイツリー、レインボーブリッジ、東京駅などのランドマーク',
      '街には店の看板、駐車場、バス停、自販機、施設の案内板が実際の位置に並びます',
    ],
  },
  {
    title: '生きている交通',
    points: [
      'サーバー上で動く約28万台の車が、信号に従い、車線を変え、合流で譲り合います。合流部では自然に渋滞も起きます',
      '自転車やバイクも走り、止まっていればクラクションとパッシングで急かされます',
      'ウィンカー、ハザード、クラクション、パッシングはすべて自分でも操作でき、他のプレイヤーにも見えます',
    ],
  },
  {
    title: '仕事をしてコインを稼ぐ',
    points: [
      '約1分ごとに配達の依頼が届きます。荷物を受け取って届け先まで運転しよう',
      'タクシー車種なら乗客を乗せて目的地へ',
      '5回成功するごとにクエスト達成ボーナス',
      '不定期に開かれる「今から10分以内にここへ来い」の突発イベント',
      '貯めたコインで新しい車種を解放（コインはゲーム内で稼ぐもので、課金での販売はありません）',
    ],
  },
  {
    title: '選べる車とカスタマイズ',
    points: [
      '軽自動車、セダン、スポーツカー、ミニバン、ワンボックス、タクシー、トラック、スーパースポーツ風のバイクなど多数',
      '車体色、装備、ホイール、ナンバープレートを自由に変更。3D プレビューでその場で確認できます',
      '運転免許証風のプロフィールカードも作れます',
    ],
  },
  {
    title: '昼・夜・天気',
    points: [
      'ゲーム内の時刻が流れ、朝焼け、昼、夕暮れ、夜景へと移り変わります',
      '夜は窓の明かり、街灯、店の看板が灯り、営業時間に合わせて点いたり消えたりします',
      '雨の日は路面が濡れて街の光が映り込みます',
    ],
  },
  {
    title: '交通ルールも本格的',
    points: [
      '信号無視、一時不停止、一方通行の逆走、速度超過、駐車違反を記録',
      '事故や違反の履歴とランキングで、安全運転の腕前も比べられます',
      '自動運転モードで、目的地まで車にまかせて景色を眺めることもできます',
    ],
  },
  {
    title: 'オンラインで一緒に走る',
    points: [
      '他のプレイヤーの車が同じ街を走っています',
      '全プレイヤー向けのチャットで声をかけ合えます',
      'アカウントに保存されるので、ブラウザ版やパソコン版でも続きから遊べます',
    ],
  },
  {
    title: '操作',
    points: [
      'タッチ操作、ゲームパッド、ハンドルコントローラーに対応',
      '端末に合わせて画質を自動調整するベンチマーク機能つき',
    ],
  },
]
</script>

<template>
  <div class="intro">
    <header class="hero">
      <nav class="nav">
        <RouterLink to="/" class="logo">
          <img src="/images/intro/icon.webp" alt="" width="34" height="34" />Kei Drive
        </RouterLink>
        <BetaBadge />
        <span class="links">
          <a href="#shots">スクリーンショット</a>
          <a href="#features">特徴</a>
          <a href="#download">遊ぶ・ダウンロード</a>
          <RouterLink to="/view">観覧</RouterLink>
          <RouterLink to="/info">運営情報</RouterLink>
        </span>
      </nav>

      <div class="hero-body">
        <p class="eyebrow">マルチプレイ・オープンワールド</p>
        <h1>Kei Drive</h1>
        <p class="tagline">実在の街を、みんなで走る。</p>
        <p class="lead">
          実在の日本を100km超再現したオープンワールドを、みんなで走るマルチプレイ・ドライブゲーム。
          自分の家まで走って帰れる。配達やタクシーの仕事でコインを稼ぐこともできます。
        </p>
        <p class="lead sub">
          首都高から路地裏の生活道路まで、車が通れる道はすべて走れます。エリアは今後も拡大していきます。
        </p>
        <div class="cta">
          <RouterLink to="/play" class="btn primary big">ブラウザで走る</RouterLink>
          <a href="#download" class="btn ghost big">アプリ版を見る</a>
        </div>
        <p class="note">プレイにはアカウント登録とインターネット接続が必要です。観覧はログインなしで見られます。</p>
      </div>
    </header>

    <main>
      <section id="shots" class="section">
        <h2>スクリーンショット</h2>
        <div class="shots">
          <figure v-for="s in SHOTS" :key="s.src">
            <img :src="s.src" :alt="s.title" loading="lazy" width="1280" height="720" />
            <figcaption><strong>{{ s.title }}</strong><span>{{ s.sub }}</span></figcaption>
          </figure>
        </div>
      </section>

      <section id="features" class="section">
        <h2>特徴</h2>
        <div class="features">
          <article v-for="(s, i) in SECTIONS" :key="s.title" class="feature">
            <span class="num">{{ String(i + 1).padStart(2, '0') }}</span>
            <h3>{{ s.title }}</h3>
            <ul>
              <li v-for="p in s.points" :key="p">{{ p }}</li>
            </ul>
          </article>
        </div>
      </section>

      <section id="download" class="section">
        <h2>遊ぶ・ダウンロード</h2>
        <div class="downloads">
          <article class="download">
            <h3>ブラウザ版</h3>
            <p>インストール不要。そのままブラウザで走れます。ホーム画面に追加するとアプリのように起動できます。</p>
            <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
          </article>
          <article class="download">
            <h3>スマホアプリ版（Android）</h3>
            <p>タッチ操作で横向き・フルスクリーンプレイ。ログイン情報のオートフィルと、リンクからアプリを開く App Links に対応しています。</p>
            <a class="btn ghost" href="https://github.com/jikantoki/shutoko/releases" target="_blank" rel="noopener">
              GitHub Releases で入手
            </a>
          </article>
          <article class="download">
            <h3>Windows 版</h3>
            <p>デスクトップアプリ版。W / A / S / D で運転し、Enter キーでそのまま開始できます。</p>
            <a class="btn ghost" href="https://github.com/jikantoki/shutoko/releases" target="_blank" rel="noopener">
              GitHub Releases で入手
            </a>
          </article>
        </div>
        <p class="note">
          どの形態でもアカウントは共通です。コイン・車種・違反歴はアカウントに保存され、別の端末でも続きから遊べます。
        </p>
        <div class="cta center">
          <RouterLink to="/play" class="btn primary big">走りに行く</RouterLink>
          <RouterLink to="/view" class="btn ghost big">ログインなしで観覧する</RouterLink>
        </div>
      </section>

      <section class="section notes">
        <h2>ご注意・データの出典</h2>
        <ul>
          <li>プレイにはアカウント登録とインターネット接続が必要です</li>
          <li>画面に出る店名・施設名・道路名などは OpenStreetMap 等の公開データに基づくもので、各事業者とは関係ありません</li>
          <li>本作は非公式のファンメイド作品で、実在の道路会社・自動車メーカーとは一切関係ありません</li>
          <li>建物: PLATEAU（国土交通省）／ 道路・鉄道・店など: © OpenStreetMap contributors ／ 標高: 国土地理院 ／ 交通規制: JARTIC</li>
        </ul>
        <p>
          運営: エノキ電気 ENOKI ELECTRONICS（<a href="https://enoki.xyz" target="_blank" rel="noopener">https://enoki.xyz</a>）。
          エノキ電気は皆様からの寄付でプロジェクトを維持しています。
          詳しくは<RouterLink to="/info">運営情報</RouterLink>と<RouterLink to="/credits">クレジット</RouterLink>へ。
        </p>
      </section>
    </main>

    <SiteFooter />
  </div>
</template>

<style scoped>
/* 実物由来の見た目: 案内標識の緑帯＋白文字、黄は主操作（走る）だけ、角は 4px。
   写真の上の暗い帯は文字を読むためのスクリム */
.intro {
  min-height: 100vh;
  min-height: 100dvh;
  overflow-x: clip;
}

/* ---- ヒーロー（実画面の夜景＋左の暗い帯） ---- */
.hero {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 92svh;
  min-height: 92dvh;
  background:
    linear-gradient(90deg, rgba(14, 16, 15, 0.95) 0%, rgba(14, 16, 15, 0.66) 52%, rgba(14, 16, 15, 0.18) 100%),
    linear-gradient(0deg, var(--bg) 0%, rgba(14, 16, 15, 0) 38%),
    url('/images/intro/feature.webp') 72% center / cover no-repeat;
}
.hero::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 120px;
  background: linear-gradient(180deg, rgba(14, 16, 15, 0.8) 0%, rgba(14, 16, 15, 0.45) 55%, rgba(14, 16, 15, 0) 100%);
  pointer-events: none;
}
.nav {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  padding:
    max(10px, env(safe-area-inset-top))
    max(clamp(16px, 4vw, 48px), env(safe-area-inset-right))
    10px
    max(clamp(16px, 4vw, 48px), env(safe-area-inset-left));
}
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: var(--tap);
  font-weight: 800;
  letter-spacing: 0.03em;
  color: #fff;
  text-decoration: none;
  text-shadow: 0 1px 8px rgba(0, 0, 0, 0.85);
  white-space: nowrap;
}
.logo img {
  border-radius: var(--radius);
}
.links {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  font-size: 14px;
  background: rgba(14, 16, 15, 0.8);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0 6px;
}
.links a {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  padding: 0 10px;
  color: var(--text);
  text-decoration: none;
  font-weight: 600;
  white-space: nowrap;
  transition: background-color 0.12s ease;
}
.links a:hover {
  background: var(--surface);
}
.links a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.hero-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  max-width: 1120px;
  margin: 0 auto;
  padding: 32px clamp(16px, 6vw, 64px) 64px;
  box-sizing: border-box;
}
/* ジャンル表示は案内標識の緑帯 */
.eyebrow {
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  /* 案内標識の白い縁取り */
  box-shadow: inset 0 0 0 3px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.9);
}
.eyebrow {
  align-self: flex-start;
  font-weight: 700;
  letter-spacing: 0.08em;
  line-height: 1.5;
  padding: 7px 16px;
  margin: 0 0 16px;
}
h1 {
  margin: 0;
  font-size: clamp(48px, 9vw, 104px);
  line-height: 1;
  font-weight: 900;
  letter-spacing: 0.01em;
  color: #fff;
  text-shadow: 0 2px 18px rgba(0, 0, 0, 0.55);
}
.tagline {
  margin: 14px 0 0;
  font-size: clamp(22px, 4vw, 34px);
  line-height: 1.5;
  font-weight: 800;
  color: #fff;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.8);
}
.lead {
  max-width: 640px;
  font-size: clamp(15px, 2vw, 18px);
  line-height: 1.7;
  color: var(--text);
  margin: 20px 0 0;
  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.85);
}
.lead.sub {
  margin-top: 8px;
  color: var(--sub);
  font-size: clamp(14px, 1.8vw, 16px);
}
.cta {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 28px;
}
.cta.center {
  justify-content: center;
  margin-top: 32px;
}
.btn.big {
  font-size: 17px;
  min-height: 52px;
  padding: 12px 30px;
  border-radius: var(--radius);
}
.btn.ghost {
  color: var(--text);
  background: rgba(14, 16, 15, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: var(--radius);
}
.btn.ghost:hover {
  border-color: rgba(255, 255, 255, 0.6);
  background: var(--surface);
}
.note {
  margin: 16px 0 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--sub);
}

/* ---- セクション ---- */
.section {
  max-width: 1120px;
  margin: 0 auto;
  padding: 56px clamp(16px, 4vw, 32px) 24px;
  box-sizing: border-box;
}
.section h2 {
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  /* 案内標識の白い縁取り */
  box-shadow: inset 0 0 0 3px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.9);
}
.section h2 {
  font-size: 22px;
  line-height: 1.4;
  letter-spacing: 0.04em;
  padding: 10px 18px;
  margin: 0 0 28px;
}
.section a:not(.btn) {
  color: var(--text);
  text-underline-offset: 3px;
}
.shots {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(420px, 100%), 1fr));
  gap: 24px 16px;
}
figure {
  margin: 0;
}
figure img {
  width: 100%;
  height: auto;
  display: block;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  box-sizing: border-box;
}
figcaption {
  margin-top: 8px;
  line-height: 1.7;
  border-left: 3px solid var(--sign);
  padding-left: 10px;
}
figcaption strong {
  display: block;
  font-size: 15px;
}
figcaption span {
  display: block;
  font-size: 13px;
  color: var(--sub);
}
/* 特徴は均一カードでなく、番号札＋罫区切りの行で出す */
.features {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(460px, 100%), 1fr));
  column-gap: 44px;
}
.feature {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  column-gap: 14px;
  border-top: 1px solid var(--line);
  padding: 20px 0 22px;
}
.feature .num {
  grid-row: span 2;
  align-self: start;
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  font-weight: 800;
  font-size: 13px;
  line-height: 32px;
  text-align: center;
}
.feature h3 {
  margin: 2px 0 8px;
  font-size: 18px;
  line-height: 1.5;
}
.feature ul {
  grid-column: 2;
  margin: 0;
  padding-left: 1.25em;
  line-height: 1.7;
  color: var(--text);
  font-size: 14px;
}
.feature li {
  margin: 5px 0;
}
/* 形態の選択はカードでなく、緑の上罫で区切る3列 */
.downloads {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  gap: 28px 36px;
}
.download {
  border-top: 3px solid var(--sign);
  padding-top: 18px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
.download h3 {
  margin: 0;
  font-size: 18px;
  line-height: 1.5;
}
.download p {
  margin: 0;
  flex: 1;
  color: var(--sub);
  line-height: 1.7;
  font-size: 14px;
}
.notes ul {
  margin: 0;
  padding-left: 1.25em;
  line-height: 1.7;
  color: var(--text);
  font-size: 14px;
}
.notes li {
  margin: 5px 0;
}
.notes p {
  line-height: 1.7;
  color: var(--text);
  font-size: 14px;
}

/* ---- 狭い画面・縦画面 ---- */
@media (max-width: 860px) {
  .hero {
    min-height: 0;
    background:
      linear-gradient(180deg, rgba(14, 16, 15, 0.72) 0%, rgba(14, 16, 15, 0.9) 62%, var(--bg) 100%),
      url('/images/intro/feature.webp') 68% center / cover no-repeat;
  }
  .hero-body {
    padding: 24px 16px 48px;
  }
  .links a:not(:last-child) {
    display: none;
  }
  .section {
    padding-top: 44px;
  }
}
@media (max-width: 560px) {
  .nav {
    gap: 8px;
  }
  .links {
    padding: 0 2px;
  }
  .links a {
    padding: 0 8px;
  }
  .cta .btn {
    flex: 1 1 100%;
  }
}
</style>
