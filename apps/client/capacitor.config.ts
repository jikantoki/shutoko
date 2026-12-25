import type { CapacitorConfig } from '@capacitor/cli'

// 画面向きは固定しない（トップ・ログイン・設定は縦、プレイだけ横向きを促す）。
// Android 側は scripts/patch-android.mjs が AndroidManifest.xml の向き固定を
// 外す（unspecified）。プレイページの横向き促しは LandscapeGate が行う。
const config: CapacitorConfig = {
  appId: 'xyz.enoki.shutoko',
  appName: 'Kei Drive',
  webDir: 'dist',
  server: {
    // ログイン情報のオートフィルと App Links のため、アプリ内のオリジンは
    // 旧URL https://shutoko.enoki.xyz のまま据え置く（正式URLは kei.enoki.xyz だが、
    // オリジンを変えると保存済み localStorage・ログイン状態が引き継がれないため。既定の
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
  // ネイティブ性能まわりの設定（詳細は docs/r2-muse-native.md）。
  // Android / iOS プロジェクトはリポジトリに無く生成物にパッチを当てる
  // 運用のため、ここで効くのは Capacitor ランタイムが読む項目だけ。
  // メモリ上限そのものは WebView / WKWebView 側の制約で、設定では
  // 上げられない（largeHeap 等もレンダラには効かない）。
  backgroundColor: '#05070f',
  android: {
    // 製品版で WebView デバッグを有効にしない（既定も無効だが明示する）
    webContentsDebuggingEnabled: false,
    // 混在コンテンツは許可しない。ws:// は cleartext 側で許可済みで、
    // https ページからの http サブリソース読み込みは不要なはず。
    // 実機で地図データ等が読めない場合はここを疑うこと
    allowMixedContent: false,
    loggingBehavior: 'none',
  },
  ios: {
    // Safe Area は CSS env(safe-area-inset-*) 側で扱う前提で、
    // WKWebView の自動インセットは付けない（二重余白を避ける）
    contentInset: 'never',
    preferredContentMode: 'mobile',
    // リンク長押しプレビューはゲーム画面で誤爆するため無効化
    allowsLinkPreview: false,
    loggingBehavior: 'none',
  },
}

export default config
