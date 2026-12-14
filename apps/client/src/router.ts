/**
 * 画面の切り替え
 *   /          トップ画面・プレイ前の開始画面（ブラウザ／スマホアプリ／Windows で出し分け）
 *   /settings  ナンバー・グラフィック・接続などの設定
 *   /play      プレイ画面
 *   /view      観覧画面（地図・全 MOB・全プレイヤーの位置とサーバー負荷）
 *   /stats     サーバーの使用状況（CPU・メモリ・ネットワーク帯域）
 *   /violations 違反履歴とランキング
 *   /profile   運転免許証風のプロフィールカード
 *   /admin     サーバー管理者向け設定（ナビには出さない）
 *   /account   オンラインアカウント（登録・ログイン必須。データは自動同期）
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
      meta: { title: 'Shutoko Drive — 夜の首都高を走る' },
    },
    { path: '/settings', component: () => import('./pages/SettingsPage.vue'), meta: { title: '設定 — Shutoko Drive' } },
    { path: '/play', component: () => import('./pages/PlayPage.vue'), meta: { title: 'Shutoko Drive' } },
    {
      path: '/violations',
      component: () => import('./pages/ViolationsPage.vue'),
      meta: { title: '違反履歴 — Shutoko Drive' },
    },
    {
      path: '/view',
      component: () => import('./pages/ViewPage.vue'),
      meta: { title: '観覧 — Shutoko Drive' },
    },
    {
      path: '/stats',
      component: () => import('./pages/StatsPage.vue'),
      meta: { title: 'サーバーの使用状況 — Shutoko Drive' },
    },
    {
      path: '/profile',
      component: () => import('./pages/ProfilePage.vue'),
      meta: { title: 'プロフィール — Shutoko Drive' },
    },
    {
      path: '/account',
      component: () => import('./pages/AccountPage.vue'),
      meta: { title: 'オンラインアカウント — Shutoko Drive' },
    },
    {
      path: '/user/:userId',
      component: () => import('./pages/UserProfilePage.vue'),
      meta: { title: 'ユーザープロフィール — Shutoko Drive' },
    },
    {
      path: '/about',
      component: () => import('./pages/IntroPage.vue'),
      meta: { title: 'Shutoko Drive 東京オープンワールドドライブ — 紹介' },
    },
    {
      path: '/info',
      component: () => import('./pages/InfoPage.vue'),
      meta: { title: '運営情報 — Shutoko Drive' },
    },
    {
      path: '/credits',
      component: () => import('./pages/CreditsPage.vue'),
      meta: { title: 'クレジット — Shutoko Drive' },
    },
    {
      path: '/admin',
      component: () => import('./pages/AdminPage.vue'),
      meta: { title: 'サーバー管理 — Shutoko Drive' },
    },
    { path: '/:rest(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

// ログイン必須の画面。トップ・観覧・サーバー状況・公開プロフィール・管理画面は
// 未ログインでも見られる（管理画面は仮パスワード／管理者アカウントで別途守る）
const LOGIN_REQUIRED = ['/play', '/settings', '/profile', '/violations']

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

router.afterEach((to) => {
  if (typeof to.meta.title === 'string') document.title = to.meta.title
})
