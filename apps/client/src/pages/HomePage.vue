<script setup lang="ts">
/**
 * トップ画面・プレイ前の開始画面（/）。リリース形態で出し分ける。
 *   - ブラウザ版: 縦画面でも使える紹介＋開始画面。下に特徴・遊び方・配達とコイン
 *   - スマホアプリ版（Capacitor）: 全画面のタッチメニュー。横向きプレイへ誘導
 *   - Windows 版（Electron）: デスクトップアプリらしいランチャー画面。キー操作の案内付き
 * どの形態でもログイン必須・自動同期と、運営情報・規約への導線は共通。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import BetaBadge from '../components/BetaBadge.vue'
import ControlsTable from '../components/ControlsTable.vue'
import InstallButton from '../components/InstallButton.vue'
import SiteFooter from '../components/SiteFooter.vue'
import InviteDialog from '../components/InviteDialog.vue'
import { account, restoreAccount } from '../game/account.ts'
import { checkAdminAccess } from '../game/adminSession.ts'
import { formatPlateText } from '@shutoko/shared'
import { settings } from '../game/state.ts'
import { isSmartphone, isTouchDevice, platformKind } from '../platform.ts'
import { classifyHealth, maintenanceText, updateRequiredText, type HealthCheck } from '../game/connectionStatus.ts'

const kind = platformKind()
const isBrowser = kind === 'browser'
const isMobileApp = kind === 'mobile-app'
const isWindowsApp = kind === 'windows-app'
const touch = isTouchDevice()
const smartphone = isSmartphone()

const PLATFORM_LABEL = {
  browser: smartphone ? 'ブラウザ版（スマホ）' : 'ブラウザ版',
  'mobile-app': 'スマホアプリ版',
  'windows-app': 'Windows 版',
}[kind]

const QUALITY_LABEL: Record<string, string> = {
  low: '低',
  mid: '中',
  high: '高',
  ultra: '最高',
  custom: 'カスタム',
}

const router = useRouter()
/** サーバー状態の切り分け結果（稼働中／メンテナンス中／更新が必要。判定できなければ null） */
const server = ref<HealthCheck | null>(null)
const accountChecked = ref(false)
/** 管理画面（/admin・/analysis）に入れるアカウントか。入れる場合だけ導線を出す */
const canAdmin = ref(false)
/** 招待コードのダイアログを開いているか */
const inviteOpen = ref(false)

const plateText = computed(() => formatPlateText(settings.plate, settings.carModel))

/** プレイ開始。未ログインならルーター側でログイン画面へ回る（戻り先は /play） */
function start() {
  void router.push('/play')
}

function reloadPage() {
  location.reload()
}

function onKeydown(e: KeyboardEvent) {
  // Windows 版・パソコンのブラウザでは Enter でそのまま開始できる
  if (e.key === 'Enter' && !touch) start()
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  // ログイン状態をトップに出す（失敗しても開始ボタンは使える。/play 側で改めて確認する）
  try {
    await restoreAccount()
  } catch {
    // 理由はアカウント画面で出す
  }
  accountChecked.value = true
  // 管理画面はゲームサーバーと同じアドレスで開く前提（Cookie の都合）のため、
  // 導線はブラウザ版だけに出す。判定は ADMIN_USERS（サーバー確認）で、
  // アカウント側の role=admin とは別。確認できるまでは出さない
  if (isBrowser && account.loggedIn) {
    void checkAdminAccess().then((ok) => {
      canAdmin.value = ok
    })
  }
  // サーバーの様子を切り分けて出す。通信できない場合はメンテナンス中、
  // 通信できても規格が合わない場合は更新案内にする（connectionStatus.ts）。
  // ブラウザ版はこのページを配信しているサーバー、アプリ版は設定の接続先を見る。
  // アプリ版で接続先が空（オフライン・1人用）のときは出さない
  const healthUrl = isBrowser
    ? '/health'
    : settings.serverUrl.trim()
      ? `${settings.serverUrl.trim().replace(/^ws(s?):\/\//, 'http$1://').replace(/\/+$/, '')}/health`
      : ''
  if (!healthUrl) return
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(5000) })
    const data = (await res.json().catch(() => null)) as unknown
    const checked = classifyHealth(res.status, data)
    // 判定できない場合（開発サーバー等）は何も出さない
    server.value = checked.state === 'unknown' ? null : checked
  } catch {
    server.value = { state: 'maintenance', reason: 'サーバーに接続できません' }
  }
})

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

