import type { CapacitorConfig } from '@capacitor/cli'

// 画面向きは固定しない（トップ・ログイン・設定は縦、プレイだけ横向きを促す）。
// Android 側は scripts/patch-android.mjs が AndroidManifest.xml の向き固定を
// 外す（unspecified）。プレイページの横向き促しは LandscapeGate が行う。
const config: CapacitorConfig = {
  appId: 'xyz.enoki.shutoko',
  appName: 'Shutoko Drive',
  webDir: 'dist',
  server: {
    // ログイン情報のオートフィルと App Links のため、アプリ内のオリジンを
    // 本番サイトと同じ https://shutoko.enoki.xyz にする（既定の
    // http://localhost だと、ブラウザで保存した shutoko.enoki.xyz の
    // ログイン情報が候補に出ない）。中身は従来どおりアプリ同梱の dist/ を
    // ローカル配信するので、サイトへ取りに行くわけではない。
    // 注意: オリジンが変わるため、旧版（http://localhost）で保存した
    // localStorage（ログイン状態・端末設定）は引き継がれない。
    // アカウントAPIは同名ホストへの fetch がローカル配信に吸われないよう、
    // game/account.ts が CapacitorHttp（ネイティブHTTP）で呼ぶ。
    hostname: 'shutoko.enoki.xyz',
    androidScheme: 'https',
    // 自宅サーバーに ws://（暗号化なし）でつなぐため cleartext も許可する
    cleartext: true,
  },
}

export default config
