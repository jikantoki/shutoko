import { defineConfig } from 'vite'
// 変更前のコード（別の作業ディレクトリ）も読めるよう、ファイルの範囲の制限を外す（手元の確認専用）
export default defineConfig({ server: { fs: { strict: false }, watch: null }, optimizeDeps: { include: ['three'] } })