const FEATURES = [
  { title: '一都三県を走れる', text: 'OpenStreetMap の道路網から、一都三県の高速も下道も自動で組み立て。実在の道をそのまま走れる。' },
  { title: 'PLATEAU の街並み', text: '国土交通省の3D都市モデル等から約594万棟。夜は窓にひとつずつ明かりが灯る。' },
  { title: '渋滞する MOB', text: 'サーバーで約28万台が自動運転。JCT の合流や信号で、本当に渋滞が起きる。' },
  { title: '好きなナンバーで', text: '地名・分類番号・ひらがな・番号を自由に。ほかのプレイヤーにもそのまま見える。' },
  { title: '配達とタクシー', text: '依頼を受注して配達・送迎するとコインがもらえる。受注するとナビが自動でセットされる。' },
  { title: 'どこでも走れる', text: 'ブラウザ・スマホアプリ・Windows に対応。アカウントでコインや車種が同期される。' },
]

// /about（紹介ページ）と同じ最新の掲載素材（public/images/intro/）を使う
const SHOTS = [
  { src: '/images/intro/01_night_expressway.webp', caption: '夜の都市高速を、どこまでも。本物の地図データで再現した東京の道' },
  { src: '/images/intro/04_sunset_skytree.webp', caption: '夕暮れのスカイツリー。朝・昼・夕方・夜と時間が流れる' },
  { src: '/images/intro/06_day_expressway.webp', caption: '街を流れる、たくさんの車。信号・合流・渋滞まで再現した交通' },
  { src: '/images/intro/05_rainbow_bridge.webp', caption: 'レインボーブリッジを渡って。湾岸エリアまで走れる' },
]

/** 形態ごとの短い案内（長文にせず箇条書き） */
const HINTS: Record<typeof kind, string[]> = {
  browser: smartphone
    ? ['プレイ画面は横向き・フルスクリーンで開きます', '画質は「低」から始まります（設定で上げられます）', 'ホーム画面に追加するとアプリのように起動できます']
    : ['プレイにはアカウント登録・ログインが必要です', 'コイン・車種・違反歴はアカウントに保存されます', '観覧はログインなしで見られます'],
  'mobile-app': [
    'プレイ画面は横向き・フルスクリーンで開きます',
    '操作は画面のタッチボタン（アクセル・ブレーキ・ハンドル）',
    '画質は「低」から始まります（設定で上げられます）',
  ],
  'windows-app': [
    'W / A / S / D で運転、Space でサイドブレーキ',
    'M で地図、C で視点切り替え、R で道路に戻る',
    'Enter キーでも開始できます',
  ],
}
</script>

