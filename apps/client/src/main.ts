import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router.ts'
import { setupPwa } from './pwa.ts'
import { restoreAccount } from './game/account.ts'

createApp(App).use(router).mount('#app')
setupPwa()
// 保存済みトークンがあればログイン状態を復元して同期する（失敗しても未ログインで遊べる）
void restoreAccount()
