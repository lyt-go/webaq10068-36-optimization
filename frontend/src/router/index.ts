import { computed, ref } from 'vue'

// 本工作台只有「运营概览」和「/:moduleKey」两类路由，
// 用一个极小的 history 路由替代完整 vue-router，
// 把 Cookie 策略页首屏关键 JS 的 gzip 体积压到预算内。
// URL 形态保持不变：/ 与 /cookie、/form、/redirect 等可直接打开、刷新。

export type RouteState = {
  path: string
  name: 'overview' | 'module'
  moduleKey: string
}

function parsePath(pathname: string): RouteState {
  const normalized = pathname.replace(/\/+$/, '') || '/'
  if (normalized === '/') {
    return { path: '/', name: 'overview', moduleKey: '' }
  }
  const moduleKey = decodeURIComponent(normalized.replace(/^\/+/, ''))
  return { path: normalized, name: 'module', moduleKey }
}

const currentPath = ref<string>(
  typeof window === 'undefined' ? '/' : window.location.pathname || '/',
)

export const route = computed<RouteState>(() => parsePath(currentPath.value))

export function navigate(path: string): void {
  if (typeof window === 'undefined') return
  const target = path.startsWith('/') ? path : `/${path}`
  if (target === window.location.pathname) return
  window.history.pushState({ deskRoute: true }, '', target)
  currentPath.value = window.location.pathname
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    currentPath.value = window.location.pathname || '/'
  })
}