<template>
  <div class="home" :class="[`kind-${kind}`, { touch, smartphone }]">
    <!-- ===== 開始画面（全形態共通の骨格、見た目と案内を形態で変える） ===== -->
    <header class="hero">
      <nav class="nav" :class="{ 'has-admin': canAdmin }">
        <span class="logo"><img src="/icons/icon-192.png" alt="" width="30" height="30" />Kei Drive</span>
        <BetaBadge />
        <span class="badge">{{ PLATFORM_LABEL }}</span>
        <span v-if="isBrowser" class="links">
          <RouterLink to="/about">紹介</RouterLink>
          <a href="#features">特徴</a>
          <a href="#howto">遊び方</a>
          <a href="#coins">配達とコイン</a>
          <RouterLink to="/view">観覧</RouterLink>
          <RouterLink to="/stats">サーバー状況</RouterLink>
          <template v-if="canAdmin">
            <RouterLink to="/admin">管理画面</RouterLink>
            <RouterLink to="/analysis">アクセス統計</RouterLink>
          </template>
          <RouterLink to="/info">運営情報</RouterLink>
        </span>
      </nav>

      <div class="hero-body">
        <div class="title-block">
          <p class="eyebrow">
            実在の街を、みんなで走る。
          </p>
          <h1>KEI<br />DRIVE</h1>
          <p class="tagline">
            実在の街並みと、本物の道路網。<br />
            自分の家まで帰れる、オープンワールド。
          </p>
          <ul class="hints">
            <li v-for="h in HINTS[kind]" :key="h">{{ h }}</li>
          </ul>
          <p v-if="server?.state === 'online'" class="status">
            <span class="dot" />サーバー稼働中 ・ {{ server.players }} 人が走行中 ・ MOB
            {{ server.vehicles.toLocaleString() }} 台
            <template v-if="server.time"> ・ ゲーム内 {{ server.time }}</template>
          </p>
          <p v-else-if="server?.state === 'maintenance'" class="status warn" role="status">
            {{ maintenanceText(server.reason) }}
          </p>
          <p v-else-if="server?.state === 'update-required'" class="status warn" role="status">
            {{ updateRequiredText(kind, server.serverProtocol, server.minProtocol) }}
            <button v-if="isBrowser" type="button" class="btn status-reload" @click="reloadPage">再読み込みして更新</button>
          </p>
        </div>

        <!-- プレイ前のメニュー -->
        <section class="menu" aria-label="プレイ前のメニュー">
          <div class="driver">
            <div class="driver-main">
              <span class="driver-name">{{ settings.playerName }}</span>
              <span class="plate">{{ plateText }}</span>
            </div>
            <div class="driver-sub">
              <template v-if="!accountChecked">ログイン状態を確認中…</template>
              <template v-else-if="account.loggedIn">
                ログイン中（{{ account.user?.playerName }}）・画質 {{ QUALITY_LABEL[settings.quality] }}
              </template>
              <template v-else>未ログイン・画質 {{ QUALITY_LABEL[settings.quality] }}</template>
            </div>
          </div>

          <button type="button" class="btn primary start" @click="start">
            {{ accountChecked && !account.loggedIn ? 'ログインして走る' : '走りに行く' }}
            <span v-if="isWindowsApp || (isBrowser && !touch)" class="key">Enter</span>
          </button>
          <p v-if="accountChecked && !account.loggedIn" class="menu-note">
            プレイにはアカウント登録・ログインが必要です。コインや違反歴はアカウントに保存され、別の端末でも続きから遊べます。
          </p>

          <nav class="menu-grid" aria-label="メニュー">
            <RouterLink to="/settings" class="menu-item">
              <strong>車・ナンバー・設定</strong><span>車種、ナンバー、画質、音量</span>
            </RouterLink>
            <RouterLink to="/account" class="menu-item">
              <strong>アカウント</strong><span>{{ account.loggedIn ? 'ログイン中・同期の状態' : '登録・ログイン' }}</span>
            </RouterLink>
            <button v-if="account.loggedIn" type="button" class="menu-item" @click="inviteOpen = true">
              <strong>招待コード</strong><span>友達を招待してコインをもらう</span>
            </button>
            <RouterLink to="/profile" class="menu-item">
              <strong>プロフィール</strong><span>運転免許証風カード</span>
            </RouterLink>
            <RouterLink to="/violations" class="menu-item">
              <strong>違反・事故履歴</strong><span>履歴とランキング</span>
            </RouterLink>
            <RouterLink to="/view" class="menu-item">
              <strong>観覧</strong><span>ログインなしで全体地図を見る</span>
            </RouterLink>
            <RouterLink to="/info" class="menu-item">
              <strong>運営情報</strong><span>運営者・寄付・規約へのリンク</span>
            </RouterLink>
            <template v-if="canAdmin">
              <RouterLink to="/admin" class="menu-item">
                <strong>管理画面</strong><span>サーバー管理・設定（管理者のみ）</span>
              </RouterLink>
              <RouterLink to="/analysis" class="menu-item">
                <strong>アクセス統計</strong><span>アナリティクス（管理者のみ）</span>
              </RouterLink>
            </template>
          </nav>

          <div v-if="isBrowser" class="install">
            <InstallButton />
          </div>
        </section>
      </div>
    </header>

    <!-- ===== ブラウザ版だけの紹介セクション（アプリ版は開始画面で完結） ===== -->
    <template v-if="isBrowser">
      <!-- 実画面を先に見せ、その直後に機能の説明を置く（羅列カードにしない） -->
      <section id="features" class="section">
        <h2>特徴</h2>
        <div class="shots">
          <figure v-for="s in SHOTS" :key="s.src">
            <img :src="s.src" :alt="s.caption" loading="lazy" width="1280" height="720" />
            <figcaption>{{ s.caption }}</figcaption>
          </figure>
        </div>
        <div class="features">
          <article v-for="(f, i) in FEATURES" :key="f.title" class="feature">
            <span class="num">{{ String(i + 1).padStart(2, '0') }}</span>
            <h3>{{ f.title }}</h3>
            <p>{{ f.text }}</p>
          </article>
        </div>
      </section>

      <section id="howto" class="section">
        <h2>遊び方</h2>
        <ol class="steps">
          <li><strong>アカウント登録・ログイン</strong>　プレイにはログインが必要です。コイン・購入済み車種・違反歴はアカウントに保存されます。</li>
          <li><strong>設定でナンバーを決める</strong>　地名・ひらがな・番号、車の色を選びます。</li>
          <li><strong>「走りに行く」</strong>　首都高の上からスタート。右上のミニマップで現在地がわかります。スマホでは横向き・フルスクリーンで開きます。</li>
          <li><strong>流れに乗って走る</strong>　速度違反は一般道で制限速度+30km/h以上、高速道路で+40km/h以上のときだけ数えられます。一時停止は時速10km以下まで落として通過すれば違反になりません。</li>
          <li><strong>配達でコインを稼ぐ</strong>　約1分ごとに届く依頼を受注すると、集荷場所へのナビが自動でセットされます。</li>
          <li><strong>ナビ案内</strong>　地図で場所をクリックして「ここまで案内」を選ぶと、道路上に青いコースと次の曲がり角が表示されます。</li>
        </ol>
        <div class="card controls">
          <ControlsTable />
        </div>
        <div class="cta center">
          <button type="button" class="btn primary big" @click="start">走りに行く</button>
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
              <li>受注すると集荷場所へ、集荷完了で配達先へナビが自動セット</li>
              <li>集荷は近くの下道、配送先は集荷から経路20kmまで</li>
              <li>目的地の近くで2秒止まると集荷・配達が完了</li>
              <li>受注中は地図ジャンプ不可。キャンセルにペナルティなし</li>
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
            </ul>
          </div>
          <div class="coin-group">
            <h3>使い道と減り方</h3>
            <ul class="points">
              <li><strong>初期コイン</strong>: 新規アカウントに1000コイン</li>
              <li><strong>車両購入</strong>: 軽自動車と原付は最初から解放、その他は1車種30,000コイン</li>
              <li><strong>招待コード</strong>: 新規登録時に入れると即時100,000コイン。招待した人は、友達が累計100km走行した時点で200,000コイン</li>
              <li><strong>高速料金</strong>: 降りたとき直線1kmあたり首都高100コイン・それ以外の高速は25コイン</li>
              <li><strong>地図ジャンプ</strong>: 1回200コイン</li>
              <li><strong>ホーン</strong>: 1回1コイン（押しっぱなしは1回分）</li>
              <li><strong>チャット</strong>: 「/」キーで入力、Enterで送信。1回5コイン、送信後60秒送れない</li>
              <li>残高はマイナスになることもある</li>
            </ul>
          </div>
        </div>
      </section>
    </template>

    <InviteDialog v-if="inviteOpen" @close="inviteOpen = false" />
    <SiteFooter />
  </div>
