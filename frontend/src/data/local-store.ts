import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
// 示例种子数据按需动态加载：当浏览器里已有登记（例如性能验证注入的 590 条）时，
// 首屏关键 JS 不会把整份种子数据打进关键路径。
const STORAGE_KEY = 'script-guard-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readRaw(): Record<string, EntryRow[]> | null {
  if (typeof window === 'undefined' || !window.localStorage) {
    return null
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as Record<string, EntryRow[]>
  } catch {
    return null
  }
}

let cache: Record<string, EntryRow[]> | null = null
let initPromise: Promise<Record<string, EntryRow[]>> | null = null

/** 启动时调用：已有本地数据直接使用；首次打开才动态载入示例种子并播种。 */
export function ensureStore(): Promise<Record<string, EntryRow[]>> {
  if (cache) return Promise.resolve(cache)
  if (initPromise) return initPromise
  initPromise = (async () => {
    const parsed = readRaw()
    if (parsed) {
      cache = parsed
      return cache
    }
    const { SEED_ROWS } = await import('./seed')
    const fallback = clone(SEED_ROWS)
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    }
    cache = fallback
    return cache
  })()
  return initPromise
}

export function allRows(): Record<string, EntryRow[]> {
  return cache ?? {}
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export async function resetRows(key: string): Promise<EntryRow[]> {
  const { SEED_ROWS } = await import('./seed')
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
