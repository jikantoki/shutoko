/**
 * 画面の切り替え
 *   /          トップ画面・プレイ前の開始画面（ブラウザ／スマホアプリ／Windows で出し分け）
 *   /settings  ナンバー・グラフィック・接続などの設定
 *   /play      プレイ画面
 *   /view      観覧画面（地図・全 MOB・全プレイヤーの位置とサーバー負荷）
 *   /stats     サーバーの使用状況（CPU・メモリ・ネットワーク帯域）
 *   /violations 違反履歴とランキング
 *   /profile   運転免許証風のプロフィールカード
 *   /admin     サーバー管理者向け設定（一般向けナビには出さず、管理者ログイン時のトップにだけ導線）
 *   /analysis  アクセス統計（管理者向け。過去1ヶ月のアクセス数・接続地域・平均プレイ時間・時間帯）
 *   /account   オンラインアカウント（登録・ログイン必須。データは自動同期）
 *   /account-deletion アカウント削除（ログイン不要。プレイ画面を開かなくても削除できる）
 *   /invite    招待コード（自分のコード・共有・使ってくれた人の一覧。ログイン必須）
 *   /user/{userId} 公開プロフィール（表示IDで引く）
 *   /about     紹介ページ（Google Play 掲載素材に合わせた紹介用ホームページ）
 *   /info      運営情報（運営者・寄付のお願い・利用規約／プライバシーポリシーへのリンク）
 *   /credits   クレジット（データ・素材の出典。データ・素材の出典）
 */
