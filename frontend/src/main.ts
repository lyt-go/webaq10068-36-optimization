import { createApp } from 'vue'

import App from './App.vue'
import { ensureStore } from './data/local-store'
import './styles/global.css'

// 先完成本地数据层初始化（首次打开才动态加载示例种子），再挂载应用，
// 保证首屏列表读取时存储缓存已就绪。
void ensureStore().finally(() => {
  createApp(App).mount('#app')
})
