import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router.ts'
import { setupPwa } from './pwa.ts'
import { setupDeepLinks } from './deepLinks.ts'
import { restoreAccount } from './game/account.ts'
import { setupAndroidRendererRecovery } from './androidRecovery.ts'

// Android で前回レンダラが落ちていたら、省メモリ（低画質）起動の
// チェックポイントへ書き換える（プレイ開始より前に済ませる）
setupAndroidRendererRecovery()
createApp(App).use(router).mount('#app')
setupPwa()
// Android App Links（https://kei.enoki.xyz/... および旧 shutoko.enoki.xyz）で開かれたらその画面へ行く
setupDeepLinks(router)
// 保存済みトークンがあればログイン状態を復元して同期する（プレイにはログイン必須）
void restoreAccount()
