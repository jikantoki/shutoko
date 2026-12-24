import { defineConfig } from 'vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../..')

// プレビュー専用: @shutoko/shared をこのリポジトリの packages/shared に向ける
export default defineConfig({
  resolve: {
    alias: {
      '@shutoko/shared': resolve(repo, 'packages/shared/src/index.ts'),
    },
  },
  server: {
    fs: { allow: [repo] },
  },
})
