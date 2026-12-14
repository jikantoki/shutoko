import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router.ts'
import { setupPwa } from './pwa.ts'
import { setupDeepLinks } from './deepLinks.ts'
import { restoreAccount } from './game/account.ts'

createApp(App).use(router).mount('#app')
setupPwa()
// Android App Links（https://shutoko.enoki.xyz/...）で開かれたらその画面へ行く
setupDeepLinks(router)
// 保存済みトークンがあればログイン状態を復元して同期する（プレイにはログイン必須）
void restoreAccount()
