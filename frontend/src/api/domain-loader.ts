import type { EntryRow } from '@/data/types'

// 领域模块按需加载：首屏渲染 Cookie 策略页时不会把 18 个模块的
// 校验/统计逻辑全部打进关键 JS；只有真正执行登记/动作时才加载对应块。
export type DomainModule = {
  validate: (values: Record<string, string>) => string[]
  actionTarget: (action: string) => string | undefined
  [key: string]: unknown
}

const LOADERS = {
  filtr: () => import('@/domain/filtr'),
  domain: () => import('@/domain/domain'),
  script: () => import('@/domain/script'),
  csp: () => import('@/domain/csp'),
  violation: () => import('@/domain/violation'),
  inject: () => import('@/domain/inject'),
  sandbox: () => import('@/domain/sandbox'),
  iframe: () => import('@/domain/iframe'),
  cookie: () => import('@/domain/cookie'),
  redirect: () => import('@/domain/redirect'),
  form: () => import('@/domain/form'),
  storage: () => import('@/domain/storage'),
  worker: () => import('@/domain/worker'),
  eval: () => import('@/domain/eval'),
  nav: () => import('@/domain/nav'),
  protoc: () => import('@/domain/protoc'),
  hash: () => import('@/domain/hash'),
  sink: () => import('@/domain/sink'),
} as const

export type DomainKey = keyof typeof LOADERS

const cache = new Map<string, DomainModule>()

export async function loadDomain(key: string): Promise<DomainModule> {
  const cached = cache.get(key)
  if (cached) return cached
  const loader = LOADERS[key as DomainKey]
  if (!loader) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  const mod = (await loader()) as unknown as DomainModule
  cache.set(key, mod)
  return mod
}

// 仅供需要同步读取领域元数据的旧路径使用；业务动作一律走 loadDomain。
export function domainRowHint(_row: EntryRow): string {
  return ''
}
