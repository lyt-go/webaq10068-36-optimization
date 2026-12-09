import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
    open: false,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: { app: 'index.html', desk: 'desk.html' },
      output: {
        // Vue 运行时作为稳定的供应商块单独切出，便于首屏体积核算与缓存。
        // 路由已改为 src/router 下的极小 history 路由，不再打入 vue-router。
        manualChunks: {
          'vue-vendor': ['vue'],
        },
      },
    },
    sourcemap: process.env.INTERNAL_DEBUG === '1' ? 'hidden' : false,
  },
})
