import type { CapacitorConfig } from '@capacitor/cli'

// 画面向きは固定しない（トップ・ログイン・設定は縦、プレイだけ横向きを促す）。
// Android 側は scripts/patch-android.mjs が AndroidManifest.xml の向き固定を
// 外す（unspecified）。プレイページの横向き促しは LandscapeGate が行う。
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