</template>

<style scoped>
/* 実物由来の見た目: アスファルトの黒、案内標識の緑帯＋白文字、
   軽ナンバーの黄は主操作（走る）だけ、角は標識の 4px。
   写真の上の暗い帯は文字を読むためのスクリムで、装飾の色グラデーションではない */
.home {
  min-height: 100vh;
  min-height: 100dvh;
  overflow-x: clip;
}

/* ---- 開始画面 ---- */
.hero {
  position: relative;
  min-height: 100svh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background:
    linear-gradient(90deg, rgba(14, 16, 15, 0.94) 0%, rgba(14, 16, 15, 0.62) 55%, rgba(14, 16, 15, 0.18) 100%),
    linear-gradient(0deg, var(--bg) 0%, rgba(14, 16, 15, 0) 35%),
    url('/images/intro/feature.webp') 72% center / cover no-repeat;
}
/* 上部ナビの可読性: 背景画像の明るい窓に白文字が埋もれないよう、上端に暗い帯を重ねる */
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
  text-shadow: 0 1px 8px rgba(0, 0, 0, 0.85);
  white-space: nowrap;
}
.logo img {
  border-radius: var(--radius);
}
/* 形態の表示は装飾バッジにせず、縁取りだけの表示板にする */
.badge {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  background: rgba(14, 16, 15, 0.72);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 4px 8px;
  white-space: nowrap;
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
.links a:focus-visible,
.menu-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.hero-body {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(320px, 460px);
  align-items: center;
  gap: clamp(20px, 4vw, 56px);
  padding: 24px clamp(16px, 6vw, 96px) 56px;
  box-sizing: border-box;
  width: 100%;
  max-width: 1440px;
  margin: 0 auto;
}
/* サブタイトルは案内標識の緑帯に白文字で出す */
.eyebrow {
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  /* 案内標識の白い縁取り */
  box-shadow: inset 0 0 0 3px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.9);
}
.eyebrow {
  display: inline-block;
  font-weight: 700;
  letter-spacing: 0.08em;
  line-height: 1.5;
  padding: 7px 16px;
  margin: 0 0 16px;
}
h1 {
  margin: 0;
  font-size: clamp(52px, 9vw, 116px);
  line-height: 0.95;
  font-weight: 900;
  letter-spacing: 0.02em;
  color: #fff;
  text-shadow: 0 2px 18px rgba(0, 0, 0, 0.55);
}
.tagline {
  font-size: clamp(16px, 2vw, 19px);
  line-height: 1.7;
  color: var(--text);
  margin: 20px 0 14px;
  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.8);
}
.hints {
  margin: 0;
  padding-left: 1.25em;
  line-height: 1.7;
  color: var(--sub);
  font-size: 14px;
}
.hints li {
  margin: 2px 0;
}
.status {
  margin: 18px 0 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--sub);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
