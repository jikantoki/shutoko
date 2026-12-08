import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'xyz.enoki.shutoko',
  appName: 'Shutoko Drive',
  webDir: 'dist',
  server: {
    // 自宅サーバーに ws://（暗号化なし）でつなぐため、アプリ側も http で動かす
    androidScheme: 'http',
    cleartext: true,
  },
}

export default config
