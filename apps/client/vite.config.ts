import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import { cpSync, existsSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientRoot = dirname(fileURLToPath(import.meta.url))

/**
 * Docker / 高速デプロイ用ビルドと Android 版ビルド
 * （SHUTOKO_SKIP_PUBLIC_DATA=1）では public/data（地図データ約1.3GB・
 * 6.5万ファイル）を dist へコピーしない。Web 版はサーバーが DATA_DIR
 * （読み取り専用マウント）から /data/ で配信し、Android 版は
 * VITE_DATA_BASE_URL=https://kei.enoki.xyz/data でオンライン取得する
 * （同梱すると APK の zip エントリ上限 65,535 件を超えてビルドできない）。
 * data 以外の public（icons・images・assets・.well-known 等）は従来どおり
 * コピーする。環境変数が無い通常ビルド（Electron 含む）は無変更で、
 * Windows 版には今までどおりデータが同梱される。
 */
const skipPublicData = process.env.SHUTOKO_SKIP_PUBLIC_DATA === '1'
const skipPublicDataPlugin: Plugin = {
  name: 'shutoko-skip-public-data',
  apply: 'build',
  writeBundle(options) {
    const publicDir = join(clientRoot, 'public')
    const outDir = resolve(clientRoot, options.dir ?? 'dist')
    const dataDir = join(publicDir, 'data')
    if (!existsSync(publicDir)) return
    cpSync(publicDir, outDir, {
      recursive: true,
      filter: (src) => src !== dataDir && !src.startsWith(dataDir + sep),
    })
  },
}

export default defineConfig({
  // /play・/settings のようなページの切り替え（history モード）に合わせて、絶対パスにする
  // Electron は app://game/、Capacitor は http://localhost/ がそれぞれの「/」になる
  base: '/',
  plugins: [
    ...(skipPublicData ? [skipPublicDataPlugin] : []),
    vue(),
    VitePWA({
      registerType: 'autoUpdate',
      // 登録は src/pwa.ts で行う（アプリ版では登録しないため）
      injectRegister: false,
      includeAssets: ['icons/*.png', 'images/*.webp'],
      manifest: {
        name: 'Kei Drive',
        short_name: 'Kei Drive',
        description: '実在の街を、みんなで走る。',
        lang: 'ja',
        start_url: '/',
        scope: '/',
        // 向きは固定しない。トップ・ログイン・設定・プロフィールは縦画面の方が
        // 使いやすく、横向きを促すのはプレイページだけ（LandscapeGate が
        // フルスクリーン＋横向き固定を試み、離れるときに解除する）
        display: 'standalone',
        orientation: 'any',
        background_color: '#05070f',
        theme_color: '#05070f',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // インストール画面に出るスクリーンショット（https://kei.enoki.xyz 前提）
        screenshots: [
          {
            src: 'https://kei.enoki.xyz/images/intro/01_night_expressway.webp',
            sizes: '1280x720',
            type: 'image/webp',
            form_factor: 'wide',
            label: '夜の首都高を走る',
          },
          {
            src: 'https://kei.enoki.xyz/images/intro/03_night_shinjuku.webp',
            sizes: '1280x720',
            type: 'image/webp',
            form_factor: 'wide',
            label: 'ネオンが灯る新宿の街',
          },
          {
            src: 'https://kei.enoki.xyz/images/intro/04_sunset_skytree.webp',
            sizes: '1280x720',
            type: 'image/webp',
            form_factor: 'wide',
            label: '夕暮れのスカイツリー',
          },
          {
            src: 'https://kei.enoki.xyz/images/intro/06_day_expressway.webp',
            sizes: '1280x720',
            type: 'image/webp',
            form_factor: 'wide',
            label: '街を流れる、たくさんの車',
          },
          {
            src: 'https://kei.enoki.xyz/images/intro/05_rainbow_bridge.webp',
            sizes: '1280x720',
            type: 'image/webp',
            form_factor: 'wide',
            label: 'レインボーブリッジを渡って',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,webp,svg}'],
        // 道路・建物データは数が多いので、最初に全部は保存せず、読み込んだものから保存していく
        globIgnores: ['data/**'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/admin/, /^\/health/, /^\/data\//, /^\/account-api\//, /^\/\.well-known\//],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/data/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'shutoko-data', expiration: { maxEntries: 2000 } },
          },
          {
            // 外部アセット（街路樹の GLB など）。一度読んだらオフラインでも使えるよう保存する
            urlPattern: ({ url }) => url.pathname.startsWith('/assets/models/') || url.pathname.startsWith('/assets/textures/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'shutoko-assets', expiration: { maxEntries: 200 } },
          },
        ],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  server: {
    host: true,
    port: 5173,
    // 開発時も本番と同じ /account-api 経路にする（アカウントAPIは 8788 で起動しておく）
    proxy: {
      '/account-api': {
        target: 'http://localhost:8788',
        rewrite: (path) => path.replace(/^\/account-api/, ''),
      },
    },
  },
  build: {
    // skipPublicData のときは Vite の public 全コピーを止め、
    // 上のプラグインが data 以外だけをコピーする（publicDir 自体は
    // /images/... 等の絶対パス import 解決に必要なため無効化しない）
    copyPublicDir: !skipPublicData,
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
})
