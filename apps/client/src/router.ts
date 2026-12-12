/**
 * 画面の切り替え
 *   /          ゲームの紹介（ブラウザ）。アプリでは /settings に転送
 *   /settings  ナンバー・グラフィック・接続などの設定
 *   /play      プレイ画面
 *   /view      観覧画面（地図・全 MOB・全プレイヤーの位置とサーバー負荷）
 *   /stats     サーバーの使用状況（CPU・メモリ・ネットワーク帯域）
 *   /violations 違反履歴とランキング
 *   /profile   運転免許証風のプロフィールカード
 *   /admin     サーバー管理者向け設定（ナビには出さない）
 *   /account   オンラインアカウント（登録・ログイン・データ同期）
 *   /user/{userId} 公開プロフィール（表示IDで引く）
 */
import { createRouter, createWebHistory } from 'vue-router'
import { isNativeApp } from './platform.ts'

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
      path: '/admin',
      component: () => import('./pages/AdminPage.vue'),
      meta: { title: 'サーバー管理 — Shutoko Drive' },
    },
    { path: '/:rest(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

router.beforeEach((to) => {
  // Android・Windows のアプリでは、紹介ページの代わりに設定画面から始める
  if (to.path === '/' && isNativeApp()) return '/settings'
  return true
})

router.afterEach((to) => {
  if (typeof to.meta.title === 'string') document.title = to.meta.title
})
