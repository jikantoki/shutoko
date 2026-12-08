import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router.ts'
import { setupPwa } from './pwa.ts'

createApp(App).use(router).mount('#app')
setupPwa()