import { createRouter, createWebHistory } from 'vue-router'
import { account, restoreAccount } from './game/account.ts'

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      component: () => import('./pages/HomePage.vue'),
      meta: { title: 'Kei Drive ― 実在の街を、みんなで走る。' },
    },
    { path: '/settings', component: () => import('./pages/SettingsPage.vue'), meta: { title: '設定 — Kei Drive' } },
    { path: '/play', component: () => import('./pages/PlayPage.vue'), meta: { title: 'Kei Drive' } },
    {
      path: '/violations',
      component: () => import('./pages/ViolationsPage.vue'),
      meta: { title: '違反履歴 — Kei Drive' },
    },
    {
      path: '/view',
      component: () => import('./pages/ViewPage.vue'),
      meta: { title: '観覧 — Kei Drive' },
    },
    {
      path: '/stats',
      component: () => import('./pages/StatsPage.vue'),
      meta: { title: 'サーバーの使用状況 — Kei Drive' },
    },
    {
      path: '/profile',
      component: () => import('./pages/ProfilePage.vue'),
      meta: { title: 'プロフィール — Kei Drive' },
    },
    {
      path: '/account',
      component: () => import('./pages/AccountPage.vue'),
      meta: { title: 'オンラインアカウント — Kei Drive' },
    },
    {
      path: '/account-deletion',
      component: () => import('./pages/AccountDeletionPage.vue'),
      meta: { title: 'アカウント削除 — Kei Drive' },
    },
    {
      path: '/invite',
      component: () => import('./pages/InvitePage.vue'),
      meta: { title: '招待コード — Kei Drive' },
    },
    {
      path: '/user/:userId',
      component: () => import('./pages/UserProfilePage.vue'),
      meta: { title: 'ユーザープロフィール — Kei Drive' },
    },
    {
      path: '/about',
      component: () => import('./pages/IntroPage.vue'),
      meta: { title: 'Kei Drive ― 実在の街を、みんなで走る。紹介' },
    },
    {
      path: '/info',
      component: () => import('./pages/InfoPage.vue'),
      meta: { title: '運営情報 — Kei Drive' },
    },
    {
      path: '/credits',
      component: () => import('./pages/CreditsPage.vue'),
      meta: { title: 'クレジット — Kei Drive' },
    },
    {
      path: '/admin',
      component: () => import('./pages/AdminPage.vue'),
      meta: { title: 'サーバー管理 — Kei Drive' },
    },
    {
      path: '/analysis',
      component: () => import('./pages/AnalysisPage.vue'),
      meta: { title: 'アクセス統計 — Kei Drive' },
    },
    { path: '/:rest(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

// ログイン必須の画面。トップ・観覧・サーバー状況・公開プロフィール・管理画面は
// 未ログインでも見られる（管理画面は ADMIN_USERS のアカウントだけが入れるよう、画面とサーバーで別途守る）
const LOGIN_REQUIRED = ['/play', '/settings', '/profile', '/violations', '/invite']

router.beforeEach(async (to) => {
  // トップ（/）は全形態共通の開始画面。形態ごとの見た目は HomePage 側で出し分ける
  if (LOGIN_REQUIRED.includes(to.path)) {
    await restoreAccount()
    if (!account.loggedIn) {
      return { path: '/account', query: { redirect: to.fullPath } }
    }
  }
  return true
})

/**
 * トップ・紹介・観覧のメタタグ・OGP。
 * SNS のクローラー向けにはゲームサーバーが配信時に書き換える
 * （apps/server/src/index.ts の PAGE_META）が、アプリ内で画面を移ったときも
 * description・og:* が前の画面のままにならないよう、ここでも追随させる。
 * 文面・画像はサーバー側と index.html に合わせること。
 */
const PAGE_META: Record<string, { title: string; description: string; image: string; imageAlt: string }> = {
  '/': {
    title: 'Kei Drive ― 実在の街を、みんなで走る。',
    description:
      '実在の日本を100km超再現したオープンワールドを、みんなで走るマルチプレイ・ドライブゲーム。自分の家まで走って帰れる。ブラウザ・Android・Windowsで遊べます。',
    image: 'https://kei.enoki.xyz/images/ogp/top.jpg',
    imageAlt: '夜の首都高を走る赤い車と、窓明かりのビル群',
  },
  '/about': {
    title: 'Kei Drive ― 実在の街を、みんなで走る。紹介',
    description:
      '実在の街を、みんなで走る。実在の日本を100km超再現したオープンワールドをマルチプレイで走り、自分の家まで帰れるドライブゲームです。',
    image: 'https://kei.enoki.xyz/images/ogp/about.jpg',
    imageAlt: '黄色い軽自動車ナンバープレートのアイコンと、実在の街を走るドライブゲーム Kei Drive',
  },
  '/view': {
    title: '観覧 — Kei Drive | 東京の交通をリアルタイムで見る',
    description:
      'Kei Driveの観覧画面。全体地図の上に全MOBと全プレイヤーの位置をリアルタイム表示し、サーバー負荷も確認できます。プレイせずに東京の交通を眺められます。',
    image: 'https://kei.enoki.xyz/images/ogp/view.jpg',
    imageAlt: '上空から見た東京の街並みと、窓明かりのビル群の中を走る都市高速',
  },
}

function applyPageMeta(path: string): void {
  const meta = PAGE_META[path]
  if (!meta) return
  const url = 'https://kei.enoki.xyz' + (path === '/' ? '/' : path)
  const set = (selector: string, value: string) => {
    document.querySelector(selector)?.setAttribute('content', value)
  }
  set('meta[name="description"]', meta.description)
  set('meta[property="og:title"]', meta.title)
  set('meta[property="og:description"]', meta.description)
  set('meta[property="og:url"]', url)
  set('meta[property="og:image"]', meta.image)
  set('meta[property="og:image:alt"]', meta.imageAlt)
  set('meta[name="twitter:title"]', meta.title)
  set('meta[name="twitter:description"]', meta.description)
  set('meta[name="twitter:image"]', meta.image)
  set('meta[name="twitter:image:alt"]', meta.imageAlt)
  document.querySelector('link[rel="canonical"]')?.setAttribute('href', url)
}

router.afterEach((to) => {
  if (typeof to.meta.title === 'string') document.title = to.meta.title
  applyPageMeta(to.path)
})