/* 稼働していない状態は表示板として出し、色だけで伝えない */
.status.warn {
  color: var(--text);
  background: rgba(14, 16, 15, 0.88);
  border: 1px solid var(--line);
  border-left: 4px solid var(--danger);
  border-radius: var(--radius);
  padding: 10px 12px;
  overflow-wrap: anywhere;
}
.status-reload {
  margin-left: 8px;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ok);
  flex: none;
}

/* ---- プレイ前のメニュー（浮いたカードでなく、罫で区切る一覧） ---- */
.menu {
  background: rgba(22, 25, 22, 0.96);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 20px;
  box-sizing: border-box;
}
.driver {
  margin-bottom: 16px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}
.driver-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.driver-name {
  font-size: 20px;
  font-weight: 800;
  overflow-wrap: anywhere;
}
.plate {
  font-weight: 800;
  letter-spacing: 0.06em;
  background: #f2f3ee;
  color: #17251c;
  border: 1px solid rgba(0, 0, 0, 0.35);
  border-radius: var(--radius);
  padding: 5px 10px;
  font-size: 15px;
  white-space: nowrap;
}
.driver-sub {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--sub);
}
/* 黄はこの主操作だけ */
.start {
  width: 100%;
  min-height: 56px;
  font-size: 20px;
  padding: 14px 20px;
  border-radius: var(--radius);
}
.start .key {
  font-size: 12px;
  font-weight: 700;
  border: 1px solid rgba(26, 26, 5, 0.5);
  border-bottom-width: 2px;
  border-radius: var(--radius);
  padding: 2px 7px;
}
.menu-note {
  margin: 12px 2px 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--sub);
}
.menu-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 24px;
  margin-top: 8px;
}
.menu-item {
  display: block;
  text-decoration: none;
  text-align: left;
  font: inherit;
  cursor: pointer;
  width: 100%;
  color: var(--text);
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 12px 4px;
  min-height: var(--tap);
  box-sizing: border-box;
  transition: background-color 0.12s ease;
}
.menu-item:hover {
  background: var(--surface);
}
.menu-item strong {
  display: block;
  font-size: 15px;
  line-height: 1.5;
  margin-bottom: 2px;
}
.menu-item span {
  display: block;
  font-size: 12px;
  color: var(--sub);
  line-height: 1.6;
}
.install {
  margin-top: 14px;
}

