import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // Electron / Capacitor でファイルから開けるように相対パスにする
  base: './',
  plugins: [vue()],
  worker: {
    format: 'es',
  },
  server: {
    host: true,
    port: 5173,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
})