/* ---- スマホアプリ版: 全画面タッチメニュー（横向き前提、縦でも崩れない） ---- */
.kind-mobile-app .hero {
  background:
    linear-gradient(90deg, rgba(14, 16, 15, 0.92) 0%, rgba(14, 16, 15, 0.5) 70%, rgba(14, 16, 15, 0.25) 100%),
    linear-gradient(0deg, rgba(14, 16, 15, 0.88) 0%, rgba(14, 16, 15, 0) 45%),
    url('/images/intro/feature.webp') 68% center / cover no-repeat;
}
.kind-mobile-app .hero-body {
  padding-bottom: max(24px, env(safe-area-inset-bottom));
}
.kind-mobile-app .start {
  font-size: 24px;
  min-height: 64px;
  padding: 16px 20px;
}
.kind-mobile-app .menu-item {
  padding: 14px 4px;
  min-height: 64px;
}
.kind-mobile-app .menu-item strong {
  font-size: 17px;
}
/* アプリ版は開始画面で完結させるので、フッターは詰めて出す */
.kind-mobile-app :deep(.site-footer),
.kind-windows-app :deep(.site-footer) {
  margin-top: 0;
}

/* ---- Windows 版: ランチャーらしい左タイトル・右メニュー ---- */
.kind-windows-app .hero {
  background:
    linear-gradient(90deg, rgba(14, 16, 15, 0.96) 0%, rgba(14, 16, 15, 0.72) 48%, rgba(14, 16, 15, 0.25) 100%),
    url('/images/intro/feature.webp') 72% center / cover no-repeat;
}
.kind-windows-app .menu-grid {
  grid-template-columns: 1fr;
}
.kind-windows-app .menu-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}
.kind-windows-app .menu-item strong {
  margin-bottom: 0;
  white-space: nowrap;
}
.kind-windows-app .menu-item span {
  text-align: right;
}

/* ---- 狭い画面・縦画面（スマホブラウザ等）: 1列に積み、「走る」を先に出す ---- */
@media (max-width: 860px) {
  .hero-body {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    justify-content: center;
    gap: 16px;
    padding: 16px 16px max(32px, env(safe-area-inset-bottom));
  }
  /* タイトル→タグライン→メニュー（走る）→補足の順に並べ替える */
  .title-block {
    display: contents;
  }
  .eyebrow {
    order: 1;
    align-self: flex-start;
    margin-bottom: 0;
  }
  h1 {
    order: 2;
    font-size: clamp(44px, 14vw, 72px);
  }
  .tagline {
    order: 3;
    margin: 0;
  }
  .menu {
    order: 4;
  }
  .hints {
    order: 5;
  }
  .status {
    order: 6;
    margin-top: 0;
  }
  .links a:not(:last-child) {
    display: none;
  }
}
/* 管理者導線（管理画面・アクセス統計）が増えた分、中幅では表示板を隠してリンクを詰める */
@media (max-width: 1150px) {
  .nav.has-admin .badge {
    display: none;
  }
  .nav.has-admin .links {
    font-size: 13px;
  }
  .nav.has-admin .links a {
    padding: 0 7px;
  }
}
/* 狭い縦画面: ロゴ＋バッジ＋ナビが1行に収まらないので表示板を隠す */
@media (max-width: 560px) {
  .nav {
    gap: 8px;
  }
  .badge {
    display: none;
  }
  .links {
    padding: 0 2px;
  }
  .links a {
    padding: 0 8px;
  }
  .menu {
    padding: 16px;
  }
  .menu-grid {
    column-gap: 16px;
  }
  .menu-item strong {
    font-size: 14px;
  }
}
/* スマホ横画面（高さが低い）: タイトルを詰めてメニューを収める */
@media (pointer: coarse) and (max-height: 600px) {
  .hero-body {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(300px, 440px);
    gap: 20px;
    padding: 8px max(20px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left));
  }
  .title-block {
    display: block;
  }
  h1 {
    font-size: clamp(36px, 9vh, 56px);
  }
  .tagline {
    font-size: 14px;
    margin: 10px 0 8px;
  }
  .hints {
    font-size: 12px;
  }
  .menu {
    padding: 14px;
    max-height: calc(100dvh - 84px);
    overflow: auto;
  }
  .start {
    min-height: 52px;
    padding: 12px;
    font-size: 19px;
  }
  .kind-mobile-app .start {
    padding: 14px;
    font-size: 21px;
  }
  .menu-item {
    padding: 10px 4px;
  }
  .kind-mobile-app .menu-item {
    padding: 12px 4px;
    min-height: 52px;
  }
}

/* ---- ブラウザ版の紹介セクション ---- */
.section {
  max-width: 1120px;
  margin: 0 auto;
  padding: 56px clamp(16px, 4vw, 32px) 24px;
  box-sizing: border-box;
}
/* 見出しは案内標識の緑帯 */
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
.section a {
  color: var(--text);
  text-underline-offset: 3px;
}
.shots {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(420px, 100%), 1fr));
  gap: 24px 16px;
  margin-bottom: 12px;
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
  font-size: 13px;
  line-height: 1.7;
  color: var(--sub);
  margin-top: 8px;
  border-left: 3px solid var(--sign);
  padding-left: 10px;
}
/* 特徴は均一カードでなく、番号札＋罫区切りの行で出す */
.features {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
  column-gap: 44px;
}
.feature {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  column-gap: 14px;
  border-top: 1px solid var(--line);
  padding: 18px 0 20px;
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
  margin: 2px 0 6px;
  font-size: 18px;
  line-height: 1.5;
}
.feature p {
  grid-column: 2;
  margin: 0;
  color: var(--sub);
  line-height: 1.7;
  font-size: 14px;
}
/* 遊び方は手順の番号札つき一覧 */
.steps {
  list-style: none;
  counter-reset: step;
  margin: 0 0 24px;
  padding: 0;
}
.steps li {
  counter-increment: step;
  position: relative;
  border-top: 1px solid var(--line);
  padding: 14px 0 14px 60px;
  line-height: 1.7;
  color: var(--text);
}
.steps li::before {
  content: counter(step);
  position: absolute;
  left: 0;
  top: 14px;
  width: 44px;
  line-height: 32px;
  text-align: center;
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  font-weight: 800;
}
.controls {
  margin-top: 8px;
  background: var(--bg2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow-x: auto;
}
.cta.center {
  display: flex;
  justify-content: center;
  margin-top: 28px;
}
.btn.big {
  font-size: 17px;
  min-height: 52px;
  padding: 12px 32px;
  border-radius: var(--radius);
}
.coin-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
  gap: 28px 36px;
  color: var(--text);
}
.coin-group h3 {
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius);
  /* 案内標識の白い縁取り */
  box-shadow: inset 0 0 0 3px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.9);
}
.coin-group h3 {
  font-size: 16px;
  line-height: 1.5;
  padding: 8px 14px;
  margin: 0 0 14px;
}
ul.points {
  margin: 0;
  padding-left: 1.25em;
  line-height: 1.7;
  font-size: 14px;
}
ul.points li {
  margin: 6px 0;
}
</style>
